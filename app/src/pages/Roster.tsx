import { useQuery } from "@tanstack/react-query";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useMemo, useState } from "react";
import { Flag } from "../components/Flag";
import { RangeSlider } from "../components/RangeSlider";
import { Button, Empty, Field, inputClass } from "../components/ui";
import { useAuth } from "../lib/auth";
import { formatDuration } from "../lib/format";
import { useAirports, usePilotFlights, type Airport } from "../lib/queries";
import { DEFAULT_PARAMS, airlinesAt, generateRoster, legStates, parseAirlines, removeLeg, setRoster, simbriefUrl, updateLeg, useRoster, type RosterLeg, type RosterParams } from "../lib/roster";
import { hasTracker } from "../lib/tracker";
import { fmtClock, fmtDist } from "../lib/units";
import { RoutesLayer } from "../map/layers";
import { Panel, PanelStack } from "../shell/Panel";
import { Segmented } from "./settings/controls";

const open = (url: string) => (hasTracker ? void openUrl(url) : void window.open(url, "_blank"));
const dayLabel = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

function Place({ code, airports }: { code: string; airports: Map<string, Airport> | undefined }) {
  const a = airports?.get(code);
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      {a?.iso_country && <Flag code={a.iso_country} />}
      <span className="code">{code}</span>
      {a?.municipality && <span className="truncate text-muted">{a.municipality}</span>}
    </span>
  );
}

function LegRow({ l, state, next, airports }: { l: RosterLeg; state: "done" | "skipped" | "todo"; next: boolean; airports: Map<string, Airport> | undefined }) {
  return (
    <li className={`group px-3 py-2.5 ${next ? "bg-accent/10" : ""} ${state !== "todo" ? "opacity-60" : ""}`}>
      <div className="flex items-center gap-3">
        <div className="tabular w-12 shrink-0 text-[12px] leading-tight">
          <div className="text-text">{fmtClock(l.depAt)}</div>
          <div className="text-muted">{fmtClock(l.arrAt)}</div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-body">
            <Place code={l.dep} airports={airports} />
            <span className="text-muted">→</span>
            <Place code={l.arr} airports={airports} />
          </div>
          <div className="tabular truncate text-[11px] text-muted">
            {[l.flightNumber, l.airline?.name, l.aircraft, formatDuration(l.minutes), l.km ? fmtDist(l.km / 1.852) : null].filter(Boolean).join(" · ")}
          </div>
        </div>
        {state === "done" ? (
          <span className="shrink-0 rounded-sm bg-good/15 px-2 py-0.5 text-[11px] text-good">Flown</span>
        ) : state === "skipped" ? (
          <span className="shrink-0 rounded-sm bg-panel-3 px-2 py-0.5 text-[11px] text-muted">Skipped</span>
        ) : next ? (
          <span className="shrink-0 rounded-sm bg-accent px-2 py-0.5 text-[11px] text-accent-ink">Next</span>
        ) : null}
      </div>
      <div className="mt-1.5 flex gap-3 pl-15 text-[11px]">
        {state === "todo" && (
          <button onClick={() => open(simbriefUrl(l))} className="text-accent hover:underline">
            Plan on SimBrief ↗
          </button>
        )}
        {state === "todo" && (
          <button onClick={() => updateLeg(l.id, { done: true })} className="text-muted hover:text-text">
            Mark flown
          </button>
        )}
        <button onClick={() => updateLeg(l.id, l.skipped || l.done ? { skipped: false, done: false } : { skipped: true })} className="text-muted hover:text-text">
          {l.skipped || l.done ? "Undo" : "Skip"}
        </button>
        <button onClick={() => removeLeg(l.id)} className="ml-auto text-muted opacity-0 hover:text-bad group-hover:opacity-100 focus:opacity-100">
          Remove
        </button>
      </div>
    </li>
  );
}

