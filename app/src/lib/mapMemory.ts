// Keeps the map's memory use down, without making it draw less.
//
// 1. In 3D the map paints every run of flat layers (land, imagery, lines) into
//    its own 5.6 MB texture for each piece of terrain on screen. A line layer
//    above a label starts a new run, so a handful of the app's lines spread
//    between the labels tripled that (400 MB). All flat layers go under the
//    first label: one run, and labels stay readable over the lines.
// 2. MapLibre keeps the textures of tiles it dropped, without a limit, to use
//    again. A few are plenty.
// 3. Tiles beside those on screen are kept for the next move. When the pilot has
//    not touched the map for a while (reading, or cruising with the camera on
//    the aircraft) they go: 300 MB in 2D. They are on disk, so close by.
// 4. In the tray or minimized there is nothing to draw: the map shrinks to a
//    postage stamp and lets its kept tiles go. They are on disk (tilecache.ts),
//    so they are back at once when the window opens.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Map as MlMap } from "maplibre-gl";
import { GLOW_LAYER } from "../map/GlobeGlow";
import { hasTracker } from "./tracker";

const FLAT = new Set(["background", "fill", "line", "raster", "hillshade", "color-relief"]);

/** Tiles kept beside those on screen: at most this many a source, and this many screens' worth. */
export const TILES_KEPT = 64;
export const SCREENS_KEPT = 3;
/** Dropped textures kept to use again, a size. */
const SPARE_TEXTURES = 8;
/** This long without zooming, dragging or turning, and the kept tiles go. */
const REST_MS = 30_000;
/** The camera moves of a pilot (following the aircraft is none). */
const HANDS_ON = ["zoomstart", "dragstart", "rotatestart", "pitchstart"] as const;

/**
 * Moves all flat layers to under the first dot, label or marker, in the same
 * order. `lifted` remembers which of them lay above the labels (the app's own
 * lines): layers added later under the labels, such as the night shading, must
 * stay below those, or they darken them.
 */
function flatLayersTogether(map: MlMap, lifted: Set<string>) {
  const order = map.getLayersOrder().filter((id) => id !== GLOW_LAYER); // that one lies under the globe
  const flat = (id: string) => FLAT.has(map.getLayer(id)?.type ?? "");
  const first = order.findIndex((id) => !flat(id));
  if (first < 0) return;
  const label = order.findIndex((id) => map.getLayer(id)?.type === "symbol");
  if (label >= 0) for (const id of order.slice(label)) if (flat(id)) lifted.add(id);
  const flats = order.filter(flat);
  const want = [...flats.filter((id) => !lifted.has(id)), ...flats.filter((id) => lifted.has(id))];
  const from = want.findIndex((id, i) => order[i] !== id);
  if (from >= 0) for (const id of want.slice(from)) map.moveLayer(id, order[first]);
}

type Texture = { destroy(): void };
type Internals = {
  painter?: { _tileTextures?: Record<string, Texture[]> };
  _maxTileCacheSize?: number | null;
  /** Looks again at which tiles to show and keep, at the next frame. */
  _update?(): void;
};

function dropSpareTextures(map: MlMap, keep: number) {
  for (const list of Object.values((map as unknown as Internals).painter?._tileTextures ?? {})) {
    while (list.length > keep) list.pop()!.destroy();
  }
}

/** Watches the map for as long as it lives; returns the clean-up. */
export function leanMap(map: MlMap) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lifted = new Set<string>();
  const tidy = () => {
    clearTimeout(timer);
    timer = setTimeout(() => flatLayersTogether(map, lifted), 0);
  };
  const idle = () => dropSpareTextures(map, quiet ? 0 : SPARE_TEXTURES);
  map.on("styledata", tidy);
  map.on("idle", idle);
  tidy();

  const own = map as unknown as Internals;
  let resting = false;
  let rest: ReturnType<typeof setTimeout> | undefined;
  const keepTiles = () => (own._maxTileCacheSize = quiet || resting ? 0 : TILES_KEPT);
  const active = (e?: unknown) => {
    if ((e as { flyAlong?: boolean } | undefined)?.flyAlong) return;
    clearTimeout(rest);
    rest = setTimeout(() => {
      resting = true;
      keepTiles();
      own._update?.();
    }, REST_MS);
    if (!resting) return;
    resting = false;
    keepTiles();
  };
  for (const e of HANDS_ON) map.on(e, active);
  active();

  const container = map.getContainer();
  const apply = () => {
    // Without a size the map falls back to its smallest (400 × 300).
    container.style.display = quiet ? "none" : "";
    keepTiles();
    map.resize();
  };
  listeners.add(apply);
  if (quiet) apply();
  return () => {
    clearTimeout(timer);
    clearTimeout(rest);
    for (const e of HANDS_ON) map.off(e, active);
    listeners.delete(apply);
    map.off("styledata", tidy);
    map.off("idle", idle);
  };
}

// ---------------------------------------------------------------------------
// Nobody looking: the window is in the tray or minimized

let quiet = false;
const listeners = new Set<() => void>();

function setQuiet(on: boolean) {
  if (on === quiet) return;
  quiet = on;
  listeners.forEach((l) => l());
}

if (hasTracker) {
  void listen<boolean>("window://quiet", (e) => setQuiet(e.payload)).catch(() => {});
  // Started in the tray: the event came before this page was there to hear it.
  void invoke<boolean>("window_quiet").then((on) => setQuiet(on === true)).catch(() => {});
}
