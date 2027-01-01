import { CSV_COLUMNS, parseCsv, type ImportFlight } from "./dataio";
import { supabase } from "./supabase";
import { tracker } from "./tracker";
import { aircraftType } from "./volanta";

/**
 * Logbooks of other flight trackers, as Kronos Flight rows. A CSV is read by
 * the names of its columns, whichever tracker wrote it; when the ones that
 * matter are not recognised, the pilot points them out. X-Plane keeps a text
 * file, FsHub hands the flights over with the pilot's own access token.
 * Volanta's ZIP, with the tracks, is in volanta.ts.
 */

/** What a column can be. `date` and `duration` help to work out the times. */
export type Field = (typeof CSV_COLUMNS)[number] | "date" | "duration" | "distance_km" | "planned_route" | "notes";

/** The columns the pilot can point out. */
export const ASKED = [
  ["date", "Date"],
  ["departure_icao", "From"],
  ["arrival_icao", "To"],
  ["aircraft_icao", "Aircraft"],
] as const satisfies readonly (readonly [Field, string])[];

export interface Logbook {
  flights: ImportFlight[];
  problems: string[];
  /** The columns of the file, and which one is what. */
  header: string[];
  columns: Partial<Record<Field, number>>;
  /** No date or airports recognised: the pilot has to point them out. */
  unclear: boolean;
  /** 03/04/2024 can be April or March, and nothing in the file tells which. */
  ambiguous: boolean;
}

/** Header names, the best one first. Written as departure_time for "DepartureTime", "Departure Time" and "departure-time". */
const NAMES: Partial<Record<Field, string[]>> = {
  date: ["date", "flight_date", "date_utc", "day", "start_date", "departure_date"],
  started_at: ["started_at", "start", "started", "start_time"],
  block_off_at: ["block_off_at", "block_off", "off_block", "off_blocks", "off_block_time", "off_blocks_time", "block_off_time", "out", "departure_time", "dep_time", "time_departure", "std", "time_out"],
  takeoff_at: ["takeoff_at", "takeoff", "takeoff_time", "take_off", "take_off_time", "off"],
  landing_at: ["landing_at", "landing", "landing_time", "touchdown_time"],
  block_on_at: ["block_on_at", "block_on", "on_block", "on_blocks", "on_block_time", "on_blocks_time", "block_on_time", "in", "arrival_time", "arr_time", "destination_time", "time_arrival", "sta", "time_in"],
  ended_at: ["ended_at", "end", "ended", "end_time"],
  duration: ["duration", "duration_minutes", "duration_min", "flight_time", "block_time", "travel_time", "total_time", "flight_duration", "air_time", "hours", "time_enroute"],
  departure_icao: ["departure_icao", "departure_ident", "from", "origin", "departure", "dep", "origin_icao", "dep_icao", "departure_airport", "origin_airport", "from_icao", "airport_from", "dep_airport"],
  arrival_icao: ["arrival_icao", "destination_ident", "to", "destination", "arrival", "arr", "dest", "destination_icao", "arr_icao", "arrival_airport", "destination_airport", "to_icao", "airport_to", "arr_airport", "dest_icao"],
  aircraft_icao: ["aircraft_icao", "aircraft_type", "type", "ac_type", "aircraft_model", "model", "icao_type", "aircraft", "plane"],
  aircraft_title: ["aircraft_title", "aircraft_name", "aircraft_livery", "livery"],
  registration: ["registration", "aircraft_registration", "reg", "tail", "tail_number", "aircraft_reg", "tailnumber"],
  callsign: ["callsign", "call_sign", "atc_callsign"],
  flight_number: ["flight_number", "flightplan_number", "flight_no", "flight", "flightno", "flight_num"],
  distance_nm: ["distance_nm", "distance_flown", "distance", "dist", "distance_flown_nm", "nm"],
  distance_km: ["distance_km", "distance_flown_km", "km"],
  max_altitude_ft: ["max_altitude_ft", "max_altitude", "altitude_max"],
  fuel_used_kg: ["fuel_used_kg"],
  landing_rate_fpm: ["landing_rate_fpm", "landing_rate", "fpm", "touchdown_rate", "landing_vs", "vertical_speed_at_landing"],
  landing_g: ["landing_g", "g_force", "landing_g_force", "touchdown_g"],
  bounces: ["bounces"],
  paused_seconds: ["paused_seconds"],
  sim: ["sim", "simulator"],
  status: ["status"],
  planned_route: ["planned_route", "route", "route_string"],
  notes: ["notes", "remarks", "description", "comments", "comment"],
  id: ["id"],
};