/** One or more airlines (or any): chips for the biggest at base, a list for the rest. */
function AirlinePicker({
  value,
  onChange,
  airlines,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  airlines: { iata: string; name: string; routes: number }[];
  disabled: boolean;
}) {
  const chosen = parseAirlines(value);
  const toggle = (code: string) => onChange((chosen.includes(code) ? chosen.filter((c) => c !== code) : [...chosen, code]).join(","));
  const top = airlines.slice(0, 8);
  // Chosen airlines stay visible as chips, also when they are not among the biggest.
  const chips = [...top, ...chosen.filter((c) => !top.some((a) => a.iata === c)).map((c) => airlines.find((a) => a.iata === c) ?? { iata: c, name: c, routes: 0 })];
  const rest = airlines.filter((a) => !chips.some((c) => c.iata === a.iata));
  const chip = (on: boolean) =>
    `press h-7 rounded-full border px-2.5 text-[12px] transition-colors ${on ? "border-accent bg-accent/15 text-text" : "border-line bg-panel-2 text-muted hover:text-text"}`;
  return (
    <Field label="Airlines" hint={chosen.length > 1 ? "A trip can switch between these" : chosen.length ? "Add more to mix airlines" : "Any airline at each airport"}>
      <div className={`flex flex-wrap items-center gap-1.5 ${disabled ? "pointer-events-none opacity-50" : ""}`}>
        <button type="button" onClick={() => onChange("")} className={chip(!chosen.length)} aria-pressed={!chosen.length}>
          Any
        </button>
        {chips.map((a) => (
          <button
            type="button"
            key={a.iata}
            onClick={() => toggle(a.iata)}
            className={chip(chosen.includes(a.iata))}
            aria-pressed={chosen.includes(a.iata)}
            title={a.routes ? `${a.name} · ${a.routes} routes` : a.name}
          >
            <span className="code">{a.iata}</span>
            <span className="ml-1 max-w-[9rem] truncate align-bottom">{a.name !== a.iata ? a.name : ""}</span>
          </button>
        ))}
        {rest.length > 0 && (
          <select
            value=""
            onChange={(e) => e.target.value && toggle(e.target.value)}
            className="h-7 rounded-sm border border-line bg-panel-2 px-2 text-[12px] text-muted outline-none hover:text-text"
            aria-label="Add an airline"
          >
            <option value="">+ More…</option>
            {rest.map((a) => (
              <option key={a.iata} value={a.iata}>
                {a.name} ({a.iata}) · {a.routes} routes
              </option>
            ))}
          </select>
        )}
      </div>
    </Field>
  );
}

