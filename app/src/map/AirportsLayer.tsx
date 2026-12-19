import { Popup, type MapLayerMouseEvent } from "maplibre-gl";
import { palette } from "../lib/palette";
import { useEffect, useRef, useState } from "react";
import { useMapInstance } from "./MapProvider";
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

/** Large, medium and small fields apart: one map source each (see AirportsLayer). */
type Split = [Fc, Fc, Fc];
const split = (fc: Fc): Split => {
  const out: Split = [
    { type: "FeatureCollection", features: [] },
    { type: "FeatureCollection", features: [] },
    { type: "FeatureCollection", features: [] },
  ];
  for (const f of fc.features) out[f.properties.rank].features.push(f);
  return out;
};

let all: Fc | null = null;
let parts: Split | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<(s: Split) => void>();
const publish = (fc: Fc) => {
  all = fc;
  const s = split(fc);
  parts = s;
  listeners.forEach((l) => l(s));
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

// Per size: from which zoom it shows, its marker size by zoom, and from which zoom its ICAO code shows.
const SIZES = [
  { id: "airports-large", minzoom: AIRPORT_MIN_ZOOM.large_airport, icon: [0.45, 0.85, 1.25, 1.6], label: 5 },
  { id: "airports-medium", minzoom: AIRPORT_MIN_ZOOM.medium_airport, icon: [0.34, 0.62, 1.0, 1.35], label: 8 },
  { id: "airports-small", minzoom: AIRPORT_MIN_ZOOM.small_airport, icon: [0.28, 0.45, 0.75, 1.05], label: 9 },
] as const;

type Named = { name: string; iata: string | null; place: string | null };
const names = new Map<string, Promise<Named | null>>();
/** An airport's name and IATA code (asked once per airport, then kept). */
function airportName(ident: string) {
  let p = names.get(ident);
  if (!p) {
    p = Promise.resolve(
      supabase.from("airports").select("name, iata_code, municipality, iso_country").eq("ident", ident).maybeSingle(),
    ).then(({ data }) =>
      data ? { name: String(data.name), iata: (data.iata_code as string | null) || null, place: [data.municipality, data.iso_country].filter(Boolean).join(", ") || null } : null,
    );
    names.set(ident, p);
  }
  return p;
}

/** The hover card: name, ICAO/IATA and a hint, in the app's popup style. */
function hoverCard(ident: string, info: Named | null) {
  const box = document.createElement("div");
  box.className = "airport-hover";
  const name = document.createElement("div");
  name.className = "text-body font-medium text-text";
  name.textContent = info?.name ?? ident;
  const codes = document.createElement("div");
  codes.className = "code text-[12px] text-accent";
  codes.textContent = [ident, info?.iata].filter(Boolean).join(" / ");
  box.append(name, codes);
  if (info?.place) {
    const place = document.createElement("div");
    place.className = "text-[11px] text-muted";
    place.textContent = info.place;
    box.append(place);
  }
  const hint = document.createElement("div");
  hint.className = "mt-1.5 border-t border-hair pt-1.5 text-[11px] text-muted";
  hint.textContent = "Click to view the airport";
  box.append(hint);
  return box;
}

/** One size of airport: its own source, so the map only works on it from its zoom on. */
function useAirportSize(rank: 0 | 1 | 2, data: Fc, onClick: (ident: string) => void, onHover: (e: MapLayerMouseEvent | null) => void) {
  const s = SIZES[rank];
  useGeoJsonLayer(
    s.id,
    data,
    [
      {
        id: s.id,
        type: "symbol",
        minzoom: s.minzoom,
        layout: {
          "icon-image": "nimbus-airport",
          // Grows with the zoom; a large airport is always bigger than a small field.
          "icon-size": ["interpolate", ["linear"], ["zoom"], 2, s.icon[0], 5, s.icon[1], 8, s.icon[2], 11, s.icon[3]],
          // Markers give way instead of piling up; bigger airports (drawn on top) win the space.
          "icon-allow-overlap": false,
          "icon-padding": ["interpolate", ["linear"], ["zoom"], 2, 16, 5, 6, 8, 2],
          "text-field": ["step", ["zoom"], "", s.label, ["get", "ident"]],
          "text-font": ["Noto Sans Regular"],
          "text-size": 10,
          "text-offset": [0, 1],
          "text-anchor": "top",
          "text-optional": true,
        },
        paint: { "text-color": palette.labelText, "text-halo-color": palette.halo, "text-halo-width": 1.2, "icon-opacity": 1 },
      },
    ],
    {
      onClick: (e) => onClick(String(e.features?.[0]?.properties?.ident)),
      onHover,
      // Points need no deep tiles or a wide edge: past zoom 10 the map reuses
      // the zoom 10 tiles instead of cutting new ones at every step.
      source: { maxzoom: 10, buffer: 32 },
    },
  );
}

/**
 * Airports scaled to the zoom and to their size: zoomed out only the large
 * airports (which also give way to each other), medium fields from zoom 5.5,
 * small fields from zoom 8. Each size is its own map source, so the 43,000
 * small fields cost nothing until zoom 8 (zooming in and out stays smooth).
 * Click one to open its board and routes.
 */
export function AirportsLayer() {
  const navigate = useNavigate();
  const [data, setData] = useState<Split>(() => parts ?? [EMPTY, EMPTY, EMPTY]);
  useEffect(() => {
    listeners.add(setData);
    if (parts) setData(parts);
    else loadAll();
    return () => {
      listeners.delete(setData);
    };
  }, []);

  // Hover: a card with the airport's name over its marker.
  const map = useMapInstance();
  const popup = useRef<Popup | null>(null);
  const hovered = useRef<string | null>(null);
  const hide = () => {
    hovered.current = null;
    popup.current?.remove();
  };
  useEffect(() => () => void popup.current?.remove(), []);
  const onHover = (e: MapLayerMouseEvent | null) => {
    const f = e?.features?.[0];
    if (!map || !f || f.geometry.type !== "Point") return hide();
    const ident = String(f.properties?.ident);
    if (hovered.current === ident) return;
    hovered.current = ident;
    const at = f.geometry.coordinates as [number, number];
    popup.current ??= new Popup({ closeButton: false, closeOnClick: false, offset: 12, focusAfterOpen: false, className: "airport-hover-popup" });
    const show = (info: Named | null) => {
      if (hovered.current !== ident) return;
      popup.current!.setLngLat(at).setDOMContent(hoverCard(ident, info)).addTo(map);
    };
    show(null);
    void airportName(ident).then(show);
  };

  const open = (ident: string) => {
    hide();
    navigate(`/airports/${ident}`);
  };
  // Smallest first, so the large airports lie on top and are placed first.
  useAirportSize(2, data[2], open, onHover);
  useAirportSize(1, data[1], open, onHover);
  useAirportSize(0, data[0], open, onHover);
  // Zoomed in: the runways in use at each airport in view.
  return <ActiveRunwaysLayer />;
}
