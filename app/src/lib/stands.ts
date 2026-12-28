// The stands of an airport the simulator has not told about yet: from
// OpenStreetMap (ODbL), with its taxiways, aprons and terminals for the ground
// plan. Every airport is asked for once and then kept on this PC.
import type { Ground, Stand } from "./addons";
import type { Airport } from "./queries";
import { loadRunways } from "./runways";

/** Public servers with the same data. The next one is asked when the first is slow or busy. */
const SERVERS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
const NEXT_AFTER = 5_000;
const PATIENCE = 30_000;
const CACHE = "kronos-stands-v1";
const MAX_AGE = 90 * 86_400_000;
/** Stands further from any runway than this belong to another airport. */
const REACH_M = 2_500;

/** What fits on a stand, from small to large. */
export interface StandSize {
  name: string;
  /** Under the number of the stand. */
  short: string;
  like: string;
  /** From this many metres between its middle and its edge: half a wingspan. */
  from: number;
}
export const STAND_SIZES: StandSize[] = [
  { name: "GA aircraft", short: "GA", like: "Cessna 172, TBM, small jets", from: 0 },
  { name: "Regional", short: "Regional", like: "ATR 72, CRJ, E190", from: 12 },
  { name: "Narrowbody", short: "Narrow", like: "A320, 737", from: 17 },
  { name: "Small widebody", short: "767", like: "767, A310", from: 24 },
  { name: "Widebody", short: "Wide", like: "A330, 787, 777", from: 30 },
  { name: "A380", short: "A380", like: "A380 and everything smaller", from: 40 },
];
/** The largest kind of aircraft a stand of the simulator is made for. Seaplanes at a dock have no size. */
export const standSize = (s: Stand): StandSize | undefined => (s.kind === "dock" ? undefined : [...STAND_SIZES].reverse().find((z) => Math.round(s.radiusM) >= z.from));

type Point = { lat: number; lon: number };
type XY = [number, number];
export interface OsmElement {
  type: "node" | "way" | "relation";
  tags?: Record<string, string>;
  lat?: number;
  lon?: number;
  geometry?: (Point | null)[];
  bounds?: { minlat: number; minlon: number; maxlat: number; maxlon: number };
}
export interface OpenPlaces {
  stands: Stand[];
  ground: Ground;
}

const question = ({ latitude, longitude }: Airport) =>
  `[out:json][timeout:25];nwr(around:5000,${latitude.toFixed(4)},${longitude.toFixed(4)})["aeroway"~"^(parking_position|gate|stand|taxiway|taxilane|apron|terminal)$"];out tags geom qt;`;

/** The first server that answers. */
function ask(a: Airport): Promise<string> {
  const stop = new AbortController();
  const body = new URLSearchParams({ data: question(a) });
  const timers: ReturnType<typeof setTimeout>[] = [];
  return new Promise<string>((resolve, reject) => {
    let left = SERVERS.length;
    const asked = new Set<number>();
    const go = (i: number) => {
      const url = SERVERS[i];
      if (!url || asked.has(i) || stop.signal.aborted) return;
      asked.add(i);
      timers.push(setTimeout(() => go(i + 1), NEXT_AFTER));
      fetch(url, { method: "POST", body, signal: stop.signal })
        .then(async (r) => {
          if (!r.ok) throw new Error(String(r.status));
          const text = await r.text();
          // A server that ran out of time says so in a "remark", with half an answer.
          const { elements, remark } = JSON.parse(text) as { elements?: unknown[]; remark?: string };
          if (!Array.isArray(elements) || remark) throw new Error(remark ?? "no elements");
          resolve(text);
        })
        .catch((e) => {
          if (--left) go(i + 1);
          else reject(e instanceof Error ? e : new Error(String(e)));
        });
    };
    timers.push(setTimeout(() => reject(new Error("OpenStreetMap did not answer.")), PATIENCE));
    go(0);
  }).finally(() => {
    timers.forEach(clearTimeout);
    stop.abort();
  });
}

