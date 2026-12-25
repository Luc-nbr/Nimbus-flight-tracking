// Airport departure / arrival boards from real-world data.
//
//   GET /functions/v1/airport-board?icao=EHAM
//
// Sources (all optional; set the secrets you have, see README):
//   AeroDataBox (RapidAPI): live schedules with gate, terminal, aircraft and
//     status, 12 hours in one request. Secret AERODATABOX_API_KEY. For large
//     airports, and others whose list does not fit in one AirLabs answer.
//   AirLabs: live schedules (next ~10 hours); gates and terminals when your
//     plan includes them. Secret AIRLABS_API_KEY. The free plan gives the first
//     50 rows only: enough for small airports.
//   OpenSky Network: yesterday's flights actually seen by ADS-B, free.
//     Secrets OPENSKY_CLIENT_ID and OPENSKY_CLIENT_SECRET (API client).
//
// Every pilot looking at the same airport shares the same requests. Both live
// sources have few credits: every flight they give is kept in public.seen_flights
// (AeroDataBox: 7 days, by its terms), and the board is filled from there with
// what usually flies at this hour. A new look-up is made only when it adds
// something (timetable.ts) and within a limit per 31 days (AIRLABS_MONTHLY_LIMIT,
// AERODATABOX_MONTHLY_LIMIT, public.take_api_credit).
// OpenSky's answer is kept for 6 hours in public.airport_board_cache.
// Every upstream call has a time limit (AIRPORT_BOARD_TIMEOUT_MS), so a slow
// or unreachable source can never hold the board up. Keys never leave the server.

import tzlookup from "npm:@photostructure/tz-lookup@11.7.0";
import {
  fromOpenSky,
  localToUtc,
  parseAeroDataBox,
  parseAirLabs,
  since,
  tidy,
  withoutOldStatus,
  type BoardAirport,
  type BoardFlight,
  type Direction,
} from "./normalize.ts";
import { collectAround } from "./pages.ts";
import { addLive, mergeUsual, nextLookUp, pageFor, toSeen, usualFlights, type Earlier, type Hint, type LookUp, type Span } from "./timetable.ts";

const ADB_BASE = Deno.env.get("AERODATABOX_BASE_URL") ?? "https://aerodatabox.p.rapidapi.com";
const ADB_HOST = Deno.env.get("AERODATABOX_HOST") ?? "aerodatabox.p.rapidapi.com";
const ADB_KEY = Deno.env.get("AERODATABOX_API_KEY") ?? "";
const AIRLABS_BASE = Deno.env.get("AIRLABS_BASE_URL") ?? "https://airlabs.co/api/v9";
const AIRLABS_KEY = Deno.env.get("AIRLABS_API_KEY") ?? "";
// Free AirLabs keys return at most 50 results per request.
const AIRLABS_LIMIT = String(Number(Deno.env.get("AIRLABS_LIMIT")) || 50);
// Pages per direction per refresh: each page is one AirLabs request. The free
// plan answers the second page with nothing, so 1 unless you have a paid plan.
const AIRLABS_MAX_PAGES = Math.max(1, Number(Deno.env.get("AIRLABS_MAX_PAGES")) || 1);
// Stop paging once this many flights from now on are in.
const AIRLABS_MIN_UPCOMING = Number(Deno.env.get("AIRLABS_MIN_UPCOMING")) || 20;
const OSKY_BASE = Deno.env.get("OPENSKY_BASE_URL") ?? "https://opensky-network.org/api";
const OSKY_TOKEN_URL =
  Deno.env.get("OPENSKY_TOKEN_URL") ?? "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token";
const OSKY_ID = Deno.env.get("OPENSKY_CLIENT_ID") ?? "";
const OSKY_SECRET = Deno.env.get("OPENSKY_CLIENT_SECRET") ?? "";

