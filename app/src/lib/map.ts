import type { Map as MlMap } from "maplibre-gl";


/** Free vector tiles from OpenFreeMap (OpenStreetMap data, no API key). */
export const MAP_STYLE = "https://tiles.openfreemap.org/styles/dark";

export const ALTITUDE_COLOR = [
  "interpolate",
  ["linear"],
  ["get", "alt"],
  0, "#22c55e",
  5000, "#a3e635",
  15000, "#facc15",
  25000, "#f97316",
  35000, "#ef4444",
  45000, "#a78bfa",
] as const;

/** Make a longitude series continuous so lines crossing 180° do not wrap the globe. */
export function unwrap(coords: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  let offset = 0;
  for (let i = 0; i < coords.length; i++) {
    let [lon, lat] = coords[i];
    if (i > 0) {
      const prev = coords[i - 1][0];
      if (lon - prev > 180) offset -= 360;
      else if (prev - lon > 180) offset += 360;
    }
    lon += offset;
    out.push([lon, lat]);
  }
  return out;
}

/** Draw the aircraft icon (pointing north) and register it on the map. */
export function addPlaneIcon(map: MlMap, name = "plane", color = "#f8fafc") {
  if (map.hasImage(name)) return;
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.translate(size / 2, size / 2);
  const p = new Path2D(
    "M0,-26 C2.5,-26 3.5,-22 3.5,-18 L3.5,-6 L24,6 L24,11 L3.5,4 L3,17 L9,22 L9,26 L0,23.5 L-9,26 L-9,22 L-3,17 L-3.5,4 L-24,11 L-24,6 L-3.5,-6 L-3.5,-18 C-3.5,-22 -2.5,-26 0,-26 Z",
  );
  ctx.lineWidth = 4;
  ctx.strokeStyle = "rgba(10,16,32,0.9)";
  ctx.stroke(p);
  ctx.fillStyle = color;
  ctx.fill(p);
  map.addImage(name, ctx.getImageData(0, 0, size, size), { pixelRatio: 2 });
}

/**
 * The flight path as a 3D curtain: one thin extruded quad per segment, from
 * the ground up to the altitude flown (metres), for fill-extrusion layers.
 */
export function altitudeCurtain(points: { lon: number; lat: number; alt: number }[], widthM = 70) {
  const coords = unwrap(points.map((p) => [p.lon, p.lat]));
  const features = [];
  for (let i = 1; i < coords.length; i++) {
    const [x1, y1] = coords[i - 1];
    const [x2, y2] = coords[i];
    const k = Math.cos((y1 * Math.PI) / 180) || 1e-6;
    const dx = (x2 - x1) * k;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len === 0) continue;
    const w = widthM / 111_320 / 2;
    const ox = ((-dy / len) * w) / k;
    const oy = (dx / len) * w;
    const alt = Math.max(0, (points[i - 1].alt + points[i].alt) / 2);
    features.push({
      type: "Feature" as const,
      properties: { alt, h: alt * 0.3048 },
      geometry: {
        type: "Polygon" as const,
        coordinates: [[[x1 + ox, y1 + oy], [x2 + ox, y2 + oy], [x2 - ox, y2 - oy], [x1 - ox, y1 - oy], [x1 + ox, y1 + oy]]],
      },
    });
  }
  return { type: "FeatureCollection" as const, features };
}

/** Segments of a path as features carrying altitude, for altitude-coloured lines. */
export function altitudeSegments(points: { lon: number; lat: number; alt: number }[]) {
  const coords = unwrap(points.map((p) => [p.lon, p.lat]));
  const features = [];
  for (let i = 1; i < coords.length; i++) {
    features.push({
      type: "Feature" as const,
      properties: { alt: (points[i - 1].alt + points[i].alt) / 2 },
      geometry: { type: "LineString" as const, coordinates: [coords[i - 1], coords[i]] },
    });
  }
  return { type: "FeatureCollection" as const, features };
}

export function boundsOf(coords: [number, number][]): [[number, number], [number, number]] | null {
  if (!coords.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of coords) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return [[minX, minY], [maxX, maxY]];
}

/** Move a point along a heading, for smooth live movement between updates. */
export function deadReckon(lat: number, lon: number, headingDeg: number, speedKt: number, seconds: number): [number, number] {
  const dist = (speedKt * seconds) / 3600 / 60; // degrees of latitude
  const h = (headingDeg * Math.PI) / 180;
  const dLat = dist * Math.cos(h);
  const dLon = (dist * Math.sin(h)) / Math.max(Math.cos((lat * Math.PI) / 180), 0.01);
  return [lat + dLat, lon + dLon];
}