async function kept(a: Airport): Promise<string> {
  const key = `https://stands.kronos/${a.ident}`;
  const cache = await caches.open(CACHE).catch(() => null);
  const hit = await cache?.match(key);
  if (hit && Date.now() - Number(hit.headers.get("x-kronos-saved") ?? 0) < MAX_AGE) return hit.text();
  try {
    const text = await ask(a);
    await cache?.put(key, new Response(text, { headers: { "x-kronos-saved": String(Date.now()) } })).catch(() => {});
    return text;
  } catch (e) {
    // Offline or busy: an old copy is better than none.
    if (hit) return hit.text();
    throw e;
  }
}

const far = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const direction = (from: XY, to: XY) => ((Math.atan2(to[0] - from[0], to[1] - from[1]) * 180) / Math.PI + 360) % 360;
/** Metres from a point to the line between two others. */
function beside(p: XY, a: XY, b: XY) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return far(p, [a[0] + t * dx, a[1] + t * dy]);
}
const middle = (line: XY[]): XY => {
  const [xs, ys] = [line.map((p) => p[0]), line.map((p) => p[1])];
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
};

/** What OpenStreetMap has, as a ground plan in metres around the airport's own position. */
export function arrangeOpen(elements: OsmElement[], a: Pick<Airport, "latitude" | "longitude">, runways: Ground["runways"]): OpenPlaces {
  const [perLon, perLat] = [111_320 * Math.cos((a.latitude * Math.PI) / 180), 111_200];
  const metres = (p: Point): XY => [(p.lon - a.longitude) * perLon, (p.lat - a.latitude) * perLat];
  const line = (e: OsmElement): XY[] =>
    e.type === "node" ? [metres({ lat: e.lat!, lon: e.lon! })]
    : e.geometry ? e.geometry.filter((p): p is Point => Boolean(p)).map(metres)
    : e.bounds ? [metres({ lat: (e.bounds.minlat + e.bounds.maxlat) / 2, lon: (e.bounds.minlon + e.bounds.maxlon) / 2 })]
    : [];
  const strips = runways.map((r) => {
    const [dx, dy] = [(Math.sin((r.heading * Math.PI) / 180) * r.length) / 2, (Math.cos((r.heading * Math.PI) / 180) * r.length) / 2];
    return [[r.x - dx, r.y - dy], [r.x + dx, r.y + dy]] as [XY, XY];
  });
  const here = (p: XY) => (strips.length ? strips.some(([s, e]) => beside(p, s, e) < REACH_M) : far(p, [0, 0]) < REACH_M);
  const all = elements.map((e) => ({ e, kind: e.tags?.aeroway ?? "", line: line(e) })).filter((x) => x.line.length && here(middle(x.line)));
  const of = (...kinds: string[]) => all.filter((x) => kinds.includes(x.kind));

  const ground: Ground = { runways, taxiways: [], roads: [], names: [], aprons: [], terminals: [] };
  const longest = new Map<string, { length: number; at: XY }>();
  for (const { e, kind, line } of of("taxiway", "taxilane")) {
    const width = parseFloat(e.tags?.width ?? "") || (kind === "taxiway" ? 23 : 15);
    for (let i = 1; i < line.length; i++) {
      const [p, q] = [line[i - 1]!, line[i]!];
      ground.taxiways.push([...p, ...q, width]);
      const [name, length] = [e.tags?.ref ?? "", far(p, q)];
      if (name && length > (longest.get(name)?.length ?? 0)) longest.set(name, { length, at: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2] });
    }
  }
  ground.names = [...longest].map(([name, { at }]) => [name, ...at]);
  ground.aprons = of("apron").map((x) => x.line).filter((l) => l.length > 3);
  ground.terminals = of("terminal").map((x) => x.line).filter((l) => l.length > 3);

  const nearestTaxi = (p: XY) => {
    let best: XY | null = null;
    let near = 400;
    for (const [x1, y1, x2, y2] of ground.taxiways)
      for (const q of [[x1, y1], [x2, y2], [(x1 + x2) / 2, (y1 + y2) / 2]] as XY[]) if (far(p, q) < near) [best, near] = [q, far(p, q)];
    return { at: best, metres: near };
  };
  const gates = of("gate").map((x) => ({ ...x, at: middle(x.line) }));
  type Found = { name: string; at: XY; heading: number; kind: string };
  const named = (e: OsmElement) => (e.tags?.ref ?? e.tags?.name ?? e.tags?.local_ref ?? "").split(";")[0]!.trim();
  const facing = (at: XY) => {
    const lane = nearestTaxi(at).at;
    return lane ? direction(lane, at) : 0;
  };
  let found: Found[] = of("parking_position", "stand").map(({ e, line }) => {
    // Painted as the line an aircraft follows: it comes from the taxiway and stops at the other end.
    let at = middle(line);
    let heading = parseFloat(e.tags?.direction ?? e.tags?.heading ?? "");
    if (line.length > 1 && far(line[0]!, line.at(-1)!) > 8) {
      const way = nearestTaxi(line[0]!).metres <= nearestTaxi(line.at(-1)!).metres ? line : [...line].reverse();
      const [stop, before] = [way.at(-1)!, way.at(-2)!];
      heading = direction(before, stop);
      const back = Math.min(20, far(before, stop) / 2);
      at = [stop[0] - Math.sin((heading * Math.PI) / 180) * back, stop[1] - Math.cos((heading * Math.PI) / 180) * back];
    }
    const passengers = gates.some((g) => far(g.at, at) < 90);
    return { name: named(e), at, heading: Number.isFinite(heading) ? heading : facing(at), kind: passengers ? "gate" : "ramp" };
  });
  if (!found.length) found = gates.map(({ e, at }) => ({ name: named(e), at, heading: facing(at), kind: "gate" }));
  // A field with nothing but a place to park: start there.
  if (!found.length) found = of("apron").map(({ e, line }) => ({ name: named(e) || "Apron", at: middle(line), heading: facing(middle(line)), kind: "ramp" }));

  // Every stand gets a name of its own, and those without one a number, from north-west to south-east.
  found.sort((p, q) => p.at[0] - p.at[1] - (q.at[0] - q.at[1]));
  const used = new Map<string, XY>();
  let count = 0;
  const stands: Stand[] = [];
  for (const f of found) {
    let name = /^\d+[A-Z]?$/i.test(f.name) ? `Stand ${f.name}` : f.name.replace(/^([A-Z]{1,2})[\s-]*(\d)/i, (_, l: string, n: string) => `${l.toUpperCase()} ${n}`);
    const twin = used.get(name);
    // Drawn twice, as a point and as a line.
    if (name && twin && far(twin, f.at) < 40) continue;
    if (!name || twin) {
      do name = `Stand ${++count}`;
      while (used.has(name) || found.some((x) => x.name === String(count)));
    }
    used.set(name, f.at);
    stands.push({ name, kind: f.kind, x: f.at[0], y: f.at[1], heading: f.heading, radiusM: 0, latitude: a.latitude + f.at[1] / perLat, longitude: a.longitude + f.at[0] / perLon });
  }
  // How large it is, is not known: as large as its neighbours leave room for.
  for (const s of stands) {
    let room = 72;
    for (const o of stands) if (o !== s) room = Math.min(room, Math.hypot(o.x - s.x, o.y - s.y));
    s.radiusM = Math.max(10, room / 2);
  }
  return { stands, ground };
}