const TIMEOUT_MS = Number(Deno.env.get("AIRPORT_BOARD_TIMEOUT_MS")) || 8_000;
/** The pace of new look-ups per airport. */
const LIVE_TTL_MS = (Number(Deno.env.get("AIRLABS_TTL_MINUTES")) || 120) * 60_000;
// Never more requests in 31 days than this: a little under what the free plans
// allow (AirLabs 1,000 requests; AeroDataBox 400 units, 2 for each board).
const AIRLABS_MONTHLY = Number(Deno.env.get("AIRLABS_MONTHLY_LIMIT")) || 950;
const ADB_MONTHLY = Number(Deno.env.get("AERODATABOX_MONTHLY_LIMIT")) || 190;
/** A status like "Boarding" is worth nothing after this. */
const STATUS_MS = 45 * 60_000;
const OSKY_TTL_MS = 6 * 3600_000;
const EMPTY_TTL_MS = 30 * 60_000;
/** Per direction: the next hours at the busiest airports. */
const MAX_FLIGHTS = 300;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

// Database access with plain PostgREST calls (no client library to download).
const REST = `${Deno.env.get("SUPABASE_URL")}/rest/v1`;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const restHeaders = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" };

type SourceName = "aerodatabox" | "airlabs" | "opensky";
const DIRECTIONS: Direction[] = ["departures", "arrivals"];
type PerDirection<T> = Record<Direction, T>;
/** `pages`: which pages of the source's list were read, to see how it searched. */
type Board = PerDirection<BoardFlight[]> & { pages?: PerDirection<number[]>; log?: PerDirection<string[]> };
/** The payload of public.airport_boards. */
type LiveBoard = Board & {
  hint?: PerDirection<Hint | null>;
  /** Who gave the last look-up; not in old rows. */
  source?: LiveSource;
  /** AirLabs had more flights here than it gives. */
  cut?: boolean;
};
type LiveSource = "aerodatabox" | "airlabs";
interface SourceState {
  configured: boolean;
  /** Not used for this airport (then also not `configured`, for older apps). */
  idle?: boolean;
  ok: boolean;
  fetchedAt: string | null;
  error?: string;
  pages?: PerDirection<number[]>;
  /** What each of those requests gave. */
  log?: PerDirection<string[]>;
  /** Flights on the board that are not live but usual at this hour. */
  usual?: number;
}

/**
 * fetch with a time limit. Network errors are rewritten without the URL, which
 * can carry an API key (AirLabs takes it as a query parameter).
 */
async function upstream(name: string, url: string, init: RequestInit = {}, ms = TIMEOUT_MS): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
  } catch (e) {
    const timedOut = e instanceof DOMException && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new Error(timedOut ? `${name} timed out after ${Math.round(ms / 1000)} s` : `${name} unreachable`);
  }
}

async function cached(icao: string, source: SourceName, windowStart: Date, ttlMs: number, load: () => Promise<Board>) {
  const q = new URLSearchParams({
    select: "payload,fetched_at",
    icao: `eq.${icao}`,
    source: `eq.${source}`,
    window_start: `eq.${windowStart.toISOString()}`,
  });
  const rows = (await upstream("Cache", `${REST}/airport_board_cache?${q}`, { headers: restHeaders }, 4_000)
    .then((r) => (r.ok ? r.json() : []))
    .catch(() => [])) as { payload: Board; fetched_at: string }[];
  const data = rows[0];
  // An empty board may be a source that had nothing yet: ask again sooner.
  const empty = data && !data.payload.departures.length && !data.payload.arrivals.length;
  if (data && Date.now() - new Date(data.fetched_at).getTime() < (empty ? Math.min(ttlMs, EMPTY_TTL_MS) : ttlMs)) {
    return { board: data.payload, fetchedAt: data.fetched_at };
  }
  const board = await load();
  const fetchedAt = new Date().toISOString();
  await upstream("Cache", `${REST}/airport_board_cache`, {
    method: "POST",
    headers: { ...restHeaders, Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ icao, source, window_start: windowStart.toISOString(), fetched_at: fetchedAt, payload: board }),
  }, 4_000).catch(() => undefined);
  return { board, fetchedAt };
}

interface AirportRow {
  ident: string;
  type: string;
  name: string;
  municipality: string | null;
  iata_code: string | null;
  latitude: number;
  longitude: number;
}

