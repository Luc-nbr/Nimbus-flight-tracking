import { useEffect, useMemo } from "react";
import { palette } from "../lib/palette";
import type { RunwayInUse } from "../lib/runways";
import { useMapInstance } from "./MapProvider";
import { useGeoJsonLayer } from "./useGeoJsonLayer";

/** A font the OpenFreeMap glyph server has. */
const LABEL_FONT = ["Noto Sans Regular"];
const FT = 0.3048;

/** The point `m` metres from (lat, lon) along a true bearing. */
export function offsetPoint(lat: number, lon: number, bearingDeg: number, m: number): [number, number] {
  const r = Math.PI / 180;
  const d = m / 6_371_000;
  const b = bearingDeg * r;
  const la = lat * r;
  const lat2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lon2 = lon * r + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(lat2));
  return [lon2 / r, lat2 / r];
}

/** The landing threshold: the runway end moved in by its displaced threshold. */
export function threshold(rwy: RunwayInUse): [number, number] {
  return offsetPoint(rwy.end.lat, rwy.end.lon, rwy.end.heading, rwy.end.displacedFt * FT);
}

// Approach lights like an ALSF-2: a light bar every 30 m out to 900 m, a crossbar
// at 300 m, and sequenced flashers (the "rabbit") on the outer part, running
// towards the runway twice a second.
const STATION_M = 30;
const ALS_M = 900;
const CROSSBAR_M = 300;
const SWEEP_MS = 500;

type Props = Record<string, string | number | boolean>;
const pt = (c: [number, number], properties: Props) => ({ type: "Feature" as const, properties, geometry: { type: "Point" as const, coordinates: c } });

function runwayFeatures(rwy: RunwayInUse, kind: "departure" | "arrival", label: string) {
  const { end, far } = rwy;
  const width = (rwy.widthFt ?? 148) * FT;
  const out = (end.heading + 180) % 360;
  const side = (end.heading + 90) % 360;
  // The runway surface, corner to corner.
  const corner = (lat: number, lon: number, s: number) => offsetPoint(lat, lon, side, (s * width) / 2);
  const surface = {
    type: "Feature" as const,
    properties: { kind },
    geometry: {
      type: "Polygon" as const,
      coordinates: [[corner(end.lat, end.lon, -1), corner(end.lat, end.lon, 1), corner(far.lat, far.lon, 1), corner(far.lat, far.lon, -1), corner(end.lat, end.lon, -1)]],
    },
  };
  const centre = {
    type: "Feature" as const,
    properties: { kind },
    geometry: { type: "LineString" as const, coordinates: [[end.lon, end.lat], [far.lon, far.lat]] },
  };

  const lights = [];
  // Green threshold bar across the runway (at the displaced threshold, when there is one).
  const [tLon, tLat] = threshold(rwy);
  for (let s = -width / 2; s <= width / 2 + 0.1; s += 3) lights.push(pt(offsetPoint(tLat, tLon, side, s), { light: "threshold" }));
  // Approach light bars (5 lights each) out from the runway end.
  const flashers = [];
  for (let m = STATION_M; m <= ALS_M; m += STATION_M) {
    const [lon, lat] = offsetPoint(end.lat, end.lon, out, m);
    for (const s of [-2.1, -1.05, 0, 1.05, 2.1]) lights.push(pt(offsetPoint(lat, lon, side, s), { light: "bar" }));
    if (m === CROSSBAR_M) for (const s of [-15, -12, -9, -6, 6, 9, 12, 15]) lights.push(pt(offsetPoint(lat, lon, side, s), { light: "bar" }));
    // Flashers from the outer end in to the crossbar; seq 0 is the outermost.
    if (m > CROSSBAR_M) flashers.push(pt([lon, lat], { seq: Math.round((ALS_M - m) / STATION_M) }));
  }
  // The label beside the approach lights, clear of the approach line.
  const [aLon, aLat] = offsetPoint(end.lat, end.lon, out, ALS_M / 2);
  const labelAt = offsetPoint(aLat, aLon, side, 420);
  return {
    surface: { type: "FeatureCollection" as const, features: [surface, centre] },
    lights: { type: "FeatureCollection" as const, features: [...lights, pt(labelAt, { light: "label", label, kind })] },
    flashers: { type: "FeatureCollection" as const, features: flashers },
    count: flashers.length,
  };
}

/** One object, so "no runway" is not sent to the map again on every render. */
const EMPTY = { type: "FeatureCollection" as const, features: [] };

