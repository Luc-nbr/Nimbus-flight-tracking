import { useSyncExternalStore } from "react";
import type { AirportRoute, Carrier } from "./routes";
import { icaoAirline, simbriefDispatchUrl, splitFlight } from "./simbriefLink";
import { supabase } from "./supabase";

/**
 * A personal flight roster: legs generated from real scheduled routes
 * (public.routes) by a few parameters, remembered on this computer.
 */

/**
 * daily: every day ends at base. trip: trips of `tripDays` days from and back
 * to base. never: keep flying on, a new destination every leg. ("end" is the
 * older name for one trip over the whole roster.)
 */
export type ReturnMode = "daily" | "trip" | "never" | "end";

export interface RosterParams {
  base: string;
  /** Airline IATA codes, comma-separated ("KL,HV"), or "" for any. */
  airline: string;
  /** ICAO aircraft type, e.g. A320 (for planning; routes have no aircraft). */
  aircraft: string;
  /** First day, YYYY-MM-DD (local). */
  startDate: string;
  days: number;
  legsPerDay: [number, number];
  /** Block time per leg, minutes. */
  legMinutes: [number, number];
  /** First departure of each day, HH:MM (local). */
  dayStart: string;
  turnaroundMin: number;
  maxDutyHours: number;
  returnMode: ReturnMode;
  /** Length of a trip in days (returnMode "trip"). */
  tripDays?: number;
  /** Days without flights between flying days (0 = every day). */
  restDays: number;
}

export interface RosterLeg {
  id: string;
  day: number;
  dep: string;
  arr: string;
  /** Unix ms. */
  depAt: number;
  arrAt: number;
  minutes: number;
  km: number | null;
  airline: Carrier | null;
  flightNumber: string;
  aircraft: string;
  /** Marked by hand; flown legs are found from the logbook. */
  skipped?: boolean;
  done?: boolean;
}

export interface Roster {
  params: RosterParams;
  legs: RosterLeg[];
  createdAt: number;
  /** Notes from the generator, e.g. a day that could not end at base. */
  notes: string[];
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export const DEFAULT_PARAMS: RosterParams = {
  base: "",
  airline: "",
  aircraft: "A320",
  startDate: today(),
  days: 5,
  legsPerDay: [2, 4],
  legMinutes: [45, 240],
  dayStart: "07:00",
  turnaroundMin: 45,
  maxDutyHours: 12,
  returnMode: "daily",
  tripDays: 3,
  restDays: 0,
};

// ---- Store (localStorage) ----

const KEY = "kronos.roster.v1";
/** A [low, high] pair, or the fallback when a stored value is missing or malformed. */
const pair = (v: unknown, fallback: [number, number]): [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number") ? [v[0], v[1]] : fallback;

/** A stored roster, with defaults for anything an older version did not save. */
function normalize(r: Partial<Roster> | null): Roster | null {
  if (!r || typeof r !== "object") return null;
  const p = { ...DEFAULT_PARAMS, ...(r.params ?? {}) } as RosterParams;
  return {
    params: {
      ...p,
      airline: typeof p.airline === "string" ? p.airline : "",
      legsPerDay: pair(p.legsPerDay, DEFAULT_PARAMS.legsPerDay),
      legMinutes: pair(p.legMinutes, DEFAULT_PARAMS.legMinutes),
    },
    legs: Array.isArray(r.legs) ? r.legs : [],
    notes: Array.isArray(r.notes) ? r.notes : [],
    createdAt: typeof r.createdAt === "number" ? r.createdAt : Date.now(),
  };
}

function load(): Roster | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? normalize(JSON.parse(raw) as Partial<Roster>) : null;
  } catch {
    return null;
  }
}
let current: Roster | null = load();
const subs = new Set<() => void>();
function save(r: Roster | null) {
  current = r;
  try {
    if (r) localStorage.setItem(KEY, JSON.stringify(r));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: this session only */
  }
  subs.forEach((f) => f());
}
export const setRoster = save;
export const getRoster = () => current;
export function updateLeg(id: string, patch: Partial<RosterLeg>) {
  if (!current) return;
  save({ ...current, legs: current.legs.map((l) => (l.id === id ? { ...l, ...patch } : l)) });
}
export function removeLeg(id: string) {
  if (!current) return;
  save({ ...current, legs: current.legs.filter((l) => l.id !== id) });
}
export function useRoster(): Roster | null {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => current,
  );
}

