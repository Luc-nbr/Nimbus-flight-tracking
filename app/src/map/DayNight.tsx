import { addProtocol, type GeoJSONSource, type Map as MlMap, type RasterTileSource } from "maplibre-gl";
import { useEffect } from "react";
import { useLayers } from "../lib/networks";
import { subsolarPoint, sunAltitude, terminator } from "../lib/sun";
import { useMapInstance } from "./MapProvider";

/**
 * Day and night on the map: the night side shaded darker, with the twilight
 * bands (civil, nautical, astronomical) as a soft gradient, a crisp line where
 * the sun is on the horizon, and the sun where it stands overhead. Computed
 * from the sun's position now (UTC) and moved on every minute. The shading is
 * made as raster tiles in the page (protocol "daynight://"), so it lines up on
 * the flat map, its world copies and the globe alike.
 */

const PROTOCOL = "daynight";
const SHADE = "nimbus-daynight";
const LINE = "nimbus-terminator";
const SUN = "nimbus-sun";
const TILE = 256;
const REFRESH_MS = 60_000;

/** Night colour and its strongest opacity: deep navy, a little lighter on the daylight chart. */
const NIGHT = { dark: { rgb: [2, 6, 23], max: 0.62 }, light: { rgb: [15, 23, 52], max: 0.42 } };

/** Share of the full night shade by the sun's altitude: a step at sunset, deeper through twilight, full night at -18°. */
function nightShare(alt: number) {
  if (alt >= 0.6) return 0;
  if (alt >= -0.6) return ((0.6 - alt) / 1.2) * 0.35;
  if (alt >= -6) return 0.35 + ((-0.6 - alt) / 5.4) * 0.25;
  if (alt >= -12) return 0.6 + ((-6 - alt) / 6) * 0.22;
  if (alt >= -18) return 0.82 + ((-12 - alt) / 6) * 0.18;
  return 1;
}

let protocolAdded = false;

/** A tile of night shade: daynight://{z}/{x}/{y}?t=<ms>&light=<0|1>. */
function addDayNightProtocol() {
  if (protocolAdded) return;
  protocolAdded = true;
  addProtocol(PROTOCOL, async (params) => {
    const m = /^daynight:\/\/(\d+)\/(\d+)\/(\d+)\?t=(\d+)&light=([01])/.exec(params.url);
    if (!m) throw new Error(`bad day/night tile ${params.url}`);
    const [z, x, y, t] = [m[1], m[2], m[3], m[4]].map(Number);
    const night = m[5] === "1" ? NIGHT.light : NIGHT.dark;
    const sun = subsolarPoint(t);
    const n = 2 ** z;
    const canvas = new OffscreenCanvas(TILE, TILE);
    const ctx = canvas.getContext("2d")!;
    const img = ctx.createImageData(TILE, TILE);
    const lons = Array.from({ length: TILE }, (_, i) => ((x + (i + 0.5) / TILE) / n) * 360 - 180);
    for (let j = 0; j < TILE; j++) {
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + (j + 0.5) / TILE)) / n))) * 180) / Math.PI;
      for (let i = 0; i < TILE; i++) {
        const a = nightShare(sunAltitude(lat, lons[i], sun)) * night.max;
        const k = (j * TILE + i) * 4;
        img.data[k] = night.rgb[0];
        img.data[k + 1] = night.rgb[1];
        img.data[k + 2] = night.rgb[2];
        img.data[k + 3] = Math.round(a * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return { data: await blob.arrayBuffer() };
  });
}

const tilesFor = (t: number, light: boolean) => [`${PROTOCOL}://{z}/{x}/{y}?t=${t}&light=${light ? 1 : 0}`];

function lineData(t: number) {
  const sun = subsolarPoint(t);
  return {
    line: { type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: terminator(sun) } },
    sun: { type: "Feature" as const, properties: {}, geometry: { type: "Point" as const, coordinates: [sun.lon, sun.lat] } },
  };
}

function add(map: MlMap, light: boolean) {
  const now = Date.now();
  const { line, sun } = lineData(now);
  // Under the map labels and under the app's own lines and aircraft (added later, on top).
  const firstSymbol = map.getStyle().layers?.find((l) => l.type === "symbol")?.id;
  if (!map.getSource(SHADE)) {
    // Tiles up to zoom 5: the gradient is smooth, deeper zooms scale it up.
    map.addSource(SHADE, { type: "raster", tiles: tilesFor(now, light), tileSize: TILE, maxzoom: 5 });
  }
  if (!map.getLayer(SHADE)) {
    map.addLayer(
      {
        id: SHADE,
        type: "raster",
        source: SHADE,
        // Fainter close in, so airport diagrams stay readable at night.
        paint: { "raster-opacity": ["interpolate", ["linear"], ["zoom"], 7, 1, 11, 0.35], "raster-fade-duration": 0, "raster-resampling": "linear" },
      },
      firstSymbol,
    );
  }
  if (!map.getSource(LINE)) map.addSource(LINE, { type: "geojson", data: line });
  if (!map.getLayer(LINE)) {
    map.addLayer(
      {
        id: LINE,
        type: "line",
        source: LINE,
        maxzoom: 9,
        layout: { "line-join": "round" },
        paint: { "line-color": light ? "#b45309" : "#fbbf24", "line-opacity": 0.75, "line-width": ["interpolate", ["linear"], ["zoom"], 1, 1, 6, 1.6], "line-blur": 0.4 },
      },
      firstSymbol,
    );
  }
  if (!map.getSource(SUN)) map.addSource(SUN, { type: "geojson", data: sun });
  if (!map.getLayer(SUN)) {
    map.addLayer({
      id: SUN,
      type: "circle",
      source: SUN,
      maxzoom: 7,
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, 5, 6, 8],
        "circle-color": "#fde047",
        "circle-stroke-color": light ? "#b45309" : "rgba(253,224,71,0.35)",
        "circle-stroke-width": light ? 1.5 : 6,
        "circle-blur": 0.15,
      },
    });
  }
}

function remove(map: MlMap) {
  for (const id of [SUN, LINE, SHADE]) {
    if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(id)) map.removeSource(id);
  }
}

/** Day and night on the map while switched on (layers menu, or Settings → Appearance). */
export function DayNightLayer() {
  const map = useMapInstance();
  const { dayNight, basemap } = useLayers();
  const light = basemap === "light";

  useEffect(() => {
    if (!map || !dayNight) return;
    addDayNightProtocol();
    add(map, light);
    const refresh = () => {
      const now = Date.now();
      (map.getSource(SHADE) as RasterTileSource | undefined)?.setTiles(tilesFor(now, light));
      const { line, sun } = lineData(now);
      (map.getSource(LINE) as GeoJSONSource | undefined)?.setData(line);
      (map.getSource(SUN) as GeoJSONSource | undefined)?.setData(sun);
    };
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      clearInterval(timer);
      remove(map);
    };
  }, [map, dayNight, light]);
  return null;
}
