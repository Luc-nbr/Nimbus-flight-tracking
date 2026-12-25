// Airport departure / arrival boards from real-world data.
//
//   GET /functions/v1/airport-board?icao=EHAM
//
// Sources (all optional; set the secrets you have, see README):
//   AeroDataBox (RapidAPI): live schedules with gate, terminal, aircraft and
//     status. Secret AERODATABOX_API_KEY.
//   AirLabs: live schedules (next ~10 hours); gates and terminals when your
//     plan includes them. Secret AIRLABS_API_KEY. Used when AeroDataBox is not
//     configured or fails.
//   OpenSky Network: yesterday's flights actually seen by ADS-B, free.
//     Secrets OPENSKY_CLIENT_ID and OPENSKY_CLIENT_SECRET (API client).
//
// Results are cached per airport in public.airport_board_cache, so every
// pilot looking at the same airport shares one upstream call: AeroDataBox
// for 15 minutes, AirLabs for 2 hours (AIRLABS_TTL_MINUTES), OpenSky for 6 hours.
// Every upstream call has a time limit (AIRPORT_BOARD_TIMEOUT_MS), so a slow
// or unreachable source can never hold the board up. Keys never leave the server.

import tzlookup from "npm:@photostructure/tz-lookup@11.7.0";
import {
  fromOpenSky,
  parseAeroDataBox,
  parseAirLabs,
  since,
  tidy,
  type BoardAirport,
  type BoardFlight,
  type Direction,
} from "./normalize.ts";
import { collectAround } from "./pages.ts";

const ADB_BASE = Deno.env.get("AERODATABOX_BASE_URL") ?? "https://aerodatabox.p.rapidapi.com";
const ADB_HOST = Deno.env.get("AERODATABOX_HOST") ?? "aerodatabox.p.rapidapi.com";
const ADB_KEY = Deno.env.get("AERODATABOX_API_KEY") ?? "";
const AIRLABS_BASE = Deno.env.get("AIRLABS_BASE_URL") ?? "https://airlabs.co/api/v9";
const AIRLABS_KEY = Deno.env.get("AIRLABS_API_KEY") ?? "";
// Free AirLabs keys return at most 50 results per request.
const AIRLABS_LIMIT = String(Number(Deno.env.get("AIRLABS_LIMIT")) || 50);
// Pages per direction per refresh: each page is one AirLabs request.
const AIRLABS_MAX_PAGES = Math.max(1, Number(Deno.env.get("AIRLABS_MAX_PAGES")) || 6);
// Stop paging once this many flights from now on are in.
const AIRLABS_MIN_UPCOMING = Number(Deno.env.get("AIRLABS_MIN_UPCOMING")) || 20;
const OSKY_BASE = Deno.env.get("OPENSKY_BASE_URL") ?? "https://opensky-network.org/api";
const OSKY_TOKEN_URL =
  Deno.env.get("OPENSKY_TOKEN_URL") ?? "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token";
const OSKY_ID = Deno.env.get("OPENSKY_CLIENT_ID") ?? "";
const OSKY_SECRET = Deno.env.get("OPENSKY_CLIENT_SECRET") ?? "";

