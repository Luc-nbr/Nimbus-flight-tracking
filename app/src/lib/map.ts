import type { Map as MlMap } from "maplibre-gl";
import { palette } from "./palette";


/** Free vector tiles from OpenFreeMap (OpenStreetMap data, no API key). */
export const MAP_STYLE = "https://tiles.openfreemap.org/styles/dark";


/**
 * How to show places on the globe: the middle of the smallest circle around
 * them, and its radius in degrees. A box of longitudes and latitudes says
 * little about a long route there: it can lie behind the horizon.
 */
export function circleAround(points: [number, number][]): { center: [number, number]; radius: number } {
  const R = Math.PI / 180;
  const v = points.map(([lon, lat]) => [Math.cos(lat * R) * Math.cos(lon * R), Math.cos(lat * R) * Math.sin(lon * R), Math.sin(lat * R)]);
  let c = v[0];
  let nearest = 1;
  // Each time a smaller step towards the place that is furthest away.
  for (let i = 1; i <= 60; i++) {
    let far = c;
    nearest = 1;
    for (const p of v) {
      const dot = p[0] * c[0] + p[1] * c[1] + p[2] * c[2];
      if (dot < nearest) [nearest, far] = [dot, p];
    }
    const next = c.map((x, k) => x + (far[k] - x) / (i + 1));
    const length = Math.hypot(...next) || 1;
    c = next.map((x) => x / length);
  }
  return { center: [Math.atan2(c[1], c[0]) / R, Math.asin(c[2]) / R], radius: Math.acos(Math.min(1, Math.max(-1, nearest))) / R };
}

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

/** The aircraft (pointing north) on a square canvas of `size` px. */
export function planeImage(color: string, size = 64): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.translate(size / 2, size / 2);
  ctx.scale(size / 64, size / 64);
  const p = new Path2D(
    "M0,-26 C2.5,-26 3.5,-22 3.5,-18 L3.5,-6 L24,6 L24,11 L3.5,4 L3,17 L9,22 L9,26 L0,23.5 L-9,26 L-9,22 L-3,17 L-3.5,4 L-24,11 L-24,6 L-3.5,-6 L-3.5,-18 C-3.5,-22 -2.5,-26 0,-26 Z",
  );
  ctx.lineWidth = 4;
  ctx.strokeStyle = "rgba(10,16,32,0.9)";
  ctx.stroke(p);
  ctx.fillStyle = color;
  ctx.fill(p);
  return ctx.getImageData(0, 0, size, size);
}

/** Draw the aircraft icon (pointing north) and register it on the map; recolours an existing one. */
export function addPlaneIcon(map: MlMap, name = "plane", color = "#f8fafc") {
  const img = planeImage(color);
  if (map.hasImage(name)) map.updateImage(name, img);
  else map.addImage(name, img, { pixelRatio: 2 });
}

/**
 * Vertical exaggeration of altitudes in the 3D view, by zoom. At true scale a
 * cruise at 11 km is a hair above a 1,500 km route, so zoomed out heights are
 * stretched (up to 28×); close in (chase cam, airports) they are real.
 */
export const ALT_STOPS: [zoom: number, factor: number][] = [
  [3, 5],
  [6, 4],
  [8, 2.5],
  [10, 1.5],
  [12, 1],
];

/** The exaggeration at a zoom, interpolated like the map's own expressions. */
export function altScale(zoom: number) {
  if (zoom <= ALT_STOPS[0][0]) return ALT_STOPS[0][1];
  for (let i = 1; i < ALT_STOPS.length; i++) {
    const [z1, k1] = ALT_STOPS[i];
    const [z0, k0] = ALT_STOPS[i - 1];
    if (zoom <= z1) return k0 + ((k1 - k0) * (zoom - z0)) / (z1 - z0);
  }
  return ALT_STOPS[ALT_STOPS.length - 1][1];
}