const TYPE_RANK: Record<string, number> = { large_airport: 0, medium_airport: 1, small_airport: 2 };

async function airportRows(filter: string): Promise<AirportRow[]> {
  const q = `select=ident,type,name,municipality,iata_code,latitude,longitude&${filter}`;
  const res = await upstream("Airports", `${REST}/airports?${q}`, { headers: restHeaders }, 4_000);
  return res.ok ? ((await res.json()) as AirportRow[]) : [];
}

const zoneOf = (r: AirportRow | undefined | null): string | null => {
  try {
    return r ? tzlookup(r.latitude, r.longitude) : null;
  } catch {
    return null;
  }
};

/** Fill in ICAO, name, city and time of the other airport from public.airports (AirLabs sends codes and local times only). */
async function enrich(board: PerDirection<BoardFlight[]>): Promise<PerDirection<BoardFlight[]>> {
  const flights = [...board.departures, ...board.arrivals].filter((f) => f.other);
  const icaos = [...new Set(flights.map((f) => f.other!.icao).filter(Boolean))] as string[];
  const iatas = [...new Set(flights.filter((f) => !f.other!.icao).map((f) => f.other!.iata).filter(Boolean))] as string[];
  if (!icaos.length && !iatas.length) return board;
  const list = (codes: string[]) => `(${codes.map((c) => `"${c.replace(/[^A-Z0-9]/gi, "")}"`).join(",")})`;
  const parts = [icaos.length && `ident.in.${list(icaos)}`, iatas.length && `iata_code.in.${list(iatas)}`].filter(Boolean);
  const rows = await airportRows(`or=(${parts.join(",")})`).catch(() => [] as AirportRow[]);
  const byIcao = new Map(rows.map((r) => [r.ident, r]));
  const byIata = new Map<string, AirportRow>();
  for (const r of [...rows].sort((a, b) => (TYPE_RANK[a.type] ?? 9) - (TYPE_RANK[b.type] ?? 9))) {
    if (r.iata_code && !byIata.has(r.iata_code)) byIata.set(r.iata_code, r);
  }
  const rowOf = (o: BoardAirport) => (o.icao && byIcao.get(o.icao)) || (o.iata && byIata.get(o.iata)) || null;
  const zones = new Map(rows.map((r) => [r.ident, zoneOf(r)]));
  const fill = (o: BoardAirport): BoardAirport => {
    const r = rowOf(o);
    return r ? { icao: o.icao ?? r.ident, iata: o.iata ?? r.iata_code, name: o.name ?? r.name, city: o.city ?? r.municipality } : o;
  };
  const map = (l: BoardFlight[]) =>
    l.map(({ otherLocal, ...f }) => {
      if (!f.other) return f;
      const r = rowOf(f.other);
      return { ...f, other: fill(f.other), otherScheduled: f.otherScheduled ?? localToUtc(otherLocal, r && zones.get(r.ident)) };
    });
  return { departures: map(board.departures), arrivals: map(board.arrivals) };
}

