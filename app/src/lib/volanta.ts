import { toIcaoType } from "./aircraftTypes";
import type { ZipEntry } from "./zip";

/**
 * Volanta's data export: a ZIP with one JSON file per flight
 * (volanta-export/flights/<id>.data) and account.data. Times are UTC (often
 * without a Z), coordinates are text ("48° 21' 21.41\" N"), altitudes feet,
 * fuel kilograms, durations seconds, pitch nose-up negative as MSFS gives it.
 * Screenshots are not in the ZIP: it only holds their names.
 */

type Row = Record<string, unknown>;

interface VPoint {
  time: string;
  parallel: string;
  meridian: string;
  altitude: number;
  altitude_agl: number | null;
  groundspeed: number;
  vertical_speed: number;
  heading_true: number;
  is_on_ground: boolean;
  position_type?: string;
}

interface VEvent {
  time: string;
  landingRate?: number;
  gForce?: number;
  pitch?: number;
  roll?: number;
  groundSpeed?: number;
  latitude?: number;
  longitude?: number;
  isHidden?: boolean;
}

interface VFlight {
  reference: string;
  state: string;
  creation_date: string;
  off_blocks_time: string | null;
  gate_arrival_time: string | null;
  source_icao: string | null;
  target_icao: string | null;
  alternate_icao: string | null;
  has_diverted?: boolean;
  aircraft_registration: string | null;
  aircraft_icao: string | null;
  aircraft_name: string | null;
  aircraft_path: string | null;
  aircraft_call: string | null;
  service_number: string | null;
  air_route: string | null;
  planned_altitude: number | null;
  passengers: number | null;
  cargo: number | null;
  fuel_used: number | null;
  distance_flown_in_nautical_miles: number | null;
  description: string | null;
  network_type: string | null;
  tags?: string[];
  images?: unknown[];
  flight_saves?: { sim_abbr?: string }[];
  track_points?: VPoint[];
  event_list?: VEvent[];
}

export interface VolantaFlight extends Row {
  id: string;
  /** Read again from the ZIP when this flight is imported. */
  details: () => Promise<{ events: Row[]; positions: Row[] }>;
}

export interface VolantaExport {
  completed: VolantaFlight[];
  /** Cancelled in Volanta, but with a recorded track. */
  cancelled: VolantaFlight[];
  /** Planned or cancelled before anything was recorded: nothing to import. */
  empty: number;
  /** Files that could not be read. */
  unreadable: number;
  withTrack: number;
  screenshots: number;
  profile: { simbrief_username?: string; vatsim_cid?: string; ivao_vid?: string };
}

const FLIGHT_FILE = /(^|\/)flights\/[^/]+\.(data|json)$/i;
const ACCOUNT_FILE = /(^|\/)account\.(data|json)$/i;

export const isVolantaExport = (entries: ZipEntry[]) => entries.some((e) => FLIGHT_FILE.test(e.name)) || entries.some((e) => /volanta/i.test(e.name) && ACCOUNT_FILE.test(e.name));

/** Milliseconds; Volanta writes UTC with or without a Z, with up to 7 decimals. */
export function utc(s: string | null | undefined): number | null {
  if (!s) return null;
  const iso = s.replace(/(\.\d{3})\d+/, "$1");
  const t = Date.parse(/(z|[+-]\d\d:?\d\d)$/i.test(iso) ? iso : `${iso}Z`);
  return Number.isFinite(t) ? t : null;
}

