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

/**
 * Airports in view (from zoom 5: large and medium, from zoom 8 also small
 * fields). Click one to open its departure and arrival board.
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
      if (z < 5) {
        setRows([]);
        return;
      }
      const b = map.getBounds();
      const mine = ++seq;
      const types = z >= 8 ? ["large_airport", "medium_airport", "small_airport"] : ["large_airport", "medium_airport"];
      const { data } = await supabase
        .from("airports")
        .select("ident, type, latitude, longitude")
        .gte("latitude", b.getSouth())
        .lte("latitude", b.getNorth())
        .gte("longitude", b.getWest())
        .lte("longitude", b.getEast())
        .in("type", types)
        .order("type")
        .limit(600);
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
          "icon-size": ["match", ["get", "rank"], 0, 1, 1, 0.8, 0.6],
          "icon-allow-overlap": true,
          "symbol-sort-key": ["get", "rank"],
          "text-field": ["step", ["zoom"], ["case", ["==", ["get", "rank"], 0], ["get", "ident"], ""], 7, ["get", "ident"]],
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
