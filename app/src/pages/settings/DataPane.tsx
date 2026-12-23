import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Button } from "../../components/ui";
import { useAuth } from "../../lib/auth";
import { applyPreferences, exportAll, fillProfile, flightsFromCsv, importFlights, isExportFile, toCsv, type ExportFile, type ImportFlight } from "../../lib/dataio";
import { clearImport, runImportJob, stopImport, useImportJob } from "../../lib/importJob";
import { supabase } from "../../lib/supabase";
import { hasTracker, tracker } from "../../lib/tracker";
import type { Flight } from "../../lib/types";
import { isVolantaExport, readVolanta, type VolantaExport } from "../../lib/volanta";
import { isZip, readZip } from "../../lib/zip";
import { Group, Msg, Row, Toggle, useTrackerSettings } from "./controls";

const today = () => new Date().toISOString().slice(0, 10);

type Pending =
  | { kind: "json"; name: string; file: ExportFile }
  | { kind: "csv"; name: string; flights: Record<string, unknown>[]; problems: string[] }
  | { kind: "volanta"; name: string; data: VolantaExport };

const flightCount = (n: number) => `${n} ${n === 1 ? "flight" : "flights"}`;
const day = (x: unknown) => new Date(String(x)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function DataPane() {
  const { session } = useAuth();
  const qc = useQueryClient();
  const userId = session?.user.id;
  const [tracks, setTracks] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [withPrefs, setWithPrefs] = useState(true);
  const [withCancelled, setWithCancelled] = useState(false);
  const [withProfile, setWithProfile] = useState(true);
  const [visible, setVisible] = useState<boolean | null>(null);
  const [trackerSettings] = useTrackerSettings();
  const job = useImportJob();
  const result = job.result;
  const input = useRef<HTMLInputElement>(null);

  if (!userId) return null;

  const save = async (name: string, contents: string) => {
    const path = await tracker.saveTextFile(name, contents);
    setMsg(path === null ? null : { ok: true, text: hasTracker ? `Saved to ${path}` : `Downloaded ${name}` });
  };

  const exportJson = async () => {
    setMsg(null);
    try {
      const file = await exportAll(userId, { positions: tracks }, setBusy);
      setBusy("Saving…");
      await save(`kronos-flight-export-${today()}.json`, JSON.stringify(file));
    } catch (e) {
      setMsg({ ok: false, text: `Export failed: ${String(e)}` });
    } finally {
      setBusy(null);
    }
  };

  const exportCsv = async () => {
    setMsg(null);
    setBusy("Reading your flights…");
    try {
      const flights: Partial<Flight>[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase.from("flights").select("*").eq("user_id", userId).order("started_at").range(from, from + 999);
        if (error) throw new Error(error.message);
        flights.push(...((data ?? []) as Partial<Flight>[]));
        if (!data || data.length < 1000) break;
      }
      await save(`kronos-flight-logbook-${today()}.csv`, toCsv(flights));
    } catch (e) {
      setMsg({ ok: false, text: `Export failed: ${String(e)}` });
    } finally {
      setBusy(null);
    }
  };

  const chooseText = (name: string, text: string) => {
    if (/\.json$/i.test(name) || text.trimStart().startsWith("{")) {
      try {
        const json = JSON.parse(text);
        if (!isExportFile(json)) return setMsg({ ok: false, text: "This JSON file is not a Kronos Flight export." });
        setPending({ kind: "json", name, file: json });
      } catch {
        setMsg({ ok: false, text: "This file is not valid JSON." });
      }
    } else {
      const { flights, problems } = flightsFromCsv(text);
      if (!flights.length) return setMsg({ ok: false, text: problems[0] ?? "No flights found in this file." });
      setPending({ kind: "csv", name, flights, problems });
    }
  };

  const chooseZip = async (f: File) => {
    const entries = await readZip(f);
    if (isVolantaExport(entries)) {
      const data = await readVolanta(entries, setBusy);
      if (!data.completed.length && !data.cancelled.length) return setMsg({ ok: false, text: "No flown flights found in this Volanta export." });
      return setPending({ kind: "volanta", name: f.name, data });
    }
    // A zipped Kronos Flight export or logbook.
    const inside = entries.filter((e) => /\.(json|csv)$/i.test(e.name) && !e.name.startsWith("__MACOSX/"));
    if (inside.length !== 1)
      return setMsg({ ok: false, text: inside.length ? "This ZIP holds more than one file to import. Unpack it and choose one of them." : "No Volanta export, Kronos Flight export or CSV logbook found in this ZIP." });
    chooseText(inside[0].name.split("/").pop()!, await inside[0].text());
  };

  const choose = async (f: File | undefined) => {
    if (busy || job.running) return;
    setMsg(null);
    clearImport();
    setPending(null);
    if (!f) return;
    setBusy("Reading the file…");
    try {
      if (await isZip(f)) await chooseZip(f);
      else if (/\.zip$/i.test(f.name)) setMsg({ ok: false, text: "This is not a complete ZIP file. Download it again and retry." });
      else chooseText(f.name, await f.text());
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
      // So the same file can be chosen again.
      if (input.current) input.current.value = "";
    }
  };

  const isPublic = visible ?? trackerSettings?.publicFlights ?? true;
  const toImport: ImportFlight[] = !pending
    ? []
    : pending.kind === "json"
      ? pending.file.flights
      : pending.kind === "csv"
        ? pending.flights
        : withCancelled
          ? [...pending.data.completed, ...pending.data.cancelled]
          : pending.data.completed;

  const runImport = () => {
    if (!pending) return;
    setMsg(null);
    const from = pending;
    const flights = from.kind === "volanta" ? toImport.map((x) => ({ ...x, is_public: isPublic })) : toImport;
    setPending(null);
    void runImportJob(async (progress, signal) => {
      try {
        const r = await importFlights(userId, flights, progress, { signal, otherTracker: from.kind === "volanta" });
        if (from.kind === "json" && withPrefs) applyPreferences(from.file.preferences);
        if (from.kind === "volanta" && withProfile) await fillProfile(userId, from.data.profile);
        return r;
      } finally {
        void qc.invalidateQueries();
      }
    });
  };

  const withTracks = pending?.kind === "json" ? pending.file.flights.filter((f) => f.positions?.length).length : 0;

  return (
    <div className="space-y-6">
      <Group title="Export" description="Your data stays yours: take it with you or keep a backup.">
        <Row label="Everything (JSON)" hint="All your flights with their events and track, your profile and your preferences. It can be imported again, also into another account.">
          <Button variant="secondary" disabled={Boolean(busy)} onClick={() => void exportJson()}>
            Export
          </Button>
        </Row>
        <Row label="Include flight tracks" hint="Every recorded position (for the map and charts). Makes the file much larger.">
          <Toggle checked={tracks} onChange={setTracks} label="Include flight tracks" />
        </Row>
        <Row label="Logbook (CSV)" hint="One row per flight, for Excel, Numbers or Google Sheets.">
          <Button variant="secondary" disabled={Boolean(busy)} onClick={() => void exportCsv()}>
            Export
          </Button>
        </Row>
      </Group>

      <Group title="Import" description="Flights already in your logbook are skipped, so importing the same file twice is safe.">
        <div className="space-y-3 py-3">
          <label
            aria-disabled={Boolean(busy) || job.running}
            className={`flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-hair-strong px-4 py-6 text-center ${busy || job.running ? "pointer-events-none opacity-50" : "cursor-pointer hover:border-accent/60 hover:bg-hair"}`}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void choose(e.dataTransfer.files[0]);
            }}
          >
            <span className="text-body text-text">Choose a file or drop it here</span>
            <span className="text-[12px] text-muted">Your Volanta data export (.zip), a Kronos Flight export (.json) or a logbook (.csv) with columns such as date, from, to, aircraft, registration</span>
            <input ref={input} type="file" disabled={Boolean(busy) || job.running} accept=".zip,.json,.csv,application/zip,application/json,text/csv" className="sr-only" onChange={(e) => void choose(e.target.files?.[0])} />
          </label>

          {pending && (
            <div className="space-y-3 rounded-xl bg-panel-3 p-3">
              <div className="text-body">
                <span className="font-medium">{pending.name}</span>
                <span className="block text-[12px] text-muted">
                  {pending.kind === "json"
                    ? `Kronos Flight export from ${day(pending.file.exportedAt)}: ${flightCount(pending.file.flights.length)}${withTracks ? `, ${withTracks} with tracks` : ""}.`
                    : pending.kind === "csv"
                      ? `Logbook: ${flightCount(pending.flights.length)}.`
                      : `Volanta export: ${flightCount(pending.data.completed.length)}${pending.data.completed.length ? ` from ${day(pending.data.completed[0].started_at)} to ${day(pending.data.completed[pending.data.completed.length - 1].started_at)}` : ""}, with route, track, landings and notes.`}
                </span>
              </div>
              {pending.kind === "volanta" && (
                <>
                  {pending.data.cancelled.length > 0 && (
                    <label className="flex items-center justify-between gap-3 text-body">
                      Also import {pending.data.cancelled.length} cancelled {pending.data.cancelled.length === 1 ? "flight" : "flights"} (as aborted)
                      <Toggle checked={withCancelled} onChange={setWithCancelled} label="Also import cancelled flights" />
                    </label>
                  )}
                  <label className="flex items-center justify-between gap-3 text-body">
                    Other pilots can see these flights
                    <Toggle checked={isPublic} onChange={setVisible} label="Other pilots can see these flights" />
                  </label>
                  {Object.keys(pending.data.profile).length > 0 && (
                    <label className="flex items-center justify-between gap-3 text-body">
                      Fill in empty SimBrief, VATSIM and IVAO fields on your profile
                      <Toggle checked={withProfile} onChange={setWithProfile} label="Fill in empty profile fields" />
                    </label>
                  )}
                  <p className="text-[12px] leading-relaxed text-muted">
                    {[
                      pending.data.empty ? `${flightCount(pending.data.empty)} without any recorded data ${pending.data.empty === 1 ? "is" : "are"} left out.` : "",
                      pending.data.unreadable ? `${flightCount(pending.data.unreadable)} could not be read.` : "",
                      pending.data.screenshots ? `Volanta does not put screenshots in its export, so your ${pending.data.screenshots} screenshots stay in Volanta.` : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  </p>
                </>
              )}
              {pending.kind === "csv" && pending.problems.length > 0 && (
                <ul className="max-h-24 overflow-y-auto text-[12px] text-warn">
                  {pending.problems.slice(0, 20).map((p) => (
                    <li key={p}>{p} Skipped.</li>
                  ))}
                </ul>
              )}
              {pending.kind === "json" && (
                <label className="flex items-center justify-between gap-3 text-body">
                  Also restore preferences (units, time, colour, map)
                  <Toggle checked={withPrefs} onChange={setWithPrefs} label="Also restore preferences" />
                </label>
              )}
              <div className="flex gap-2">
                <Button disabled={Boolean(busy) || !toImport.length} onClick={runImport}>
                  Import {flightCount(toImport.length)}
                </Button>
                <Button variant="ghost" disabled={Boolean(busy)} onClick={() => setPending(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {job.running && (
            <div className="space-y-2 rounded-xl bg-panel-3 p-3" role="status">
              <div className="flex items-center justify-between gap-3 text-body">
                <span className="tabular">{job.stopping ? "Finishing the current flights…" : job.text}</span>
                <Button variant="ghost" disabled={job.stopping} onClick={stopImport}>
                  Stop
                </Button>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-hair-strong">
                <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${(job.done ?? 0) * 100}%` }} />
              </div>
              <p className="text-[12px] text-muted">You can use the rest of the app meanwhile. If it is interrupted, import the same file again: it continues where it stopped.</p>
            </div>
          )}

          {job.error && <p className="text-[12px] text-bad">{job.error}</p>}

          {result && (
            <div className="rounded-xl bg-good/10 p-3 text-body" role="status">
              <span className="text-good">
                Imported {result.imported} {result.imported === 1 ? "flight" : "flights"}
              </span>
              {result.skipped > 0 && <span className="text-muted"> · skipped {result.skipped} already in your logbook</span>}
              {result.stopped && <span className="text-muted"> · stopped before the end; import the same file again to continue</span>}
              {result.failed.length > 0 && <span className="text-bad"> · {result.failed.length} failed</span>}
              {result.failed.length > 0 && (
                <ul className="mt-2 space-y-0.5 text-[12px] text-bad">
                  {result.failed.slice(0, 10).map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </Group>

      {(busy || msg) && (
        <p className="px-1 text-[12px]" role="status">
          {busy ? <span className="text-muted">{busy}</span> : <Msg msg={msg} />}
        </p>
      )}
    </div>
  );
}
