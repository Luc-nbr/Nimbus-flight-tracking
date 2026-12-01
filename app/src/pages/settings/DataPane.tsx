import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Button } from "../../components/ui";
import { useAuth } from "../../lib/auth";
import { applyPreferences, exportAll, flightsFromCsv, importFlights, isExportFile, toCsv, type ExportFile, type ImportResult } from "../../lib/dataio";
import { supabase } from "../../lib/supabase";
import { hasTracker, tracker } from "../../lib/tracker";
import type { Flight } from "../../lib/types";
import { Group, Msg, Row, Toggle } from "./controls";

const today = () => new Date().toISOString().slice(0, 10);

type Pending = { kind: "json"; name: string; file: ExportFile } | { kind: "csv"; name: string; flights: Record<string, unknown>[]; problems: string[] };

export function DataPane() {
  const { session } = useAuth();
  const qc = useQueryClient();
  const userId = session?.user.id;
  const [tracks, setTracks] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [withPrefs, setWithPrefs] = useState(true);
  const [result, setResult] = useState<ImportResult | null>(null);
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

  const choose = async (f: File | undefined) => {
    setMsg(null);
    setResult(null);
    setPending(null);
    if (!f) return;
    const text = await f.text();
    if (/\.json$/i.test(f.name) || text.trimStart().startsWith("{")) {
      try {
        const json = JSON.parse(text);
        if (!isExportFile(json)) return setMsg({ ok: false, text: "This JSON file is not a Kronos Flight export." });
        setPending({ kind: "json", name: f.name, file: json });
      } catch {
        setMsg({ ok: false, text: "This file is not valid JSON." });
      }
    } else {
      const { flights, problems } = flightsFromCsv(text);
      if (!flights.length) return setMsg({ ok: false, text: problems[0] ?? "No flights found in this file." });
      setPending({ kind: "csv", name: f.name, flights, problems });
    }
  };

  const runImport = async () => {
    if (!pending) return;
    setMsg(null);
    try {
      const flights = pending.kind === "json" ? pending.file.flights : pending.flights;
      const r = await importFlights(userId, flights, setBusy);
      if (pending.kind === "json" && withPrefs) applyPreferences(pending.file.preferences);
      setResult(r);
      setPending(null);
      void qc.invalidateQueries();
    } catch (e) {
      setMsg({ ok: false, text: `Import failed: ${String(e)}` });
    } finally {
      setBusy(null);
      if (input.current) input.current.value = "";
    }
  };

  const jsonCount = pending?.kind === "json" ? pending.file.flights.length : 0;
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
            className="flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-white/15 px-4 py-6 text-center hover:border-accent/60 hover:bg-white/[0.02]"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void choose(e.dataTransfer.files[0]);
            }}
          >
            <span className="text-body text-text">Choose a file or drop it here</span>
            <span className="text-[12px] text-muted">A Kronos Flight export (.json) or a logbook (.csv) with columns such as date, from, to, aircraft, registration</span>
            <input ref={input} type="file" accept=".json,.csv,application/json,text/csv" className="sr-only" onChange={(e) => void choose(e.target.files?.[0])} />
          </label>

          {pending && (
            <div className="space-y-3 rounded-xl bg-panel-3 p-3">
              <div className="text-body">
                <span className="font-medium">{pending.name}</span>
                <span className="block text-[12px] text-muted">
                  {pending.kind === "json"
                    ? `Kronos Flight export from ${new Date(pending.file.exportedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}: ${jsonCount} ${jsonCount === 1 ? "flight" : "flights"}${withTracks ? `, ${withTracks} with tracks` : ""}.`
                    : `Logbook: ${pending.flights.length} ${pending.flights.length === 1 ? "flight" : "flights"}.`}
                </span>
              </div>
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
                <Button disabled={Boolean(busy)} onClick={() => void runImport()}>
                  Import {pending.kind === "json" ? jsonCount : pending.flights.length} {(pending.kind === "json" ? jsonCount : pending.flights.length) === 1 ? "flight" : "flights"}
                </Button>
                <Button variant="ghost" disabled={Boolean(busy)} onClick={() => setPending(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {result && (
            <div className="rounded-xl bg-good/10 p-3 text-body" role="status">
              <span className="text-good">
                Imported {result.imported} {result.imported === 1 ? "flight" : "flights"}
              </span>
              {result.skipped > 0 && <span className="text-muted"> · skipped {result.skipped} already in your logbook</span>}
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
