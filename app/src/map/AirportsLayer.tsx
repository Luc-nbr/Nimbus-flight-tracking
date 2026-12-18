import { palette } from "../lib/palette";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { supabase } from "../lib/supabase";
import { useMapInstance } from "./MapProvider";
import { useGeoJsonLayer } from "./useGeoJsonLayer";

interface Row {
  ident: string;
  type: string;
  latitude: number;
  longitude: number;
}

/** Zoom from which each airport size is loaded: the further out, the fewer and bigger. */
export const AIRPORT_MIN_ZOOM = { large_airport: 2, medium_airport: 5.5, small_airport: 8 } as const;

// Large and medium airports (a few thousand) are loaded once and kept on this
// device for a week, so they are on the map at once at every zoom. Small
// fields are loaded per 2° cell when zoomed in, and kept for the session.
const BIG_KEY = "kronos.airports.big.v1";
const BIG_MAX_AGE = 7 * 24 * 3600_000;
const CELL = 2;
let bigRows: Row[] | null = null;
let bigLoading: Promise<Row[]> | null = null;
const smallCells = new Map<string, Row[] | Promise<Row[]>>();

function loadBig(): Promise<Row[]> {
  if (bigRows) return Promise.resolve(bigRows);
  return (bigLoading ??= (async () => {
    try {
      const saved = JSON.parse(localStorage.getItem(BIG_KEY) ?? "null") as { at: number; rows: [string, string, number, number][] } | null;
      if (saved && Date.now() - saved.at < BIG_MAX_AGE && saved.rows.length) {
        bigRows = saved.rows.map(([ident, type, latitude, longitude]) => ({ ident, type, latitude, longitude }));
        return bigRows;
      }
    } catch {
      /* no or broken copy: load it */
    }
    const rows: Row[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase
        .from("airports")
        .select("ident, type, latitude, longitude")
        .in("type", ["large_airport", "medium_airport"])
        .order("ident")
        .range(from, from + 999);
      if (error) break;
      rows.push(...((data as Row[]) ?? []));
      if (!data || data.length < 1000) break;
    }
    if (rows.length) {
      bigRows = rows;
      try {
        localStorage.setItem(BIG_KEY, JSON.stringify({ at: Date.now(), rows: rows.map((r) => [r.ident, r.type, r.latitude, r.longitude]) }));
      } catch {
        /* storage full: keep it in memory */
      }
    }
    bigLoading = null;
    return rows;
  })());
}

function loadCell(x: number, y: number): Row[] | Promise<Row[]> {
  const key = `${x},${y}`;
  const have = smallCells.get(key);
  if (have) return have;
  const p = (async () => {
    const { data } = await supabase
      .from("airports")
      .select("ident, type, latitude, longitude")
      .eq("type", "small_airport")
      .gte("latitude", y * CELL)
      .lt("latitude", (y + 1) * CELL)
      .gte("longitude", x * CELL)
      .lt("longitude", (x + 1) * CELL)
      .limit(2000);
    const rows = (data as Row[]) ?? [];
    smallCells.set(key, rows);
    return rows;
  })();
  smallCells.set(key, p);
  return p;
}

/**
 * Airports in view, scaled to the zoom and to their size: zoomed out only the
 * large airports (which also give way to each other), medium fields from zoom
 * 5.5, small fields from zoom 8. Click one to open its board and routes.
 */
export function AirportsLayer() {
  const map = useMapInstance();
  const navigate = useNavigate();
  const [rows, setRows] = useState<Row[]>([]);

  // Start loading the big airports before the map is even ready.
  useEffect(() => void loadBig(), []);
  useEffect(() => {
    if (!map) return;
    let seq = 0;
    const load = async () => {
      const mine = ++seq;
      const z = map.getZoom();
      const big = (bigRows ?? (await loadBig())).filter((r) => (r.type === "large_airport" ? z >= AIRPORT_MIN_ZOOM.large_airport : z >= AIRPORT_MIN_ZOOM.medium_airport));
      let small: Row[] = [];
      if (z >= AIRPORT_MIN_ZOOM.small_airport) {
        const b = map.getBounds();
        const cells: (Row[] | Promise<Row[]>)[] = [];
        for (let x = Math.floor(b.getWest() / CELL); x <= Math.floor(b.getEast() / CELL); x++)
          for (let y = Math.floor(b.getSouth() / CELL); y <= Math.floor(b.getNorth() / CELL); y++) if (cells.length < 24) cells.push(loadCell(x, y));
        // Cells already loaded show at once; new ones follow.
        small = cells.filter((c): c is Row[] => Array.isArray(c)).flat();
        if (mine === seq) setRows([...big, ...small]);
        if (cells.some((c) => !Array.isArray(c))) small = (await Promise.all(cells)).flat();
      }
      if (mine === seq) setRows([...big, ...small]);
    };
    void load();
    map.on("moveend", load);
    return () => {
      map.off("moveend", load);
    };
  }, [map]);

  const data = useMemo(
    () => ({
      type: "FeatureCollection" as const,
      features: rows.map((r) => ({
        type: "Feature" as const,
        properties: { ident: r.ident, rank: r.type === "large_airport" ? 0 : r.type === "medium_airport" ? 1 : 2 },
        geometry: { type: "Point" as const, coordinates: [r.longitude, r.latitude] },
      })),
    }),
    [rows],
  );

  useGeoJsonLayer(
    "airports-in-view",
    data,
    [
      {
        id: "airports-in-view",
        type: "symbol",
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
  return null;
}