// ---- Generator ----

const routeCache = new Map<string, Promise<AirportRoute[]>>();
function routesFrom(icao: string): Promise<AirportRoute[]> {
  let p = routeCache.get(icao);
  if (!p) {
    p = Promise.resolve(
      supabase
        .from("routes")
        .select("dest_iata, dest_icao, km, minutes, carriers, updated_at")
        .eq("origin_icao", icao)
        .limit(1000),
    ).then(({ data, error }) => {
      if (error) throw new Error(error.message);
      return ((data ?? []) as AirportRoute[]).filter((r) => r.dest_icao && r.minutes);
    });
    routeCache.set(icao, p);
  }
  return p;
}

/** The airline codes in a roster's airline field ("KL, HV" → ["KL", "HV"]). */
export function parseAirlines(s: string): string[] {
  return [...new Set(s.toUpperCase().split(/[\s,]+/).filter(Boolean))];
}

/** Airlines flying from an airport, most routes first. */
export async function airlinesAt(icao: string): Promise<(Carrier & { routes: number })[]> {
  const count = new Map<string, Carrier & { routes: number }>();
  for (const r of await routesFrom(icao)) {
    for (const c of r.carriers) {
      if (!c.iata) continue;
      const e = count.get(c.iata) ?? { ...c, routes: 0 };
      e.routes++;
      count.set(c.iata, e);
    }
  }
  return [...count.values()].sort((a, b) => b.routes - a.routes);
}

const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
const between = ([a, b]: [number, number]) => a + Math.floor(Math.random() * (b - a + 1));
const roundTo5 = (ms: number) => Math.ceil(ms / 300_000) * 300_000;

/** Local midnight of `startDate` plus `day` days, at HH:MM. */
function dayAt(startDate: string, day: number, hhmm: string) {
  const [y, m, d] = startDate.split("-").map(Number);
  const [h, min] = hhmm.split(":").map(Number);
  return new Date(y, m - 1, d + day, h || 0, min || 0).getTime();
}

/**
 * Build a roster: from the base, chain scheduled routes that match the
 * airline and leg length, end each day (or the last day) back at base when a
 * route allows, prefer places not visited yet, and keep within the duty time.
 */
