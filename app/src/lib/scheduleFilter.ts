// Filters for an airport's scheduled flights (routes and the live board):
// aircraft type, distance and flight time. Routes (airline-route-data) carry
// distance and time but no aircraft; the live board carries the aircraft. They
// are joined on the other airport, so a route shows the aircraft seen on it.
import type { BoardFlight } from "./board";
import type { Airport } from "./queries";
import type { AirportRoute } from "./routes";

export interface ScheduleFilter {
  aircraft: string;
  /** Distance in nm, or null for any. */
  distance: [number, number] | null;
  /** Flight time in minutes, or null for any. */
  minutes: [number, number] | null;
}

export const NO_FILTER: ScheduleFilter = { aircraft: "", distance: null, minutes: null };

export const activeFilters = (f: ScheduleFilter) => Number(Boolean(f.aircraft)) + Number(Boolean(f.distance)) + Number(Boolean(f.minutes));

export const boardDest = (f: BoardFlight) => f.other?.icao || f.other?.iata || null;

function haversineNm(a: Airport, b: Airport) {
  const r = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * r;
  const dLon = (b.longitude - a.longitude) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.sqrt(h));
}

/** Everything known about the other end of a flight from this airport. */
export function scheduleIndex(code: string, routes: AirportRoute[], board: BoardFlight[], airports: Map<string, Airport> | undefined) {
  const route = new Map<string, AirportRoute>();
  for (const r of routes) {
    if (r.dest_icao) route.set(r.dest_icao, r);
    route.set(r.dest_iata, r);
  }
  const aircraft = new Map<string, Map<string, number>>();
  const types = new Map<string, number>();
  for (const f of board) {
    const d = boardDest(f);
    if (!d || !f.aircraft) continue;
    const m = aircraft.get(d) ?? new Map<string, number>();
    m.set(f.aircraft, (m.get(f.aircraft) ?? 0) + 1);
    aircraft.set(d, m);
    types.set(f.aircraft, (types.get(f.aircraft) ?? 0) + 1);
  }
  const here = airports?.get(code);
  const routeOf = (icao: string | null | undefined, iata: string | null | undefined) => (icao ? route.get(icao) : undefined) ?? (iata ? route.get(iata) : undefined);
  const nm = (icao: string | null | undefined, iata: string | null | undefined): number | null => {
    const r = routeOf(icao, iata);
    if (r && r.km != null) return r.km / 1.852;
    const there = icao ? airports?.get(icao) : undefined;
    return here && there ? haversineNm(here, there) : null;
  };
  const minutes = (icao: string | null | undefined, iata: string | null | undefined): number | null => routeOf(icao, iata)?.minutes ?? null;
  /** Aircraft seen flying to/from this destination, most frequent first. */
  const aircraftFor = (icao: string | null | undefined, iata: string | null | undefined): [string, number][] => {
    const merged = new Map<string, number>();
    for (const k of [icao, iata]) for (const [t, n] of (k && aircraft.get(k)) || []) merged.set(t, (merged.get(t) ?? 0) + n);
    return [...merged.entries()].sort((a, b) => b[1] - a[1]);
  };
  const types_ = [...types.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const maxNm = Math.max(0, ...routes.map((r) => (r.km ?? 0) / 1.852));
  const maxMinutes = Math.max(0, ...routes.map((r) => r.minutes ?? 0));
  return { route, nm, minutes, aircraftFor, types: types_, maxNm, maxMinutes };
}

export type ScheduleIndex = ReturnType<typeof scheduleIndex>;

const inRange = (v: number | null, range: [number, number] | null) => !range || (v != null && v >= range[0] && v <= range[1]);

export function routeMatches(r: AirportRoute, f: ScheduleFilter, idx: ScheduleIndex) {
  if (f.aircraft && !idx.aircraftFor(r.dest_icao, r.dest_iata).some(([t]) => t === f.aircraft)) return false;
  return inRange(r.km != null ? r.km / 1.852 : null, f.distance) && inRange(r.minutes, f.minutes);
}

export function boardMatches(b: BoardFlight, f: ScheduleFilter, idx: ScheduleIndex) {
  if (f.aircraft && b.aircraft !== f.aircraft) return false;
  return inRange(idx.nm(b.other?.icao, b.other?.iata), f.distance) && inRange(idx.minutes(b.other?.icao, b.other?.iata), f.minutes);
}
