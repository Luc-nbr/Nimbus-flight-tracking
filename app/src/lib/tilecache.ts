// Persistent map cache. Every map request (style, tile JSON, vector and
// satellite tiles, terrain, fonts, sprites) goes through the "kcache://"
// protocol: tiles come from the browser's Cache Storage when they were seen
// before (instant, also offline) and from the network otherwise. The world's
// first zoom levels and the next zoom level around the view are fetched ahead,
// so zooming and panning seldom wait on the network.
import { addProtocol, type Map as MlMap, type RequestParameters } from "maplibre-gl";
import { flattenDem, isDem } from "./flatAirports";

const CACHE = "kronos-map-v1";
const PROTOCOL = "kcache";
/** Tiles older than this are still shown, then refreshed in the background. */
const REFRESH_AFTER_MS = 30 * 24 * 3600_000;
/** Style and tile JSON change when a new map version is published: prefer the network, briefly. */
const JSON_TIMEOUT_MS = 1500;

/** A stored style or tile JSON this young is used at once (and refreshed in the background). */
const JSON_FRESH_MS = 24 * 3600_000;

const hasCache = typeof caches !== "undefined";
let cachePromise: Promise<Cache> | null = null;
const openCache = () => (cachePromise ??= caches.open(CACHE));

/**
 * OpenFreeMap publishes a new map every week under a new folder
 * (/planet/20261214_190122_pt/…). Store tiles without that folder, so the
 * cache keeps working across versions; old tiles refresh after a month.
 */
const VERSIONED = /(tiles\.openfreemap\.org\/planet)\/\d{8}_\d{6}_pt\//;
export const cacheKey = (url: string) => url.replace(VERSIONED, "$1/current/");

async function store(url: string, res: Response) {
  if (!res.ok || !hasCache) return;
  const body = await res.clone().arrayBuffer();
  const headers = new Headers(res.headers);
  headers.set("x-kronos-cached", String(Date.now()));
  await (await openCache()).put(cacheKey(url), new Response(body, { status: 200, headers }));
}

/**
 * What is stored. A browser with a busy disk can leave this unanswered for
 * many seconds: then the map comes from the network, and the store is left
 * alone for a while.
 */
const CACHE_TIMEOUT_MS = 1500;
const CACHE_REST_MS = 30_000;
let restUntil = 0;
async function stored(key: string): Promise<Response | undefined> {
  if (Date.now() < restUntil) return undefined;
  let timer = 0;
  const late = new Promise<undefined>((done) => {
    timer = window.setTimeout(() => {
      restUntil = Date.now() + CACHE_REST_MS;
      done(undefined);
    }, CACHE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([openCache().then((c) => c.match(key)), late]);
  } finally {
    clearTimeout(timer);
  }
}

const age = (res: Response) => Date.now() - Number(res.headers.get("x-kronos-cached") ?? 0);

async function fromNetwork(url: string, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(url, { signal });
  if (res.ok) void store(url, res.clone()).catch(() => {});
  return res;
}

const refreshing = new Set<string>();
function refreshLater(url: string) {
  if (refreshing.has(url)) return;
  refreshing.add(url);
  setTimeout(() => void fromNetwork(url).catch(() => {}).finally(() => refreshing.delete(url)), 2000);
}

/**
 * Cache first for tiles and fonts. JSON (the style and tile lists) from the
 * cache when stored within a day, else network first with a short timeout.
 */
async function cachedFetch(url: string, kind: RequestParameters["type"], signal?: AbortSignal): Promise<Response> {
  if (!hasCache) return fetch(url, { signal });
  if (kind === "json") {
    const recent = await stored(url);
    if (recent && age(recent) < JSON_FRESH_MS) {
      refreshLater(url);
      return recent;
    }
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), JSON_TIMEOUT_MS);
    signal?.addEventListener("abort", () => timeout.abort());
    try {
      const res = await fromNetwork(url, timeout.signal);
      if (res.ok) return res;
    } catch {
      /* slow or offline: use the stored copy */
    } finally {
      clearTimeout(timer);
    }
    const hit = await stored(url);
    if (hit) return hit;
    return fetch(url, { signal });
  }
  const hit = await stored(cacheKey(url));
  if (hit) {
    if (age(hit) > REFRESH_AFTER_MS) refreshLater(url);
    return hit;
  }
  try {
    return await fromNetwork(url, signal);
  } catch (e) {
    // Offline while the store was slow: then wait for it after all.
    const slow = !signal?.aborted && Date.now() < restUntil ? await (await openCache()).match(cacheKey(url)) : undefined;
    if (slow) return slow;
    throw e;
  }
}