export async function generateRoster(p: RosterParams): Promise<Roster> {
  const base = p.base.trim().toUpperCase();
  if (!/^[A-Z0-9]{3,4}$/.test(base)) throw new Error("Enter the ICAO code of your base, e.g. EHAM.");
  const fromBase = await routesFrom(base);
  if (!fromBase.length) throw new Error(`No scheduled routes found from ${base}.`);
  const chosen = parseAirlines(p.airline);
  const airline = chosen.join(", ");
  const ours = (c: Carrier) => !chosen.length || chosen.includes(c.iata);
  const flies = (r: AirportRoute) => r.carriers.some(ours);
  const inRange = (r: AirportRoute) => r.minutes! >= p.legMinutes[0] && r.minutes! <= p.legMinutes[1];
  if (!fromBase.some((r) => flies(r) && inRange(r))) {
    throw new Error(`No ${airline ? `${airline} ` : ""}routes from ${base} between ${p.legMinutes[0]} and ${p.legMinutes[1]} minutes.`);
  }
  // Every airport with a route (on this airline) back to base, and its flight time.
  const { data: back, error: backError } = await supabase.from("routes").select("origin_icao, minutes, carriers").eq("dest_icao", base).limit(2000);
  if (backError) throw new Error(backError.message);
  const homeMinutes = new Map<string, number>();
  for (const r of (back ?? []) as { origin_icao: string; minutes: number | null; carriers: Carrier[] }[]) {
    if (r.minutes && r.carriers.some(ours)) homeMinutes.set(r.origin_icao, r.minutes);
  }

  const legs: RosterLeg[] = [];
  const notes: string[] = [];
  const visits = new Map<string, number>();
  const numbers = new Map<string, string>();
  let at = base;
  let repeats = 0;

  let carrier: Carrier | null = null;
  // The airline of a leg: the one flown so far where it serves the route, else another of the chosen ones.
  const carrierFor = (r: AirportRoute): Carrier | null => {
    const options = r.carriers.filter((c) => c.iata && ours(c));
    return (carrier && options.find((c) => c.iata === carrier!.iata)) || (pick(options) ?? null);
  };
  const flightNumber = (c: Carrier | null, dep: string, arr: string) => {
    const key = `${c?.iata ?? ""}-${dep}-${arr}`;
    let n = numbers.get(key);
    if (!n) {
      n = `${c?.iata ?? "KF"}${100 + Math.floor(Math.random() * 8900)}`;
      numbers.set(key, n);
    }
    return n;
  };

  for (let d = 0; d < p.days; d++) {
    const day = d * (1 + Math.max(0, p.restDays));
    const lastDay = d === p.days - 1;
    const trip = p.returnMode === "end" ? p.days : p.returnMode === "trip" ? Math.max(1, p.tripDays ?? 3) : 1;
    const mustReturn = p.returnMode === "never" ? false : p.returnMode === "daily" || lastDay || (d + 1) % trip === 0;
    const dutyStart = dayAt(p.startDate, day, p.dayStart);
    const dutyEnd = dutyStart + p.maxDutyHours * 3600_000;
    const want = between(p.legsPerDay);
    let t = dutyStart;
    let flown = 0;

    // At most one leg more than wanted, to get home.
    while (flown <= want) {
      const left = want - flown;
      const needHome = mustReturn && at !== base;
      if (left <= 0 && !needHome) break;
      // Home again on a day that must end there: a good place to stop.
      if (mustReturn && at === base && flown > 0 && left < 2) break;
      const options = (await routesFrom(at)).filter((r) => flies(r) && r.dest_icao !== at);
      let choice: AirportRoute | undefined;

      if (needHome && left <= 1) {
        // Last leg of the day: home.
        choice = options.find((r) => r.dest_icao === base);
        if (!choice) {
          notes.push(`Day ${d + 1}: no ${airline ? `${airline} ` : ""}route from ${at} back to ${base}; the day ends at ${at}.`);
          break;
        }
      } else {
        let pool = options.filter(inRange);
        // Flying on from a small field with nothing in range: take any leg length rather than getting stuck.
        if (!pool.length && p.returnMode === "never") pool = options;
        // A day that ends at base: only places with a flight home, and time left to fly it.
        if (mustReturn) {
          pool = pool.filter((r) => {
            const home = r.dest_icao === base ? 0 : homeMinutes.get(r.dest_icao!);
            return home !== undefined && t + (r.minutes! + p.turnaroundMin + home) * 60_000 <= dutyEnd;
          });
        }
        // Trips and flying on: stay away from base until it is time to go home.
        if (p.returnMode !== "daily") {
          const away = pool.filter((r) => r.dest_icao !== base);
          if (away.length) pool = away;
        }
        // Trips: only to places with a flight home, so the trip can always end at base.
        if (p.returnMode === "trip" || p.returnMode === "end") {
          const reachable = pool.filter((r) => r.dest_icao === base || homeMinutes.has(r.dest_icao!));
          if (reachable.length) pool = reachable;
        }
        // Flying on: somewhere new every leg (never back to an airport already in the roster).
        if (p.returnMode === "never") {
          const fresh = pool.filter((r) => !visits.has(r.dest_icao!) && r.dest_icao !== base);
          if (fresh.length) pool = fresh;
          else if (pool.length) repeats++;
        }
        // Day trips with several airlines: stay with the one flown so far where it can.
        // Trips and flying on change airline freely, to get somewhere new.
        if (p.returnMode === "daily" && chosen.length !== 1 && carrier) {
          const same = pool.filter((r) => r.carriers.some((c) => c.iata === carrier!.iata));
          if (same.length) pool = same;
        }
        if (pool.length) {
          // Fewest visits first, then a random one of those.
          const least = Math.min(...pool.map((r) => visits.get(r.dest_icao!) ?? 0));
          choice = pick(pool.filter((r) => (visits.get(r.dest_icao!) ?? 0) === least));
        } else if (needHome) {
          // Nothing else fits: fly home now.
          choice = options.find((r) => r.dest_icao === base);
          if (!choice) {
            notes.push(`Day ${d + 1}: no ${airline ? `${airline} ` : ""}route from ${at} back to ${base}; the day ends at ${at}.`);
            break;
          }
        } else {
          if (flown > 0) notes.push(`Day ${d + 1}: no further matching route from ${at}.`);
          break;
        }
      }

      const minutes = choice.minutes!;
      if (t + minutes * 60_000 > dutyEnd) {
        if (mustReturn && at !== base) notes.push(`Day ${d + 1}: the duty time ran out before returning to ${base}.`);
        break;
      }
      const c = carrierFor(choice);
      carrier = c ?? carrier;
      legs.push({
        id: `${day}-${flown}-${Math.random().toString(36).slice(2, 8)}`,
        day,
        dep: at,
        arr: choice.dest_icao!,
        depAt: t,
        arrAt: t + minutes * 60_000,
        minutes,
        km: choice.km,
        airline: c,
        flightNumber: flightNumber(c, at, choice.dest_icao!),
        aircraft: p.aircraft.trim().toUpperCase(),
      });
      visits.set(choice.dest_icao!, (visits.get(choice.dest_icao!) ?? 0) + 1);
      at = choice.dest_icao!;
      t = roundTo5(t + (minutes + p.turnaroundMin) * 60_000);
      flown++;
    }
    if (flown === 0 && !notes.some((n) => n.startsWith(`Day ${d + 1}:`))) notes.push(`Day ${d + 1}: no matching route found.`);
  }
  if (repeats) {
    notes.push(
      `${repeats} ${repeats === 1 ? "leg goes" : "legs go"} to an airport visited before: there was no new destination${airline ? ` on ${airline}` : ""}.` +
        (airline ? " Hub airlines fly mostly to and from their hub; add more airlines or pick “Any airline” to roam further." : ""),
    );
  }
  return { params: { ...p, base, airline }, legs, createdAt: Date.now(), notes };
}

