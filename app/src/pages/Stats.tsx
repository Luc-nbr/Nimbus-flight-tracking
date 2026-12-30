import "@fontsource-variable/lexend";
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router";
import { Flag, countryName } from "../components/Flag";
import { airlineCode } from "../components/FlightBits";
import { Loading } from "../components/Loading";
import { RouteStar } from "../components/recap/RouteStar";
import { Touchdowns } from "../components/recap/Touchdowns";
import { Empty, LandingRate } from "../components/ui";
import { useAuth } from "../lib/auth";
import { MOON_DISTANCE_NM, SIM_LABEL, flightMinutes, formatDuration, formatNumber, rateLanding } from "../lib/format";
import { useExtended } from "../lib/prefs";
import { useAirports, usePilotFlights } from "../lib/queries";
import { airportRank } from "../lib/ranks";
import { cityOf, codeOf, inPeriod, isLanding, monthName, periodKey, recap } from "../lib/recap";
import { tracker } from "../lib/tracker";
import type { FlightWithPilot } from "../lib/types";
import { fmtAlt, fmtDist } from "../lib/units";
import { Page } from "../shell/Page";
import "./wrapped.css";
import "./stats.css";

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

/** Days in a row with a flight: the most ever, and up to today. */
function streaks(done: FlightWithPilot[]) {
  const days = [...new Set(done.map((f) => Math.floor(new Date(f.started_at).getTime() / DAY)))].sort((a, b) => a - b);
  let longest = 0;
  let run = 0;
  days.forEach((d, i) => {
    run = i > 0 && d === days[i - 1]! + 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
  });
  const today = Math.floor(Date.now() / DAY);
  let current = 0;
  for (let d = days.includes(today) ? today : today - 1; days.includes(d); d--) current++;
  return { longest, current };
}

