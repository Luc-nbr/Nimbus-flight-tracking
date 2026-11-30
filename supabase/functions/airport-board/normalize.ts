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
  source: "aerodatabox" | "opensky";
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

/** One AeroDataBox AirportFlightContract (withLeg=false: `movement` is this airport, `movement.airport` the other end). */
export function fromAeroDataBox(f: Any): BoardFlight {
  const m = f.movement ?? f.departure ?? f.arrival ?? {};
  const other = m.airport ?? null;
  return {
    number: f.number ?? null,
    callsign: f.callSign ?? null,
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
  };
}

export function parseAeroDataBox(body: Any): Record<Direction, BoardFlight[]> {
  return {
    departures: (body?.departures ?? []).map(fromAeroDataBox),
    arrivals: (body?.arrivals ?? []).map(fromAeroDataBox),
  };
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

const timeOf = (f: BoardFlight) => f.revised ?? f.scheduled ?? f.actual ?? "";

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
