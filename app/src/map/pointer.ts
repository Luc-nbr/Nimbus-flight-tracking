import type { MapGeoJSONFeature, MapMouseEvent, Map as MlMap, Point } from "maplibre-gl";

/**
 * Clicks and hover for every clickable layer of the map, with one look-up for
 * all of them. MapLibre's own per-layer mouse events search the map three
 * times per layer on every mouse move, and in the 3D view each search follows
 * a ray over the terrain: with the airports on the map that took 150 ms a move
 * and moving or zooming stuttered. Here the map is searched once, when the
 * pointer rests for a moment, and never while the map is being moved.
 */

/** The features of one target's layers under the pointer, topmost first. */
export type FeatureHit = { features: MapGeoJSONFeature[] };

export interface PointerTarget {
  layers: string[];
  /** False while there is nothing to hit (no data), so its source is not searched. */
  active: () => boolean;
  /** Undefined: these layers take no clicks now. */
  onClick: () => ((e: FeatureHit) => void) | undefined;
  /** Called with the features under the pointer, and with null when it leaves. */
  onHover: () => ((e: FeatureHit | null) => void) | undefined;
}

/** The pointer rests this long before the map is searched. */
const REST_MS = 40;
/** The hover ends at once when the pointer goes this far (pixels) from where it began. */
const LEAVE_PX = 24;

class Pointer {
  private targets = new Set<PointerTarget>();
  private hovered = new Set<PointerTarget>();
  private at: Point | null = null;
  private hoverAt: Point | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private map: MlMap) {
    map.on("mousemove", (e) => this.move(e));
    map.on("mouseout", () => {
      this.at = null;
      clearTimeout(this.timer);
      this.leave();
    });
    map.on("click", (e) => this.click(e));
    map.on("remove", () => clearTimeout(this.timer));
  }

  add(t: PointerTarget) {
    this.targets.add(t);
    return () => {
      this.targets.delete(t);
      if (this.hovered.delete(t) && !this.hovered.size) this.map.getCanvas().style.cursor = "";
    };
  }

  private move(e: MapMouseEvent) {
    this.at = e.point;
    if (this.hoverAt && this.hoverAt.dist(e.point) > LEAVE_PX) this.leave();
    this.wait();
  }

  private wait() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.rest(), REST_MS);
  }

  private rest() {
    if (!this.at) return;
    // While the pilot drags, turns or zooms the map: look once it stands still.
    if (this.map.isZooming() || this.map.isRotating() || this.map.dragPan.isActive()) return this.wait();
    const hits = this.search(this.at, (t) => Boolean(t.onHover() || t.onClick()));
    for (const t of [...this.hovered]) {
      if (hits.has(t)) continue;
      this.hovered.delete(t);
      t.onHover()?.(null);
    }
    let clickable = false;
    for (const [t, features] of hits) {
      this.hovered.add(t);
      clickable ||= Boolean(t.onClick());
      t.onHover()?.({ features });
    }
    this.hoverAt = hits.size ? this.at : null;
    this.map.getCanvas().style.cursor = clickable ? "pointer" : "";
  }

  private leave() {
    this.hoverAt = null;
    if (!this.hovered.size) return;
    const left = [...this.hovered];
    this.hovered.clear();
    this.map.getCanvas().style.cursor = "";
    for (const t of left) t.onHover()?.(null);
  }

  private click(e: MapMouseEvent) {
    for (const [t, features] of this.search(e.point, (t) => Boolean(t.onClick()))) t.onClick()?.({ features });
  }

  /** What lies at a point, per target, in the order the targets were added. */
  private search(point: Point, wanted: (t: PointerTarget) => boolean): Map<PointerTarget, MapGeoJSONFeature[]> {
    const out = new Map<PointerTarget, MapGeoJSONFeature[]>();
    const zoom = this.map.getZoom();
    const shown = (id: string) => {
      const l = this.map.getLayer(id);
      return Boolean(l) && zoom >= (l!.minzoom ?? 0) && zoom < (l!.maxzoom ?? 25);
    };
    const live: [PointerTarget, string[]][] = [];
    for (const t of this.targets) {
      if (!wanted(t) || !t.active()) continue;
      const layers = t.layers.filter(shown);
      if (layers.length) live.push([t, layers]);
    }
    if (!live.length) return out;
    const all = this.map.queryRenderedFeatures(point, { layers: live.flatMap(([, l]) => l) });
    if (!all.length) return out;
    for (const [t, layers] of live) {
      const features = all.filter((f) => layers.includes(f.layer.id));
      if (features.length) out.set(t, features);
    }
    return out;
  }
}

const pointers = new WeakMap<MlMap, Pointer>();

/** Clicks and hover for these layers until the returned function is called. */
export function addPointerTarget(map: MlMap, target: PointerTarget) {
  let p = pointers.get(map);
  if (!p) pointers.set(map, (p = new Pointer(map)));
  return p.add(target);
}