/** Degrees from "48° 21' 21.41\" N" (or a plain number). */
export function degrees(s: string | number | null | undefined): number | null {
  if (typeof s === "number") return Number.isFinite(s) ? s : null;
  if (!s) return null;
  const m = /^\s*(\d+(?:[.,]\d+)?)°\s*(?:(\d+(?:[.,]\d+)?)['′]\s*)?(?:(\d+(?:[.,]\d+)?)["″]\s*)?([NSEW])\s*$/i.exec(s);
  if (!m) return s.trim() !== "" && Number.isFinite(Number(s)) ? Number(s) : null;
  const n = (x: string | undefined) => (x ? Number(x.replace(",", ".")) : 0);
  const v = n(m[1]) + n(m[2]) / 60 + n(m[3]) / 3600;
  return /[SW]/i.test(m[4]) ? -v : v;
}

const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());
const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const int = (x: unknown): number | null => {
  const n = num(x);
  return n === null ? null : Math.round(n);
};
const round = (x: unknown, d: number): number | null => {
  const n = num(x);
  return n === null ? null : Math.round(n * 10 ** d) / 10 ** d;
};
const text = (s: string | null | undefined, max: number) => s?.trim().slice(0, max) || null;
const icao = (s: string | null | undefined) => {
  const v = s?.trim().toUpperCase();
  return v && /^[A-Z0-9-]{2,7}$/.test(v) ? v : null;
};

interface Point {
  t: number;
  lat: number;
  lon: number;
  alt: number;
  agl: number | null;
  gs: number | null;
  vs: number | null;
  hdg: number | null;
  ground: boolean;
}

/** The track in time order, without the walking pilot, 0/0 positions and minutes of standing still. */
function track(f: VFlight): Point[] {
  const all: Point[] = [];
  for (const p of f.track_points ?? []) {
    if (p.position_type === "Avatar") continue;
    const t = utc(p.time);
    const lat = degrees(p.parallel);
    const lon = degrees(p.meridian);
    const alt = int(p.altitude);
    if (t === null || lat === null || lon === null || alt === null) continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (Math.abs(lat) < 0.1 && Math.abs(lon) < 0.1)) continue;
    all.push({ t, lat, lon, alt, agl: int(p.altitude_agl), gs: round(p.groundspeed, 1), vs: int(p.vertical_speed), hdg: round(p.heading_true, 1), ground: Boolean(p.is_on_ground) });
  }
  all.sort((a, b) => a.t - b.t);
  const parked = (p: Point | undefined) => Boolean(p?.ground && (p.gs ?? 0) < 0.5);
  return all.filter((p, i) => i === 0 || i === all.length - 1 || !(parked(all[i - 1]) && parked(p) && parked(all[i + 1])));
}

/** Touchdowns this soon after the previous one are bounces (as the recorder counts them). */
const BOUNCE_MS = 15_000;
/** Faster than this is a crash or a position jump, not a landing rate. */
const CRASH_FPM = -5000;

interface Landing {
  t: number;
  rate: number | null;
  e: VEvent;
  bounces: { t: number; rate: number | null; e: VEvent }[];
}

/** Moments the track goes from the air to the ground. */
const touchdowns = (pts: Point[]) => pts.filter((p, i) => i > 0 && p.ground && !pts[i - 1].ground).map((p) => p.t);

/**
 * Landing events carry another clock than the track, up to minutes apart but
 * the same for a whole flight: how far the events run ahead of the track.
 */
function clockSkew(times: number[], downs: number[]): number {
  const diffs = times
    .map((t) => downs.map((d) => t - d).reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a), Infinity))
    .filter((d) => Math.abs(d) < 5 * 60_000)
    .sort((a, b) => a - b);
  const mid = diffs[diffs.length >> 1] ?? 0;
  // Within the track's own 10 second steps the event is the more exact one.
  return Math.abs(mid) > 20_000 ? mid : 0;
}

/** Volanta logs every contact with the ground, also when the aircraft is put on the runway at the start. */
function landings(f: VFlight, takeoff: number | null, pts: Point[]): Landing[] {
  const out: Landing[] = [];
  const contacts = (f.event_list ?? [])
    .filter((e) => typeof e.landingRate === "number" && !e.isHidden)
    .map((e) => ({ t: utc(e.time), rate: (e.landingRate ?? 0) < 0 && (e.landingRate ?? 0) > CRASH_FPM ? Math.round(e.landingRate!) || null : null, e }))
    .filter((c): c is { t: number; rate: number | null; e: VEvent } => c.t !== null)
    .sort((a, b) => a.t - b.t);
  const skew = clockSkew(contacts.map((c) => c.t), touchdowns(pts));
  for (const c of contacts) c.t -= skew;
  const startsAirborne = Boolean(pts.length && !pts[0].ground);
  let last = -Infinity;
  for (const c of contacts) {
    if (takeoff === null ? !startsAirborne : c.t < takeoff) continue;
    const prev = out[out.length - 1];
    if (prev && c.t - last < BOUNCE_MS) prev.bounces.push(c);
    else out.push({ ...c, bounces: [] });
    last = c.t;
  }
  return out;
}

