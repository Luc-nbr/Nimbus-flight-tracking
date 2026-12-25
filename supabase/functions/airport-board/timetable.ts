// What earlier look-ups teach about an airport: which flights usually leave and
// arrive at this hour, which hours are still unknown, and so whether a new
// (paid) look-up is worth it and for what time.
// AeroDataBox flights may be kept for 7 days only; the database removes them, and
// which hours they covered with them.
// No Deno or Node APIs here, so the same file is unit-tested with Node.
import { zoneOffset, type BoardFlight, type Direction } from "./normalize.ts";

/** A row of public.seen_flights. */
export interface SeenFlight {
  number: string;
  callsign: string | null;
  airline: string | null;
  dep_icao: string;
  arr_icao: string;
  day: string;
  dep_at: string | null;
  arr_at: string | null;
  aircraft: string | null;
  registration: string | null;
}

/** A flight around this hour on the last four weeks' days (public.seen_around). */
export interface Earlier {
  number: string;
  callsign: string | null;
  airline: string | null;
  /** ICAO code of the other airport. */
  other: string;
  aircraft: string | null;
  /** When it was here, in seconds, the latest first. */
  times: number[];
  /** Seconds from the time here to the time there (negative for arrivals). */
  other_after: number | null;
}

/** A stretch of time in which the live source gave every flight. */
export interface Span {
  from: number;
  to: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** How many days we look back; public.seen_around does the same. */
const DAYS = 28;
/** Of which the same weekday. */
const WEEKS = [7, 14, 21, 28];

/** The flights of a board as rows to keep; `icao` is the board's airport. */
export function toSeen(icao: string, direction: Direction, flights: BoardFlight[]): SeenFlight[] {
  const rows = new Map<string, SeenFlight>();
  for (const f of flights) {
    const other = f.other?.icao;
    const here = f.scheduled ?? null;
    const there = f.otherScheduled ?? null;
    const [dep_at, arr_at] = direction === "departures" ? [here, there] : [there, here];
    const time = dep_at ?? arr_at;
    if (!f.number || !other || other === icao || !time) continue;
    const [dep_icao, arr_icao] = direction === "departures" ? [icao, other] : [other, icao];
    const row = { number: f.number, callsign: f.callsign, airline: f.airline, dep_icao, arr_icao, day: time.slice(0, 10), dep_at, arr_at, aircraft: f.aircraft, registration: f.registration };
    rows.set(`${row.number} ${dep_icao} ${arr_icao} ${row.day}`, row);
  }
  return [...rows.values()];
}

/** The same clock time a number of days later, also across a change of summer time. */
export function daysLater(time: number, days: number, timeZone: string | null): number {
  const shifted = time + days * DAY;
  return timeZone ? shifted + zoneOffset(time, timeZone) - zoneOffset(shifted, timeZone) : shifted;
}

const within = (t: number, spans: Span[]) => spans.some((s) => t >= s.from && t <= s.to);
/** Shifts per day back, for times around `from`..`to`: the same for all, except when the clock changes. */
function shifts(from: number, to: number, timeZone: string | null) {
  return Array.from({ length: DAYS + 1 }, (_, days) => {
    const [a, b] = [from, to].map((t) => daysLater(t - days * DAY, days, timeZone) - (t - days * DAY));
    return (time: number) => (a === b ? time + a : daysLater(time, days, timeZone));
  });
}

/**
 * The flights to expect between two times. The same weekday decides when we
 * know it: seen then, or known not to fly. Else most of the other days we know.
 */
export function usualFlights(direction: Direction, earlier: Earlier[], covered: Span[], timeZone: string | null, from: number, to: number): BoardFlight[] {
  const later = shifts(from, to, timeZone);
  const out: (BoardFlight & { scheduled: string })[] = [];
  for (const f of earlier) {
    // Which days back it flew, and the time that makes today: last week's first, then the latest.
    const seen = new Map<number, number>();
    for (const s of f.times) {
      const time = s * 1000;
      for (let days = Math.max(1, Math.floor((from - time) / DAY)); days <= DAYS; days++) {
        const today = later[days](time);
        if (today > to) break;
        if (today >= from) seen.set(days, today);
      }
    }
    if (!seen.size) continue;
    const time = seen.get(7) ?? [...seen].sort((a, b) => a[0] - b[0])[0][1];
    const knew = (days: number) => seen.has(days) || within(time - days * DAY, covered);
    const weekday = WEEKS.find(knew);
    if (weekday !== undefined) {
      if (!seen.has(weekday)) continue;
    } else {
      const days = Array.from({ length: DAYS }, (_, i) => i + 1).filter(knew);
      if (seen.size / days.length < 0.6) continue;
    }
    out.push({
      number: f.number,
      callsign: f.callsign,
      airline: f.airline,
      other: { icao: f.other, iata: null, name: null, city: null },
      scheduled: new Date(time).toISOString(),
      otherScheduled: f.other_after === null ? null : new Date(time + f.other_after * 1000).toISOString(),
      revised: null,
      actual: null,
      terminal: null,
      gate: null,
      checkIn: null,
      baggageBelt: null,
      aircraft: f.aircraft,
      registration: null, // another aircraft each day
      status: "Usual",
      isCargo: false,
      source: "timetable",
    });
  }
  return out.sort((a, b) => a.scheduled.localeCompare(b.scheduled));
}

const keyOf = (f: BoardFlight) => `${f.number ?? f.callsign} ${f.other?.icao ?? f.other?.iata}`;
const timeOf = (f: BoardFlight) => Date.parse(f.scheduled ?? f.revised ?? f.actual ?? "");
const same = (a: BoardFlight, b: BoardFlight) => keyOf(a) === keyOf(b) && !(Math.abs(timeOf(a) - timeOf(b)) > 12 * HOUR);

/** A new look-up over the flights of earlier ones: today's board grows with each. */
export function addLive(old: BoardFlight[], fresh: BoardFlight[], read: Span[]): BoardFlight[] {
  const known = new Map<string, BoardFlight[]>();
  for (const f of old) known.set(keyOf(f), [...(known.get(keyOf(f)) ?? []), f]);
  const replaced = new Set<BoardFlight>();
  const merged = fresh.map((f) => {
    const before = known.get(keyOf(f))?.find((x) => same(x, f));
    if (!before) return f;
    replaced.add(before);
    // AirLabs' free plan has no gates or aircraft: keep what AeroDataBox said.
    return { ...f, terminal: f.terminal ?? before.terminal, gate: f.gate ?? before.gate, checkIn: f.checkIn ?? before.checkIn, baggageBelt: f.baggageBelt ?? before.baggageBelt, aircraft: f.aircraft ?? before.aircraft, registration: f.registration ?? before.registration };
  });
  // Not in a stretch that was read again: no longer planned. AeroDataBox lists
  // more than AirLabs, so only itself can say that of its flights.
  const gone = (f: BoardFlight) => within(timeOf(f), read) && (f.source !== "aerodatabox" || fresh.some((x) => x.source === "aerodatabox"));
  return [...old.filter((f) => !replaced.has(f) && !gone(f)), ...merged];
}

/** Live flights, and the usual ones for the hours the live source was not asked about today. */
export function mergeUsual(live: BoardFlight[], covered: Span[], usual: BoardFlight[]): BoardFlight[] {
  const known = new Map<string, BoardFlight[]>();
  for (const f of live) known.set(keyOf(f), [...(known.get(keyOf(f)) ?? []), f]);
  return [...live, ...usual.filter((f) => !within(timeOf(f), covered) && !known.get(keyOf(f))?.some((x) => same(x, f)))];
}

export interface LookUp {
  /** The first time we want the flights of. */
  at: number;
  /** "first": nothing known yet, may use the last credits. */
  reason: "first" | "gap" | "weekday" | "check";
}

/**
 * Whether to spend credits on this direction, and for which time. Every
 * look-up should teach something: an hour we do not know, then this weekday.
 */
export function nextLookUp(k: { now: number; fetchedAt: number | null; covered: Span[]; ttl: number }): LookUp | null {
  if (k.fetchedAt === null) return { at: k.now, reason: "first" };
  const age = k.now - k.fetchedAt;
  if (age < k.ttl / 4) return null;
  const step = 10 * MINUTE;
  const firstUnknown = (hours: number, days: number[]) => {
    for (let t = k.now; t <= k.now + hours * HOUR; t += step) if (!days.some((d) => within(t - d * DAY, k.covered))) return t;
    return null;
  };
  const gap = firstUnknown(3, Array.from({ length: DAYS + 1 }, (_, i) => i));
  if (gap !== null) return { at: gap, reason: "gap" };
  const weekday = firstUnknown(3, [0, ...WEEKS]);
  if (weekday !== null) return age >= 2 * k.ttl ? { at: weekday, reason: "weekday" } : null;
  // All known: now and then, to notice a new timetable.
  return age >= 12 * k.ttl ? { at: k.now, reason: "check" } : null;
}

/** Where a time was in the source's list, to look there first the next time. */
export interface Hint {
  page: number;
  /** That time, before or after the moment of asking, in ms. */
  lead: number;
  /** How long a page lasts there, in ms. */
  length: number;
}

export function pageFor(hint: Hint | null | undefined, lead: number): number {
  if (!hint) return 0;
  // Pages differ in length: do not go further than half the way on one page's word.
  const far = (lead - hint.lead) / Math.max(hint.length, 5 * MINUTE);
  return Math.max(0, hint.page + Math.trunc(far * 0.8));
}
