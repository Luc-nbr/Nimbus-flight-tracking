import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useAuth } from "../lib/auth";
import { applyPreferences, fillProfile, importFlights, isExportFile, type ExportFile, type ImportFlight } from "../lib/dataio";
import { clearImport, runImportJob, stopImport, useImportJob } from "../lib/importJob";
import { openLink } from "../lib/links";
import { ASKED, completeFlights, isXPlaneLogbook, readCsvLogbook, readFsHub, readXPlaneLogbook, type CsvOptions, type Logbook } from "../lib/logbooks";
import { hasTracker } from "../lib/tracker";
import { isVolantaExport, readVolanta, type VolantaExport } from "../lib/volanta";
import { isZip, readZip } from "../lib/zip";
import { Segmented, Toggle, useTrackerSettings } from "../pages/settings/controls";
import { Button, inputClass } from "./ui";

type SourceId = "volanta" | "stkp" | "fshub" | "lnm" | "xplane" | "other";

/** Where flights can come from, and how the pilot gets them out of there. */
const SOURCES: { id: SourceId; name: string; what: string; how: string }[] = [
  { id: "volanta", name: "Volanta", what: "With tracks and landings", how: "In Volanta, open Settings, Data Import/Export, and export your data. Choose the ZIP file here; it does not need to be unpacked." },
  { id: "stkp", name: "SimToolkitPro", what: "Logbook file", how: "In SimToolkitPro, open My Logbook and choose Export CSV at the top right. Choose that file here." },
  ...(hasTracker ? [{ id: "fshub" as const, name: "FsHub", what: "Straight from your account", how: "Create a personal access token on the integrations page of FsHub and paste it here. It is only used to read your flights now, and not kept." }] : []),
  { id: "lnm", name: "Little Navmap", what: "Logbook file", how: "In Little Navmap, export your logbook as CSV. Choose that file here." },
  { id: "xplane", name: "X-Plane", what: "The simulator's logbook", how: "Choose X-Plane Pilot.txt, in the folder Output, logbooks of X-Plane. It has the day of each flight, not the time." },
  { id: "other", name: "Another tracker", what: "Any logbook as CSV", how: "Most trackers and virtual airlines can export a logbook as CSV. Your MSFS logbook can come along with the free FlightLog Analyzer. Kronos Flight looks for the date, the airports and the aircraft." },
];

type Pending =
  | { kind: "json"; name: string; file: ExportFile }
  | { kind: "volanta"; name: string; data: VolantaExport }
  | { kind: "logbook"; name: string; source: string; book: Logbook; csv?: { text: string; opts: CsvOptions } };