/** Tiles stored under a versioned folder by earlier versions: keep them under the stable key. */
async function migrateVersioned() {
  const cache = await openCache();
  for (const req of await cache.keys()) {
    const key = cacheKey(req.url);
    if (key === req.url) continue;
    if (!(await cache.match(key))) {
      const res = await cache.match(req);
      if (res) await cache.put(key, res);
    }
    await cache.delete(req);
  }
}

let installed = false;

/** Register the protocol once. Use transformRequest (below) to route requests through it. */
export function installTileCache() {
  if (installed) return;
  installed = true;
  if (hasCache) setTimeout(() => void migrateVersioned().catch(() => {}), 5000);
  addProtocol(PROTOCOL, async (params, abort) => {
    const url = params.url.slice(PROTOCOL.length + 3);
    const res = await cachedFetch(url, params.type, abort.signal);
    if (!res.ok) {
      // MapLibre treats missing tiles (404/204) as empty, not as errors.
      if (res.status === 404 || res.status === 204) return { data: params.type === "json" ? {} : new ArrayBuffer(0) };
      throw new Error(`${res.status} ${url}`);
    }
    const cacheControl = res.headers.get("cache-control");
    const expires = res.headers.get("expires");
    if (params.type === "json") return { data: await res.json(), cacheControl, expires };
    if (params.type === "string") return { data: await res.text(), cacheControl, expires };
    const data = await res.arrayBuffer();
    if (!isDem(url)) return { data, cacheControl, expires };
    // Stored as they came, and levelled each time: airports can then change with the runways.
    const other = async (u: string) => {
      const r = await cachedFetch(u, "arrayBuffer");
      if (!r.ok) throw new Error(`${r.status} ${u}`);
      return r.arrayBuffer();
    };
    return { data: await flattenDem(url, data, other), cacheControl, expires };
  });
}

/** For new Map({ transformRequest }): send every http(s) request through the cache. */
export function cacheRequest(url: string) {
  return /^https?:\/\//.test(url) ? { url: `${PROTOCOL}://${url}` } : { url };
}

// ---------------------------------------------------------------------------
// Prefetching

type Job = { url: string; batch?: Batch };
type Batch = { left: number; failed: number; done: (ok: boolean) => void };
const queue: Job[] = [];
const queued = new Set<string>();
let active = 0;
const PARALLEL = 4;

/** True while the pilot zooms or drags the map: fetching ahead waits, so every frame is for the map. */
let mapInHand: () => boolean = () => false;
let waiting: ReturnType<typeof setTimeout> | undefined;

function pump() {
  if (mapInHand()) {
    clearTimeout(waiting);
    waiting = setTimeout(pump, 250);
    return;
  }
  while (active < PARALLEL && queue.length) {
    const { url, batch } = queue.shift()!;
    active++;
    void (async () => {
      try {
        const cache = await openCache();
        if (!(await cache.match(cacheKey(url)))) {
          const res = await fromNetwork(url);
          if (!res.ok && res.status !== 404 && res.status !== 204 && batch) batch.failed++;
        }
      } catch {
        if (batch) batch.failed++;
      } finally {
        active--;
        queued.delete(url);
        if (batch && --batch.left === 0) batch.done(batch.failed === 0);
        // Leave the network to the visible tiles first.
        setTimeout(pump, 25);
      }
    })();
  }
}

/** Queue tiles to store. `front`: before the queue (the view now); `done` once all are tried. */
function enqueue(urls: string[], opts: { front?: boolean; done?: (ok: boolean) => void } = {}) {
  if (!hasCache) return;
  const fresh = urls.filter((u) => !queued.has(u));
  const batch = opts.done ? { left: fresh.length, failed: 0, done: opts.done } : undefined;
  if (batch && !fresh.length) batch.done(true);
  const jobs = fresh.map((url) => {
    queued.add(url);
    return { url, batch };
  });
  if (opts.front) queue.unshift(...jobs);
  else queue.push(...jobs);
  pump();
}

const tileUrl = (template: string, z: number, x: number, y: number) => template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));

function lonToX(lon: number, z: number) {
  return Math.floor(((lon + 180) / 360) * 2 ** z);
}
function latToY(lat: number, z: number) {
  const r = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
}

