import { geoDistance } from "d3-geo";
import { flightMinutes } from "./format";
import type { Airport } from "./queries";
import type { FlightWithPilot } from "./types";

/** A year, or one month of it (1 to 12). All in UTC, as the logbook. */
export interface Period {
  year: number;
  month?: number;
}

export const periodKey = (p: Period) => (p.month ? `${p.year}-${String(p.month).padStart(2, "0")}` : String(p.year));
export function parsePeriod(key: string | undefined): Period | null {
  const m = /^(\d{4})(?:-(0[1-9]|1[0-2]))?$/.exec(key ?? "");
  return m ? { year: Number(m[1]), month: m[2] ? Number(m[2]) : undefined } : null;
}
export const monthName = (month: number, style: "long" | "short" = "long") => new Date(Date.UTC(2000, month - 1, 1)).toLocaleString("en-GB", { month: style, timeZone: "UTC" });
export const periodName = (p: Period) => (p.month ? `${monthName(p.month)} ${p.year}` : String(p.year));
export function inPeriod(iso: string, p: Period) {
  const d = new Date(iso);
  return d.getUTCFullYear() === p.year && (!p.month || d.getUTCMonth() + 1 === p.month);
}
/** Not over yet. */
export const isNow = (p: Period) => inPeriod(new Date().toISOString(), p);

/** Imported flights without a landing have 0, and a crash is not a landing to rate. */
export const isLanding = (fpm: number | null): fpm is number => fpm !== null && fpm <= -1;

export const NM_PER_RADIAN = 3440.065;
export const at = (a: Airport): [number, number] => [a.longitude, a.latitude];
export const apart = (a: Airport, b: Airport) => geoDistance(at(a), at(b)) * NM_PER_RADIAN;
export const cityOf = (a: Airport | undefined, ident: string) => (a?.municipality || a?.name || ident).split(/[,(]/)[0]!.trim();
export const codeOf = (a: Airport | undefined, ident: string) => a?.iata_code || ident;

/** The true course to leave on, 0 to 360. */
export function bearing(a: Airport, b: Airport) {
  const r = Math.PI / 180;
  const d = (b.longitude - a.longitude) * r;
  const y = Math.sin(d) * Math.cos(b.latitude * r);
  const x = Math.cos(a.latitude * r) * Math.sin(b.latitude * r) - Math.sin(a.latitude * r) * Math.cos(b.latitude * r) * Math.cos(d);
  return ((Math.atan2(y, x) / r) + 360) % 360;
}

export interface Route {
  from: string;
  to: string;
  flights: number;
}
export interface Recap {
  flights: FlightWithPilot[];
  minutes: number;
  nm: number;
  /** Most departures and arrivals: the middle of the map. */
  home: string | null;
  /** In the order in which you first flew them, both ways as one. */
  routes: Route[];
  airports: [string, number][];
  countries: [string, number][];
  types: { type: string; minutes: number; flights: number }[];
  landings: FlightWithPilot[];
  softest: FlightWithPilot | undefined;
  averageFpm: number | null;
  longest: FlightWithPilot | undefined;
  /** Of these airports: never seen before this period. */
  firstTimes: number;
}

const best = (list: FlightWithPilot[], value: (f: FlightWithPilot) => number | null) =>
  list.reduce<FlightWithPilot | undefined>((top, f) => {
    const v = value(f);
    return v !== null && (!top || v > value(top)!) ? f : top;
  }, undefined);
const ranked = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]);
const add = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);

/** Everything the statistics and the wrapped tell. `before`: the flights of earlier. */
export function recap(list: FlightWithPilot[], places: Map<string, Airport> | undefined, before: FlightWithPilot[] = []): Recap {
  const flights = [...list].sort((a, b) => a.started_at.localeCompare(b.started_at));
  const airports = new Map<string, number>();
  const countries = new Map<string, number>();
  const types = new Map<string, { type: string; minutes: number; flights: number }>();
  const routes = new Map<string, Route>();
  let minutes = 0;
  let nm = 0;
  for (const f of flights) {
    const m = Math.max(0, flightMinutes(f) ?? 0);
    minutes += m;
    nm += f.distance_nm ?? 0;
    const ends = [...new Set([f.departure_icao, f.arrival_icao])].filter((x): x is string => Boolean(x));
    for (const i of ends) add(airports, i);
    for (const c of new Set(ends.map((i) => places?.get(i)?.iso_country))) if (c) add(countries, c);
    if (f.aircraft_icao) {
      const t = types.get(f.aircraft_icao) ?? { type: f.aircraft_icao, minutes: 0, flights: 0 };
      types.set(f.aircraft_icao, { ...t, minutes: t.minutes + m, flights: t.flights + 1 });
    }
    if (ends.length === 2) {
      const key = [...ends].sort().join();
      const r = routes.get(key);
      if (r) r.flights++;
      else routes.set(key, { from: ends[0]!, to: ends[1]!, flights: 1 });
    }
  }
  const landings = flights.filter((f) => isLanding(f.landing_rate_fpm));
  const known = new Set(before.flatMap((f) => [f.departure_icao, f.arrival_icao]));
  const order = ranked(airports);
  return {
    flights,
    minutes,
    nm,
    home: (order.find(([i]) => places?.has(i)) ?? order[0])?.[0] ?? null,
    routes: [...routes.values()],
    airports: order,
    countries: ranked(countries),
    types: [...types.values()].sort((a, b) => b.minutes - a.minutes),
    landings,
    softest: best(landings, (f) => f.landing_rate_fpm),
    averageFpm: landings.length ? landings.reduce((s, f) => s + f.landing_rate_fpm!, 0) / landings.length : null,
    longest: best(flights, (f) => f.distance_nm),
    firstTimes: order.filter(([i]) => !known.has(i)).length,
  };
}