/** The first real lift-off: in the air at two points in a row, or clearly above the ground. */
function liftoff(pts: Point[]): { before: number; at: number } | null {
  for (let i = 1; i < pts.length; i++) {
    if (!pts[i - 1].ground || pts[i].ground) continue;
    if ((pts[i + 1] && !pts[i + 1].ground) || (pts[i].agl ?? 0) > 50) return { before: pts[i - 1].t, at: pts[i].t };
  }
  return null;
}

const CLEAN_TYPES: [RegExp, string][] = [
  [/^MD-?11F?$/, "MD11"], [/PHENOM ?300/, "E55P"], [/PHENOM ?100/, "E50P"], [/CARAVAN/, "C208"], [/HA-?420|HONDAJET/, "HDJT"], [/TWIN OTTER|DHC-?6/, "DHC6"],
  [/ISLANDER/, "BN2P"], [/COMANCHE/, "PA24"], [/MODEL 407|BELL 407/, "B407"], [/CABRI/, "G2CA"], [/^72-?[2-6]00$/, "AT76"], [/^42-?[2-6]00$/, "AT46"], [/A320-2[57]1/, "A20N"], [/CRJ-?550/, "CRJ7"],
  [/A-?300-?600|A306|A-?300/, "A306"], [/727/, "B722"], [/FOKKER F-?28/, "F28"], [/KING ?AIR.*350/, "B350"], [/DA-?40/, "DA40"], [/DA-?42/, "DA42"], [/\bCJ4\b/, "C25C"], [/C750/, "C750"], [/SR-?22T/, "S22T"], [/SR-?22/, "SR22"], [/H145/, "EC45"], [/CESSNA.*152/, "C152"], [/CESSNA.*172|SKYHAWK/, "C172"], [/CESSNA.*182|SKYLANE/, "C182"], [/BARON/, "BE58"], [/BONANZA/, "BE36"],
];

/** Volanta often keeps the simulator's own name for the type ("ATCCOMACMODELA320", "72-600"). */
export function aircraftType(raw: string | null, name: string | null): string | null {
  const v = (raw ?? "").trim().toUpperCase().replace(/^\$+:?/, "").replace(/^ATCCOM[ ._]?AC[ ._]?MODEL[ ._]?/, "").replace(/\.0\.TEXT$/, "");
  // Families ("A330") and add-on names are no designators: the livery's name often says which one it is.
  const family = /^(A300|A3[3458]0|B7[2456789]7|DHC\d|JET)$/.test(v);
  if (/^[A-Z][A-Z0-9]{1,3}$/.test(v) && !family) return v;
  for (const s of family ? [(name ?? "").toUpperCase(), v === "JET" ? "" : v] : [v, (name ?? "").toUpperCase()]) {
    if (!s) continue;
    for (const [re, code] of CLEAN_TYPES) if (re.test(s)) return code;
    const known = toIcaoType(s);
    if (known) return known;
  }
  return null;
}

/** What the files say about the simulator: X-Plane aircraft are .acf files, saves name the simulator. */
function simOf(f: VFlight): "msfs" | "xplane" | null {
  const save = f.flight_saves?.find((s) => s.sim_abbr)?.sim_abbr?.toLowerCase() ?? "";
  if (/xp|x-?plane/.test(save) || /\.acf$/i.test(f.aircraft_path ?? "")) return "xplane";
  if (/msfs|fs20/.test(save) || /^(ATCCOM|\$\$|TT):?/i.test(f.aircraft_path ?? "") || /asobo|microsoft/i.test(f.aircraft_path ?? "")) return "msfs";
  return null;
}

function notes(f: VFlight): string {
  const facts = [
    f.passengers ? `${f.passengers} passengers` : null,
    f.cargo ? `${Math.round(f.cargo).toLocaleString("en-GB")} kg cargo` : null,
    f.alternate_icao ? `alternate ${f.alternate_icao}` : null,
    f.has_diverted ? "diverted" : null,
    f.network_type && f.network_type !== "Volanta" && f.network_type !== "None" ? `flown on ${f.network_type}` : null,
  ].filter(Boolean);
  return [f.description?.trim(), facts.join(" · "), f.tags?.length ? `Tags: ${f.tags.join(", ")}` : null, "Imported from Volanta."].filter(Boolean).join("\n").slice(0, 2000);
}