const TIMEOUT_MS = Number(Deno.env.get("AIRPORT_BOARD_TIMEOUT_MS")) || 8_000;
const ADB_TTL_MS = 15 * 60_000;
// AirLabs free plan: 1,000 requests a month, and one refresh costs up to 2 x AIRLABS_MAX_PAGES.
const AIRLABS_TTL_MS = (Number(Deno.env.get("AIRLABS_TTL_MINUTES")) || 120) * 60_000;
const OSKY_TTL_MS = 6 * 3600_000;
const EMPTY_TTL_MS = 30 * 60_000;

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
/** `pages`: which pages of the source's list were read, to see how it searched. */
type Board = Record<Direction, BoardFlight[]> & { pages?: Record<Direction, number[]> };
interface SourceState {
  configured: boolean;
  ok: boolean;
  fetchedAt: string | null;
  error?: string;
  pages?: Record<Direction, number[]>;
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

/** Fill in ICAO, name and city of the other airport from public.airports (AirLabs sends codes only). */
async function enrich(board: Board): Promise<Board> {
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
  const fill = (o: BoardAirport): BoardAirport => {
    const r = (o.icao && byIcao.get(o.icao)) || (o.iata && byIata.get(o.iata)) || null;
    return r ? { icao: o.icao ?? r.ident, iata: o.iata ?? r.iata_code, name: o.name ?? r.name, city: o.city ?? r.municipality } : o;
  };
  const map = (l: BoardFlight[]) => l.map((f) => (f.other ? { ...f, other: fill(f.other) } : f));
  return { departures: map(board.departures), arrivals: map(board.arrivals) };
}

async function loadAeroDataBox(icao: string): Promise<Board> {
  const params = new URLSearchParams({
    offsetMinutes: "-60",
    durationMinutes: "720",
    withLeg: "false",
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
  if (res.status === 204) return { departures: [], arrivals: [] };
  if (!res.ok) throw new Error(`AeroDataBox ${res.status}`);
  return parseAeroDataBox(await res.json());
}

async function loadAirLabs(icao: string): Promise<Board> {
  const [here] = await airportRows(`ident=eq.${icao}`).catch(() => [] as AirportRow[]);
  let timeZone: string | null = null;
  if (here) {
    try {
      timeZone = tzlookup(here.latitude, here.longitude);
    } catch {
      timeZone = null;
    }
  }
  // AirLabs knows most airports by IATA code; fall back to ICAO.
  const key = here?.iata_code ? "iata" : "icao";
  const code = here?.iata_code ?? icao;
  const now = Date.now();
  const recent = new Date(now - 60 * 60_000); // same look-back as AeroDataBox
  // AirLabs starts its list well before now and a page holds few flights (50 on
  // the free plan, codeshares included): see pages.ts.
  const get = async (direction: Direction) => {
    const side = direction === "departures" ? "dep" : "arr";
    const load = async (page: number) => {
      const params = new URLSearchParams({
        [`${side}_${key}`]: code,
        limit: AIRLABS_LIMIT,
        offset: String(page * Number(AIRLABS_LIMIT)),
        api_key: AIRLABS_KEY,
      });
      const res = await upstream("AirLabs", `${AIRLABS_BASE}/schedules?${params}`);
      const body = await res.json().catch(() => null);
      // Too far down the list is no reason to lose the board; a used-up key is.
      if (page > 0 && (body?.error || !res.ok) && res.status !== 429 && !/limit|key/i.test(`${body?.error?.code} ${body?.error?.message}`)) return { flights: [], more: false };
      if (body?.error) throw new Error(`AirLabs ${body.error.code ?? res.status}${body.error.message ? `: ${body.error.message}` : ""}`);
      if (!res.ok) throw new Error(`AirLabs ${res.status}`);
      const items = Array.isArray(body) ? body : Array.isArray(body?.response) ? body.response : [];
      const hasMore = typeof body?.request?.has_more === "boolean" ? body.request.has_more : items.length >= Number(AIRLABS_LIMIT);
      return { flights: parseAirLabs(body, direction, timeZone), more: hasMore };
    };
    const { flights, pages } = await collectAround(load, { now, minUpcoming: AIRLABS_MIN_UPCOMING, maxPages: AIRLABS_MAX_PAGES });
    return { flights: since(flights, recent), pages };
  };
  const [departures, arrivals] = await Promise.all([get("departures"), get("arrivals")]);
  return { ...(await enrich({ departures: departures.flights, arrivals: arrivals.flights })), pages: { departures: departures.pages, arrivals: arrivals.pages } };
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

const bucket = (now: Date, ms: number) => new Date(Math.floor(now.getTime() / ms) * ms);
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
    if (sources.aerodatabox.configured) {
      try {
        const { board, fetchedAt } = await cached(icao, "aerodatabox", bucket(now, ADB_TTL_MS), ADB_TTL_MS, () => loadAeroDataBox(icao));
        Object.assign(live, board);
        Object.assign(sources.aerodatabox, { ok: true, fetchedAt });
        return;
      } catch (e) {
        sources.aerodatabox.error = message(e);
      }
    }
    // AirLabs only when AeroDataBox is missing or failed, to save its quota.
    if (sources.airlabs.configured) {
      try {
        const { board, fetchedAt } = await cached(icao, "airlabs", bucket(now, AIRLABS_TTL_MS), AIRLABS_TTL_MS, () => loadAirLabs(icao));
        Object.assign(live, board);
        Object.assign(sources.airlabs, { ok: true, fetchedAt, pages: board.pages });
      } catch (e) {
        sources.airlabs.error = message(e);
      }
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
