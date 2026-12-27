import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Flag, countryName } from "../components/Flag";
import { airlineCode } from "../components/FlightBits";
import { StatsGrid } from "../components/StatsGrid";
import { Empty, LandingRate } from "../components/ui";
import { useAccent } from "../lib/accent";
import { useAuth } from "../lib/auth";
import { MOON_DISTANCE_NM, SIM_LABEL, flightMinutes, formatDuration, rateLanding } from "../lib/format";
import { chartTooltip, palette } from "../lib/palette";
import { airportRank } from "../lib/ranks";
import { useAirports, usePilotFlights, usePilotStats } from "../lib/queries";
import { tracker } from "../lib/tracker";
import type { FlightWithPilot } from "../lib/types";
import { RoutesLayer } from "../map/layers";
import { Panel, PanelStack } from "../shell/Panel";
import { fmtAlt, fmtDist } from "../lib/units";

const tooltip = chartTooltip;

function top<T extends string>(values: (T | null)[], n = 5) {
  const m = new Map<T, number>();
  for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

const CSV_COLUMNS: (keyof FlightWithPilot)[] = [
  "started_at", "block_off_at", "takeoff_at", "landing_at", "block_on_at", "status", "sim", "callsign", "flight_number", "registration",
  "aircraft_icao", "aircraft_title", "departure_icao", "arrival_icao", "distance_nm", "max_altitude_ft", "landing_rate_fpm", "landing_g", "bounces", "id",
];
const cell = (v: unknown) => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const EARTH_NM = 21_639;
const DAY = 86_400_000;

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="caps">{title}</h3>
        {aside && <span className="text-[12px] text-muted">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

/** A number with what it means, as a sentence in a list. */
function Fun({ value, label }: { value: ReactNode; label: string }) {
  return (
    <li className="flex items-baseline gap-4 py-2.5">
      <span className="tabular w-[92px] shrink-0 text-right text-[19px] leading-none text-text">{value}</span>
      <span className="text-body text-muted">{label}</span>
    </li>
  );
}

/** Rows with a proportional bar behind the label. */
function Bars({ rows, max, render }: { rows: [string, number][]; max?: number; render?: (k: string) => ReactNode }) {
  const top = max ?? Math.max(1, ...rows.map(([, n]) => n));
  return (
    <ul className="tile space-y-1 px-3 py-2.5">
      {rows.map(([k, n]) => (
        <li key={k} className="relative flex items-center justify-between gap-2 overflow-hidden rounded-md px-2 py-1 text-body">
          <span className="absolute inset-y-0 left-0 rounded-md bg-accent/15" style={{ width: `${(n / top) * 100}%` }} aria-hidden />
          <span className="relative min-w-0 truncate">{render ? render(k) : k}</span>
          <span className="tabular relative text-muted">{n}</span>
        </li>
      ))}
    </ul>
  );
}

function Record({ label, value, flight }: { label: string; value: ReactNode; flight: FlightWithPilot | undefined }) {
  if (!flight) return null;
  return (
    <Link to={`/flights/${flight.id}`} className="flex items-center justify-between gap-3 py-2 hover:text-accent [&+&]:border-t [&+&]:border-hair">
      <span className="min-w-0">
        <span className="block text-[12px] text-muted">{label}</span>
        <span className="block truncate text-body">
          {flight.departure_icao ?? "????"} to {flight.arrival_icao ?? "????"}, {flight.aircraft_icao ?? flight.aircraft_title ?? "?"}
        </span>
      </span>
      <span className="tabular shrink-0 text-body text-text">{value}</span>
    </Link>
  );
}

const by = <T,>(list: T[], key: (x: T) => number | null | undefined, highest = true) =>
  list.reduce<T | undefined>((best, x) => {
    const v = key(x);
    if (v === null || v === undefined) return best;
    const b = best === undefined ? null : key(best);
    return b === null || b === undefined || (highest ? v > b : v < b) ? x : best;
  }, undefined);

export function Stats() {
  const accent = useAccent();
  const { session } = useAuth();
  const { data: flights = [] } = usePilotFlights(session?.user.id);
  const { data: stats } = usePilotStats(session?.user.id);
  const done = useMemo(() => flights.filter((f) => f.status === "completed"), [flights]);
  const { data: airports } = useAirports(done.flatMap((f) => [f.departure_icao, f.arrival_icao]));
  const [saved, setSaved] = useState<string | null>(null);

  const months = useMemo(() => {
    const out: { month: string; hours: number; flights: number }[] = [];
    const now = new Date();
    for (let i = 11; i >= 0; i--) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      out.push({ month: d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" }), hours: 0, flights: 0 });
    }
    for (const f of done) {
      const d = new Date(f.started_at);
      const idx = 11 - ((now.getUTCFullYear() - d.getUTCFullYear()) * 12 + now.getUTCMonth() - d.getUTCMonth());
      if (idx < 0 || idx > 11) continue;
      out[idx].flights += 1;
      out[idx].hours += (flightMinutes(f) ?? 0) / 60;
    }
    return out.map((m) => ({ ...m, hours: Math.round(m.hours * 10) / 10 }));
  }, [done]);

  const landings = useMemo(() => {
    const buckets = [
      { label: "<60", max: 60 },
      { label: "60-180", max: 180 },
      { label: "180-300", max: 300 },
      { label: "300-600", max: 600 },
      { label: "600+", max: Infinity },
    ].map((b) => ({ ...b, count: 0 }));
    for (const f of done) {
      if (f.landing_rate_fpm === null) continue;
      buckets.find((b) => Math.abs(f.landing_rate_fpm!) < b.max)!.count++;
    }
    return buckets;
  }, [done]);

  const fun = useMemo(() => {
    const nm = done.reduce((s, f) => s + (f.distance_nm ?? 0), 0);
    const minutes = done.reduce((s, f) => s + (flightMinutes(f) ?? 0), 0);
    // Days with at least one flight, for streaks.
    const days = [...new Set(done.map((f) => Math.floor(new Date(f.started_at).getTime() / DAY)))].sort((a, b) => a - b);
    let longest = 0;
    let run = 0;
    for (let i = 0; i < days.length; i++) {
      run = i > 0 && days[i] === days[i - 1] + 1 ? run + 1 : 1;
      longest = Math.max(longest, run);
    }
    const today = Math.floor(Date.now() / DAY);
    let current = 0;
    for (let d = days.includes(today) ? today : today - 1; days.includes(d); d--) current++;
    return { nm, minutes, longest, current, avgNm: done.length ? nm / done.length : 0, avgMin: done.length ? minutes / done.length : 0 };
  }, [done]);

  const records = useMemo(
    () => ({
      longest: by(done, (f) => f.distance_nm),
      longestTime: by(done, (f) => flightMinutes(f)),
      highest: by(done, (f) => f.max_altitude_ft),
      softest: by(done, (f) => (f.landing_rate_fpm !== null && f.landing_rate_fpm <= -1 ? f.landing_rate_fpm : null)),
      hardest: by(done, (f) => f.landing_rate_fpm, false),
    }),
    [done],
  );

  const countries = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of done) for (const i of new Set([f.departure_icao, f.arrival_icao])) {
      const c = i ? airports?.get(i)?.iso_country : null;
      if (c) m.set(c, (m.get(c) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [done, airports]);

  const airportCounts = useMemo(() => top(done.flatMap((f) => [...new Set([f.departure_icao, f.arrival_icao])]), 6), [done]);

  const when = useMemo(() => {
    const parts = [
      ["Night", 0, 6],
      ["Morning", 6, 12],
      ["Afternoon", 12, 18],
      ["Evening", 18, 24],
    ] as const;
    const daysOfWeek = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const byPart = parts.map(([name]) => [name, 0] as [string, number]);
    const byDay = daysOfWeek.map((d) => [d, 0] as [string, number]);
    for (const f of done) {
      const d = new Date(f.block_off_at ?? f.started_at); // this computer's local time
      byPart[parts.findIndex(([, from, to]) => d.getHours() >= from && d.getHours() < to)][1]++;
      byDay[(d.getDay() + 6) % 7][1]++;
    }
    return { byPart, byDay };
  }, [done]);

  const grades = useMemo(() => {
    const order = ["Butter", "Smooth", "Firm", "Hard", "Very hard"];
    const m = new Map(order.map((g) => [g, 0]));
    for (const f of done) if (f.landing_rate_fpm !== null) m.set(rateLanding(f.landing_rate_fpm).label, (m.get(rateLanding(f.landing_rate_fpm).label) ?? 0) + 1);
    return order.map((g) => [g, m.get(g) ?? 0] as [string, number]);
  }, [done]);

  const routes = useMemo(() => done.filter((f) => f.departure_icao && f.arrival_icao).map((f) => ({ from: f.departure_icao!, to: f.arrival_icao!, flightId: f.id })), [done]);

  const exportCsv = async () => {
    const csv = [CSV_COLUMNS.join(","), ...flights.map((f) => CSV_COLUMNS.map((c) => cell(f[c])).join(","))].join("\n");
    const path = await tracker.saveTextFile(`nimbus-logbook-${new Date().toISOString().slice(0, 10)}.csv`, csv);
    setSaved(path);
  };

  return (
    <>
      <RoutesLayer routes={routes} airports={airports} />
      <PanelStack>
        <Panel
          place
          title="Statistics"
          width="w-[480px]"
          className="min-h-0"
          actions={
            <button onClick={() => void exportCsv()} disabled={!flights.length} className="press h-8 rounded-full px-3 text-[12px] text-muted hover:bg-panel-3 hover:text-text disabled:opacity-40">
              Export
            </button>
          }
        >
          {saved && <div className="mb-3 rounded-lg bg-good/10 px-3 py-2 text-[12px] text-good">Saved {saved}</div>}
          {!done.length ? (
            <Empty title="No completed flights yet">Your statistics appear after your first flight.</Empty>
          ) : (
            <div className="space-y-7">
              <StatsGrid stats={stats} />

              <Section title="Hours per month">
                <div className="-mx-1 h-44">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={months} margin={{ top: 4, right: 0, left: -24, bottom: 0 }}>
                      <CartesianGrid stroke={palette.divider} vertical={false} />
                      <XAxis dataKey="month" stroke={palette.muted} fontSize={11} tickLine={false} axisLine={false} />
                      <YAxis stroke={palette.muted} fontSize={11} tickLine={false} axisLine={false} />
                      <Tooltip {...tooltip} formatter={(v) => [`${v} h`, "Time in the air"]} />
                      <Bar dataKey="hours" fill={accent} radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </Section>

              <Section title="In perspective">
                <ul className="divide-y divide-hair border-t border-hair">
                  <Fun value={`${(fun.nm / EARTH_NM).toFixed(fun.nm / EARTH_NM < 1 ? 2 : 1)}×`} label="around the world at the equator" />
                  <Fun value={`${(fun.nm / MOON_DISTANCE_NM).toFixed(3)}×`} label="the way to the moon" />
                  <Fun value={`${(fun.minutes / 1440).toFixed(1)} d`} label="in the air, block to block" />
                  <Fun value={`${fmtDist(fun.avgNm)}`} label={`average flight, ${formatDuration(fun.avgMin)}`} />
                  <Fun value={fun.longest} label={`longest streak of days in a row with a flight${fun.current ? ` (now ${fun.current})` : ""}`} />
                  <Fun value={countries.length} label={countries.length === 1 ? "country visited" : "countries visited"} />
                </ul>
              </Section>

              <Section title="Records">
                <div className="tile px-4 py-1">
                  <Record label="Longest flight" value={`${fmtDist(records.longest?.distance_nm)}`} flight={records.longest} />
                  <Record label="Longest block time" value={formatDuration(records.longestTime ? flightMinutes(records.longestTime) : null)} flight={records.longestTime} />
                  <Record label="Highest cruise" value={`${fmtAlt(records.highest?.max_altitude_ft)}`} flight={records.highest} />
                  <Record label="Softest landing" value={<LandingRate fpm={records.softest?.landing_rate_fpm} />} flight={records.softest} />
                  <Record label="Hardest landing" value={<LandingRate fpm={records.hardest?.landing_rate_fpm} />} flight={records.hardest} />
                </div>
              </Section>

              {countries.length > 0 && (
                <Section title="Countries" aside={`${countries.length} visited`}>
                  <ul className="tile flex flex-wrap gap-x-4 gap-y-2 py-3">
                    {countries.map(([c, n]) => (
                      <li key={c} className="flex items-center gap-1.5 text-[13px]" title={`${countryName(c)}: ${n} ${n === 1 ? "visit" : "visits"}`}>
                        <Flag code={c} />
                        {countryName(c)}
                      </li>
                    ))}
                  </ul>
                </Section>
              )}

              <Section title="Your airports" aside="rank per airport">
                <ul className="tile px-4 py-1">
                  {airportCounts.map(([icao, n]) => {
                    const a = airports?.get(icao);
                    return (
                      <li key={icao} className="[&+&]:border-t [&+&]:border-hair">
                        <Link to={`/airports/${icao}`} className="flex items-center gap-3 py-2 hover:text-accent">
                          <Flag code={a?.iso_country} />
                          <span className="min-w-0 flex-1 truncate text-body">
                            {a?.municipality || a?.name || icao} <span className="tabular text-[12px] text-muted">{a?.iata_code || icao}</span>
                          </span>
                          <span className="text-[12px] text-accent">{airportRank(n).name}</span>
                          <span className="tabular w-8 text-right text-body text-muted">{n}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </Section>

              <div className="grid grid-cols-2 gap-3">
                <Section title="Time of day">
                  <Bars rows={when.byPart} />
                </Section>
                <Section title="Day of week">
                  <Bars rows={when.byDay} />
                </Section>
              </div>

              <Section title="Landings" aside="ft/min at touchdown">
                <div className="tile h-36 px-2 pb-1 pt-3">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={landings} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                      <CartesianGrid stroke={palette.divider} strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="label" stroke={palette.muted} fontSize={10} />
                      <YAxis stroke={palette.muted} fontSize={10} allowDecimals={false} />
                      <Tooltip {...tooltip} formatter={(v) => [v, "Landings"]} />
                      <Bar dataKey="count" fill={palette.text} radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-2">
                  <Bars rows={grades} />
                </div>
              </Section>

              <div className="grid grid-cols-2 gap-3">
                <Section title="Aircraft">
                  <Bars rows={top(done.map((f) => f.aircraft_icao ?? f.aircraft_title))} />
                </Section>
                <Section title="Airlines">
                  <Bars rows={top(done.map((f) => airlineCode(f.callsign, f.flight_number)))} />
                </Section>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Section title="Routes">
                  <Bars rows={top(done.map((f) => (f.departure_icao && f.arrival_icao ? `${f.departure_icao} to ${f.arrival_icao}` : null)))} />
                </Section>
                <Section title="Simulators">
                  <Bars rows={top(done.map((f) => f.sim))} render={(k) => SIM_LABEL[k] ?? k} />
                </Section>
              </div>
            </div>
          )}
        </Panel>
      </PanelStack>
    </>
  );
}
