// Pure conversion of AeroDataBox and OpenSky responses into one board format.
// No Deno or Node APIs here, so the same file is unit-tested with Node.

export type Direction = "departures" | "arrivals";

export interface BoardAirport {
  icao: string | null;
  iata: string | null;
  name: string | null;
  city: string | null;
}

export interface BoardFlight {
  number: string | null;
  callsign: string | null;
  airline: string | null;
  /** Destination for departures, origin for arrivals. */
  other: BoardAirport | null;
  /** Times are ISO UTC strings. */
  scheduled: string | null;
  revised: string | null;
  actual: string | null;
  terminal: string | null;
  gate: string | null;
  checkIn: string | null;
  baggageBelt: string | null;
  aircraft: string | null;
  registration: string | null;
  status: string | null;
  isCargo: boolean;
  /** "timetable": not live, but usual at this hour (see timetable.ts). */
  source: "aerodatabox" | "airlabs" | "opensky" | "timetable";
  /** Scheduled time at the other airport. */
  otherScheduled?: string | null;
  /** The same as a wall-clock time there, until its time zone is known. */
  otherLocal?: string | null;
}

/** AeroDataBox "Z" times look like "2026-11-30 20:05Z"; make them ISO. */
export function adbTime(t?: { utc?: string | null } | null): string | null {
  if (!t?.utc) return null;
  const s = t.utc.trim().replace(" ", "T");
  const d = new Date(s.endsWith("Z") ? s : `${s}Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// deno-lint-ignore no-explicit-any
type Any = any;

/**
 * The number as sold, without spaces, the same from every source. KLM Cityhopper
 * is listed as WA1659 / KLC1659, but sold and flown as KL1659 / KLM1659.
 */
const asSold = (number: Any): string | null => (number ? String(number).replace(/\s+/g, "").replace(/^WA(?=\d)/i, "KL") : null);
const asFlown = (callsign: Any): string | null => (callsign ? String(callsign).trim().replace(/^KLC(?=\d)/i, "KLM") : null);

/**
 * One AeroDataBox AirportFlightContract. withLeg=true: `departure` and `arrival`.
 * withLeg=false: `movement` is this airport, `movement.airport` the other end.
 */
export function fromAeroDataBox(f: Any, direction: Direction): BoardFlight {
  const [here, there] = direction === "departures" ? [f.departure, f.arrival] : [f.arrival, f.departure];
  const m = f.movement ?? here ?? {};
  const other = (f.movement ? m.airport : there?.airport) ?? null;
  return {
    number: asSold(f.number),
    callsign: asFlown(f.callSign),
    airline: f.airline?.name ?? null,
    other: other
      ? { icao: other.icao ?? null, iata: other.iata ?? null, name: other.name ?? other.shortName ?? null, city: other.municipalityName ?? null }
      : null,
    scheduled: adbTime(m.scheduledTime),
    revised: adbTime(m.revisedTime) ?? adbTime(m.predictedTime),
    actual: adbTime(m.runwayTime),
    terminal: m.terminal ?? null,
    gate: m.gate ?? null,
    checkIn: m.checkInDesk ?? null,
    baggageBelt: m.baggageBelt ?? null,
    aircraft: f.aircraft?.model ?? null,
    registration: f.aircraft?.reg ?? null,
    status: f.status ?? null,
    isCargo: Boolean(f.isCargo),
    source: "aerodatabox",
    otherScheduled: f.movement ? null : adbTime(there?.scheduledTime),
  };
}

export function parseAeroDataBox(body: Any): Record<Direction, BoardFlight[]> {
  return {
    departures: (body?.departures ?? []).map((f: Any) => fromAeroDataBox(f, "departures")),
    arrivals: (body?.arrivals ?? []).map((f: Any) => fromAeroDataBox(f, "arrivals")),
  };
}

/** An old look-up still knows gates and cancellations, but not who is boarding now. */
export function withoutOldStatus(list: BoardFlight[]): BoardFlight[] {
  return list.map((f) => (f.source === "timetable" || !f.status || /^(Cancel|Divert)/.test(f.status) ? f : { ...f, status: null }));
}

/** OpenSky /flights/departure|arrival item: actual flights seen by ADS-B. */
export function fromOpenSky(f: Any, direction: Direction): BoardFlight {
  const otherIcao = direction === "departures" ? f.estArrivalAirport : f.estDepartureAirport;
  const seen = direction === "departures" ? f.firstSeen : f.lastSeen;
  const callsign = typeof f.callsign === "string" ? f.callsign.trim() || null : null;
  return {
    number: null,
    callsign,
    airline: null,
    other: otherIcao ? { icao: otherIcao, iata: null, name: null, city: null } : null,
    scheduled: null,
    revised: null,
    actual: typeof seen === "number" ? new Date(seen * 1000).toISOString() : null,
    terminal: null,
    gate: null,
    checkIn: null,
    baggageBelt: null,
    aircraft: null,
    registration: null,
    status: direction === "departures" ? "Departed" : "Arrived",
    isCargo: false,
    source: "opensky",
  };
}

const zones = new Map<string, Intl.DateTimeFormat | null>();
/** One formatter per time zone: making them is slow. Null for an unknown zone. */
function formatter(timeZone: string): Intl.DateTimeFormat | null {
  let fmt = zones.get(timeZone);
  if (fmt === undefined) {
    try {
      fmt = new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
    } catch {
      fmt = null;
    }
    zones.set(timeZone, fmt);
  }
  return fmt;
}

/** How far a time zone is ahead of UTC at a moment, in ms; 0 for an unknown zone. */
export function zoneOffset(t: number, timeZone: string): number {
  const fmt = formatter(timeZone);
  if (!fmt) return 0;
  const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000;
}

/**
 * Wall-clock time in an IANA time zone ("2026-11-30 21:05") to ISO UTC.
 * Uses Intl only, so it runs the same in Deno and Node.
 */
export function localToUtc(local: string | null | undefined, timeZone: string | null | undefined): string | null {
  const m = local?.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m || !timeZone) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map((v) => Number(v ?? 0));
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  if (!formatter(timeZone)) return null; // unknown time zone
  // Two passes settle the offset, also right after a DST switch.
  let t = wall - zoneOffset(wall, timeZone);
  t = wall - zoneOffset(t, timeZone);
  return new Date(t).toISOString();
}

/** One AirLabs time: prefer the UTC string, then the UNIX timestamp, then local time in the board airport's zone. */
function airLabsTime(f: Any, key: string, timeZone: string | null): string | null {
  const utc = f[`${key}_utc`];
  if (typeof utc === "string" && utc) return localToUtc(utc, "UTC");
  const ts = f[`${key}_ts`];
  if (typeof ts === "number") return new Date(ts * 1000).toISOString();
  return localToUtc(f[key], timeZone);
}

/** AirLabs status (scheduled, active, landed, cancelled) in the board's status vocabulary. */
function airLabsStatus(f: Any, direction: Direction): string | null {
  const delay = Number(direction === "departures" ? f.dep_delayed ?? f.delayed : f.arr_delayed ?? f.delayed);
  switch (f.status) {
    case "cancelled":
      return "Canceled";
    case "landed":
      return direction === "departures" ? "Departed" : "Arrived";
    case "active":
      return direction === "departures" ? "Departed" : "EnRoute";
    default:
      return delay > 0 ? "Delayed" : null;
  }
}

/**
 * One AirLabs /schedules item. `timeZone` is the board airport's zone, used only when
 * AirLabs sends local times alone (the free plan's fields).
 */
export function fromAirLabs(f: Any, direction: Direction, timeZone: string | null): BoardFlight {
  const here = direction === "departures" ? "dep" : "arr";
  const there = direction === "departures" ? "arr" : "dep";
  const number = f.flight_iata ?? (f.airline_iata && f.flight_number ? `${f.airline_iata}${f.flight_number}` : null);
  const otherIcao = f[`${there}_icao`] ?? null;
  const otherIata = f[`${there}_iata`] ?? null;
  return {
    number: asSold(number),
    callsign: asFlown(f.flight_icao),
    airline: null,
    other: otherIcao || otherIata ? { icao: otherIcao, iata: otherIata, name: null, city: null } : null,
    scheduled: airLabsTime(f, `${here}_time`, timeZone),
    revised: airLabsTime(f, `${here}_estimated`, timeZone),
    actual: airLabsTime(f, `${here}_actual`, timeZone),
    terminal: f[`${here}_terminal`] ?? null,
    gate: f[`${here}_gate`] ?? null,
    checkIn: null,
    baggageBelt: direction === "arrivals" ? f.arr_baggage ?? null : null,
    aircraft: f.aircraft_icao ?? null,
    registration: f.reg_number ?? null,
    status: airLabsStatus(f, direction),
    isCargo: false,
    source: "airlabs",
    otherScheduled: airLabsTime(f, `${there}_time`, null),
    otherLocal: f[`${there}_time`] ?? null,
  };
}

/** AirLabs answers with a bare array or with { response: [...] }; codeshare entries are dropped. */
export function parseAirLabs(body: Any, direction: Direction, timeZone: string | null): BoardFlight[] {
  const items: Any[] = Array.isArray(body) ? body : Array.isArray(body?.response) ? body.response : [];
  return items.filter((f) => !f?.cs_flight_iata && !f?.cs_flight_number).map((f) => fromAirLabs(f, direction, timeZone));
}

const timeOf = (f: BoardFlight) => f.revised ?? f.scheduled ?? f.actual ?? "";

/** Flights whose most relevant time is at or after `since` (flights without a time are kept). */
export function since(list: BoardFlight[], since: Date): BoardFlight[] {
  const cut = since.toISOString();
  return list.filter((f) => {
    const t = f.actual ?? f.revised ?? f.scheduled;
    return !t || t >= cut;
  });
}

/** Sort by the most relevant time; drop codeshare duplicates of the same callsign and time. */
export function tidy(list: BoardFlight[]): BoardFlight[] {
  const seen = new Set<string>();
  return [...list]
    .sort((a, b) => timeOf(a).localeCompare(timeOf(b)))
    .filter((f) => {
      const key = `${f.callsign ?? f.number}|${timeOf(f)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