/** One Volanta flight as a Kronos Flight row, with its events and track; null when nothing was recorded. */
export function convertFlight(f: VFlight): { row: Row & { id: string }; events: Row[]; positions: Row[]; completed: boolean; sim: "msfs" | "xplane" | null } | null {
  const pts = track(f);
  const completed = f.state === "Completed";
  const offBlocks = utc(f.off_blocks_time);
  if (pts.length < 2 && !(completed && offBlocks !== null)) return null;
  const lift = liftoff(pts);
  const blockOff = offBlocks !== null && lift ? Math.min(offBlocks, lift.before) : offBlocks;

  const created = utc(f.creation_date);
  const started = Math.min(...[pts[0]?.t, blockOff].filter((t): t is number => t != null));
  const start = Number.isFinite(started) ? started : created;
  if (start === null) return null;
  const downs = landings(f, lift?.before ?? null, pts);
  const down = downs[downs.length - 1];
  // No landing event: the last time the track goes from air to ground.
  const landing = down?.t ?? touchdowns(pts).filter((t) => !lift || t > lift.at).at(-1) ?? null;
  // Down again before the next track point: it left the ground at the point before.
  const takeoff = lift ? (downs[0] && downs[0].t < lift.at ? lift.before : lift.at) : null;
  const lastPt = pts.at(-1);
  // Volanta sometimes gives a gate time from halfway the flight: then the end of the track.
  const gate = utc(f.gate_arrival_time);
  const blockOn = gate !== null && landing !== null && gate < landing ? Math.max(landing, lastPt?.ground ? lastPt.t : landing) : gate;
  const end = Math.max(...[blockOn, landing, lastPt?.t, start].filter((t): t is number => t != null));
  const from = icao(f.source_icao);
  const to = icao(f.target_icao);
  const pitch = (e: VEvent) => (num(e.pitch) === null ? null : round(-e.pitch!, 1));

  const row: Row & { id: string } = {
    id: f.reference.toLowerCase(),
    status: completed ? "completed" : "aborted",
    phase: completed ? "arrived" : "preflight",
    aircraft_title: text(f.aircraft_name, 128),
    aircraft_icao: aircraftType(f.aircraft_icao, f.aircraft_name),
    registration: /^[A-Z0-9][A-Z0-9 -]{1,9}$/i.test(f.aircraft_registration ?? "") ? f.aircraft_registration!.trim().toUpperCase() : null,
    callsign: text(f.aircraft_call, 16)?.toUpperCase() ?? null,
    flight_number: text(f.service_number, 16)?.toUpperCase() ?? null,
    departure_icao: from,
    // A cancelled flight never got there.
    arrival_icao: completed ? to : null,
    planned_departure_icao: from,
    planned_arrival_icao: to,
    planned_route: text(f.air_route, 4000),
    planned_cruise_ft: f.planned_altitude ? int(f.planned_altitude) : null,
    started_at: iso(start),
    block_off_at: iso(blockOff),
    takeoff_at: iso(takeoff),
    landing_at: iso(landing),
    block_on_at: iso(blockOn),
    ended_at: iso(end),
    distance_nm: Math.max(0, round(f.distance_flown_in_nautical_miles, 1) ?? 0),
    max_altitude_ft: Math.max(0, ...pts.map((p) => p.alt)),
    fuel_used_kg: (f.fuel_used ?? 0) > 0 ? round(f.fuel_used, 1) : null,
    landing_rate_fpm: down?.rate ?? null,
    landing_g: down?.rate ? round(down.e.gForce, 2) : null,
    landing_pitch_deg: down?.rate ? pitch(down.e) : null,
    landing_bank_deg: down?.rate ? round(down.e.roll, 1) : null,
    landing_speed_kt: down?.rate ? int(down.e.groundSpeed) : null,
    bounces: down?.bounces.length ?? 0,
    latitude: lastPt?.lat ?? null,
    longitude: lastPt?.lon ?? null,
    notes: notes(f),
  };

  const events: Row[] = [];
  const add = (t: number | null, type: string, data: Row = {}, lat: unknown = null, lon: unknown = null) => {
    if (t === null) return;
    const near = num(lat) === null && pts.length ? pts.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)) : null;
    events.push({ occurred_at: iso(t), type, data, latitude: num(lat) ?? near?.lat ?? null, longitude: num(lon) ?? near?.lon ?? null });
  };
  add(start, "flight_started");
  add(blockOff, "block_off");
  add(takeoff, "takeoff");
  for (const d of downs) {
    add(
      d.t,
      "touchdown",
      d.rate === null ? {} : { verticalSpeedFpm: d.rate, gForce: round(d.e.gForce, 2), pitchDeg: pitch(d.e), bankDeg: round(d.e.roll, 1), speedKt: int(d.e.groundSpeed) },
      d.e.latitude,
      d.e.longitude,
    );
    d.bounces.forEach((b, i) => add(b.t, "bounce", { verticalSpeedFpm: b.rate, number: i + 1 }, b.e.latitude, b.e.longitude));
  }
  if (!downs.length) add(landing, "touchdown");
  add(blockOn, "block_on");
  add(end, completed ? "flight_completed" : "flight_aborted");
  const order = ["flight_started", "block_off", "takeoff", "touchdown", "bounce", "block_on", "flight_completed", "flight_aborted"];
  events.sort((a, b) => String(a.occurred_at).localeCompare(String(b.occurred_at)) || order.indexOf(String(a.type)) - order.indexOf(String(b.type)));

  const positions = pts.map((p) => ({
    recorded_at: iso(p.t),
    latitude: Math.round(p.lat * 1e6) / 1e6,
    longitude: Math.round(p.lon * 1e6) / 1e6,
    altitude_ft: p.alt,
    altitude_agl_ft: p.agl,
    ground_speed_kt: p.gs,
    vertical_speed_fpm: p.vs,
    heading_deg: p.hdg,
    on_ground: p.ground,
  }));
  return { row, events, positions, completed, sim: simOf(f) };
}

