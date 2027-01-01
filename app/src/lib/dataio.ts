import { accent2Color, getAccent, setAccent, setAccent2 } from "./accent";
import { getLayers, setLayer, type LayerSettings } from "./networks";
import { getPrefs, setPrefs, type Prefs } from "./prefs";
import { supabase } from "./supabase";
import type { Flight } from "./types";

/**
 * Export and import of a pilot's data. The JSON export is a complete backup
 * (flights with their events and track, profile, preferences) that imports
 * back into any account; the CSV is the logbook for spreadsheets. Reading
 * logbooks, ours and those of other trackers, is in logbooks.ts.
 */

export const EXPORT_FORMAT = "kronos-flight-export";

type Row = Record<string, unknown>;

export interface ExportFile {
  format: typeof EXPORT_FORMAT;
  version: 1;
  exportedAt: string;
  app: string;
  profile: Row | null;
  preferences: { prefs: Prefs; accent: string; accent2?: string; layers: LayerSettings };
  flights: (Row & { events?: Row[]; positions?: Row[] })[];
}

const PAGE = 1000;

/** Every row of a query, page by page (PostgREST returns at most 1000). */
async function all<T>(query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

const chunks = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

export async function exportAll(userId: string, opts: { positions: boolean }, progress: (text: string) => void): Promise<ExportFile> {
  progress("Reading your flights…");
  const flights = await all<Row>((a, b) => supabase.from("flights").select("*").eq("user_id", userId).order("started_at").range(a, b));
  const { data: profile } = await supabase.from("profiles").select("username, display_name, bio, home_airport, simbrief_username, vatsim_cid, ivao_vid, is_public, created_at").eq("id", userId).maybeSingle();
  const ids = flights.map((f) => f.id as string);
  const events = new Map<string, Row[]>();
  const positions = new Map<string, Row[]>();
  let n = 0;
  for (const group of chunks(ids, 50)) {
    progress(`Reading flight details… ${Math.min(n + group.length, ids.length)} of ${ids.length}`);
    const ev = await all<Row>((a, b) => supabase.from("flight_events").select("flight_id, occurred_at, type, data, latitude, longitude").in("flight_id", group).order("occurred_at").range(a, b));
    for (const e of ev) events.set(e.flight_id as string, [...(events.get(e.flight_id as string) ?? []), e]);
    if (opts.positions) {
      for (const id of group) {
        const ps = await all<Row>((a, b) =>
          supabase
            .from("flight_positions")
            .select("recorded_at, latitude, longitude, altitude_ft, altitude_agl_ft, ground_speed_kt, indicated_airspeed_kt, vertical_speed_fpm, heading_deg, on_ground, phase")
            .eq("flight_id", id)
            .order("recorded_at")
            .range(a, b),
        );
        positions.set(id, ps);
      }
    }
    n += group.length;
  }
  return {
    format: EXPORT_FORMAT,
    version: 1,
    exportedAt: new Date().toISOString(),
    app: __APP_VERSION__,
    profile: profile ?? null,
    preferences: { prefs: getPrefs(), accent: getAccent(), accent2: accent2Color(), layers: getLayers() },
    flights: flights.map((f) => ({
      ...f,
      events: (events.get(f.id as string) ?? []).map(({ flight_id: _, ...e }) => e),
      ...(opts.positions ? { positions: positions.get(f.id as string) ?? [] } : {}),
    })),
  };
}

// ---------------------------------------------------------------------------
// CSV

export const CSV_COLUMNS: (keyof Flight)[] = [
  "started_at", "block_off_at", "takeoff_at", "landing_at", "block_on_at", "ended_at", "status", "sim", "callsign", "flight_number", "registration",
  "aircraft_icao", "aircraft_title", "departure_icao", "arrival_icao", "distance_nm", "max_altitude_ft", "fuel_used_kg", "landing_rate_fpm", "landing_g", "bounces", "paused_seconds", "id",
];

const cell = (v: unknown) => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(flights: Partial<Flight>[]): string {
  return [CSV_COLUMNS.join(","), ...flights.map((f) => CSV_COLUMNS.map((c) => cell(f[c])).join(","))].join("\n");
}

/** RFC 4180-ish CSV parser (quotes, doubled quotes, newlines in quotes; , or ; separated). */
export function parseCsv(text: string): string[][] {
  const sep = (text.split("\n")[0].match(/;/g)?.length ?? 0) > (text.split("\n")[0].match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) row.push(field), (field = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

// ---------------------------------------------------------------------------
// Import

/** Columns a pilot may set on their own flights (the server sets user, timestamps). */
const FLIGHT_COLUMNS = [
  "id", "status", "is_public", "sim", "aircraft_title", "aircraft_icao", "callsign", "flight_number", "registration", "departure_icao", "arrival_icao",
  "planned_departure_icao", "planned_arrival_icao", "planned_route", "planned_distance_nm", "planned_path", "planned_cruise_ft", "planned_toc_nm", "planned_tod_nm",
  "scheduled_out_at", "scheduled_in_at", "started_at", "block_off_at", "takeoff_at", "landing_at", "block_on_at", "ended_at", "paused_seconds", "paused_air_seconds", "distance_nm", "max_altitude_ft",
  "fuel_used_kg", "landing_rate_fpm", "landing_g", "landing_pitch_deg", "landing_bank_deg", "landing_speed_kt", "bounces", "phase", "latitude", "longitude",
  "altitude_ft", "heading_deg", "ground_speed_kt", "vertical_speed_fpm", "notes", "created_at",
];

export interface ImportResult {
  imported: number;
  skipped: number;
  failed: string[];
  /** The pilot stopped the import before every flight was done. */
  stopped?: boolean;
}

export type ImportFlight = Row & {
  events?: Row[];
  positions?: Row[];
  /** Events and track read only when this flight's turn comes (large exports). */
  details?: () => Promise<{ events: Row[]; positions: Row[] }>;
  /** The logbook has the day of this flight, not the time. */
  dayOnly?: boolean;
};

export interface ImportOptions {
  signal?: AbortSignal;
  /** Another tracker's logbook: a flight Kronos Flight recorded itself at the same time is the same flight. */
  otherTracker?: boolean;
  /** The last line of the notes of these flights: what came from the same logbook before is known by its start time. */
  source?: string;
}

/** Flights written at the same time. */
const PARALLEL = 4;

/**
 * Add flights to the signed-in pilot's logbook. Flights already in it (same
 * id, or same start time and departure) are skipped, so importing twice is
 * safe. A flight whose track could not be stored is taken out again, so a
 * second try picks it up.
 */
export async function importFlights(userId: string, flights: ImportFlight[], progress: (text: string, done?: number) => void, opts: ImportOptions = {}): Promise<ImportResult> {
  progress("Checking your logbook…");
  type Mine = { id: string; started_at: string; ended_at: string | null; departure_icao: string | null; arrival_icao: string | null; notes: string | null };
  const mine = await all<Mine>((a, b) => supabase.from("flights").select("id, started_at, ended_at, departure_icao, arrival_icao, notes").eq("user_id", userId).order("id").range(a, b));
  const ms = (x: unknown) => new Date(String(x)).getTime();
  const keyOf = (f: Row | Mine) => `${ms(f.started_at)}|${f.departure_icao ?? ""}`;
  const ids = new Set(mine.map((f) => f.id));
  const keys = new Set(mine.map(keyOf));
  const incoming = new Set(flights.map((f) => String(f.id ?? "")));
  const recorded = opts.otherTracker
    ? mine
        .filter((f) => !incoming.has(f.id) && !(opts.source && f.notes?.endsWith(opts.source)))
        .map((f) => ({ from: ms(f.started_at), to: ms(f.ended_at ?? f.started_at), dep: f.departure_icao, arr: f.arrival_icao, day: f.started_at.slice(0, 10) }))
    : [];
  // Without a time of day: the same airports on the same day.
  const same = (src: ImportFlight, from: number, to: number) =>
    recorded.some((r) =>
      src.dayOnly
        ? r.day === String(src.started_at).slice(0, 10) && r.dep === src.departure_icao && r.arr === src.arrival_icao
        : r.from < to && r.to > from && (!r.dep || !src.departure_icao || r.dep === src.departure_icao),
    );
  const result: ImportResult = { imported: 0, skipped: 0, failed: [] };

  const one = async (src: ImportFlight) => {
    const key = keyOf(src);
    const from = ms(src.started_at);
    const to = ms(src.ended_at ?? src.started_at);
    if ((src.id && ids.has(String(src.id))) || keys.has(key) || same(src, from, to)) {
      result.skipped++;
      return;
    }
    keys.add(key);
    try {
      const { events = [], positions = [] } = src.details ? await src.details() : src;
      const row: Row = {};
      for (const c of FLIGHT_COLUMNS) if (src[c] !== undefined) row[c] = src[c];
      // An imported flight is never live.
      if (row.status === "active") {
        row.status = "aborted";
        row.ended_at ??= src.last_update_at ?? row.started_at;
      }
      if (!row.id) row.id = crypto.randomUUID();
      let { error } = await supabase.from("flights").insert(row);
      if (error?.code === "23505") {
        // The id belongs to a flight in another account: keep the flight, new id.
        row.id = crypto.randomUUID();
        ({ error } = await supabase.from("flights").insert(row));
      }
      if (error) throw new Error(error.message);
      const flightId = row.id as string;
      try {
        for (const [table, rows, n] of [["flight_events", events, 500], ["flight_positions", positions, 1000]] as const) {
          for (const group of chunks(rows, n)) {
            const { error } = await supabase.from(table).insert(group.map(({ id: _, flight_id: __, ...r }) => ({ ...r, flight_id: flightId })));
            if (error) throw new Error(error.message);
          }
        }
      } catch (e) {
        await supabase.from("flights").delete().eq("id", flightId);
        throw e;
      }
      ids.add(flightId);
      result.imported++;
    } catch (e) {
      keys.delete(key);
      result.failed.push(`${src.departure_icao ?? "????"} → ${src.arrival_icao ?? "????"} (${String(src.started_at).slice(0, 10)}): ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < flights.length && !opts.signal?.aborted) {
      const src = flights[next++];
      await one(src);
      done++;
      progress(`Importing flights… ${done} of ${flights.length}`, done / flights.length);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  if (done < flights.length) result.stopped = true;
  return result;
}

/** Fill in profile fields that are still empty; never replaces what the pilot entered. */
export async function fillProfile(userId: string, fields: Partial<Record<"simbrief_username" | "vatsim_cid" | "ivao_vid", string>>) {
  const { data } = await supabase.from("profiles").select("simbrief_username, vatsim_cid, ivao_vid").eq("id", userId).maybeSingle();
  if (!data) return;
  const patch = Object.fromEntries(Object.entries(fields).filter(([k, v]) => v && !data[k as keyof typeof data]));
  if (Object.keys(patch).length) await supabase.from("profiles").update(patch).eq("id", userId);
}
export function applyPreferences(p: ExportFile["preferences"]) {
  if (p.prefs) setPrefs(p.prefs);
  if (p.accent) setAccent(p.accent);
  if (p.accent2) setAccent2(p.accent2);
  if (p.layers) for (const [k, v] of Object.entries(p.layers)) setLayer(k as keyof LayerSettings, v as never);
}

export function isExportFile(x: unknown): x is ExportFile {
  return Boolean(x && typeof x === "object" && (x as ExportFile).format === EXPORT_FORMAT && Array.isArray((x as ExportFile).flights));
}