/** The hours of twelve months; every month with flights opens its wrapped. */
function Months({ months }: { months: { year: number; month: number; minutes: number; flights: number }[] }) {
  const most = Math.max(1, ...months.map((m) => m.minutes));
  return (
    <ol className="stat-months">
      {months.map((m) => {
        const inside = (
          <>
            <span className="stat-hours">{m.flights ? `${Math.round(m.minutes / 60)} h` : ""}</span>
            <i style={{ "--part": m.minutes / most } as CSSProperties} />
            <span>{monthName(m.month, "short")}</span>
          </>
        );
        return (
          <li key={periodKey(m)}>
            {m.flights ? (
              <Link to={`/stats/${periodKey(m)}`} title={`${monthName(m.month)} ${m.year}: ${m.flights} ${m.flights === 1 ? "flight" : "flights"}. Open its wrapped`}>
                {inside}
              </Link>
            ) : (
              <div>{inside}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

const FEW_COUNTRIES = 12;

export function Stats() {
  const { session } = useAuth();
  const { data: flights = [], isLoading } = usePilotFlights(session?.user.id);
  const extended = useExtended();
  const [year, setYear] = useState<number | null>(null);
  const [everywhere, setEverywhere] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const all = useMemo(() => flights.filter((f) => f.status === "completed"), [flights]);
  const years = useMemo(() => [...new Set(all.map((f) => new Date(f.started_at).getUTCFullYear()))].sort((a, b) => b - a), [all]);
  const done = useMemo(() => (year ? all.filter((f) => inPeriod(f.started_at, { year })) : all), [all, year]);
  const { data: airports } = useAirports(all.flatMap((f) => [f.departure_icao, f.arrival_icao]));
  const r = useMemo(() => recap(done, airports), [done, airports]);
  const streak = useMemo(() => streaks(done), [done]);

  // The year that was chosen, or else the last twelve months.
  const months = useMemo(() => {
    const now = new Date();
    const from = year ? new Date(Date.UTC(year, 0, 1)) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
    const out = Array.from({ length: 12 }, (_, i) => {
      const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, 1));
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, minutes: 0, flights: 0 };
    });
    for (const f of done) {
      const d = new Date(f.started_at);
      const m = out[(d.getUTCFullYear() - from.getUTCFullYear()) * 12 + d.getUTCMonth() - from.getUTCMonth()];
      if (!m) continue;
      m.flights++;
      m.minutes += Math.max(0, flightMinutes(f) ?? 0);
    }
    return out;
  }, [done, year]);

  const records = useMemo(() => {
    // Without both airports it was a flight that went wrong, not a record.
    const whole = done.filter((f) => f.departure_icao && f.arrival_icao);
    return {
      longest: by(whole, (f) => f.distance_nm),
      longestTime: by(whole, (f) => flightMinutes(f)),
      highest: by(whole, (f) => f.max_altitude_ft),
      softest: r.softest,
      hardest: by(r.landings, (f) => f.landing_rate_fpm, false),
    };
  }, [done, r]);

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
    for (const f of done) if (isLanding(f.landing_rate_fpm)) m.set(rateLanding(f.landing_rate_fpm).label, (m.get(rateLanding(f.landing_rate_fpm).label) ?? 0) + 1);
    return order.map((g) => [g, m.get(g) ?? 0] as [string, number]);
  }, [done]);

  const exportCsv = async () => {
    const csv = [CSV_COLUMNS.join(","), ...flights.map((f) => CSV_COLUMNS.map((c) => cell(f[c])).join(","))].join("\n");
    const path = await tracker.saveTextFile(`nimbus-logbook-${new Date().toISOString().slice(0, 10)}.csv`, csv);
    setSaved(path);
  };

  const wrappedYear = year ?? years[0];
  const laps = r.nm / EARTH_NM;
  const moon = r.nm / MOON_DISTANCE_NM;
  const countries = everywhere ? r.countries : r.countries.slice(0, FEW_COUNTRIES);
  return (
    <Page
      place
      title="Statistics"
      actions={
        <button onClick={() => void exportCsv()} disabled={!flights.length} className="press h-10 rounded-full px-4 text-[13px] text-muted hover:bg-panel-3 hover:text-text disabled:opacity-40">
          Export
        </button>
      }
    >
      {saved && <div className="mb-3 rounded-lg bg-good/10 px-3 py-2 text-[12px] text-good">Saved {saved}</div>}
      {isLoading ? (
        <Loading what="Adding up your flights" />
      ) : !all.length ? (
        <Empty title="No completed flights yet">Your statistics appear after your first flight.</Empty>
      ) : (
        <>
          <div className="stat-years" role="group" aria-label="Period">
            {[null, ...years].map((y) => (
              <button key={y ?? "all"} onClick={() => setYear(y)} aria-pressed={y === year}>
                {y ?? "All time"}
              </button>
            ))}
          </div>
          <div className="stat-hero">
            <div className="stat-star">
              <RouteStar recap={r} places={airports} />
            </div>
            <div className="stat-story">
              <p className="stat-main">
                <b>{formatNumber(Math.round(r.minutes / 60))}</b> hours in the air
              </p>
              <p className="stat-second">
                {fmtDist(r.nm)}, {laps >= 1 ? `${laps.toFixed(1)} times around the Earth` : `${Math.round(laps * 100)}% of the way around the Earth`}
                {moon >= 1 && ` or ${moon.toFixed(1)} times the way to the Moon`}
              </p>
              <dl>
                <div>
                  <dt>Flights</dt>
                  <dd>{formatNumber(done.length)}</dd>
                </div>
                <div>
                  <dt>Airports</dt>
                  <dd>{formatNumber(r.airports.length)}</dd>
                </div>
                <div>
                  <dt>Countries</dt>
                  <dd>{formatNumber(r.countries.length)}</dd>
                </div>
                <div>
                  <dt>Average flight</dt>
                  <dd>{formatDuration(r.minutes / Math.max(1, done.length))}</dd>
                </div>
                <div>
                  <dt>Days in a row</dt>
                  <dd>
                    {streak.longest}
                    {streak.current > 1 && <small>now {streak.current}</small>}
                  </dd>
                </div>
              </dl>
              {wrappedYear && (
                <Link to={`/stats/${wrappedYear}`} className="stat-wrapped press">
                  <b>{wrappedYear}</b>
                  <span>Open your wrapped</span>
                </Link>
              )}
            </div>
          </div>

          <section className="stat-band">
            <h3>{year ? `Hours per month in ${year}` : "Hours in the last twelve months"}</h3>
            <p>Choose a month to open its wrapped.</p>
            <Months months={months} />
          </section>

          {r.landings.length > 0 && (
            <section className="stat-band">
              <h3>Your landings</h3>
              <p>
                {formatNumber(r.landings.length)} on one runway, from soft to hard, with your softest in yellow. Average <LandingRate fpm={r.averageFpm} />
              </p>
              <Touchdowns landings={r.landings} softest={r.softest} />
            </section>
          )}

          <div className="page-flow">
            <Section title="Records">
              <div className="tile px-4 py-1">
                <Record label="Longest flight" value={fmtDist(records.longest?.distance_nm)} flight={records.longest} />
                <Record label="Longest block time" value={formatDuration(records.longestTime ? flightMinutes(records.longestTime) : null)} flight={records.longestTime} />
                <Record label="Highest cruise" value={fmtAlt(records.highest?.max_altitude_ft)} flight={records.highest} />
                <Record label="Softest landing" value={<LandingRate fpm={records.softest?.landing_rate_fpm} />} flight={records.softest} />
                <Record label="Hardest landing" value={<LandingRate fpm={records.hardest?.landing_rate_fpm} />} flight={records.hardest} />
              </div>
            </Section>

            <Section title="Your airports" aside="rank per airport">
              <ul className="tile px-4 py-1">
                {r.airports.slice(0, 6).map(([icao, n]) => {
                  const a = airports?.get(icao);
                  return (
                    <li key={icao} className="[&+&]:border-t [&+&]:border-hair">
                      <Link to={`/airports/${icao}`} className="flex items-center gap-3 py-2 hover:text-accent-text">
                        <Flag code={a?.iso_country} />
                        <span className="min-w-0 flex-1 truncate text-body">
                          {cityOf(a, icao)} <span className="tabular text-[12px] text-muted">{codeOf(a, icao)}</span>
                        </span>
                        <span className="text-[12px] text-muted">{airportRank(n).name}</span>
                        <span className="tabular w-8 text-right text-body">{n}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Section>

            {countries.length > 0 && (
              <Section title="Countries" aside={`${r.countries.length} visited`}>
                <ul className="tile stat-countries">
                  {countries.map(([c, n]) => (
                    <li key={c}>
                      <Flag code={c} />
                      <span className="truncate">{countryName(c)}</span>
                      <span className="tabular text-muted">{n}</span>
                    </li>
                  ))}
                </ul>
                {r.countries.length > FEW_COUNTRIES && (
                  <button className="stat-more press" onClick={() => setEverywhere(!everywhere)} aria-expanded={everywhere}>
                    {everywhere ? "Show fewer" : `Show all ${r.countries.length}`}
                  </button>
                )}
              </Section>
            )}

            {extended && (
            <>
            <div className="grid grid-cols-2 gap-6">
              <Section title="Time of day">
                <Bars rows={when.byPart} />
              </Section>
              <Section title="Day of week">
                <Bars rows={when.byDay} />
              </Section>
            </div>

            <Section title="How you landed">
              <Bars rows={grades} />
            </Section>

            <div className="grid grid-cols-2 gap-6">
              <Section title="Aircraft">
                <Bars rows={top(done.map((f) => f.aircraft_icao ?? f.aircraft_title))} />
              </Section>
              <Section title="Airlines">
                <Bars rows={top(done.map((f) => airlineCode(f.callsign, f.flight_number)))} />
              </Section>
            </div>
            <div className="grid grid-cols-2 gap-6">
              <Section title="Routes">
                <Bars rows={top(done.map((f) => (f.departure_icao && f.arrival_icao ? `${f.departure_icao} to ${f.arrival_icao}` : null)))} />
              </Section>
              <Section title="Simulators">
                <Bars rows={top(done.map((f) => f.sim))} render={(k) => SIM_LABEL[k] ?? k} />
              </Section>
            </div>
            </>
            )}
          </div>
        </>
      )}
    </Page>
  );
}