const flightCount = (n: number) => `${n} ${n === 1 ? "flight" : "flights"}`;
const day = (x: unknown) => new Date(String(x)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const span = (flights: ImportFlight[]) => {
  if (!flights.length) return "";
  const days = flights.map((f) => String(f.started_at)).sort();
  const [first, last] = [day(days[0]), day(days[days.length - 1])];
  return first === last ? `, ${first}` : `, ${first} to ${last}`;
};

/**
 * Bring flights along from another tracker, or from a Kronos Flight export:
 * choose where they are, choose the file, see what is in it, import. The kind
 * of file is recognised by what is in it, whichever tracker was chosen.
 */
export function ImportLogbook() {
  const { session } = useAuth();
  const qc = useQueryClient();
  const userId = session?.user.id;
  const [from, setFrom] = useState<SourceId | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [withPrefs, setWithPrefs] = useState(true);
  const [withCancelled, setWithCancelled] = useState(false);
  const [withProfile, setWithProfile] = useState(true);
  const [visible, setVisible] = useState<boolean | null>(null);
  const [settings] = useTrackerSettings();
  const job = useImportJob();
  const input = useRef<HTMLInputElement>(null);
  if (!userId) return null;

  const source = SOURCES.find((s) => s.id === from);
  const blocked = Boolean(busy) || job.running;
  const nameOfSource = !source || source.id === "other" ? "a CSV logbook" : source.name;

  const pick = (id: SourceId) => {
    setFrom(id === from ? null : id);
    setPending(null);
    setError(null);
    setToken("");
  };

  const readText = (name: string, text: string) => {
    if (/\.json$/i.test(name) || text.trimStart().startsWith("{")) {
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error("This file is not valid JSON.");
      }
      if (!isExportFile(json)) throw new Error("This JSON file is not a Kronos Flight export.");
      return setPending({ kind: "json", name, file: json });
    }
    if (isXPlaneLogbook(text)) return setPending({ kind: "logbook", name, source: "X-Plane", book: readXPlaneLogbook(text) });
    const opts = { source: nameOfSource };
    const book = readCsvLogbook(text, opts);
    if (!book.flights.length && !book.unclear) throw new Error(book.problems[0] ?? "No flights found in this file.");
    setPending({ kind: "logbook", name, source: nameOfSource, book, csv: { text, opts } });
  };

  const readArchive = async (f: File) => {
    const entries = await readZip(f);
    if (isVolantaExport(entries)) {
      const data = await readVolanta(entries, setBusy);
      if (!data.completed.length && !data.cancelled.length) throw new Error("No flown flights found in this Volanta export.");
      return setPending({ kind: "volanta", name: f.name, data });
    }
    const inside = entries.filter((e) => /\.(json|csv|txt)$/i.test(e.name) && !e.name.startsWith("__MACOSX/"));
    if (inside.length !== 1) throw new Error(inside.length ? "This ZIP holds more than one file to import. Unpack it and choose one of them." : "No flights found in this ZIP file.");
    readText(inside[0].name.split("/").pop()!, await inside[0].text());
  };

  const read = async (what: string, work: () => Promise<void> | void) => {
    if (blocked) return;
    setError(null);
    clearImport();
    setPending(null);
    setBusy(what);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      // So the same file can be chosen again.
      if (input.current) input.current.value = "";
    }
  };

  const choose = (f: File | undefined) =>
    f &&
    read("Reading the file…", async () => {
      if (await isZip(f)) await readArchive(f);
      else if (/\.zip$/i.test(f.name)) throw new Error("This is not a complete ZIP file. Download it again and retry.");
      else readText(f.name, await f.text());
    });

  const askFsHub = () =>
    read("Asking FsHub…", async () => {
      const book = await readFsHub(token.trim(), setBusy);
      setToken("");
      if (!book.flights.length) throw new Error("There are no flights in this FsHub account yet.");
      setPending({ kind: "logbook", name: "FsHub", source: "FsHub", book });
    });

  /** The pilot pointed out a column, or how the dates are written. */
  const again = (patch: CsvOptions) => {
    if (pending?.kind !== "logbook" || !pending.csv) return;
    const { text, opts } = pending.csv;
    const next = { ...opts, ...patch, columns: { ...opts.columns, ...patch.columns } };
    setPending({ ...pending, book: readCsvLogbook(text, next), csv: { text, opts: next } });
  };

  const isPublic = visible ?? settings?.publicFlights ?? true;
  const flights: ImportFlight[] = !pending ? [] : pending.kind === "json" ? pending.file.flights : pending.kind === "logbook" ? pending.book.flights : withCancelled ? [...pending.data.completed, ...pending.data.cancelled] : pending.data.completed;

  const run = () => {
    if (!pending) return;
    const p = pending;
    const rows: ImportFlight[] = p.kind === "json" ? flights : flights.map((x) => ({ ...x, is_public: isPublic }));
    setPending(null);
    void runImportJob(async (progress, signal) => {
      try {
        if (p.kind === "logbook") await completeFlights(rows);
        const r = await importFlights(userId, rows, progress, { signal, otherTracker: p.kind !== "json", source: p.kind === "logbook" ? String(rows[0]?.notes ?? "").split("\n").pop() : undefined });
        if (p.kind === "json" && withPrefs) applyPreferences(p.file.preferences);
        if (p.kind === "volanta" && withProfile) await fillProfile(userId, p.data.profile);
        return r;
      } finally {
        void qc.invalidateQueries();
      }
    });
  };

  const book = pending?.kind === "logbook" ? pending.book : null;
  const line = "flex items-center justify-between gap-3 text-body";

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2 max-sm:grid-cols-2" role="radiogroup" aria-label="Where are your flights?">
        {SOURCES.map((s) => (
          <button
            key={s.id}
            role="radio"
            aria-checked={from === s.id}
            disabled={blocked}
            onClick={() => pick(s.id)}
            className={`press min-h-[68px] rounded-xl border px-3.5 py-2.5 text-left disabled:opacity-50 ${from === s.id ? "border-accent bg-accent/10" : "border-hair bg-panel-2 hover:border-hair-strong"}`}
          >
            <span className="block text-[14px] font-medium text-text">{s.name}</span>
            <span className="mt-0.5 block text-[12px] leading-snug text-muted">{s.what}</span>
          </button>
        ))}
      </div>

      {source && !pending && !job.running && (
        <div key={source.id} className="body-enter space-y-3">
          <p className="text-[13px] leading-relaxed text-muted">{source.how}</p>
          {source.id === "fshub" ? (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                void askFsHub();
              }}
            >
              <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} className={inputClass} placeholder="Your access token" aria-label="FsHub access token" />
              <div className="flex gap-2">
                <Button type="submit" disabled={blocked || !token.trim()}>
                  Get my flights
                </Button>
                <Button type="button" variant="secondary" onClick={() => openLink("https://fshub.io")}>
                  Open FsHub
                </Button>
              </div>
            </form>
          ) : (
            <label
              className={`flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-hair-strong px-4 py-6 text-center ${blocked ? "pointer-events-none opacity-50" : "cursor-pointer hover:border-accent/60 hover:bg-hair"}`}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void choose(e.dataTransfer.files[0]);
              }}
            >
              <span className="text-[14px] font-medium text-text">Choose the file, or drop it here</span>
              <span className="text-[12px] text-muted">You see what is in it before anything is added</span>
              <input ref={input} type="file" disabled={blocked} accept=".zip,.json,.csv,.txt" className="sr-only" onChange={(e) => void choose(e.target.files?.[0])} />
            </label>
          )}
        </div>
      )}

      {busy && (
        <p className="text-[13px] text-muted" role="status">
          {busy}
        </p>
      )}
      {(error ?? job.error) && (
        <p className="text-[13px] text-bad" role="alert">
          {error ?? job.error}
        </p>
      )}

      {pending && (
        <div className="body-enter space-y-3 rounded-xl bg-panel-3 p-4">
          <div>
            <span className="block text-[15px] font-medium text-text">{book?.unclear ? "Which column is what?" : `${flightCount(flights.length)}${span(flights)}`}</span>
            <span className="block truncate text-[12px] text-muted">
              {pending.name}
              {pending.kind === "volanta" ? ", with route, track, landings and notes" : pending.kind === "json" ? ", a Kronos Flight export" : ""}
            </span>
          </div>

          {book && pending.kind === "logbook" && pending.csv && (book.unclear || pending.csv.opts.columns) && (
            <div className="grid grid-cols-2 gap-3">
              {ASKED.map(([field, label]) => (
                <label key={field} className="block space-y-1">
                  <span className="label block">{label}</span>
                  <select className={inputClass} value={book.columns[field] ?? -1} onChange={(e) => again({ columns: { [field]: Number(e.target.value) } })}>
                    <option value={-1}>Not in this file</option>
                    {book.header.map((h, i) => (
                      <option key={i} value={i}>
                        {h.trim() || `Column ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          )}
          {book?.ambiguous && pending.kind === "logbook" && (
            <div className={line}>
              Dates are written as
              <Segmented label="Dates are written as" value={(pending.csv?.opts.dayFirst ?? true) ? "day" : "month"} onChange={(v) => again({ dayFirst: v === "day" })} options={[["day", "Day / month"], ["month", "Month / day"]]} />
            </div>
          )}
          {flights.length > 0 && pending.kind !== "volanta" && (
            <ul className="divide-y divide-hair text-[13px]" aria-label="The first flights">
              {flights.slice(0, 3).map((f, i) => (
                <li key={i} className="flex justify-between gap-3 py-1.5">
                  <span className="text-text">
                    {String(f.departure_icao ?? "?")} to {String(f.arrival_icao ?? "?")}
                  </span>
                  <span className="truncate text-muted">{[f.aircraft_icao ?? f.aircraft_title, day(f.started_at)].filter(Boolean).join(", ")}</span>
                </li>
              ))}
            </ul>
          )}

          {pending.kind === "volanta" && pending.data.cancelled.length > 0 && (
            <label className={line}>
              Also import {pending.data.cancelled.length} cancelled {pending.data.cancelled.length === 1 ? "flight" : "flights"} (as aborted)
              <Toggle checked={withCancelled} onChange={setWithCancelled} label="Also import cancelled flights" />
            </label>
          )}
          {pending.kind !== "json" && flights.length > 0 && (
            <label className={line}>
              Other pilots can see these flights
              <Toggle checked={isPublic} onChange={setVisible} label="Other pilots can see these flights" />
            </label>
          )}
          {pending.kind === "volanta" && Object.keys(pending.data.profile).length > 0 && (
            <label className={line}>
              Fill in empty SimBrief, VATSIM and IVAO fields on your profile
              <Toggle checked={withProfile} onChange={setWithProfile} label="Fill in empty profile fields" />
            </label>
          )}
          {pending.kind === "json" && (
            <label className={line}>
              Also restore preferences (units, time, colour, map)
              <Toggle checked={withPrefs} onChange={setWithPrefs} label="Also restore preferences" />
            </label>
          )}
          {pending.kind === "volanta" && (
            <p className="text-[12px] leading-relaxed text-muted">
              {[
                pending.data.empty ? `${flightCount(pending.data.empty)} without any recorded data ${pending.data.empty === 1 ? "is" : "are"} left out.` : "",
                pending.data.unreadable ? `${flightCount(pending.data.unreadable)} could not be read.` : "",
                pending.data.screenshots ? `Volanta does not put screenshots in its export, so your ${pending.data.screenshots} screenshots stay in Volanta.` : "",
              ]
                .filter(Boolean)
                .join(" ")}
            </p>
          )}
          {book && !book.unclear && book.problems.length > 0 && (
            <ul className="max-h-24 overflow-y-auto text-[12px] text-warn">
              {book.problems.slice(0, 20).map((p) => (
                <li key={p}>{p} Left out.</li>
              ))}
              {book.problems.length > 20 && <li>And {book.problems.length - 20} more.</li>}
            </ul>
          )}

          <div className="flex gap-2">
            {(flights.length > 0 || !book?.unclear) && (
              <Button disabled={blocked || !flights.length} onClick={run}>
                Import {flightCount(flights.length)}
              </Button>
            )}
            <Button variant="ghost" onClick={() => setPending(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {job.running && (
        <div className="space-y-2 rounded-xl bg-panel-3 p-4" role="status">
          <div className={line}>
            <span className="tabular">{job.stopping ? "Finishing the current flights…" : job.text}</span>
            <Button variant="ghost" disabled={job.stopping} onClick={stopImport}>
              Stop
            </Button>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-hair-strong">
            <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${(job.done ?? 0) * 100}%` }} />
          </div>
          <p className="text-[12px] text-muted">You can go on meanwhile. If it is interrupted, import the same flights again: it continues where it stopped.</p>
        </div>
      )}

      {job.result && (
        <div className="rounded-xl bg-good/10 p-4 text-body" role="status">
          <span className="text-good">
            Imported {flightCount(job.result.imported)}
          </span>
          {job.result.skipped > 0 && <span className="text-muted">, skipped {job.result.skipped} already in your logbook</span>}
          {job.result.stopped && <span className="text-muted">, stopped before the end; import the same flights again to continue</span>}
          {job.result.failed.length > 0 && <span className="text-bad">, {job.result.failed.length} failed</span>}
          {job.result.failed.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-[12px] text-bad">
              {job.result.failed.slice(0, 10).map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
