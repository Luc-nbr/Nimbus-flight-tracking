import { palette } from "../lib/palette";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { supabase } from "../lib/supabase";
import { useGeoJsonLayer } from "./useGeoJsonLayer";
import { ActiveRunwaysLayer } from "./ActiveRunways";

/** Zoom from which each airport size shows: the further out, the fewer and bigger. */
export const AIRPORT_MIN_ZOOM = { large_airport: 2, medium_airport: 5.5, small_airport: 8 } as const;

type Kind = keyof typeof AIRPORT_MIN_ZOOM;
/** ident, type, latitude, longitude: compact, for storing ~48,000 of them. */
type Row = [string, Kind, number, number];

// Every airport (about 48,000) is loaded once, kept on this device for a week
// (Cache Storage) and handed to the map once. Moving the map changes nothing:
// the zoom alone decides which sizes show, so panning never re-sorts the data.
const CACHE = "kronos-map-v1";
const ALL_KEY = "https://kronos.local/airports/all.v2.json";
const OLD_BIG_KEY = "kronos.airports.big.v1";
const MAX_AGE = 7 * 24 * 3600_000;
const PAGE = 1000;
const PARALLEL = 6;

type Fc = {
  type: "FeatureCollection";
  features: { type: "Feature"; properties: { ident: string; rank: number }; geometry: { type: "Point"; coordinates: [number, number] } }[];
};
const RANK: Record<Kind, number> = { large_airport: 0, medium_airport: 1, small_airport: 2 };
const EMPTY: Fc = { type: "FeatureCollection", features: [] };

function toFc(rows: Row[]): Fc {
  return {
    type: "FeatureCollection",
    features: rows.map(([ident, type, lat, lon]) => ({
      type: "Feature",
      properties: { ident, rank: RANK[type] ?? 2 },
      geometry: { type: "Point", coordinates: [lon, lat] },
    })),
  };
}

async function fetchType(type: Kind): Promise<Row[]> {
  const { count } = await supabase.from("airports").select("*", { count: "exact", head: true }).eq("type", type);
  const pages = Math.ceil((count ?? 0) / PAGE);
  const out: Row[][] = new Array(pages);
  let next = 0;
  const worker = async () => {
    while (next < pages) {
      const p = next++;
      const { data } = await supabase
        .from("airports")
        .select("ident, type, latitude, longitude")
        .eq("type", type)
        .order("ident")
        .range(p * PAGE, p * PAGE + PAGE - 1);
      out[p] = ((data as { ident: string; type: Kind; latitude: number; longitude: number }[]) ?? []).map((r) => [r.ident, r.type, r.latitude, r.longitude]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, pages) }, worker));
  return out.flat();
}

let all: Fc | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<(fc: Fc) => void>();
const publish = (fc: Fc) => {
  all = fc;
  listeners.forEach((l) => l(fc));
};

/** From the device when stored this week; else large and medium first (quick), then every field. */
function loadAll() {
  if (all || loading) return;
  loading = (async () => {
    const cache = typeof caches !== "undefined" ? await caches.open(CACHE).catch(() => null) : null;
    const hit = await cache?.match(ALL_KEY);
    if (hit) {
      const saved = (await hit.json().catch(() => null)) as { at: number; rows: Row[] } | null;
      if (saved?.rows?.length) {
        publish(toFc(saved.rows));
        if (Date.now() - saved.at < MAX_AGE) return;
      }
    }
    try {
      const big = [...(await fetchType("large_airport")), ...(await fetchType("medium_airport"))];
      if (!all && big.length) publish(toFc(big));
      const small = await fetchType("small_airport");
      const rows = [...big, ...small];
      if (rows.length > 5000) {
        publish(toFc(rows));
        await cache?.put(ALL_KEY, new Response(JSON.stringify({ at: Date.now(), rows }), { headers: { "content-type": "application/json" } }));
        localStorage.removeItem(OLD_BIG_KEY);
      }
    } catch {
      /* offline: what we have stays */
    }
  })().finally(() => {
    loading = null;
  });
}

// Start right away, before the map is ready.
loadAll();

/** Airports inside these bounds, biggest first: [ident, lon, lat, rank]. */
export function airportsIn(west: number, south: number, east: number, north: number, max = 40): [string, number, number, number][] {
  if (!all) return [];
  const out: [string, number, number, number][] = [];
  for (const f of all.features) {
    const [lon, lat] = f.geometry.coordinates;
    if (lon >= west && lon <= east && lat >= south && lat <= north) out.push([f.properties.ident, lon, lat, f.properties.rank]);
  }
  return out.sort((a, b) => a[3] - b[3]).slice(0, max);
}

/**
 * Airports scaled to the zoom and to their size: zoomed out only the large
 * airports (which also give way to each other), medium fields from zoom 5.5,
 * small fields from zoom 8. Click one to open its board and routes.
 */
export function AirportsLayer() {
  const navigate = useNavigate();
  const [data, setData] = useState<Fc>(() => all ?? EMPTY);
  useEffect(() => {
    listeners.add(setData);
    if (all) setData(all);
    else loadAll();
    return () => {
      listeners.delete(setData);
    };
  }, []);

  useGeoJsonLayer(
    "airports-in-view",
    data,
    [
      {
        id: "airports-in-view",
        type: "symbol",
        // Which sizes show at this zoom (a zoom filter: the data itself never changes).
        filter: [
          "step",
          ["zoom"],
          ["==", ["get", "rank"], 0],
          AIRPORT_MIN_ZOOM.medium_airport,
          ["<=", ["get", "rank"], 1],
          AIRPORT_MIN_ZOOM.small_airport,
          true,
        ],
        minzoom: AIRPORT_MIN_ZOOM.large_airport,
        layout: {
          "icon-image": "nimbus-airport",
          // Grows with the zoom; a large airport is always bigger than a small field.
          "icon-size": [
            "interpolate",
            ["linear"],
            ["zoom"],
            2,
            ["match", ["get", "rank"], 0, 0.45, 1, 0.34, 0.28],
            5,
            ["match", ["get", "rank"], 0, 0.85, 1, 0.62, 0.45],
            8,
            ["match", ["get", "rank"], 0, 1.25, 1, 1.0, 0.75],
            11,
            ["match", ["get", "rank"], 0, 1.6, 1, 1.35, 1.05],
          ],
          // Markers give way instead of piling up; bigger airports win the space.
          "icon-allow-overlap": false,
          "icon-padding": ["interpolate", ["linear"], ["zoom"], 2, 16, 5, 6, 8, 2],
          "symbol-sort-key": ["get", "rank"],
          "text-field": ["step", ["zoom"], "", 5, ["case", ["==", ["get", "rank"], 0], ["get", "ident"], ""], 8, ["get", "ident"]],
          "text-font": ["Noto Sans Regular"],
          "text-size": 10,
          "text-offset": [0, 1],
          "text-anchor": "top",
          "text-optional": true,
        },
        paint: { "text-color": palette.labelText, "text-halo-color": palette.halo, "text-halo-width": 1.2, "icon-opacity": 1 },
      },
    ],
    { onClick: (e) => navigate(`/airports/${e.features?.[0]?.properties?.ident}`) },
  );
  // Zoomed in: the runways in use at each airport in view.
  return <ActiveRunwaysLayer />;
}