/** A SimBrief dispatch page with this leg filled in. */
export function simbriefUrl(l: RosterLeg) {
  const f = splitFlight(null, l.flightNumber);
  return simbriefDispatchUrl({
    orig: l.dep,
    dest: l.arr,
    airline: f.airline ?? icaoAirline(l.airline?.iata),
    number: f.number,
    callsign: f.airline && f.number ? `${f.airline}${f.number}` : null,
    aircraft: l.aircraft,
    departure: l.depAt,
    minutes: l.minutes,
  });
}

/** Legs with their state: flown (found in the logbook), skipped, or still to fly; and the next one. */
export function legStates(legs: RosterLeg[], flights: { departure_icao: string | null; arrival_icao: string | null; started_at: string; status: string }[]) {
  const used = new Set<number>();
  const state = new Map<string, "done" | "skipped" | "todo">();
  for (const l of legs) {
    if (l.skipped) {
      state.set(l.id, "skipped");
      continue;
    }
    if (l.done) {
      state.set(l.id, "done");
      continue;
    }
    // A completed flight on this pair, from 12 h before the leg's day onwards, counts once.
    const from = l.depAt - 24 * 3600_000;
    const i = flights.findIndex(
      (f, k) => !used.has(k) && f.status === "completed" && f.departure_icao === l.dep && f.arrival_icao === l.arr && Date.parse(f.started_at) >= from,
    );
    if (i >= 0) {
      used.add(i);
      state.set(l.id, "done");
    } else state.set(l.id, "todo");
  }
  const next = legs.find((l) => state.get(l.id) === "todo") ?? null;
  return { state, next };
}