/** Both directions, from an hour ago to 11 hours ahead, in one request. */
async function loadAeroDataBox(icao: string, first: boolean): Promise<PerDirection<Loaded>> {
  if ((await rpc<boolean>("take_api_credit", { p_source: "aerodatabox", p_limit: first ? ADB_MONTHLY : Math.floor(ADB_MONTHLY * 0.85) })) !== true) throw new Error("Live look-ups are used up for now");
  const params = new URLSearchParams({
    offsetMinutes: "-60",
    durationMinutes: "720",
    withLeg: "true",
    direction: "Both",
    withCancelled: "true",
    withCodeshared: "false",
    withCargo: "true",
    withPrivate: "false",
    withLocation: "false",
  });
  const res = await upstream("AeroDataBox", `${ADB_BASE}/flights/airports/icao/${icao}?${params}`, {
    headers: { "X-RapidAPI-Key": ADB_KEY, "X-RapidAPI-Host": ADB_HOST },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    if (/month|quota/i.test(text)) await rpc("block_api_credits", { p_source: "aerodatabox" });
    throw new Error(`AeroDataBox ${res.status}${/month|quota/i.test(text) ? ": monthly quota used up" : ""}`);
  }
  const now = Date.now();
  const board = await enrich(res.status === 204 ? { departures: [], arrivals: [] } : parseAeroDataBox(await res.json()));
  // An airport without any flight may be one it does not know: ask again sooner.
  const hours = board.departures.length || board.arrivals.length ? 11 : 4;
  const loaded = (flights: BoardFlight[]): Loaded => ({
    flights,
    covered: [{ from: now - 59 * 60_000, to: now + hours * 3600_000 - 60_000 }],
    pages: [],
    log: [`${res.status}, ${flights.length} flights`],
    hint: null,
    cut: false,
  });
  return { departures: loaded(board.departures), arrivals: loaded(board.arrivals) };
}

/** A database function; null when it is not there or failed. */
async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T | null> {
  const res = await upstream("Database", `${REST}/rpc/${name}`, { method: "POST", headers: restHeaders, body: JSON.stringify(args) }, 4_000).catch(() => null);
  return res?.ok ? ((await res.json().catch(() => null)) as T | null) : null;
}

interface Loaded {
  /** All flights AirLabs gave, also those that have left: they teach us the timetable. */
  flights: BoardFlight[];
  covered: Span[];
  pages: number[];
  log: string[];
  hint: Hint | null;
  /** There was more than the source gives. */
  cut: boolean;
}

async function loadAirLabs(icao: string, here: AirportRow | undefined, want: PerDirection<LookUp | null>, old: LiveBoard | null): Promise<PerDirection<Loaded | null>> {
  const timeZone = zoneOf(here);
  // AirLabs knows most airports by IATA code; fall back to ICAO.
  const key = here?.iata_code ? "iata" : "icao";
  const code = here?.iata_code ?? icao;
  const now = Date.now();
  // AirLabs starts its list well before now and a page holds few flights (50 on
  // the free plan, codeshares included): see pages.ts.
  const get = async (direction: Direction): Promise<Loaded | null> => {
    const wanted = want[direction];
    if (!wanted) return null;
    // An airport nobody looked at before goes first when credits run low.
    const limit = wanted.reason === "first" ? AIRLABS_MONTHLY : Math.floor(AIRLABS_MONTHLY * 0.85);
    const side = direction === "departures" ? "dep" : "arr";
    const log: string[] = [];
    let cut = false;
    const load = async (page: number) => {
      // Without an answer from the database: no request, so the limit always holds.
      if ((await rpc<boolean>("take_api_credit", { p_source: "airlabs", p_limit: limit })) !== true) return null;
      const params = new URLSearchParams({
        [`${side}_${key}`]: code,
        limit: AIRLABS_LIMIT,
        offset: String(page * Number(AIRLABS_LIMIT)),
        api_key: AIRLABS_KEY,
      });
      const res = await upstream("AirLabs", `${AIRLABS_BASE}/schedules?${params}`);
      const body = await res.json().catch(() => null);
      const items = Array.isArray(body) ? body : Array.isArray(body?.response) ? body.response : [];
      const full = items.length >= Number(AIRLABS_LIMIT);
      // Names only: the request part of the answer also holds the key.
      log.push(`offset ${params.get("offset")}: ${res.status}, ${body?.error ? `error ${body.error.code}` : `${items.length} rows`}, has_more ${body?.request?.has_more}, request: ${Object.keys(body?.request ?? {}).join(" ") || "none"}`);
      // Too far down the list is no reason to lose the board; a used-up key is.
      if (page > 0 && (body?.error || !res.ok) && res.status !== 429 && !/limit|key/i.test(`${body?.error?.code} ${body?.error?.message}`)) return { flights: [], more: false };
      if (/month|quota|payment|plan/i.test(`${body?.error?.code} ${body?.error?.message}`)) await rpc("block_api_credits", { p_source: "airlabs" });
      if (body?.error) throw new Error(`AirLabs ${body.error.code ?? res.status}${body.error.message ? `: ${body.error.message}` : ""}`);
      if (!res.ok) throw new Error(`AirLabs ${res.status}`);
      const more = typeof body?.request?.has_more === "boolean" ? body.request.has_more : full;
      cut = more;
      // Nothing after a full page is no proof that the list was over.
      return { flights: parseAirLabs(body, direction, timeZone), more, end: !more && !full && (items.length > 0 || page === 0) };
    };
    const lead = wanted.at - now;
    const found = await collectAround(load, { now: wanted.at, asked: now, minUpcoming: AIRLABS_MIN_UPCOMING, maxPages: AIRLABS_MAX_PAGES, startPage: AIRLABS_MAX_PAGES > 1 ? pageFor(old?.hint?.[direction], lead) : 0 });
    if (!found.pages.length) throw new Error("Live look-ups are used up for today");
    return { ...found, log, cut: cut || found.pages.length > 1, hint: found.start === null ? (old?.hint?.[direction] ?? null) : { page: found.start, lead, length: found.length } };
  };
  const results = await Promise.allSettled(DIRECTIONS.map(get));
  const failed = results.find((r) => r.status === "rejected");
  const [departures, arrivals] = results.map((r) => (r.status === "fulfilled" ? r.value : null));
  // One half failed: keep the other, it is paid for.
  if (failed && !departures && !arrivals) throw failed.reason;
  const full = await enrich({ departures: departures?.flights ?? [], arrivals: arrivals?.flights ?? [] });
  return { departures: departures && { ...departures, flights: full.departures }, arrivals: arrivals && { ...arrivals, flights: full.arrivals } };
}

/** public.seen_around: earlier days at this hour, and which hours we know. */
type Seen = PerDirection<Earlier[]> & { coverage: { direction: Direction; from: number; to: number }[] };
const SEEN_MS = 30 * 60_000;
/** Kept in memory for half an hour: apps ask for the same board every few minutes. */
const seenCache = new Map<string, { at: number; seen: Promise<Seen | null> }>();
function seenFlights(icao: string, from: number, to: number): Promise<Seen | null> {
  const kept = seenCache.get(icao);
  if (kept && Date.now() - kept.at < SEEN_MS) return kept.seen;
  if (seenCache.size > 40) seenCache.clear();
  const seen = rpc<Seen>("seen_around", { p_icao: icao, p_from: new Date(from).toISOString(), p_to: new Date(to + SEEN_MS).toISOString() });
  seenCache.set(icao, { at: Date.now(), seen });
  void seen.then((s) => s ?? seenCache.delete(icao));
  return seen;
}

async function save(table: string, body: unknown, conflict: "merge" | "ignore" = "merge") {
  const res = await upstream("Database", `${REST}/${table}`, { method: "POST", headers: { ...restHeaders, Prefer: `resolution=${conflict}-duplicates,return=minimal` }, body: JSON.stringify(body) }, 6_000).catch(() => null);
  if (!res?.ok) console.error(`Saving to ${table} failed: ${res?.status ?? "unreachable"}`);
}

/**
 * The live board: the last look-up, filled up with the usual flights, and a
 * new look-up only when that adds something and there are credits for it.
 */
async function liveBoard(icao: string, sources: Record<LiveSource, SourceState>): Promise<Board> {
  const now = Date.now();
  const from = now - 3600_000; // same look-back as AeroDataBox
  const to = now + 12 * 3600_000;
  const [stored, [here], seen] = await Promise.all([
    upstream("Database", `${REST}/airport_boards?select=payload,fetched_at&icao=eq.${icao}`, { headers: restHeaders }, 4_000)
      .then((r) => (r.ok ? r.json() : []))
      .catch(() => []) as Promise<{ payload: LiveBoard | null; fetched_at: string | null }[]>,
    airportRows(`ident=eq.${icao}`).catch(() => [] as AirportRow[]),
    seenFlights(icao, from, to),
  ]);
  if (!seen) throw new Error("The database is not ready: run the seen_flights migration");
  const each = <T>(get: (d: Direction) => T) => ({ departures: get("departures"), arrivals: get("arrivals") });
  const covered = each((d) => seen.coverage.filter((c) => c.direction === d).map((c): Span => ({ from: c.from * 1000, to: c.to * 1000 })));
  const usual = each((d) => usualFlights(d, seen[d], covered[d], zoneOf(here), from, to));
  let live = stored[0]?.payload ?? null;
  let fetchedAt = live ? stored[0].fetched_at : null;
  const recent = (l: BoardFlight[]) => since(l, new Date(from));
  const want = each((d) => nextLookUp({ now, fetchedAt: fetchedAt ? Date.parse(fetchedAt) : null, covered: covered[d], ttl: LIVE_TTL_MS }));
  const big = here?.type === "large_airport" || Boolean(live?.cut) || !sources.airlabs.configured;
  // False: somebody else looks this airport up right now, or it just failed.
  const claimed = (want.departures || want.arrivals) && (await rpc<boolean>("claim_airport_board", { p_icao: icao }));
  let done = false;
  for (const source of !claimed ? [] : big ? (["aerodatabox", "airlabs"] as const) : (["airlabs", "aerodatabox"] as const)) {
    if (!sources[source].configured || done) continue;
    try {
      const old = live;
      const fresh = source === "airlabs" ? await loadAirLabs(icao, here, want, old) : await loadAeroDataBox(icao, fetchedAt === null);
      const cut = Boolean(fresh.departures?.cut || fresh.arrivals?.cut);
      // More flights than AirLabs gives: AeroDataBox has them all.
      done = !(source === "airlabs" && cut && !big);
      live = {
        ...each((d) => recent(addLive(old?.[d] ?? [], fresh[d]?.flights ?? [], fresh[d]?.covered ?? []))),
        pages: each((d) => fresh[d]?.pages ?? []),
        log: each((d) => fresh[d]?.log ?? []),
        hint: each((d) => fresh[d]?.hint ?? old?.hint?.[d] ?? null),
        source,
        cut: cut || Boolean(old?.cut),
      };
      fetchedAt = new Date().toISOString();
      const spans = DIRECTIONS.flatMap((d) => (fresh[d]?.covered ?? []).map((s) => ({ direction: d, ...s })));
      for (const s of spans) {
        covered[s.direction].push(s);
        seen.coverage.push({ direction: s.direction, from: s.from / 1000, to: s.to / 1000 }); // also for the next half hour
      }
      const rows = DIRECTIONS.flatMap((d) => toSeen(icao, d, fresh[d]?.flights ?? []));
      const unique = [...new Map(rows.map((r) => [`${r.number} ${r.dep_icao} ${r.arr_icao} ${r.day}`, r])).values()];
      const stamped = unique.map((r) => ({ ...r, source, seen_at: fetchedAt }));
      await Promise.all([
        stamped.length ? save("seen_flights", stamped, source === "airlabs" ? "merge" : "ignore") : null,
        spans.length ? save("board_coverage", spans.map((s) => ({ icao, direction: s.direction, from_at: new Date(s.from).toISOString(), to_at: new Date(s.to).toISOString(), source, seen_at: fetchedAt }))) : null,
        save("airport_boards", { icao, fetched_at: fetchedAt, payload: live }),
      ]);
    } catch (e) {
      sources[source].error = message(e); // and show what we know
    }
  }
  const old = !fetchedAt || now - Date.parse(fetchedAt) > STATUS_MS;
  const current = (d: Direction) => (old ? withoutOldStatus(recent(live?.[d] ?? [])) : recent(live?.[d] ?? []));
  const result = each((d) => tidy(mergeUsual(current(d), covered[d], usual[d])).slice(0, MAX_FLIGHTS));
  const added = DIRECTIONS.flatMap((d) => result[d]).filter((f) => f.source === "timetable").length;
  const used: LiveSource = live ? (live.source ?? "airlabs") : big && sources.aerodatabox.configured ? "aerodatabox" : "airlabs";
  for (const source of ["aerodatabox", "airlabs"] as const) {
    const state = sources[source];
    if (source === used) Object.assign(state, { ok: Boolean(fetchedAt), fetchedAt, pages: live?.pages, log: live?.log, usual: added });
    else if (state.configured && !state.error) Object.assign(state, { configured: false, idle: true });
  }
  // The usual flights know the other airport's code only.
  return added ? await enrich(result) : result;
}

let osToken: { value: string; expires: number } | null = null;
async function openSkyToken(): Promise<string> {
  if (osToken && osToken.expires > Date.now() + 30_000) return osToken.value;
  const res = await upstream("OpenSky", OSKY_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: OSKY_ID, client_secret: OSKY_SECRET }),
  });
  if (!res.ok) throw new Error(`OpenSky auth ${res.status}`);
  const j = await res.json();
  osToken = { value: j.access_token, expires: Date.now() + (j.expires_in ?? 1800) * 1000 };
  return osToken.value;
}

