// Airports are flat, whatever the ground under them does. The open elevation
// data has the hills, the trees and the noise of the place, and a runway
// draped over that ripples. So the ground around the runways is levelled in
// the elevation tiles themselves, before the map gets them: everything on top
// (imagery, runways, lights, aircraft, hillshade) follows by itself.
import { loadRunways, type Runway } from "./runways";

const TILE = 256;
/** Tiles further out show no more of an airport than a few pixels. */
const FROM_ZOOM = 10;
/** The level of an airport is always read here, so that it is the same in every tile and at every zoom. */
const LEVEL_ZOOM = 11;
/** The runways can still be on their way the first time; not longer than this. */
const PATIENCE_MS = 8000;

const DEM = /elevation-tiles-prod\/terrarium\/(\d+)\/(\d+)\/(\d+)\.png/;
export const isDem = (url: string) => DEM.test(url);

type Point = [x: number, y: number];
export interface Field {
  /** Corners around the runway ends, on the map from 0 to 1. */
  hull: Point[];
  /** Points on the runways, where its level is read. */
  samples: Point[];
  /** Metres of a whole map width at this latitude. */
  scale: number;
  /** Flat until here, metres from the hull; from there it goes over into the terrain. */
  core: number;
  edge: number;
  level?: Promise<number | null>;
}

const project = (lat: number, lon: number): Point => {
  const s = Math.sin((lat * Math.PI) / 180);
  return [(lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
};

/** The corners around some points (monotone chain). */
export function hullOf(points: Point[]): Point[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const q of list) {
      while (out.length > 1) {
        const [a, b] = [out[out.length - 2]!, out[out.length - 1]!];
        if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(q);
    }
    return out.slice(0, -1);
  };
  return [...half(p), ...half(p.reverse())];
}

/** How far a point is from a hull, 0 inside it. In the unit of the points. */
export function distance(hull: Point[], x: number, y: number): number {
  let best = Infinity;
  let inside = hull.length > 2;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    const [dx, dy, px, py] = [b[0] - a[0], b[1] - a[1], x - a[0], y - a[1]];
    if (dx * py - dy * px < 0) inside = false;
    const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, (px - t * dx) ** 2 + (py - t * dy) ** 2);
  }
  return inside ? 0 : Math.sqrt(best);
}

/** What has to be levelled for an airport. Runways that cannot be right (a typing error in a coordinate) are left out. */
export function fieldOf(runways: Runway[]): Field | null {
  const first = runways[0]?.ends[0];
  if (!first || Math.abs(first.lat) > 80) return null;
  const scale = 40_075_017 * Math.cos((first.lat * Math.PI) / 180);
  const [ox, oy] = project(first.lat, first.lon);
  const samples: Point[] = [];
  const ends: Point[] = [];
  let longest = 0;
  for (const { ends: [le, he] } of runways) {
    const [a, b] = [project(le.lat, le.lon), project(he.lat, he.lon)];
    const length = Math.hypot(a[0] - b[0], a[1] - b[1]) * scale;
    if (length > 7000 || Math.max(...[a, b].map(([x, y]) => Math.hypot(x - ox, y - oy))) * scale > 9000) continue;
    longest = Math.max(longest, length);
    ends.push(a, b);
    for (let i = 0; i <= 8; i++) samples.push([a[0] + ((b[0] - a[0]) * i) / 8, a[1] + ((b[1] - a[1]) * i) / 8]);
  }
  if (!ends.length) return null;
  // The terminals and aprons are beside the runways, further away at a larger airport.
  const core = Math.max(120, Math.min(600, longest * 0.2));
  return { hull: hullOf(ends), samples, scale, core, edge: core + Math.max(200, Math.min(900, longest * 0.35)) };
}

/**
 * Level the ground of these airports in the pixels of a tile. Inside a field
 * it is exactly its level; at the edge it goes over into the terrain.
 */
export function levelTile(px: Uint8ClampedArray, z: number, tx: number, ty: number, fields: { field: Field; level: number }[]): boolean {
  const n = TILE * 2 ** z;
  let changed = false;
  const near = fields.map(({ field, level }) => {
    const hull = field.hull.map(([x, y]): Point => [x * n - tx * TILE, y * n - ty * TILE]);
    const m = field.scale / n;
    const [xs, ys, r] = [hull.map((p) => p[0]), hull.map((p) => p[1]), field.edge / m];
    return { hull, level, core: field.core / m, edge: r, x0: Math.min(...xs) - r, x1: Math.max(...xs) + r, y0: Math.min(...ys) - r, y1: Math.max(...ys) + r };
  });
  for (let y = 0; y < TILE; y++) {
    const row = near.filter((f) => y + 0.5 > f.y0 && y + 0.5 < f.y1);
    if (!row.length) continue;
    for (let x = 0; x < TILE; x++) {
      let flat = 0;
      let sum = 0;
      let total = 0;
      for (const f of row) {
        if (x + 0.5 < f.x0 || x + 0.5 > f.x1) continue;
        const d = distance(f.hull, x + 0.5, y + 0.5);
        if (d >= f.edge) continue;
        const t = d <= f.core ? 1 : (f.edge - d) / (f.edge - f.core);
        const w = t * t * (3 - 2 * t);
        flat = Math.max(flat, w);
        // Where two airports meet, the ground belongs to the one it is flat for.
        const own = w / (1.0001 - w);
        sum += own * f.level;
        total += own;
      }
      if (!total) continue;
      const i = (y * TILE + x) * 4;
      const ground = px[i]! * 256 + px[i + 1]! + px[i + 2]! / 256 - 32768;
      const v = Math.max(0, Math.min(65535.99, ground + (sum / total - ground) * flat + 32768));
      const whole = Math.floor(v);
      px[i] = whole >> 8;
      px[i + 1] = whole & 255;
      px[i + 2] = Math.floor((v - whole) * 256);
      changed = true;
    }
  }
  return changed;
}

