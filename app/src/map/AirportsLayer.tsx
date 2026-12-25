import { Popup } from "maplibre-gl";
import { palette } from "../lib/palette";
import { usePrefs } from "../lib/prefs";
import { sceneryAt, useSceneryAirports } from "../lib/scenery";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMapInstance } from "./MapProvider";
import { useNavigate } from "react-router";
import { supabase } from "../lib/supabase";
import { useGeoJsonLayer } from "./useGeoJsonLayer";
import type { FeatureHit } from "./pointer";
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
  /** `z`: the zoom from which the marker shows (see showFrom). */
  features: { type: "Feature"; properties: { ident: string; rank: number; z: number }; geometry: { type: "Point"; coordinates: [number, number] } }[];
};
const RANK: Record<Kind, number> = { large_airport: 0, medium_airport: 1, small_airport: 2 };
const EMPTY: Fc = { type: "FeatureCollection", features: [] };
const RANK_MIN_ZOOM = [AIRPORT_MIN_ZOOM.large_airport, AIRPORT_MIN_ZOOM.medium_airport, AIRPORT_MIN_ZOOM.small_airport];
/** Past this zoom every airport shows. */
const ALL_FROM = 12;
/** Room around a marker, in pixels, by zoom: wide when zoomed out, tight close in. */
const spacing = (z: number) => (z <= 2 ? 34 : z >= 8 ? 16 : 34 - ((z - 2) / 6) * 18);

/**
 * The zoom from which each airport shows, worked out once: at every zoom
 * level, biggest first, an airport shows when no airport shown already lies
 * within `spacing` pixels. The map then needs no collision checks for the
 * markers, which kept re-sorting tens of thousands of them while zooming
 * (stuttering, and markers popping in and out).
 */
function showFrom(rows: Row[], room = spacing, minZoom: readonly number[] = RANK_MIN_ZOOM): Uint8Array {
  const n = rows.length;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const rank = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const [, type, lat, lon] = rows[i];
    const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
    x[i] = (lon + 180) / 360;
    y[i] = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
    rank[i] = RANK[type] ?? 2;
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => rank[a] - rank[b]);
  const z = new Uint8Array(n).fill(ALL_FROM + 1);
  const shown: number[] = [];
  for (let zoom = 1; zoom <= ALL_FROM; zoom++) {
    const cell = room(zoom) / (512 * 2 ** zoom);
    const grid = new Map<number, number[]>();
    const key = (cx: number, cy: number) => cx * 4_194_304 + cy;
    const add = (i: number) => {
      const k = key(Math.floor(x[i] / cell), Math.floor(y[i] / cell));
      const list = grid.get(k);
      if (list) list.push(i);
      else grid.set(k, [i]);
    };
    shown.forEach(add);
    for (const i of order) {
      // Each size from its own zoom on (the layer's minzoom hides it until then).
      if (z[i] <= ALL_FROM || Math.floor(minZoom[rank[i]]) > zoom) continue;
      const cx = Math.floor(x[i] / cell);
      const cy = Math.floor(y[i] / cell);
      let free = true;
      for (let dx = -1; dx <= 1 && free; dx++) {
        for (let dy = -1; dy <= 1 && free; dy++) {
          for (const j of grid.get(key(cx + dx, cy + dy)) ?? []) {
            const ex = (x[i] - x[j]) / cell;
            const ey = (y[i] - y[j]) / cell;
            if (ex * ex + ey * ey < 1) {
              free = false;
              break;
            }
          }
        }
      }
      if (free) {
        z[i] = zoom;
        shown.push(i);
        add(i);
      }
    }
  }
  return z;
}