/** The runways, from the open database of OurAirports. */
async function openRunways(a: Airport): Promise<Ground["runways"]> {
  const list = (await loadRunways().catch(() => null))?.get(a.ident) ?? [];
  const [perLon, perLat] = [111_320 * Math.cos((a.latitude * Math.PI) / 180), 111_200];
  return list.map((r) => {
    const [[px, py], [qx, qy]] = [r.ends[0], r.ends[1]].map((e) => [(e.lon - a.longitude) * perLon, (e.lat - a.latitude) * perLat]) as [XY, XY];
    return { x: (px + qx) / 2, y: (py + qy) / 2, heading: r.ends[0].heading, length: Math.hypot(qx - px, qy - py), width: (r.widthFt ?? 100) * 0.3048, names: [r.ends[0].ident, r.ends[1].ident] };
  });
}

/** The runways at once, for while the stands are being looked up. */
export const runwaysOf = async (a: Airport): Promise<OpenPlaces> => ({ stands: [], ground: { runways: await openRunways(a), taxiways: [], roads: [], names: [] } });

export async function openPlaces(a: Airport): Promise<OpenPlaces> {
  const [text, runways] = await Promise.all([kept(a), openRunways(a)]);
  return arrangeOpen((JSON.parse(text) as { elements: OsmElement[] }).elements, a, runways);
}