const parse = async (e: ZipEntry) => JSON.parse(await e.text()) as VFlight;

/** Read the whole export once for its flights; tracks are read again, one by one, during the import. */
export async function readVolanta(entries: ZipEntry[], progress: (text: string) => void): Promise<VolantaExport> {
  const files = entries.filter((e) => FLIGHT_FILE.test(e.name));
  const out: VolantaExport = { completed: [], cancelled: [], empty: 0, unreadable: 0, withTrack: 0, screenshots: 0, profile: {} };
  const unknownSim: VolantaFlight[] = [];
  const sims = { msfs: 0, xplane: 0 };
  const seen = new Set<string>();
  for (const [i, e] of files.entries()) {
    if (i % 10 === 0) progress(`Reading your Volanta flights… ${i} of ${files.length}`);
    try {
      const f = await parse(e);
      if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(f.reference)) throw new Error("no id");
      if (seen.has(f.reference)) continue;
      seen.add(f.reference);
      const c = convertFlight(f);
      if (!c) {
        out.empty++;
        continue;
      }
      const flight: VolantaFlight = {
        ...c.row,
        sim: c.sim ?? "other",
        details: async () => {
          const again = convertFlight(await parse(e));
          return { events: again?.events ?? [], positions: again?.positions ?? [] };
        },
      };
      if (c.sim) sims[c.sim]++;
      else unknownSim.push(flight);
      if (c.positions.length > 1) out.withTrack++;
      out.screenshots += f.images?.length ?? 0;
      (c.completed ? out.completed : out.cancelled).push(flight);
    } catch {
      out.unreadable++;
    }
  }
  // Flights that do not say: the simulator this pilot's other flights were made with, when there is only one.
  const only = sims.msfs && !sims.xplane ? "msfs" : sims.xplane && !sims.msfs ? "xplane" : null;
  if (only) for (const f of unknownSim) f.sim = only;
  const byDate = (a: Row, b: Row) => String(a.started_at).localeCompare(String(b.started_at));
  out.completed.sort(byDate);
  out.cancelled.sort(byDate);

  const account = entries.find((e) => ACCOUNT_FILE.test(e.name));
  if (account) {
    try {
      const c = ((JSON.parse(await account.text()) as { connections?: Record<string, unknown> }).connections ?? {}) as Record<string, unknown>;
      const s = (k: string) => (typeof c[k] === "string" ? (c[k] as string).trim() : "");
      if (s("simBrief") && s("simBrief").length <= 64) out.profile.simbrief_username = s("simBrief");
      if (/^[0-9]{6,8}$/.test(s("vatsim"))) out.profile.vatsim_cid = s("vatsim");
      if (/^[0-9]{5,7}$/.test(s("ivao"))) out.profile.ivao_vid = s("ivao");
    } catch {
      /* the flights matter; the account file is a bonus */
    }
  }
  return out;
}
