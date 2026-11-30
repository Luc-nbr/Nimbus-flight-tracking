// Airport departure / arrival boards from real-world data.
//
//   GET /functions/v1/airport-board?icao=EHAM
//
// Sources (both optional; set the secrets you have, see README):
//   AeroDataBox (RapidAPI): live schedules with gate, terminal, aircraft and
//     status. Secret AERODATABOX_API_KEY.
//   OpenSky Network: yesterday's flights actually seen by ADS-B, free.
//     Secrets OPENSKY_CLIENT_ID and OPENSKY_CLIENT_SECRET (API client).
//
// Results are cached per airport in public.airport_board_cache, so every
// pilot looking at the same airport shares one upstream call: AeroDataBox
// for 15 minutes, OpenSky for 6 hours. Keys never leave the server.

import { fromOpenSky, parseAeroDataBox, tidy, type BoardFlight, type Direction } from "./normalize.ts";

const ADB_BASE = Deno.env.get("AERODATABOX_BASE_URL") ?? "https://aerodatabox.p.rapidapi.com";
const ADB_HOST = Deno.env.get("AERODATABOX_HOST") ?? "aerodatabox.p.rapidapi.com";
const ADB_KEY = Deno.env.get("AERODATABOX_API_KEY") ?? "";
const OSKY_BASE = Deno.env.get("OPENSKY_BASE_URL") ?? "https://opensky-network.org/api";
const OSKY_TOKEN_URL =
  Deno.env.get("OPENSKY_TOKEN_URL") ?? "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token";
const OSKY_ID = Deno.env.get("OPENSKY_CLIENT_ID") ?? "";
const OSKY_SECRET = Deno.env.get("OPENSKY_CLIENT_SECRET") ?? "";

const ADB_TTL_MS = 15 * 60_000;
const OSKY_TTL_MS = 6 * 3600_000;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

// Cache access with plain PostgREST calls (no client library to download).
const REST = `${Deno.env.get("SUPABASE_URL")}/rest/v1/airport_board_cache`;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const restHeaders = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" };

type Board = Record<Direction, BoardFlight[]>;
interface SourceState {
  configured: boolean;
  ok: boolean;
  fetchedAt: string | null;
  error?: string;
}

async function cached(icao: string, source: string, windowStart: Date, ttlMs: number, load: () => Promise<Board>) {
  const q = new URLSearchParams({
    select: "payload,fetched_at",
    icao: `eq.${icao}`,
    source: `eq.${source}`,
    window_start: `eq.${windowStart.toISOString()}`,
  });
  const rows = (await fetch(`${REST}?${q}`, { headers: restHeaders }).then((r) => (r.ok ? r.json() : []))) as {
    payload: Board;
    fetched_at: string;
  }[];
  const data = rows[0];
  if (data && Date.now() - new Date(data.fetched_at).getTime() < ttlMs) {
    return { board: data.payload as Board, fetchedAt: data.fetched_at as string };
  }
  const board = await load();
  const fetchedAt = new Date().toISOString();
  await fetch(REST, {
    method: "POST",
    headers: { ...restHeaders, Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ icao, source, window_start: windowStart.toISOString(), fetched_at: fetchedAt, payload: board }),
  });
  return { board, fetchedAt };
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
  const res = await fetch(`${ADB_BASE}/flights/airports/icao/${icao}?${params}`, {
    headers: { "X-RapidAPI-Key": ADB_KEY, "X-RapidAPI-Host": ADB_HOST },
  });
  if (res.status === 204) return { departures: [], arrivals: [] };
  if (!res.ok) throw new Error(`AeroDataBox ${res.status}`);
  return parseAeroDataBox(await res.json());
}

let osToken: { value: string; expires: number } | null = null;
async function openSkyToken(): Promise<string> {
  if (osToken && osToken.expires > Date.now() + 30_000) return osToken.value;
  const res = await fetch(OSKY_TOKEN_URL, {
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
    const res = await fetch(`${OSKY_BASE}/flights/${kind}?airport=${icao}&begin=${begin}&end=${end}`, {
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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = new URL(req.url);
  let icao = url.searchParams.get("icao") ?? "";
  if (!icao && req.method === "POST") icao = ((await req.json().catch(() => ({}))) as { icao?: string }).icao ?? "";
  icao = icao.trim().toUpperCase();
  if (!/^[A-Z0-9]{3,7}$/.test(icao)) {
    return Response.json({ error: "Pass an ICAO airport code, e.g. ?icao=EHAM" }, { status: 400, headers: cors });
  }

  const sources: Record<"aerodatabox" | "opensky", SourceState> = {
    aerodatabox: { configured: Boolean(ADB_KEY), ok: false, fetchedAt: null },
    opensky: { configured: Boolean(OSKY_ID && OSKY_SECRET), ok: false, fetchedAt: null },
  };
  const live: Board = { departures: [], arrivals: [] };
  const yesterday: Board = { departures: [], arrivals: [] };

  const now = new Date();
  const quarter = new Date(Math.floor(now.getTime() / ADB_TTL_MS) * ADB_TTL_MS);
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));

  await Promise.all([
    sources.aerodatabox.configured &&
      cached(icao, "aerodatabox", quarter, ADB_TTL_MS, () => loadAeroDataBox(icao))
        .then(({ board, fetchedAt }) => {
          Object.assign(live, board);
          Object.assign(sources.aerodatabox, { ok: true, fetchedAt });
        })
        .catch((e) => (sources.aerodatabox.error = String(e.message ?? e))),
    sources.opensky.configured &&
      cached(icao, "opensky", dayStart, OSKY_TTL_MS, () => loadOpenSky(icao, dayStart))
        .then(({ board, fetchedAt }) => {
          Object.assign(yesterday, board);
          Object.assign(sources.opensky, { ok: true, fetchedAt });
        })
        .catch((e) => (sources.opensky.error = String(e.message ?? e))),
  ]);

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