async function pixels(data: ArrayBuffer): Promise<{ canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D; image: ImageData }> {
  const bitmap = await createImageBitmap(new Blob([data]), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const canvas = new OffscreenCanvas(TILE, TILE);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { canvas, ctx, image: ctx.getImageData(0, 0, TILE, TILE) };
}

const byDegree = new Map<string, Field[]>();
let ready: Promise<boolean> | null = null;
/** Every airport, by the degree squares it is in. */
function index(): Promise<boolean> {
  ready ??= loadRunways().then(
    (all) => {
      for (const runways of all.values()) {
        const field = fieldOf(runways);
        if (!field) continue;
        const squares = new Set(runways.flatMap((r) => r.ends.map((e) => `${Math.floor(e.lat)} ${Math.floor(e.lon)}`)));
        for (const s of squares) byDegree.set(s, [...(byDegree.get(s) ?? []), field]);
      }
      return true;
    },
    () => {
      ready = null; // offline: again with the next tile
      return false;
    },
  );
  return ready;
}

const latOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

function fieldsIn(z: number, x: number, y: number): Field[] {
  const n = 2 ** z;
  const found = new Set<Field>();
  // Half a tenth of a degree around the tile: the furthest an edge reaches.
  const [south, north] = [latOf((y + 1) / n) - 0.05, latOf(y / n) + 0.05];
  const [west, east] = [(x / n) * 360 - 180 - 0.15, ((x + 1) / n) * 360 - 180 + 0.15];
  for (let lat = Math.floor(south); lat <= Math.floor(north); lat++) for (let lon = Math.floor(west); lon <= Math.floor(east); lon++) for (const f of byDegree.get(`${lat} ${lon}`) ?? []) found.add(f);
  return [...found].filter((f) => {
    const r = f.edge / f.scale;
    const [xs, ys] = [f.hull.map((p) => p[0]), f.hull.map((p) => p[1])];
    return Math.max(...xs) + r > x / n && Math.min(...xs) - r < (x + 1) / n && Math.max(...ys) + r > y / n && Math.min(...ys) - r < (y + 1) / n;
  });
}

/** The median height along the runways. */
async function levelOf(field: Field, tile: (z: number, x: number, y: number) => Promise<Uint8ClampedArray>): Promise<number | null> {
  const n = TILE * 2 ** LEVEL_ZOOM;
  const heights = await Promise.all(
    field.samples.map(async ([x, y]) => {
      const [gx, gy] = [Math.floor(x * n), Math.floor(y * n)];
      const px = await tile(LEVEL_ZOOM, Math.floor(gx / TILE), Math.floor(gy / TILE));
      const i = ((gy % TILE) * TILE + (gx % TILE)) * 4;
      return px[i]! * 256 + px[i + 1]! + px[i + 2]! / 256 - 32768;
    }),
  );
  heights.sort((a, b) => a - b);
  return heights[heights.length >> 1] ?? null;
}

/** An elevation tile with its airports flat; as it was when there are none, or when that cannot be known now. */
export async function flattenDem(url: string, data: ArrayBuffer, load: (url: string) => Promise<ArrayBuffer>): Promise<ArrayBuffer | ImageBitmap> {
  const [, zs, xs, ys] = DEM.exec(url) ?? [];
  const [z, x, y] = [Number(zs), Number(xs), Number(ys)];
  if (!(z >= FROM_ZOOM) || !data.byteLength) return data;
  try {
    if (!(await Promise.race([index(), new Promise<boolean>((done) => setTimeout(done, PATIENCE_MS, false))]))) return data;
    const fields = fieldsIn(z, x, y);
    if (!fields.length) return data;
    const open = new Map<string, Promise<Uint8ClampedArray>>();
    const tile = (tz: number, tx: number, ty: number) => {
      const key = `${tz}/${tx}/${ty}`;
      if (!open.has(key)) open.set(key, load(url.replace(`${z}/${x}/${y}.png`, `${key}.png`)).then(async (d) => (await pixels(d)).image.data));
      return open.get(key)!;
    };
    const levels = await Promise.all(
      fields.map(async (field) => {
        field.level ??= levelOf(field, tile).catch(() => ((field.level = undefined), null));
        return { field, level: await field.level };
      }),
    );
    const known = levels.filter((l): l is { field: Field; level: number } => l.level != null);
    if (!known.length) return data;
    const { canvas, ctx, image } = await pixels(data);
    if (!levelTile(image.data, z, x, y, known)) return data;
    ctx.putImageData(image, 0, 0);
    return canvas.transferToImageBitmap();
  } catch {
    return data;
  }
}