const nameOf = (h: string) =>
  h
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface When {
  t: number;
  /** Only a day: the time of day is not in the file. */
  day: boolean;
}

const clockOf = (h: string | undefined, m: string | undefined, s: string | undefined, half?: string) => {
  const hour = half ? (Number(h) % 12) + (/p/i.test(half) ? 12 : 0) : Number(h ?? 0);
  return hour * HOUR + Number(m ?? 0) * 60_000 + Number(s ?? 0) * 1000;
};

/** A date, with or without a time; without a time zone it is UTC, as flight trackers write it. */
export function readWhen(v: string, dayFirst: boolean): When | null {
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ,]+(\d{1,2}):(\d\d)(?::(\d\d)(?:\.\d+)?)?)?\s*(Z|UTC|[+-]\d\d:?\d\d)?$/i.exec(v);
  let y, mo, d, time: number | null, zone: string | undefined;
  if (m) {
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    time = m[4] ? clockOf(m[4], m[5], m[6]) : null;
    zone = m[7];
  } else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d\d)(?:[T ,]+(\d{1,2}):(\d\d)(?::(\d\d)(?:\.\d+)?)?\s*([AP]M)?)?\s*(Z|UTC)?$/i.exec(v))) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    [d, mo] = dayFirst ? [a, b] : [b, a];
    y = Number(m[3]) + (m[3].length === 2 ? 2000 : 0);
    time = m[4] ? clockOf(m[4], m[5], m[6], m[7]) : null;
  } else {
    // "12 Mar 2024 10:05", and seconds or milliseconds since 1970.
    if (/^\d{10}$/.test(v)) return { t: Number(v) * 1000, day: false };
    if (/^\d{13}$/.test(v)) return { t: Number(v), day: false };
    if (!/[a-z]{3}/i.test(v) || !/\d{4}/.test(v)) return null;
    const t = Date.parse(/(z|utc|gmt|[+-]\d\d:?\d\d)\)?$/i.test(v) ? v : `${v} UTC`);
    return Number.isFinite(t) ? { t, day: !/\d:\d\d/.test(v) } : null;
  }
  const midnight = Date.UTC(y, mo - 1, d);
  if (new Date(midnight).getUTCMonth() !== mo - 1 || new Date(midnight).getUTCDate() !== d) return null;
  const z = /^([+-])(\d\d):?(\d\d)$/.exec(zone ?? "");
  const shift = z ? (z[1] === "-" ? 1 : -1) * (Number(z[2]) * HOUR + Number(z[3]) * 60_000) : 0;
  return { t: midnight + (time ?? 0) + shift, day: time === null };
}

/** "09:15", "9:15:30", "0915Z": the time of day in ms. */
function readClock(v: string): number | null {
  const m = /^(\d{1,2}):(\d\d)(?::(\d\d))?\s*(?:([AP]M)|z)?$/i.exec(v) ?? /^(\d\d)(\d\d)()\s*z?$/i.exec(v);
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? clockOf(m[1], m[2], m[3] || undefined, m[4]) : null;
}

/** "2:35", "2h 35m", "2.6" hours or "155" minutes, in ms. */
export function readDuration(v: string, column: string): number | null {
  let m = /^(\d{1,3}):(\d\d)(?::(\d\d))?$/.exec(v);
  if (m) return clockOf(m[1], m[2], m[3]);
  m = /^(?:(\d+)\s*h\w*)?\s*(?:(\d+)\s*m\w*)?$/i.exec(v);
  if (m && (m[1] || m[2])) return clockOf(m[1], m[2], undefined);
  const n = number(v);
  if (n === null || n < 0) return null;
  const hours = /hour/.test(column) || (!/min/.test(column) && /[.,]/.test(v));
  return n * (hours ? HOUR : 60_000);
}