/** Light size grows with the zoom, like the real lights seen from closer by. */
const lightRadius = (base: number) => ["interpolate", ["exponential", 1.6], ["zoom"], 10, base * 0.6, 13, base * 1.6, 16, base * 4.5] as unknown as number;

/**
 * The runway in use, highlighted, with its approach lights in front of the
 * end you land on (or line up on): steady white light bars, a green threshold
 * bar and the sequenced flashers running towards the runway.
 */
export function RunwayLightsLayer({ id, rwy, kind, label }: { id: string; rwy: RunwayInUse | null; kind: "departure" | "arrival"; label: string }) {
  const map = useMapInstance();
  const f = useMemo(() => (rwy ? runwayFeatures(rwy, kind, label) : null), [rwy, kind, label]);
  const tone = kind === "arrival" ? palette.caution : palette.good;

  useGeoJsonLayer(`${id}-rwy`, f?.surface ?? EMPTY, [
    { id: `${id}-rwy-fill`, type: "fill", minzoom: 9, filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": tone, "fill-opacity": 0.16 } },
    { id: `${id}-rwy-edge`, type: "line", minzoom: 9, filter: ["==", ["geometry-type"], "Polygon"], paint: { "line-color": tone, "line-width": 1.5, "line-opacity": 0.9 } },
    // Seen from further out the runway is a short, bold bar.
    { id: `${id}-rwy-line`, type: "line", maxzoom: 9.5, filter: ["==", ["geometry-type"], "LineString"], layout: { "line-cap": "round" }, paint: { "line-color": tone, "line-width": 4 } },
  ]);
  useGeoJsonLayer(`${id}-als`, f?.lights ?? EMPTY, [
    {
      id: `${id}-als`,
      type: "circle",
      minzoom: 10.5,
      filter: ["!=", ["get", "light"], "label"],
      paint: {
        "circle-radius": lightRadius(1),
        "circle-color": ["match", ["get", "light"], "threshold", "#3ee07a", "#fff3c4"],
        "circle-blur": 0.35,
        "circle-opacity": 0.95,
      },
    },
    {
      id: `${id}-als-label`,
      type: "symbol",
      minzoom: 8,
      filter: ["==", ["get", "light"], "label"],
      layout: {
        "text-field": ["get", "label"],
        "text-font": LABEL_FONT,
        "text-size": 11.5,
        "text-line-height": 1.25,
        "text-allow-overlap": true,
      },
      paint: { "text-color": tone, "text-halo-color": palette.halo, "text-halo-width": 1.8 },
    },
  ]);
  useGeoJsonLayer(`${id}-rabbit`, f?.flashers ?? EMPTY, [
    {
      id: `${id}-rabbit-glow`,
      type: "circle",
      minzoom: 10.5,
      paint: { "circle-radius": lightRadius(4), "circle-color": "#ffffff", "circle-blur": 1, "circle-opacity": 0 },
    },
    {
      id: `${id}-rabbit`,
      type: "circle",
      minzoom: 10.5,
      paint: { "circle-radius": lightRadius(1.6), "circle-color": "#ffffff", "circle-opacity": 0 },
    },
  ]);

  // Lights and label above the route lines (which a parent adds after these).
  useEffect(() => {
    if (!map) return;
    const t = setTimeout(() => {
      for (const l of [`${id}-als`, `${id}-rabbit-glow`, `${id}-rabbit`, `${id}-als-label`]) if (map.getLayer(l)) map.moveLayer(l);
    }, 0);
    return () => clearTimeout(t);
  }, [map, id]);

  // The rabbit: one flash per light, outer end first, twice a second. Only
  // while zoomed in far enough to see it and the window is visible.
  const count = f?.count ?? 0;
  useEffect(() => {
    if (!map || !count) return;
    let last = -2;
    const tick = () => {
      if (document.hidden || map.getZoom() < 10.5) return;
      // Most of the half second is the sweep; then a short dark pause.
      const k = Math.floor(((Date.now() % SWEEP_MS) / SWEEP_MS) * (count + 4));
      const on = k < count ? k : -1;
      if (on === last) return;
      last = on;
      const lit = (o: number) => ["case", ["==", ["get", "seq"], on], o, 0] as never;
      if (map.getLayer(`${id}-rabbit`)) map.setPaintProperty(`${id}-rabbit`, "circle-opacity", lit(1));
      if (map.getLayer(`${id}-rabbit-glow`)) map.setPaintProperty(`${id}-rabbit-glow`, "circle-opacity", lit(0.7));
    };
    const t = setInterval(tick, 20);
    return () => clearInterval(t);
  }, [map, id, count]);
  return null;
}