/** Metres that make about this many screen pixels at a zoom (mid latitudes). */
export const pxMetres = (zoom: number, px: number) => ((156_543 * 0.7) / 2 ** zoom) * px;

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

/**
 * The marker of an airport with a scenery on this PC: the aerodrome symbol in
 * polished gold, with a soft glow and a highlight. `idle`: the scenery is only
 * in the library, so a gold ring without the glow.
 */
export function addGoldAirportIcon(map: MlMap, name: string, idle: boolean) {
  if (map.hasImage(name)) return;
  const [light, middle, dark] = palette.gold;
  const size = 56; // at 2x, like the other markers: shrinking a larger one makes its edges grainy
  const c = 28;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  if (!idle) {
    const glow = ctx.createRadialGradient(c, c, 8, c, c, 27);
    glow.addColorStop(0, "rgba(255, 205, 92, 0.6)");
    glow.addColorStop(0.55, "rgba(255, 190, 70, 0.2)");
    glow.addColorStop(1, "rgba(255, 190, 70, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 56, 56);
  }
  const gold = ctx.createLinearGradient(c - 14, c - 16, c + 14, c + 16);
  gold.addColorStop(0, light);
  gold.addColorStop(0.45, middle);
  gold.addColorStop(1, dark);
  const symbol = new Path2D();
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    symbol.moveTo(c + dx * 19, c + dy * 19);
    symbol.lineTo(c + dx * 10 - dy * 3.6, c + dy * 10 + dx * 3.6);
    symbol.lineTo(c + dx * 10 + dy * 3.6, c + dy * 10 - dx * 3.6);
    symbol.closePath();
  }
  const disc = new Path2D();
  disc.arc(c, c, 12, 0, Math.PI * 2);
  // A thin dark rim, so the gold stands out on snow and desert too.
  ctx.lineJoin = "round";
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = "rgba(38, 24, 0, 0.75)";
  ctx.stroke(symbol);
  ctx.stroke(disc);
  ctx.fillStyle = gold;
  ctx.fill(symbol);
  ctx.fill(disc);
  if (idle) {
    ctx.fillStyle = "rgba(24, 20, 12, 0.92)";
    ctx.beginPath();
    ctx.arc(c, c, 7.6, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Bevel: a lighter inner edge at the top left, and the light on it.
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = "rgba(255, 250, 225, 0.85)";
    ctx.beginPath();
    ctx.arc(c, c, 9.6, Math.PI * 0.95, Math.PI * 1.6);
    ctx.stroke();
    ctx.strokeStyle = "rgba(95, 58, 4, 0.55)";
    ctx.beginPath();
    ctx.arc(c, c, 9.6, -Math.PI * 0.05, Math.PI * 0.6);
    ctx.stroke();
  }
  map.addImage(name, ctx.getImageData(0, 0, size, size), { pixelRatio: 2 });
}

export type BaseMap = "satellite" | "dark" | "light" | "terrain";

export const BASE_MAPS: { id: BaseMap; name: string; swatch: string }[] = [
  { id: "satellite", name: "Satellite", swatch: "linear-gradient(135deg,#2c3a2a,#5a5140 55%,#16222e)" },
  { id: "dark", name: "Dark", swatch: "linear-gradient(135deg,#2b2a2e,#38373c 60%,#141416)" },
  { id: "light", name: "Light", swatch: "linear-gradient(135deg,#f1ece0,#d5e2c4 50%,#a6c8e4 52%)" },
  { id: "terrain", name: "Terrain", swatch: "linear-gradient(135deg,#1c1c1c,#4a4a4a 45%,#1a1a1a 70%,#2e2e2e)" },
];

/** Airport diagram layers (from the chart's aeroway data), shown when zoomed in on an airport. */
const AD = {
  apron: "airport-apron",
  runway: "airport-runway",
  runwayLine: "airport-runway-centreline",
  taxiway: "airport-taxiway",
  taxiwayLine: "airport-taxiway-centreline",
  runwayLabel: "airport-runway-label",
  taxiwayLabel: "airport-taxiway-label",
  gateLabel: "airport-gate-label",
  aerodromeEdge: "airport-aerodrome-edge",
  apronEdge: "airport-apron-edge",
  runwayEdge: "airport-runway-edge",
  apronLabel: "airport-apron-label",
} as const;

/** A width in metres as line pixels by zoom (mid latitudes), doubling per zoom level. */
const metresWide = (m: number, from = 11) => {
  const stops: number[] = [];
  for (let z = from; z <= 19; z++) stops.push(z, Math.max(0.5, m / ((156_543 * 0.72) / 2 ** z)));
  return ["interpolate", ["exponential", 2], ["zoom"], ...stops];
};

/**
 * The airport diagram: aprons, runways (surface, dashed centre line, runway
 * numbers), taxiways (surface, yellow centre line, letters) and gate numbers,
 * like an airport chart. Uses the base chart's own data; added once.
 */
function addAirportDiagram(map: MlMap) {
  if (map.getLayer(AD.apron) || !map.getSource("openmaptiles")) return;
  const layers = map.getStyle().layers ?? [];
  const firstSymbol = layers.find((l) => l.type === "symbol")?.id;
  const firstPlace = layers.find((l) => l.id.startsWith("place_"))?.id ?? firstSymbol;
  const src = { source: "openmaptiles", "source-layer": "aeroway" } as const;
  const cls = (c: string) => ["==", ["get", "class"], c];
  const line = ["match", ["geometry-type"], ["LineString", "MultiLineString"], true, false];
  const area = ["match", ["geometry-type"], ["Polygon", "MultiPolygon"], true, false];
  // One layer that fails (an old style, a missing font) must not take the rest of the diagram with it.
  const add = (l: Record<string, unknown>, before?: string) => {
    try {
      map.addLayer(l as never, before && map.getLayer(before) ? before : undefined);
    } catch (e) {
      console.warn("airport diagram layer", l.id, e);
    }
  };

  add({ id: AD.apron, type: "fill", ...src, minzoom: 12, filter: ["all", cls("apron"), area], paint: { "fill-color": "#25252a" } }, firstSymbol);
  // Outlines of the airfield and its aprons, also over the satellite image.
  add({ id: AD.aerodromeEdge, type: "line", ...src, minzoom: 11, filter: ["all", cls("aerodrome"), area], paint: { "line-color": "#c58fb4", "line-opacity": 0.55, "line-width": 1.2, "line-dasharray": [3, 2] } }, firstSymbol);
  add({ id: AD.apronEdge, type: "line", ...src, minzoom: 13, filter: ["all", cls("apron"), area], paint: { "line-color": "#a1a1aa", "line-opacity": 0.6, "line-width": ["interpolate", ["linear"], ["zoom"], 13, 0.5, 17, 1.2] } }, firstSymbol);
  add({ id: AD.taxiway, type: "line", ...src, minzoom: 12, filter: ["all", cls("taxiway"), line], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#313136", "line-width": metresWide(23, 12) } }, firstSymbol);
  add({ id: AD.runway, type: "line", ...src, minzoom: 10, filter: ["all", cls("runway"), line], layout: { "line-cap": "butt" }, paint: { "line-color": "#45454c", "line-width": metresWide(45, 10) } }, firstSymbol);
  add({
    id: AD.taxiwayLine, type: "line", ...src, minzoom: 12, filter: ["all", cls("taxiway"), line],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#eab308", "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.5, 14, 1, 16, 1.8, 18, 3] },
  }, firstSymbol);
  add({
    id: AD.runwayLine, type: "line", ...src, minzoom: 12, filter: ["all", cls("runway"), line],
    paint: { "line-color": "#f4f4f5", "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.6, 15, 1.4, 17, 2.6], "line-dasharray": [6, 6] },
  }, firstSymbol);
  // Runway edge lines: the white side stripes of a real runway.
  add({
    id: AD.runwayEdge, type: "line", ...src, minzoom: 14, filter: ["all", cls("runway"), line],
    paint: { "line-color": "#f4f4f5", "line-opacity": 0.75, "line-width": 1, "line-gap-width": metresWide(42, 14) },
  }, firstSymbol);
  add({
    id: AD.apronLabel, type: "symbol", ...src, minzoom: 15, filter: ["all", cls("apron"), ["has", "ref"]],
    layout: { "text-field": ["concat", "Apron ", ["get", "ref"]], "text-font": ["Noto Sans Regular"], "text-size": 11 },
    paint: { "text-color": "#d4d4d8", "text-halo-color": "#141414", "text-halo-width": 1.5 },
  }, firstPlace);
  const label = (id: string, c: string, minzoom: number, size: [number, number], spacing: number) =>
    add({
      id, type: "symbol", ...src, minzoom, filter: ["all", cls(c), ["has", "ref"], line],
      layout: {
        "symbol-placement": "line", "symbol-spacing": spacing, "text-field": ["get", "ref"], "text-font": ["Noto Sans Bold"],
        "text-size": ["interpolate", ["linear"], ["zoom"], minzoom, size[0], 17, size[1]], "text-letter-spacing": 0.04, "text-max-angle": 30, "text-keep-upright": true,
      },
      paint: { "text-color": "#fafafa", "text-halo-color": "#141414", "text-halo-width": 2 },
    }, firstPlace);
  label(AD.runwayLabel, "runway", 11, [11, 15], 320);
  label(AD.taxiwayLabel, "taxiway", 13.5, [10, 13], 200);
  add({
    id: AD.gateLabel, type: "symbol", ...src, minzoom: 14.5, filter: ["all", cls("gate"), ["has", "ref"]],
    layout: { "text-field": ["get", "ref"], "text-font": ["Noto Sans Bold"], "text-size": ["interpolate", ["linear"], ["zoom"], 14.5, 9, 18, 13] },
    paint: { "text-color": "#86efac", "text-halo-color": "#141414", "text-halo-width": 1.5 },
  }, firstPlace);
  // The chart's own thin runway and taxiway lines are replaced by these.
  for (const id of ["aeroway-runway", "aeroway-runway-casing", "aeroway-taxiway"]) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "none");
}

type Theme = Record<string, [prop: string, value: string][]>;

const PLACE_LABELS = ["place_other", "place_suburb", "place_village", "place_town", "place_city", "place_city_large", "place_state"];
const COUNTRY_LABELS = ["place_country_other", "place_country_minor", "place_country_major"];

function chartTheme(c: {
  land: string; water: string; wood: string; residential: string; ice: string; building: string; aeroArea: string; runway: string; taxiway: string;
  apron: string; rwySurface: string; rwyLine: string; twySurface: string; twyLine: string; adText: string; adHalo: string; gate: string;
  roadMinor: string; roadMajor: string; motorway: string; casing: string; subtle: string; rail: string;
  border: string; state: string; place: string; country: string; halo: string;
}): Theme {
  const t: Theme = {
    background: [["background-color", c.land]],
    water: [["fill-color", c.water]],
    waterway: [["line-color", c.water]],
    landcover_wood: [["fill-color", c.wood]],
    landuse_park: [["fill-color", c.wood]],
    landuse_residential: [["fill-color", c.residential]],
    landcover_ice_shelf: [["fill-color", c.ice]],
    landcover_glacier: [["fill-color", c.ice]],
    building: [["fill-color", c.building]],
    "aeroway-area": [["fill-color", c.aeroArea]],
    "aeroway-runway": [["line-color", c.runway]],
    "aeroway-taxiway": [["line-color", c.taxiway]],
    highway_minor: [["line-color", c.roadMinor]],
    highway_major_inner: [["line-color", c.roadMajor]],
    highway_motorway_inner: [["line-color", c.motorway]],
    highway_major_casing: [["line-color", c.casing]],
    highway_motorway_casing: [["line-color", c.casing]],
    "aeroway-runway-casing": [["line-color", c.casing]],
    highway_major_subtle: [["line-color", c.subtle]],
    highway_motorway_subtle: [["line-color", c.subtle]],
    highway_path: [["line-color", c.subtle]],
    road_pier: [["line-color", c.subtle]],
    "boundary_country_z0-4": [["line-color", c.border]],
    "boundary_country_z5-": [["line-color", c.border]],
    boundary_state: [["line-color", c.state]],
    [AD.apron]: [["fill-color", c.apron]],
    [AD.runway]: [["line-color", c.rwySurface]],
    [AD.runwayLine]: [["line-color", c.rwyLine]],
    [AD.taxiway]: [["line-color", c.twySurface]],
    [AD.taxiwayLine]: [["line-color", c.twyLine]],
    [AD.runwayLabel]: [["text-color", c.adText], ["text-halo-color", c.adHalo]],
    [AD.taxiwayLabel]: [["text-color", c.adText], ["text-halo-color", c.adHalo]],
    [AD.gateLabel]: [["text-color", c.gate], ["text-halo-color", c.adHalo]],
  };
  for (const id of ["railway", "railway_dashline", "railway_minor", "railway_minor_dashline", "railway_transit", "railway_transit_dashline"]) t[id] = [["line-color", c.rail]];
  for (const id of PLACE_LABELS) t[id] = [["text-color", c.place], ["text-halo-color", c.halo]];
  for (const id of COUNTRY_LABELS) t[id] = [["text-color", c.country], ["text-halo-color", c.halo]];
  return t;
}

/** Graphite chart (also under the satellite and terrain views, for labels and borders). */
const DARK = chartTheme({
  land: "#2b2b2b", water: "#141414", wood: "#2d2d2d", residential: "#303030", ice: "#353535", building: "#333333", aeroArea: "#353535",
  runway: "#4a4a4a", taxiway: "#3d3d3d", roadMinor: "#333333", roadMajor: "#383838", motorway: "#3e3e3e", casing: "#242424", subtle: "#313131",
  rail: "#363636", border: "#5a5a5a", state: "#3c3c3c",
  place: "#8c8c8c", country: "#b8b8b8", halo: "#1a1a1a",
  apron: "#333333", rwySurface: "#4d4d4d", rwyLine: "#f4f4f4", twySurface: "#3a3a3a", twyLine: "#eab308", adText: "#f0f0f0", adHalo: "#141414", gate: "#86efac",
});

/** Daylight chart: like a paper atlas, with warm land, green woods, blue water and dark labels. */
const LIGHT = chartTheme({
  land: "#f1ece0", water: "#a6c8e4", wood: "#d5e2c4", residential: "#e8e2d6", ice: "#fbfdff", building: "#ddd6c9", aeroArea: "#e4dfd5",
  runway: "#c4c0b8", taxiway: "#d3cfc8", roadMinor: "#ffffff", roadMajor: "#fbf6ea", motorway: "#f4e3bd", casing: "#dcd6cb", subtle: "#e7e3db",
  rail: "#d4d0c8", border: "#9a8f86", state: "#cbc2b6",
  place: "#4b4b52", country: "#27272a", halo: "#ffffff",
  apron: "#e4e0d9", rwySurface: "#9b978f", rwyLine: "#ffffff", twySurface: "#c8c4bc", twyLine: "#ca8a04", adText: "#18181b", adHalo: "#ffffff", gate: "#15803d",
});

function applyTheme(map: MlMap, theme: Theme) {
  for (const [layer, props] of Object.entries(theme)) {
    if (!map.getLayer(layer)) continue;
    for (const [prop, value] of props) map.setPaintProperty(layer, prop as Parameters<MlMap["setPaintProperty"]>[1], value);
  }
}

/** One-time clean-up of OpenFreeMap's dark style: one name per place, fewer labels. */
export function tuneDarkStyle(map: MlMap) {
  applyTheme(map, DARK);
  // One name per place (English or Latin script, not two scripts stacked), and
  // no regions, hamlets, street or water names.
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

/**
 * Sharp satellite imagery from MapTiler when zoomed in (airports, runways):
 * from zoom 11 it covers the Sentinel-2 mosaic, which is sharp only to about
 * city level. Needs VITE_MAPTILER_KEY (free plan: non-commercial use); without
 * a key the Sentinel-2 mosaic is used at every zoom.
 */
const HD_SOURCE = "nimbus-satellite-hd";
const HD_LAYER = "nimbus-satellite-hd";
const HD_FROM_ZOOM = 11;
const MAPTILER_KEY = import.meta.env.VITE_MAPTILER_KEY;
let hdLoading = false;
let currentBase: BaseMap = "satellite";

/** Loads MapTiler's TileJSON (newest dataset first) and adds the HD layer above the mosaic. */
async function ensureHdSatellite(map: MlMap) {
  if (!MAPTILER_KEY || hdLoading || map.getSource(HD_SOURCE)) return;
  hdLoading = true;
  try {
    for (const dataset of ["satellite-v4", "satellite-v2"]) {
      const res = await fetch(`https://api.maptiler.com/tiles/${dataset}/tiles.json?key=${encodeURIComponent(MAPTILER_KEY)}`).catch(() => null);
      if (!res?.ok) continue;
      const tj = (await res.json()) as { tiles?: string[]; tileSize?: number; maxzoom?: number; attribution?: string };
      if (!tj.tiles?.length || map.getSource(HD_SOURCE)) return;
      map.addSource(HD_SOURCE, {
        type: "raster",
        tiles: tj.tiles,
        tileSize: tj.tileSize ?? 512,
        maxzoom: tj.maxzoom ?? 20,
        attribution: tj.attribution ?? '<a href="https://www.maptiler.com/copyright/" target="_blank" rel="noreferrer">© MapTiler</a>',
      });
      const above = map.getStyle().layers?.findIndex((l) => l.id === SATELLITE_LAYER) ?? -1;
      const before = above >= 0 ? map.getStyle().layers?.[above + 1]?.id : undefined;
      map.addLayer(
        {
          id: HD_LAYER,
          type: "raster",
          source: HD_SOURCE,
          minzoom: HD_FROM_ZOOM,
          layout: { visibility: currentBase === "satellite" ? "visible" : "none" },
          paint: { "raster-brightness-max": 0.7, "raster-saturation": -0.25, "raster-contrast": 0.06, "raster-fade-duration": 200, "raster-opacity": ["interpolate", ["linear"], ["zoom"], HD_FROM_ZOOM, 0, HD_FROM_ZOOM + 0.6, 1] as never },
        },
        before,
      );
      return;
    }
    console.warn("MapTiler satellite imagery unavailable: check VITE_MAPTILER_KEY and its allowed origins.");
  } finally {
    hdLoading = false;
  }
}

/** Open elevation data (AWS Terrain Tiles, Terrarium encoding), no key needed. Shared with the 3D view. */
export const TERRAIN_SOURCE = "nimbus-terrain";
const TERRAIN_TILES = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
const RELIEF_LAYER = "nimbus-relief";

export function ensureTerrainSource(map: MlMap) {
  if (!map.getSource(TERRAIN_SOURCE)) {
    map.addSource(TERRAIN_SOURCE, { type: "raster-dem", tiles: [TERRAIN_TILES], encoding: "terrarium", tileSize: 256, maxzoom: 14 });
  }
}

/**
 * Text of the app's own layers (airport codes, callsigns): light on the dark
 * views, dark on the daylight chart. Safe to call often; it only changes what differs.
 */
export function applyLabelTheme(map: MlMap, kind: BaseMap) {
  const light = kind === "light";
  const color = light ? "#1f1f23" : "#e4e4e7";
  const halo = light ? "rgba(255,255,255,0.9)" : "#141414";
  for (const l of map.getStyle()?.layers ?? []) {
    if (l.type !== "symbol" || !("source" in l) || l.source === "openmaptiles") continue;
    if (map.getPaintProperty(l.id, "text-color") !== color) map.setPaintProperty(l.id, "text-color", color);
    if (map.getPaintProperty(l.id, "text-halo-color") !== halo) map.setPaintProperty(l.id, "text-halo-color", halo);
  }
}

/** Switch the base under the app's layers: satellite imagery, graphite chart, daylight chart or shaded relief. */
export function setBaseMap(map: MlMap, kind: BaseMap) {
  const style = map.getStyle();
  if (!style?.layers) return;
  const firstVector = style.layers.find((l) => l.id !== "background")?.id;
  if (!map.getSource(SATELLITE_SOURCE)) {
    map.addSource(SATELLITE_SOURCE, { type: "raster", tiles: [SATELLITE_TILES], tileSize: 256, maxzoom: 14, attribution: SATELLITE_ATTRIBUTION });
  }
  if (!map.getLayer(SATELLITE_LAYER)) {
    map.addLayer(
      {
        id: SATELLITE_LAYER,
        type: "raster",
        source: SATELLITE_SOURCE,
        paint: { "raster-brightness-max": 0.62, "raster-saturation": -0.35, "raster-contrast": 0.08, "raster-fade-duration": 0 },
      },
      firstVector,
    );
  }
  ensureTerrainSource(map);
  if (!map.getLayer(RELIEF_LAYER)) {
    // Above land and water fills, below roads, borders and labels.
    const firstLine = style.layers.find((l) => l.type === "line" || l.type === "symbol")?.id;
    map.addLayer(
      {
        id: RELIEF_LAYER,
        type: "hillshade",
        source: TERRAIN_SOURCE,
        paint: { "hillshade-shadow-color": "#000000", "hillshade-highlight-color": "#6b6b72", "hillshade-accent-color": "#121214", "hillshade-exaggeration": 0.55 },
      },
      firstLine,
    );
  }

  addAirportDiagram(map);
  currentBase = kind;
  const satellite = kind === "satellite";
  map.setLayoutProperty(SATELLITE_LAYER, "visibility", satellite ? "visible" : "none");
  if (map.getLayer(HD_LAYER)) map.setLayoutProperty(HD_LAYER, "visibility", satellite ? "visible" : "none");
  else if (satellite) void ensureHdSatellite(map);
  // On the imagery the real runways show: keep only centre lines and labels.
  for (const id of [AD.apron, AD.runway, AD.taxiway]) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", satellite ? "none" : "visible");
  map.setLayoutProperty(RELIEF_LAYER, "visibility", kind === "terrain" ? "visible" : "none");
  applyTheme(map, kind === "light" ? LIGHT : DARK);
  // The chart's own land, water, roads and buildings would hide the imagery.
  for (const l of style.layers) {
    if (l.id === SATELLITE_LAYER || l.id === HD_LAYER || l.id === RELIEF_LAYER || ("source" in l && String(l.source).startsWith("nimbus"))) continue;
    const base =
      l.type === "background" || l.type === "fill" || l.type === "fill-extrusion" || l.id === "waterway" ||
      l.id.startsWith("highway") || l.id.startsWith("road") || l.id.startsWith("bridge") || l.id.startsWith("tunnel");
    if (base && !(l.id.startsWith("highway_name"))) map.setLayoutProperty(l.id, "visibility", satellite ? "none" : "visible");
  }
}

/** Camera marker for screenshots on the map. */
export function addCameraIcon(map: MlMap, name = "nimbus-camera") {
  if (map.hasImage(name)) return;
  const size = 40;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#212121";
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
