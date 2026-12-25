// Real flight numbers per route, from the open Standing Data of the Virtual
// Radar Server community (CC0, updated daily): one file per airline with the
// route flown under each callsign. The live board only knows the coming hours;
// this knows KL1001 is Amsterdam to London on any day. Numbers no longer flown
// can linger in it, so flights on the live board always come first.
import { useQueries } from "@tanstack/react-query";
import type { Carrier } from "./routes";
import { icaoAirline, learnAirlineCodes } from "./simbriefLink";

const SOURCE = "https://raw.githubusercontent.com/vradarserver/standing-data/main/";
const CACHE = "kronos-flight-numbers-1";
const KEEP_MS = 7 * 24 * 3600_000;

export interface FlightNumber {
  /** As on the ticket: "KL1001". */
  number: string;
  /** ICAO airline code: "KLM". */
  airline: string;
  /** Without the airline: "1001". */
  digits: string;
  /** The airline as listed on the route. */
  carrier: Carrier;
}

/** "EHAM-EGLL" to the numbers flown on it. */
type AirlineRoutes = Record<string, string[]>;

/** Airlines that fly under more than one code, all sold as the first. */
const SISTERS: Record<string, [icao: string, iata: string][]> = {
  U2: [["EZY", "U2"], ["EJU", "EC"], ["EZS", "DS"]],
  W6: [["WZZ", "W6"], ["WMT", "W4"], ["WUK", "W9"]],
};

/** Numbers that carry no passengers. */
const CARGO: Record<string, RegExp> = { DLH: /^8\d{3}$/ };

/** Small JSON kept on disk for a week; an older copy still serves without internet. */
async function kept<T>(key: string, load: () => Promise<T>): Promise<T> {
  const cache = typeof caches === "undefined" ? null : await caches.open(CACHE).catch(() => null);
  const url = `https://kronos.invalid/${key}`;
  const old = await cache?.match(url).then((r) => r?.json() as Promise<{ at: number; data: T }> | undefined).catch(() => undefined);
  if (old && Date.now() - old.at < KEEP_MS) return old.data;
  try {
    const data = await load();
    await cache?.put(url, new Response(JSON.stringify({ at: Date.now(), data }))).catch(() => {});
    return data;
  } catch (e) {
    if (old) return old.data;
    throw e;
  }
}

/** The lines of a file, or null when there is no such file. */
async function lines(path: string): Promise<string[] | null> {
  const res = await fetch(SOURCE + path, { signal: AbortSignal.timeout(20_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Flight numbers: ${res.status}`);
  return (await res.text()).split(/\r?\n/).slice(1).filter(Boolean);
}

/** Callsign,Code,Number,AirlineCode,AirportCodes to numbers per leg. Callsigns like KLM27M are no flight numbers. */
export function parseRoutes(rows: string[]): AirlineRoutes {
  const out: AirlineRoutes = {};
  for (const row of rows) {
    const [, code, digits, , airports] = row.split(",");
    if (!airports || !/^\d{1,4}$/.test(digits) || CARGO[code]?.test(digits)) continue;
    const stops = airports.split("-");
    for (let i = 1; i < stops.length; i++) (out[`${stops[i - 1]}-${stops[i]}`] ??= []).push(digits);
  }
  return out;
}

const loaded = new Map<string, Promise<AirlineRoutes>>();
/** All routes of an airline (ICAO code). Large airlines are split into files by first digit. */
function airlineRoutes(icao: string): Promise<AirlineRoutes> {
  let p = loaded.get(icao);
  if (!p) {
    p = kept(`routes/${icao}`, async () => {
      const file = `routes/schema-01/${icao[0]}/${icao}`;
      const all = await lines(`${file}-all.csv`);
      return parseRoutes(all ?? (await Promise.all([..."0123456789"].map((d) => lines(`${file}-${d}.csv`)))).flatMap((l) => l ?? []));
    });
    p.catch(() => loaded.delete(icao)); // try again next time
    loaded.set(icao, p);
  }
  return p;
}

let codes: Promise<Record<string, string[]>> | null = null;
/** ICAO codes per IATA code, for airlines we do not know ourselves. IATA codes are not unique. */
function airlineCodes() {
  codes ??= kept("airlines", async () => {
    const out: Record<string, string[]> = {};
    for (const row of (await lines("airlines/schema-01/airlines.csv")) ?? []) {
      // Code,Name,ICAO,IATA,…: the name may be quoted, with commas in it.
      const m = /^[^,]*,(?:"(?:[^"]|"")*"|[^,]*),([A-Z]{3}),([A-Z0-9]{2}),/.exec(row);
      if (m) (out[m[2]] ??= []).push(m[1]);
    }
    return out;
  });
  codes.catch(() => (codes = null));
  return codes;
}

/** The usual kind of number first (BA431 before BA2761), then from low to high. */
export function sortNumbers(digits: string[]): string[] {
  const list = [...new Set(digits)];
  const ofLength = (n: number) => list.filter((d) => d.length === n).length;
  return list.sort((a, b) => ofLength(b.length) - ofLength(a.length) || a.length - b.length || Number(a) - Number(b));
}

/** The numbers an airline flies from one airport to another (ICAO codes). */
export async function flightNumbers(carrier: Carrier, orig: string, dest: string): Promise<FlightNumber[]> {
  const iata = carrier.iata?.toUpperCase();
  if (!iata) return [];
  const own = icaoAirline(iata) ?? (iata.length === 3 ? iata : null);
  const airlines: [string, string][] = SISTERS[iata] ?? (own ? [[own, iata]] : ((await airlineCodes())[iata] ?? []).slice(0, 4).map((icao) => [icao, iata]));
  const found = await Promise.all(
    airlines.map(async ([airline, prefix]) =>
      sortNumbers((await airlineRoutes(airline))[`${orig}-${dest}`] ?? []).map((digits): FlightNumber => ({ number: `${prefix}${digits}`, airline, digits, carrier })),
    ),
  );
  const list = found.flat();
  if (!own && list[0]) learnAirlineCodes([{ number: list[0].number, callsign: `${list[0].airline}${list[0].digits}` }]);
  return list;
}

/** The flight numbers on a route, for each of its airlines. */
export function useFlightNumbers(orig: string | null, dest: string | null, carriers: Carrier[]) {
  const listed = carriers.filter((c) => c.iata);
  return useQueries({
    queries: listed.map((c) => ({
      queryKey: ["flight-numbers", c.iata, orig, dest],
      enabled: Boolean(orig && dest),
      staleTime: Infinity,
      retry: 1,
      queryFn: () => flightNumbers(c, orig!, dest!),
    })),
    combine: (results) => {
      // Where easyJet and easyJet Europe are both listed, each number goes with its own airline.
      const all = results.flatMap((r) => r.data ?? []);
      const byOwn = new Set(all.filter((n) => n.number.startsWith(n.carrier.iata)).map((n) => n.number));
      const numbers = all.filter((n) => n.number.startsWith(n.carrier.iata) || !byOwn.has(n.number));
      return { numbers, loading: results.some((r) => r.isLoading), failed: results.some((r) => r.isError) };
    },
  });
}