/** Points along the great circle between two [lon, lat] points, longitudes kept continuous. */
export function greatCircle([lon1, lat1]: [number, number], [lon2, lat2]: [number, number], steps = 64): [number, number][] {
  const r = Math.PI / 180;
  const xyz = (lon: number, lat: number) => [Math.cos(lat * r) * Math.cos(lon * r), Math.cos(lat * r) * Math.sin(lon * r), Math.sin(lat * r)];
  const a = xyz(lon1, lat1);
  const b = xyz(lon2, lat2);
  const d = Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  if (d < 1e-6) return [[lon1, lat1], [lon2, lat2]];
  const out: [number, number][] = [];
  let prev = lon1;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * a[0] + B * b[0];
    const y = A * a[1] + B * b[1];
    const z = A * a[2] + B * b[2];
    let lon = Math.atan2(y, x) / r;
    while (lon - prev > 180) lon -= 360;
    while (prev - lon > 180) lon += 360;
    prev = lon;
    out.push([lon, Math.atan2(z, Math.sqrt(x * x + y * y)) / r]);
  }
  return out;
}

export const EMPTY_FC = { type: "FeatureCollection" as const, features: [] };

/**
 * Airport marker: a filled disc with four short points (N/E/S/W), the
 * classic chart aerodrome symbol, in mauve.
 */
export function addAirportIcon(map: MlMap, name: string, color: string) {
  if (map.hasImage(name)) return;
  const size = 40; // drawn at 2x for sharp edges (pixelRatio 2)
  const c = size / 2;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(c, c, 11, 0, Math.PI * 2);
  ctx.fill();
  // four points, each a narrow triangle from the disc edge outwards
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const px = -dy;
    const py = dx;
    ctx.beginPath();
    ctx.moveTo(c + dx * 17, c + dy * 17);
    ctx.lineTo(c + dx * 9 + px * 3, c + dy * 9 + py * 3);
    ctx.lineTo(c + dx * 9 - px * 3, c + dy * 9 - py * 3);
    ctx.closePath();
    ctx.fill();
  }
  map.addImage(name, ctx.getImageData(0, 0, size, size), { pixelRatio: 2 });
}

/** Recolour OpenFreeMap's very dark style: grey land, darker sea, readable labels. */
export function tuneDarkStyle(map: MlMap) {
  const set = (layer: string, prop: string, value: string) => {
    if (map.getLayer(layer)) map.setPaintProperty(layer, prop as Parameters<MlMap["setPaintProperty"]>[1], value);
  };
  // Slate land on a deeper sea, from the design-system background (#0f172a).
  set("background", "background-color", "#1e293b");
  set("water", "fill-color", "#0b1220");
  set("waterway", "line-color", "#0b1220");
  set("landcover_wood", "fill-color", "#1f2b3e");
  set("landuse_park", "fill-color", "#1f2b3e");
  set("landuse_residential", "fill-color", "#222e43");
  set("landcover_ice_shelf", "fill-color", "#27344b");
  set("landcover_glacier", "fill-color", "#27344b");
  set("building", "fill-color", "#1a2436");
  set("aeroway-area", "fill-color", "#253247");
  set("aeroway-runway", "line-color", "#3d4b63");
  set("aeroway-taxiway", "line-color", "#2f3c52");
  set("highway_minor", "line-color", "#28344a");
  set("highway_major_inner", "line-color", "#2d3a51");
  set("highway_motorway_inner", "line-color", "#334158");
  set("boundary_country_z0-4", "line-color", "#475569");
  set("boundary_country_z5-", "line-color", "#475569");
  set("boundary_state", "line-color", "#334155");
  set("water_name", "text-color", "#475569");
  set("water_name", "text-halo-color", "rgba(0,0,0,0)");
  for (const id of ["place_other", "place_suburb", "place_village", "place_town", "place_city", "place_city_large", "place_state"]) {
    set(id, "text-color", "#94a3b8");
    set(id, "text-halo-color", "#0f172a");
  }
  for (const id of ["place_country_other", "place_country_minor", "place_country_major"]) {
    set(id, "text-color", "#cbd5e1");
    set(id, "text-halo-color", "#0f172a");
  }
}

/** Camera marker for screenshots on the map. */
export function addCameraIcon(map: MlMap, name = "nimbus-camera") {
  if (map.hasImage(name)) return;
  const size = 40;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#0f172a";
  ctx.beginPath();
  ctx.arc(20, 20, 19, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#f8fafc";
  ctx.lineWidth = 2.5;
  ctx.strokeRect(10, 14, 20, 14);
  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(15, 11, 8, 4);
  ctx.beginPath();
  ctx.arc(20, 21, 4.2, 0, Math.PI * 2);
  ctx.stroke();
  map.addImage(name, ctx.getImageData(0, 0, size, size), { pixelRatio: 2 });
}