function Generator({ initial, onDone }: { initial: RosterParams; onDone: () => void }) {
  const [p, setP] = useState<RosterParams>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof RosterParams>(k: K, v: RosterParams[K]) => setP((x) => ({ ...x, [k]: v }));
  const base = p.base.trim().toUpperCase();
  const validBase = /^[A-Z0-9]{4}$/.test(base);
  const { data: airlines, isFetching } = useQuery({ queryKey: ["roster-airlines", base], enabled: validBase, staleTime: 3600_000, queryFn: () => airlinesAt(base) });
  const { data: here } = useAirports([validBase ? base : null]);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await generateRoster(p);
      if (!r.legs.length) throw new Error("No flights fit these settings. Try a wider leg length or another airline.");
      setRoster(r);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 px-1 pb-1 pt-1">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Base" hint={here?.get(base)?.name ?? (validBase && !isFetching && airlines && !airlines.length ? "No routes found" : "ICAO code")}>
          <input value={p.base} onChange={(e) => set("base", e.target.value.toUpperCase())} className={`${inputClass} code`} placeholder="EHAM" maxLength={4} />
        </Field>
        <Field label="Aircraft" hint="ICAO type, for SimBrief">
          <input value={p.aircraft} onChange={(e) => set("aircraft", e.target.value.toUpperCase())} className={`${inputClass} code`} placeholder="A320" maxLength={4} />
        </Field>
      </div>
      <AirlinePicker value={p.airline} onChange={(v) => set("airline", v)} airlines={airlines ?? []} disabled={!validBase} />
      <div className="grid grid-cols-3 gap-3">
        <Field label="First day">
          <input type="date" value={p.startDate} onChange={(e) => set("startDate", e.target.value)} className={inputClass} />
        </Field>
        <Field label="Flying days">
          <select value={p.days} onChange={(e) => set("days", Number(e.target.value))} className={inputClass}>
            {Array.from({ length: 14 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Days off between">
          <select value={p.restDays} onChange={(e) => set("restDays", Number(e.target.value))} className={inputClass}>
            {[0, 1, 2, 3].map((n) => (
              <option key={n} value={n}>
                {n === 0 ? "None" : n}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <RangeSlider label="Flights per day" min={1} max={6} value={p.legsPerDay} onChange={(v) => set("legsPerDay", v)} format={(v) => String(v)} />
      <RangeSlider label="Flight time per leg" min={30} max={720} step={15} value={p.legMinutes} onChange={(v) => set("legMinutes", v)} format={(v) => formatDuration(v)} />
      <div className="grid grid-cols-3 gap-3">
        <Field label="Day starts">
          <input type="time" value={p.dayStart} onChange={(e) => set("dayStart", e.target.value)} className={inputClass} />
        </Field>
        <Field label="Turnaround">
          <select value={p.turnaroundMin} onChange={(e) => set("turnaroundMin", Number(e.target.value))} className={inputClass}>
            {[30, 45, 60, 90, 120].map((n) => (
              <option key={n} value={n}>
                {n} min
              </option>
            ))}
          </select>
        </Field>
        <Field label="Max duty">
          <select value={p.maxDutyHours} onChange={(e) => set("maxDutyHours", Number(e.target.value))} className={inputClass}>
            {[8, 10, 12, 14, 16].map((n) => (
              <option key={n} value={n}>
                {n} h
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <span className="label">Trips</span>
          <Segmented
            label="Trips"
            value={p.returnMode === "end" ? "trip" : p.returnMode}
            onChange={(v) => set("returnMode", v)}
            options={[
              ["daily", "Day trips"],
              ["trip", "Multi-day"],
              ["never", "Keep flying on"],
            ]}
          />
        </div>
        {(p.returnMode === "trip" || p.returnMode === "end") && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12px] text-muted">Back home after</span>
            <select value={p.tripDays ?? 3} onChange={(e) => set("tripDays", Number(e.target.value))} className={`${inputClass} !w-auto`}>
              {[2, 3, 4, 5, 6, 7, 10, 14].map((n) => (
                <option key={n} value={n}>
                  {n} days
                </option>
              ))}
            </select>
          </div>
        )}
        <p className="text-[11px] text-muted">
          {p.returnMode === "daily"
            ? `Every day starts and ends at ${base || "your base"}.`
            : p.returnMode === "never"
              ? `Each flight goes somewhere new; the next day starts where you landed. You do not return to ${base || "base"}.`
              : `Trips of ${p.tripDays ?? 3} days from ${base || "your base"} and back; nights away in between. The roster also ends at home.`}
        </p>
      </div>
      {error && (
        <p className="text-[12px] text-bad" role="alert">
          {error}
        </p>
      )}
      <Button className="h-10 w-full" disabled={busy || !validBase} onClick={() => void run()}>
        {busy ? "Building your roster…" : "Generate roster"}
      </Button>
      <p className="text-[11px] text-muted">Built from real scheduled routes and flight times. Times are local; the roster is kept on this device.</p>
    </div>
  );
}

export function RosterPage() {
  const roster = useRoster();
  const { session } = useAuth();
  const { data: flights } = usePilotFlights(session?.user.id);
  const [tab, setTab] = useState<"roster" | "generate">(roster ? "roster" : "generate");
  useEffect(() => {
    if (!roster) setTab("generate");
  }, [roster]);

  const legs = useMemo(() => roster?.legs ?? [], [roster]);
  const { state, next } = useMemo(() => legStates(legs, flights ?? []), [legs, flights]);
  const { data: airports } = useAirports(legs.flatMap((l) => [l.dep, l.arr]));
  const routes = useMemo(() => {
    const seen = new Set<string>();
    return legs.filter((l) => !seen.has(`${l.dep}-${l.arr}`) && seen.add(`${l.dep}-${l.arr}`)).map((l) => ({ from: l.dep, to: l.arr }));
  }, [legs]);
  const days = useMemo(() => {
    const by = new Map<number, RosterLeg[]>();
    for (const l of legs) by.set(l.day, [...(by.get(l.day) ?? []), l]);
    return [...by.entries()].sort((a, b) => a[0] - b[0]);
  }, [legs]);

  // Defaults for a new roster: the last settings, else your most recent arrival as base.
  const initial = useMemo<RosterParams>(() => {
    if (roster) return { ...roster.params, startDate: DEFAULT_PARAMS.startDate };
    const last = flights?.find((f) => f.arrival_icao)?.arrival_icao ?? "";
    return { ...DEFAULT_PARAMS, base: last };
  }, [roster, flights]);

  const totalMin = legs.reduce((s, l) => s + l.minutes, 0);
  const flown = legs.filter((l) => state.get(l.id) === "done").length;

  return (
    <>
      {routes.length > 0 && (airports?.size ?? 0) > 1 && (
        <RoutesLayer key={roster?.createdAt} routes={routes} airports={airports} fit highlight={next ? { from: next.dep, to: next.arr } : null} />
      )}
      <PanelStack>
        <Panel
          eyebrow="Roster"
          title={roster ? `${roster.params.base} · ${legs.length} flights` : "Your flight roster"}
          subtitle={roster ? `${formatDuration(totalMin)} block · ${flown} of ${legs.length} flown` : "Generate a schedule of real routes from your base."}
          width="w-[460px]"
          className="min-h-0"
        >
          <div className="sticky top-0 z-10 -mx-3 mb-2 flex border-b border-line bg-panel/95 px-3" role="tablist">
            {(
              [
                ["roster", "Roster"],
                ["generate", roster ? "New roster" : "Generate"],
              ] as const
            ).map(([t, label]) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                disabled={t === "roster" && !roster}
                className={`flex-1 border-b-2 px-2 py-2.5 text-body disabled:opacity-40 ${tab === t ? "border-accent text-text" : "border-transparent text-muted hover:text-text"}`}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "generate" || !roster ? (
            <Generator key={roster?.createdAt ?? "new"} initial={initial} onDone={() => setTab("roster")} />
          ) : legs.length === 0 ? (
            <Empty title="Empty roster">Generate a new one.</Empty>
          ) : (
            <div className="space-y-3">
              {roster.notes.length > 0 && (
                <ul className="space-y-1 rounded-lg bg-panel-2 px-3 py-2 text-[11px] text-muted">
                  {roster.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              )}
              {days.map(([day, dayLegs], i) => (
                <section key={day}>
                  <div className="mb-1 flex items-baseline justify-between px-1">
                    <span className="text-body font-medium">
                      Day {i + 1} <span className="font-normal text-muted">· {dayLabel(dayLegs[0].depAt)}</span>
                    </span>
                    <span className="tabular text-[11px] text-muted">
                      {dayLegs.length} {dayLegs.length === 1 ? "flight" : "flights"} · {formatDuration(dayLegs.reduce((s, l) => s + l.minutes, 0))}
                    </span>
                  </div>
                  <ul className="tile divide-y divide-line overflow-hidden">
                    {dayLegs.map((l) => (
                      <LegRow key={l.id} l={l} state={state.get(l.id) ?? "todo"} next={next?.id === l.id} airports={airports} />
                    ))}
                  </ul>
                </section>
              ))}
              <div className="flex justify-between px-1 pb-1 text-[12px]">
                <button onClick={() => setTab("generate")} className="text-accent hover:underline">
                  Generate again
                </button>
                <button onClick={() => setRoster(null)} className="text-muted hover:text-bad">
                  Clear roster
                </button>
              </div>
            </div>
          )}
        </Panel>
      </PanelStack>
    </>
  );
}