/** Tile templates of the sources that are on screen now (the vector chart, plus imagery or relief when shown). */
function visibleTemplates(map: MlMap): { template: string; maxzoom: number }[] {
  const out: { template: string; maxzoom: number }[] = [];
  const seen = new Set<string>();
  for (const layer of map.getStyle()?.layers ?? []) {
    if (!("source" in layer) || map.getLayoutProperty(layer.id, "visibility") === "none") continue;
    const id = String(layer.source);
    if (seen.has(id)) continue;
    seen.add(id);
    const src = map.getSource(id) as { tiles?: string[]; maxzoom?: number } | undefined;
    const t = src?.tiles?.[0];
    if (t && /^https?:\/\//.test(t)) out.push({ template: t, maxzoom: src?.maxzoom ?? 14 });
  }
  return out;
}

/** Every tiled source of the map (chart, imagery, relief), shown or not, so switching is instant too. */
function allTemplates(map: MlMap): { template: string; maxzoom: number; dem: boolean }[] {
  const out: { template: string; maxzoom: number; dem: boolean }[] = [];
  for (const [id, spec] of Object.entries(map.getStyle()?.sources ?? {})) {
    if (spec.type !== "vector" && spec.type !== "raster" && spec.type !== "raster-dem") continue;
    const src = map.getSource(id) as { tiles?: string[]; maxzoom?: number } | undefined;
    const t = src?.tiles?.[0];
    if (t && /^https?:\/\//.test(t)) out.push({ template: t, maxzoom: src?.maxzoom ?? 14, dem: spec.type === "raster-dem" });
  }
  return out;
}

/**
 * The whole world preloaded into the cache: zoom 0-6 (5,461 tiles a source,
 * the relief to 5), quietly in the background behind the tiles on screen.
 * A finished source is remembered, so later starts skip it.
 */
const WORLD_ZOOM = 6;
const DEM_ZOOM = 5;
const preloadKey = (template: string, z: number) => `kronos.preload.${cacheKey(template)}.${z}`;

function prefetchWorld(map: MlMap) {
  for (const { template, maxzoom, dem } of allTemplates(map)) {
    const top = Math.min(dem ? DEM_ZOOM : WORLD_ZOOM, maxzoom);
    const key = preloadKey(template, top);
    if (localStorage.getItem(key)) continue;
    const urls: string[] = [];
    for (let z = 0; z <= top; z++) {
      const n = 2 ** z;
      for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) urls.push(tileUrl(template, z, x, y));
    }
    enqueue(urls, { done: (ok) => ok && localStorage.setItem(key, String(Date.now())) });
  }
}

/** The view one and two zoom levels deeper (and one level out), so the next zoom steps are already there. */
function prefetchAround(map: MlMap) {
  const b = map.getBounds();
  const zoom = Math.floor(map.getZoom());
  const urls: string[] = [];
  for (const { template, maxzoom } of visibleTemplates(map)) {
    for (const z of [zoom + 1, zoom - 1, zoom + 2]) {
      if (z < 0 || z > maxzoom) continue;
      const n = 2 ** z;
      const x0 = lonToX(b.getWest(), z);
      const x1 = lonToX(b.getEast(), z);
      const y0 = latToY(b.getNorth(), z);
      const y1 = latToY(b.getSouth(), z);
      const tiles: string[] = [];
      for (let x = x0; x <= x1; x++) for (let y = Math.max(0, y0); y <= Math.min(n - 1, y1); y++) tiles.push(tileUrl(template, z, ((x % n) + n) % n, y));
      // A very wide view at a deep zoom would be too many: skip it.
      if (tiles.length <= 96) urls.push(...tiles);
    }
  }
  enqueue(urls, { front: true });
}

/** Start prefetching for this map: the whole world, then around every view. */
export function prefetchTiles(map: MlMap) {
  if (!hasCache) return () => {};
  mapInHand = () => map.isZooming() || map.dragPan.isActive() || map.dragRotate.isActive();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let world: ReturnType<typeof setTimeout> | undefined;
  const onIdle = () => {
    clearTimeout(timer);
    timer = setTimeout(() => prefetchAround(map), 300);
  };
  // A source added later (another base map, the relief in 3D) is preloaded too.
  const onSource = (e: { sourceDataType?: string; isSourceLoaded?: boolean }) => {
    if (e.sourceDataType !== "metadata") return;
    clearTimeout(world);
    world = setTimeout(() => prefetchWorld(map), 3000);
  };
  world = setTimeout(() => prefetchWorld(map), 1500);
  map.on("idle", onIdle);
  map.on("sourcedata", onSource);
  return () => {
    mapInHand = () => false;
    clearTimeout(world);
    clearTimeout(timer);
    map.off("idle", onIdle);
    map.off("sourcedata", onSource);
  };
}
