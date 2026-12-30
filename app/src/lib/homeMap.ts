import { geoPath, geoProjection, type Path, type Projection } from "d3-geo";
import { useEffect, useState } from "react";
import { NM_PER_RADIAN, apart, at, bearing, type Recap, type Route } from "./recap";
import type { Airport } from "./queries";

/*
 * The world seen from your home airport: every route from there is a straight
 * line in its true direction. It reaches as far as you flew, so a month in
 * Europe shows Europe and a year around the world the world. What is near gets
 * more room than what is far: one flight to Sydney would leave all of Europe in
 * a few pixels. The circles tell the distance.
 */
const NEAR = 0.2; // radians, about 700 nm: up to there distances are nearly true
const outward = (c: number) => Math.asinh(c / NEAR);
const fromHome = (x: number, y: number): [number, number] => {
  const c = Math.acos(Math.min(1, Math.max(-1, Math.cos(x) * Math.cos(y))));
  const k = c < 1e-6 ? 1 / NEAR : outward(c) / Math.sin(c);
  return [k * Math.cos(y) * Math.sin(x), k * Math.sin(y)];
};
const RINGS = [100, 250, 500, 1000, 2000, 5000, 9000];

let land: Promise<unknown> | null = null;
export const loadLand = () =>
  (land ??= Promise.all([import("world-atlas/land-50m.json"), import("topojson-client")])
    .then(([atlas, { feature }]) => feature(atlas.default, atlas.default.objects.land))
    .catch((e) => {
      land = null;
      throw e;
    }));
export function useLand() {
  const [shape, set] = useState<unknown>(null);
  useEffect(() => {
    let current = true;
    loadLand().then((s) => current && set(s), () => {}); // the routes tell enough without it
    return () => void (current = false);
  }, []);
  return shape;
}

export interface HomeMap {
  home: Airport;
  projection: Projection;
  path: Path;
  /** Distances to draw a circle at, with its radius in the drawing. */
  rings: { nm: number; r: number }[];
  /** The direction with the fewest airports, for the distances. */
  quiet: number;
  routes: (Route & { line: unknown })[];
  spots: { ident: string; airport: Airport; visits: number; x: number; y: number }[];
}

/** The map in a circle with radius `r` around (cx, cy). */
export function homeMap(recap: Recap, places: Map<string, Airport> | undefined, cx: number, cy: number, r: number, context?: CanvasRenderingContext2D): HomeMap | null {
  const home = recap.home ? places?.get(recap.home) : undefined;
  if (!home || !places) return null;
  const known = recap.airports.flatMap(([ident, visits]) => {
    const airport = places.get(ident);
    return airport ? [{ ident, airport, visits }] : [];
  });
  const furthest = Math.max(300, ...known.map((k) => apart(home, k.airport)));
  const reach = Math.min(Math.PI * 0.995, (furthest * 1.1) / NM_PER_RADIAN);
  const scale = r / outward(reach);
  const projection = geoProjection(fromHome)
    .rotate([-home.longitude, -home.latitude])
    .clipAngle((reach * 180) / Math.PI)
    .scale(scale)
    .translate([cx, cy])
    .precision(0.4);
  const rings: HomeMap["rings"] = [];
  for (const nm of RINGS) {
    const at = outward(nm / NM_PER_RADIAN) * scale;
    if (at - (rings.at(-1)?.r ?? 0) > r * 0.13 && at < r * 0.93) rings.push({ nm, r: at });
  }
  const courses = known.filter((k) => k.airport !== home).map((k) => bearing(home, k.airport));
  const room = (deg: number) => Math.min(180, ...courses.map((c) => Math.abs(((c - deg + 540) % 360) - 180)));
  // Below the middle when it is all the same: there you look for a scale.
  const quiet = [180, 165, 195, 150, 210, 135, 225, 120, 240, 105, 255, 90, 270, 75, 285, 60, 300, 45, 315, 30, 330, 15, 345, 0].reduce((a, b) => (room(b) > room(a) + 1 ? b : a));
  return {
    home,
    quiet,
    projection,
    path: geoPath(projection, context),
    rings,
    routes: recap.routes.flatMap((route) => {
      const [a, b] = [places.get(route.from), places.get(route.to)];
      return a && b ? [{ ...route, line: { type: "LineString", coordinates: [at(a), at(b)] } }] : [];
    }),
    spots: known.flatMap((k) => {
      const p = projection(at(k.airport));
      return p ? [{ ...k, x: p[0], y: p[1] }] : [];
    }),
  };
}

/** The airports with room for their code, the most visited first. */
export function namedSpots(map: HomeMap, max: number, size: number) {
  const taken: [number, number, number, number][] = [];
  const out: (HomeMap["spots"][number] & { left: boolean })[] = [];
  for (const s of map.spots) {
    if (out.length >= max) break;
    const w = size * 2.5;
    for (const left of [false, true]) {
      const x = left ? s.x - w - size * 0.5 : s.x + size * 0.2;
      const box: [number, number, number, number] = [x, s.y - size * 0.7, x + w, s.y + size * 0.7];
      if (taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
      taken.push(box);
      out.push({ ...s, left });
      break;
    }
  }
  return out;
}

/** The edge of the map as a compass, numbered as runways are: 36 is north. */
export const HEADINGS = Array.from({ length: 36 }, (_, i) => ({ deg: i * 10, name: i % 9 ? null : i ? String(i).padStart(2, "0") : "36" }));
