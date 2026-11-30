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

/** Recolour OpenFreeMap's dark style in the graphite palette: grey land, near-black sea, readable labels. */
export function tuneDarkStyle(map: MlMap) {
  const set = (layer: string, prop: string, value: string) => {
    if (map.getLayer(layer)) map.setPaintProperty(layer, prop as Parameters<MlMap["setPaintProperty"]>[1], value);
  };
  set("background", "background-color", "#1c1c1e");
  set("water", "fill-color", "#0c0c0d");
  set("waterway", "line-color", "#0c0c0d");
  set("landcover_wood", "fill-color", "#202022");
  set("landuse_park", "fill-color", "#202022");
  set("landuse_residential", "fill-color", "#222224");
  set("landcover_ice_shelf", "fill-color", "#29292c");
  set("landcover_glacier", "fill-color", "#29292c");
  set("building", "fill-color", "#19191b");
  set("aeroway-area", "fill-color", "#29292c");
  set("aeroway-runway", "line-color", "#46464b");
  set("aeroway-taxiway", "line-color", "#36363a");
  set("highway_minor", "line-color", "#2a2a2d");
  set("highway_major_inner", "line-color", "#323235");
  set("highway_motorway_inner", "line-color", "#38383c");
  set("boundary_country_z0-4", "line-color", "#5a5a60");
  set("boundary_country_z5-", "line-color", "#5a5a60");
  set("boundary_state", "line-color", "#3a3a3e");
  set("water_name", "text-color", "#5a5a60");
  set("water_name", "text-halo-color", "rgba(0,0,0,0)");
  for (const id of ["place_other", "place_suburb", "place_village", "place_town", "place_city", "place_city_large", "place_state"]) {
    set(id, "text-color", "#a1a1a8");
    set(id, "text-halo-color", "#0b0b0c");
  }
  for (const id of ["place_country_other", "place_country_minor", "place_country_major"]) {
    set(id, "text-color", "#d4d4d8");
    set(id, "text-halo-color", "#0b0b0c");
  }
  // Fewer, simpler labels: one name per place (English or Latin script, not two
  // scripts stacked), and no regions, hamlets or street names.
  const oneName = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]];
  for (const l of map.getStyle().layers ?? []) {
    if (l.type !== "symbol") continue;
    if (l.id.startsWith("place_") || l.id === "water_name") map.setLayoutProperty(l.id, "text-field", oneName as never);
  }
  for (const id of ["place_state", "place_other", "place_suburb", "highway_name_other", "highway_name_motorway", "water_name"]) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "none");
  }
}

/**
 * Sentinel-2 cloudless 2024 mosaic by EOX (CC BY-NC-SA 4.0: fine for personal,
 * non-commercial use), no key needed. Shown darkened under the vector borders
 * and labels.
 */
const SATELLITE_SOURCE = "nimbus-satellite";
const SATELLITE_LAYER = "nimbus-satellite";
const SATELLITE_TILES = "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg";
const SATELLITE_ATTRIBUTION =
  '<a href="https://s2maps.eu" target="_blank" rel="noreferrer">Sentinel-2 cloudless 2024</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2024)';

/** Switch between the darkened satellite base and the plain graphite chart. */
export function setSatellite(map: MlMap, on: boolean) {
  const style = map.getStyle();
  if (!style?.layers) return;
  if (!map.getSource(SATELLITE_SOURCE)) {
    map.addSource(SATELLITE_SOURCE, { type: "raster", tiles: [SATELLITE_TILES], tileSize: 256, maxzoom: 14, attribution: SATELLITE_ATTRIBUTION });
  }
  if (!map.getLayer(SATELLITE_LAYER)) {
    // Directly above the background, under every vector layer.
    const above = style.layers.find((l) => l.id !== "background")?.id;
    map.addLayer(
      {
        id: SATELLITE_LAYER,
        type: "raster",
        source: SATELLITE_SOURCE,
        paint: { "raster-brightness-max": 0.62, "raster-saturation": -0.35, "raster-contrast": 0.08, "raster-fade-duration": 200 },
      },
      above,
    );
  }
  map.setLayoutProperty(SATELLITE_LAYER, "visibility", on ? "visible" : "none");
  // The chart's own land, water and buildings would hide the imagery.
  for (const l of style.layers) {
    if (l.id === SATELLITE_LAYER || ("source" in l && String(l.source).startsWith("nimbus"))) continue;
    const base = l.type === "background" || l.type === "fill" || l.type === "fill-extrusion" || l.id === "waterway" || l.id.startsWith("highway") || l.id.startsWith("road") || l.id.startsWith("bridge") || l.id.startsWith("tunnel");
    if (base) map.setLayoutProperty(l.id, "visibility", on ? "none" : "visible");
  }
}

/** Camera marker for screenshots on the map. */
export function addCameraIcon(map: MlMap, name = "nimbus-camera") {
  if (map.hasImage(name)) return;
  const size = 40;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#161617";
  ctx.beginPath();
  ctx.arc(20, 20, 19, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#f4f4f5";
  ctx.lineWidth = 2.5;
  ctx.strokeRect(10, 14, 20, 14);
  ctx.fillStyle = "#f4f4f5";
  ctx.fillRect(15, 11, 8, 4);
  ctx.beginPath();
  ctx.arc(20, 21, 4.2, 0, Math.PI * 2);
  ctx.stroke();
  map.addImage(name, ctx.getImageData(0, 0, size, size), { pixelRatio: 2 });
}