function toFc(rows: Row[]): Fc {
  const z = showFrom(rows);
  return {
    type: "FeatureCollection",
    features: rows.map(([ident, type, lat, lon], i) => ({
      type: "Feature",
      properties: { ident, rank: RANK[type] ?? 2, z: z[i] },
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
  const scenery = sceneryAt(ident);
  if (scenery) {
    const n = scenery.sceneries.length;
    const line = document.createElement("div");
    line.className = "mt-1 text-[11px] font-medium text-gold";
    line.textContent = scenery.active ? (n === 1 ? "Scenery installed" : `${n} sceneries installed`) : "Scenery in your library, not linked";
    box.append(line);
  }
  const hint = document.createElement("div");
  hint.className = "mt-1.5 border-t border-hair pt-1.5 text-[11px] text-muted";
  hint.textContent = "Click to view the airport";
  box.append(hint);
  return box;
}

/** Hover: a card with the airport's name over its marker. Click: its page. */
function useAirportCard() {
  const navigate = useNavigate();
  const map = useMapInstance();
  const popup = useRef<Popup | null>(null);
  const hovered = useRef<string | null>(null);
  const clicked = useRef<string | null>(null);
  const hide = () => {
    hovered.current = null;
    popup.current?.remove();
  };
  useEffect(() => () => void popup.current?.remove(), []);
  const onHover = (e: FeatureHit | null) => {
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
  // One click can hit a marker in several layers (a gold one lies over the
  // ordinary one): the last, topmost one counts, and opens one page.
  const open = (ident: string) => {
    if (clicked.current === null) {
      queueMicrotask(() => {
        const to = clicked.current;
        clicked.current = null;
        hide();
        navigate(`/airports/${to}`);
      });
    }
    clicked.current = ident;
  };
  return { open, onHover };
}

/** One size of airport: its own source, so the map only works on it from its zoom on. */
function useAirportSize(rank: 0 | 1 | 2, data: Fc, onClick: (ident: string) => void, onHover: (e: FeatureHit | null) => void) {
  const s = SIZES[rank];
  useGeoJsonLayer(
    s.id,
    data,
    [
      {
        id: s.id,
        type: "symbol",
        minzoom: s.minzoom,
        // Markers give way instead of piling up: each shows from its own zoom
        // (worked out once, bigger airports first), so the map does no
        // collision checks for them while zooming.
        filter: ["<=", ["get", "z"], ["zoom"]],
        layout: {
          "icon-image": "nimbus-airport",
          // Grows with the zoom; a large airport is always bigger than a small field.
          "icon-size": ["interpolate", ["linear"], ["zoom"], 2, s.icon[0], 5, s.icon[1], 8, s.icon[2], 11, s.icon[3]],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          // Codes still give way to each other (only once they show).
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

const GOLD: Fc = EMPTY;
/** Gold markers may stand closer together, and show from far out: there are few, and the pilot looks for them. */
const goldSpacing = (z: number) => spacing(z) * 0.6;

/** The airports with a scenery on this PC, in gold on top of the other markers. */
function useGoldAirports(card: ReturnType<typeof useAirportCard>, shown: boolean) {
  const airports = useSceneryAirports();
  const data = useMemo(() => {
    if (!shown || !airports.size) return GOLD;
    const list = [...airports.values()];
    const z = showFrom(list.map(({ airport: a }) => [a.ident, a.type as Kind, a.latitude, a.longitude]), goldSpacing, [1, 1, 1]);
    return {
      type: "FeatureCollection" as const,
      features: list.map(({ airport: a, active }, i) => ({
        type: "Feature" as const,
        properties: { ident: a.ident, active, z: z[i] },
        geometry: { type: "Point" as const, coordinates: [a.longitude, a.latitude] },
      })),
    };
  }, [airports, shown]);
  useGeoJsonLayer(
    "airports-gold",
    data,
    [
      {
        id: "airports-gold",
        type: "symbol",
        filter: ["<=", ["get", "z"], ["zoom"]],
        layout: {
          "icon-image": ["case", ["get", "active"], "nimbus-airport-gold", "nimbus-airport-gold-idle"],
          "icon-size": ["interpolate", ["linear"], ["zoom"], 2, 0.6, 5, 0.95, 8, 1.3, 11, 1.65],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "text-field": ["step", ["zoom"], "", 5, ["get", "ident"]],
          "text-font": ["Noto Sans Regular"],
          "text-size": 10,
          "text-offset": [0, 1],
          "text-anchor": "top",
          "text-optional": true,
        },
        paint: { "text-color": palette.labelText, "text-halo-color": palette.halo, "text-halo-width": 1.2 },
      },
    ],
    { onClick: (e) => card.open(String(e.features?.[0]?.properties?.ident)), onHover: card.onHover, source: { maxzoom: 10, buffer: 32 } },
  );
}

/** Only the gold airports (the sceneries screen). */
export function GoldAirportsLayer({ always = false }: { always?: boolean }) {
  const { goldAirports } = usePrefs();
  useGoldAirports(useAirportCard(), always || goldAirports);
  return null;
}

/**
 * Airports scaled to the zoom and to their size: zoomed out only the large
 * airports (which also give way to each other, see showFrom), medium fields
 * from zoom 5.5, small fields from zoom 8. Each size is its own map source, so the 43,000
 * small fields cost nothing until zoom 8 (zooming in and out stays smooth).
 * Click one to open its board and routes. Those with a scenery on this PC are gold.
 */
export function AirportsLayer() {
  const card = useAirportCard();
  const { goldAirports } = usePrefs();
  const [data, setData] = useState<Split>(() => parts ?? [EMPTY, EMPTY, EMPTY]);
  useEffect(() => {
    listeners.add(setData);
    if (parts) setData(parts);
    else loadAll();
    return () => {
      listeners.delete(setData);
    };
  }, []);

  // Smallest first, so the large airports lie on top and are placed first; the gold ones over all.
  useAirportSize(2, data[2], card.open, card.onHover);
  useAirportSize(1, data[1], card.open, card.onHover);
  useAirportSize(0, data[0], card.open, card.onHover);
  useGoldAirports(card, goldAirports);
  // Zoomed in: the runways in use at each airport in view.
  return <ActiveRunwaysLayer />;
}
