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

/**
 * Airports in view, scaled to the zoom and to their size: zoomed out only the
 * large airports (which also give way to each other), medium fields from zoom
 * 5.5, small fields from zoom 8. Click one to open its board and routes.
 */
export function AirportsLayer() {
  const map = useMapInstance();
  const navigate = useNavigate();
  const [rows, setRows] = useState<Row[]>([]);

  useEffect(() => {
    if (!map) return;
    let seq = 0;
    const load = async () => {
      const z = map.getZoom();
      const types = Object.entries(AIRPORT_MIN_ZOOM)
        .filter(([, min]) => z >= min)
        .map(([type]) => type);
      if (!types.length) {
        setRows([]);
        return;
      }
      const b = map.getBounds();
      const mine = ++seq;
      const { data } = await supabase
        .from("airports")
        .select("ident, type, latitude, longitude")
        .gte("latitude", b.getSouth())
        .lte("latitude", b.getNorth())
        .gte("longitude", b.getWest())
        .lte("longitude", b.getEast())
        .in("type", types)
        .order("type")
        .limit(1500);
      if (mine === seq) setRows((data as Row[]) ?? []);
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
            ["match", ["get", "rank"], 0, 0.42, 1, 0.32, 0.26],
            6,
            ["match", ["get", "rank"], 0, 0.75, 1, 0.55, 0.4],
            10,
            ["match", ["get", "rank"], 0, 1.1, 1, 0.9, 0.7],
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