async function loadOpenSky(icao: string, dayStart: Date): Promise<Board> {
  // OpenSky publishes airport flights in a nightly batch: use yesterday (UTC).
  const begin = Math.floor(dayStart.getTime() / 1000);
  const end = begin + 86_400 - 1;
  const token = await openSkyToken();
  const get = async (kind: "departure" | "arrival") => {
    const res = await upstream("OpenSky", `${OSKY_BASE}/flights/${kind}?airport=${icao}&begin=${begin}&end=${end}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 404) return []; // OpenSky's "no flights"
    if (!res.ok) throw new Error(`OpenSky ${res.status}`);
    return (await res.json()) as unknown[];
  };
  const [deps, arrs] = await Promise.all([get("departure"), get("arrival")]);
  return {
    departures: deps.map((f) => fromOpenSky(f, "departures")),
    arrivals: arrs.map((f) => fromOpenSky(f, "arrivals")),
  };
}

const message = (e: unknown) => String((e as Error)?.message ?? e);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = new URL(req.url);
  let icao = url.searchParams.get("icao") ?? "";
  if (!icao && req.method === "POST") icao = ((await req.json().catch(() => ({}))) as { icao?: string }).icao ?? "";
  icao = icao.trim().toUpperCase();
  if (!/^[A-Z0-9]{3,7}$/.test(icao)) {
    return Response.json({ error: "Pass an ICAO airport code, e.g. ?icao=EHAM" }, { status: 400, headers: cors });
  }

  const sources: Record<SourceName, SourceState> = {
    aerodatabox: { configured: Boolean(ADB_KEY), ok: false, fetchedAt: null },
    airlabs: { configured: Boolean(AIRLABS_KEY), ok: false, fetchedAt: null },
    opensky: { configured: Boolean(OSKY_ID && OSKY_SECRET), ok: false, fetchedAt: null },
  };
  const live: Board = { departures: [], arrivals: [] };
  const yesterday: Board = { departures: [], arrivals: [] };

  const now = new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));

  const loadLive = async () => {
    if (!sources.aerodatabox.configured && !sources.airlabs.configured) return;
    try {
      Object.assign(live, await liveBoard(icao, sources));
    } catch (e) {
      for (const s of [sources.aerodatabox, sources.airlabs]) if (s.configured) s.error = message(e);
    }
  };

  const loadYesterday = async () => {
    if (!sources.opensky.configured) return;
    try {
      const { board, fetchedAt } = await cached(icao, "opensky", dayStart, OSKY_TTL_MS, () => loadOpenSky(icao, dayStart));
      Object.assign(yesterday, board);
      Object.assign(sources.opensky, { ok: true, fetchedAt });
    } catch (e) {
      sources.opensky.error = message(e);
    }
  };

  await Promise.all([loadLive(), loadYesterday()]);

  return Response.json(
    {
      icao,
      departures: tidy(live.departures),
      arrivals: tidy(live.arrivals),
      yesterday: { departures: tidy(yesterday.departures), arrivals: tidy(yesterday.arrivals) },
      sources,
    },
    { headers: { ...cors, "Cache-Control": "public, max-age=60" } },
  );
});