function number(v: string): number | null {
  let s = v.replace(/[^\d.,-]/g, "");
  if (s.includes(",") && s.includes(".")) s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (/^-?\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, "");
  else s = s.replace(",", ".");
  return s && Number.isFinite(Number(s)) ? Number(s) : null;
}

/** "EHAM", "EHAM - Schiphol", "Amsterdam (AMS/EHAM)" or "AMS". */
export function readAirport(v: string): string | null {
  const s = v.trim();
  const inside = /\((?:[A-Z0-9]{3}\/)?([A-Z][A-Z0-9]{3})\)/.exec(s) ?? /^([A-Z][A-Z0-9]{3})\s*[-–,(/]/.exec(s);
  if (inside) return inside[1];
  const code = s.toUpperCase();
  return /^[A-Z0-9]{2,4}$/.test(code) || (/^[A-Z0-9-]{5,7}$/.test(code) && /\d/.test(code)) ? code : null;
}

function readSim(v: string): string {
  if (["msfs", "xplane", "replay", "other"].includes(v)) return v;
  if (/x-?plane|^xp ?\d/i.test(v)) return "xplane";
  return /msfs|fs ?20(20|24)|microsoft flight simulator(?! x| 200)/i.test(v) ? "msfs" : "other";
}

const cut = (v: string | undefined, max: number) => v?.trim().slice(0, max) || undefined;
const iso = (t: number | null | undefined) => (t == null ? undefined : new Date(t).toISOString());
const signed = (notes: string | undefined, source: string) => [notes?.trim().slice(0, 1900), `Imported from ${source}.`].filter(Boolean).join("\n");

/**
 * Flights of which only the day is known, one after the other from noon, in
 * the order of the file. The same file gives the same times again, so
 * importing it twice adds nothing.
 */
function spread(flights: ImportFlight[]) {
  const last = flights.length - 1;
  if (last > 0 && String(flights[0].started_at) > String(flights[last].started_at)) flights.reverse();
  const used = new Map<number, number>();
  for (const f of flights) {
    if (!f.dayOnly) continue;
    const day = Math.floor(Date.parse(String(f.started_at)) / DAY) * DAY;
    const length = Date.parse(String(f.ended_at)) - Date.parse(String(f.started_at));
    const at = used.get(day) ?? day + DAY / 2;
    f.started_at = iso(at);
    f.ended_at = iso(at + length);
    used.set(day, at + Math.max(length, 60_000));
  }
}

export interface CsvOptions {
  /** Columns the pilot pointed out (-1: not in the file). */
  columns?: Partial<Record<Field, number>>;
  dayFirst?: boolean;
  /** Which tracker the file comes from, for the note on each flight. */
  source?: string;
}

/** Flights from a CSV logbook; rows without a usable date are reported, not guessed. */
export function readCsvLogbook(text: string, opts: CsvOptions = {}): Logbook {
  const [header = [], ...rows] = parseCsv(text.replace(/^\uFEFF/, ""));
  const names = header.map(nameOf);
  const columns: Partial<Record<Field, number>> = {};
  for (const [field, options] of Object.entries(NAMES) as [Field, string[]][]) {
    const at = options.map((o) => names.indexOf(o)).find((i) => i >= 0);
    if (at !== undefined) columns[field] = at;
  }
  for (const [field, at] of Object.entries(opts.columns ?? {}) as [Field, number][]) {
    if (at < 0) delete columns[field];
    else columns[field] = at;
  }
  const has = (...fields: Field[]) => fields.some((f) => columns[f] !== undefined);
  const unclear = !has("date", "started_at", "block_off_at", "takeoff_at") || !has("departure_icao", "arrival_icao");
  const get = (r: string[], f: Field) => (columns[f] === undefined ? "" : (r[columns[f]!] ?? "").trim());

  // 31/12 or 12/31: one date past the twelfth settles it for the whole file.
  const TIMES: Field[] = ["date", "started_at", "block_off_at", "takeoff_at", "landing_at", "block_on_at", "ended_at"];
  let [slashed, dayFirst, monthFirst] = [false, false, false];
  for (const r of rows)
    for (const f of TIMES) {
      const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](?:\d{4}|\d\d)(?!\d)/.exec(get(r, f));
      if (!m) continue;
      slashed = true;
      if (Number(m[1]) > 12 || /^\d+\.\d+\./.test(m[0])) dayFirst = true;
      else if (Number(m[2]) > 12) monthFirst = true;
    }
  const ambiguous = slashed && !dayFirst && !monthFirst;
  const first = ambiguous ? (opts.dayFirst ?? true) : dayFirst;

  const source = names.includes("departure_ident") && names.includes("destination_ident") && names.includes("flightplan_number") ? "Little Navmap" : (opts.source ?? "a CSV logbook");
  const problems: string[] = [];
  const flights: ImportFlight[] = [];
  if (!unclear)
    rows.forEach((r, i) => {
      const day = readWhen(get(r, "date"), first);
      let before = day?.t ?? 0;
      // A time of day belongs to the date; earlier than the one before it is after midnight.
      const at = (f: Field): When | null => {
        const v = get(r, f);
        if (!v) return null;
        let w = readWhen(v, first);
        const clock = w ? null : readClock(v);
        if (clock !== null && day) {
          w = { t: Math.floor(day.t / DAY) * DAY + clock, day: false };
          while (w.t < before) w.t += DAY;
        }
        if (w && !w.day) before = w.t;
        return w;
      };
      const [begun, off, up, down, on, ended] = [at("started_at"), at("block_off_at"), at("takeoff_at"), at("landing_at"), at("block_on_at"), at("ended_at")];
      const exact = [begun, off, up].find((w) => w && !w.day);
      const start = exact ?? begun ?? off ?? up ?? day;
      if (!start) return problems.push(`Row ${i + 2}: no valid date.`);
      const length = columns.duration === undefined ? null : readDuration(get(r, "duration"), names[columns.duration]);
      const [from, to] = [readAirport(get(r, "departure_icao")), readAirport(get(r, "arrival_icao"))];
      if (!from && !to) return problems.push(`Row ${i + 2}: no airports.`);
      const time = (w: When | null) => (w && !w.day ? w.t : null);
      const end = Math.max(time(ended) ?? time(on) ?? time(down) ?? start.t + (length ?? 0), start.t);

      const type = get(r, "aircraft_icao");
      const title = get(r, "aircraft_title");
      const known = names.includes("aircraft_icao") && type.length <= 8 ? type.toUpperCase() : aircraftType(type || null, title || null);
      const km = number(get(r, "distance_km"));
      const rate = number(get(r, "landing_rate_fpm"));
      const status = get(r, "status").toLowerCase();
      const done = status === "aborted" || (!to && status !== "completed") ? "aborted" : "completed";
      const int = (f: Field) => {
        const n = number(get(r, f));
        return n === null ? undefined : Math.round(n);
      };
      const id = get(r, "id");
      flights.push({
        ...(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? { id: id.toLowerCase() } : {}),
        started_at: iso(start.t),
        block_off_at: iso(time(off)),
        takeoff_at: iso(time(up)),
        landing_at: iso(time(down)),
        block_on_at: iso(time(on)),
        ended_at: iso(end),
        dayOnly: start.day,
        status: done,
        phase: done === "completed" ? "arrived" : "preflight",
        sim: readSim(get(r, "sim")),
        departure_icao: from ?? undefined,
        arrival_icao: to ?? undefined,
        aircraft_icao: known ?? undefined,
        aircraft_title: cut(title || (known === type.toUpperCase() ? "" : type), 128),
        registration: cut(get(r, "registration").toUpperCase(), 16),
        callsign: cut(get(r, "callsign").toUpperCase(), 16),
        flight_number: cut(get(r, "flight_number").toUpperCase(), 16),
        distance_nm: number(get(r, "distance_nm")) ?? (km === null ? undefined : km / 1.852),
        max_altitude_ft: int("max_altitude_ft"),
        fuel_used_kg: number(get(r, "fuel_used_kg")) ?? undefined,
        // Some trackers write the rate of descent without a minus.
        landing_rate_fpm: rate ? -Math.round(Math.abs(rate)) || undefined : undefined,
        landing_g: number(get(r, "landing_g")) ?? undefined,
        bounces: int("bounces"),
        // Not a column to leave empty: absent when the file does not have it.
        ...(int("paused_seconds") ? { paused_seconds: Math.max(0, int("paused_seconds")!) } : {}),
        planned_route: get(r, "planned_route") || undefined,
        notes: signed(get(r, "notes"), source),
      });
    });
  spread(flights);
  return { flights, problems: rows.length ? problems : ["There are no flights in this file."], header, columns, unclear: unclear && rows.length > 0, ambiguous };
}

const XPLANE_ROW = /^2\s+(\d\d)(\d\d)(\d\d)\s+(\S+)\s+(\S+)\s+(\d+)\s+([\d.]+)\s+[\d.]+\s+[\d.]+\s+[\d.]+(?:\s+(\S+))?(?:\s+(\S.*))?$/;

export const isXPlaneLogbook = (text: string) => text.split(/\r?\n/).some((l) => XPLANE_ROW.test(l.trim()));

/** X-Plane's own logbook, "X-Plane Pilot.txt": the day, the airports, landings, hours, tail number and aircraft. */
export function readXPlaneLogbook(text: string): Logbook {
  const flights: ImportFlight[] = [];
  let still = 0;
  for (const line of text.split(/\r?\n/)) {
    const m = XPLANE_ROW.exec(line.trim());
    if (!m) continue;
    const start = Date.UTC(2000 + Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const hours = Number(m[7]);
    // Loaded and left again: X-Plane writes that down too.
    if (!hours) {
      still++;
      continue;
    }
    // Without a tail number only the aircraft is there.
    const [tail, model] = m[9] ? [m[8], m[9]] : [undefined, m[8]];
    const title = model?.replace(/_/g, " ").trim();
    const landings = Number(m[6]);
    flights.push({
      started_at: iso(start),
      ended_at: iso(start + hours * HOUR),
      dayOnly: true,
      status: landings ? "completed" : "aborted",
      phase: landings ? "arrived" : "preflight",
      sim: "xplane",
      departure_icao: readAirport(m[4]) ?? undefined,
      arrival_icao: readAirport(m[5]) ?? undefined,
      aircraft_icao: aircraftType(title?.replace(/^Car /, "") ?? null, title ?? null) ?? undefined,
      aircraft_title: cut(title, 128),
      registration: cut(tail?.replace(/_/g, " ").toUpperCase(), 16),
      notes: signed(landings > 1 ? `${landings} landings` : undefined, "X-Plane"),
    });
  }
  spread(flights);
  return { flights, problems: still ? [`${still} ${still === 1 ? "entry" : "entries"} without flying time.`] : [], header: [], columns: {}, unclear: false, ambiguous: false };
}

// ---------------------------------------------------------------------------
// FsHub

interface HubEnd {
  icao: string | null;
  time: string | null;
}
export interface HubFlight {
  id: number;
  aircraft: { icao: string | null; name: string | null; ac_reg?: string | null; user_conf?: { tail?: string | null; icao?: string | null } | null } | null;
  plan: { callsign?: string | null; cruise_lvl?: number | null; route?: string | null } | null;
  landing_rate: number | null;
  distance: { nm: number | null } | null;
  max: { alt: number | null } | null;
  departure: HubEnd | null;
  arrival: HubEnd | null;
}

export function fromFsHub(f: HubFlight): ImportFlight | null {
  const [up, down] = [f.departure?.time, f.arrival?.time].map((t) => (t ? Date.parse(t.replace(/(\.\d{3})\d+/, "$1")) : NaN));
  const start = Number.isFinite(up) ? up : down;
  if (!Number.isFinite(start)) return null;
  const flown = Number.isFinite(up) && Number.isFinite(down);
  const type = f.aircraft?.user_conf?.icao || f.aircraft?.icao || null;
  return {
    started_at: iso(start),
    takeoff_at: Number.isFinite(up) ? iso(up) : undefined,
    landing_at: Number.isFinite(down) ? iso(down) : undefined,
    ended_at: iso(Number.isFinite(down) ? Math.max(down, start) : start),
    status: flown ? "completed" : "aborted",
    phase: flown ? "arrived" : "preflight",
    sim: "other",
    departure_icao: readAirport(f.departure?.icao ?? "") ?? undefined,
    arrival_icao: readAirport(f.arrival?.icao ?? "") ?? undefined,
    aircraft_icao: aircraftType(type, f.aircraft?.name ?? null) ?? undefined,
    aircraft_title: cut(f.aircraft?.name ?? undefined, 128),
    registration: cut((f.aircraft?.ac_reg || f.aircraft?.user_conf?.tail || "").toUpperCase(), 16),
    callsign: cut(f.plan?.callsign?.toUpperCase(), 16),
    planned_route: f.plan?.route || undefined,
    distance_nm: f.distance?.nm || undefined,
    max_altitude_ft: f.max?.alt ? Math.round(f.max.alt) : undefined,
    landing_rate_fpm: f.landing_rate ? -Math.round(Math.abs(f.landing_rate)) || undefined : undefined,
    notes: signed(undefined, "FsHub"),
  };
}

/** Every flight of the pilot this access token belongs to. The token is used for this and not kept. */
export async function readFsHub(token: string, progress: (text: string) => void): Promise<Logbook> {
  progress("Asking FsHub…");
  const me = (await tracker.fshub("user", token)) as { data: { id: number } };
  const flights: ImportFlight[] = [];
  let [cursor, left] = [0, 0];
  for (;;) {
    const page = (await tracker.fshub(`pilot/${me.data.id}/flight?limit=100&cursor=${cursor}`, token)) as { data: HubFlight[]; meta?: { cursor?: { next?: number | null } } };
    for (const f of page.data) {
      const row = fromFsHub(f);
      if (row) flights.push(row);
      else left++;
    }
    progress(`Reading your FsHub flights… ${flights.length}`);
    const next = page.meta?.cursor?.next ?? 0;
    if (!page.data.length || next <= cursor) break;
    cursor = next;
  }
  return { flights, problems: left ? [`${left} ${left === 1 ? "flight" : "flights"} without a time.`] : [], header: [], columns: {}, unclear: false, ambiguous: false };
}

// ---------------------------------------------------------------------------

const nm = (a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) => {
  const r = Math.PI / 180;
  const h = Math.sin(((b.latitude - a.latitude) * r) / 2) ** 2 + Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin(((b.longitude - a.longitude) * r) / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.sqrt(h));
};

/** ICAO codes for airports written as AMS, and the distance between the airports where the logbook has none. */
export async function completeFlights(flights: ImportFlight[]) {
  type Place = { ident: string; iata_code: string | null; latitude: number; longitude: number };
  const find = async (column: "ident" | "iata_code", codes: string[]) => {
    const out = new Map<string, Place>();
    for (let i = 0; i < codes.length; i += 200) {
      const { data, error } = await supabase.from("airports").select("ident, iata_code, latitude, longitude").in(column, codes.slice(i, i + 200));
      if (error) throw new Error(error.message);
      for (const a of data as Place[]) out.set(a[column]!, a);
    }
    return out;
  };
  const codes = [...new Set(flights.flatMap((f) => [f.departure_icao, f.arrival_icao]).filter((c): c is string => typeof c === "string"))];
  const places = await find("ident", codes);
  const short = codes.filter((c) => !places.has(c) && /^[A-Z]{3}$/.test(c));
  if (short.length) for (const [code, a] of await find("iata_code", short)) places.set(code, a);
  for (const f of flights) {
    const [a, b] = [places.get(String(f.departure_icao)), places.get(String(f.arrival_icao))];
    if (a) f.departure_icao = a.ident;
    if (b) f.arrival_icao = b.ident;
    if (!f.distance_nm && a && b && f.status === "completed") f.distance_nm = Math.round(nm(a, b) * 10) / 10;
  }
}
