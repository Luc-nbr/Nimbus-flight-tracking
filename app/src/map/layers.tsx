import { Popup, type Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useMemo, useRef, useState } from "react";
import { accentColor } from "../lib/accent";
import { palette } from "../lib/palette";
import { ALTITUDE_COLOR, EMPTY_FC, altitudeCurtain, altitudeSegments, boundsOf, deadReckon, greatCircle, unwrap } from "../lib/map";
import { useLayers } from "../lib/networks";
import type { TrafficTarget } from "../lib/networks";
import type { Airport, LiveFlight } from "../lib/queries";
import type { TrackerStatus } from "../lib/tracker";
import type { Position } from "../lib/types";
import { useMapInstance } from "./MapProvider";
import { useGeoJsonLayer } from "./useGeoJsonLayer";

/** A font the OpenFreeMap glyph server has. */
const LABEL_FONT = ["Noto Sans Regular"];

/** Translucent altitude curtain under a flight path (3D view). */
const CURTAIN_LAYER = (id: string) => ({
  id,
  type: "fill-extrusion" as const,
  paint: {
    "fill-extrusion-color": ALTITUDE_COLOR as never,
    "fill-extrusion-height": ["get", "h"] as never,
    "fill-extrusion-base": 0,
    "fill-extrusion-opacity": 0.42,
  },
});

const label = (f: LiveFlight) => f.callsign || f.flight_number || f.pilot?.username || "";

/** Other pilots, moved along their heading between updates so they glide smoothly. */
/**
 * Map padding that keeps a route clear of the panels: beside the panel on a
 * desktop, above the bottom sheet (the lower 70%) on a phone.
 */
function fitPadding(map: MapLibreMap, desktop: { top: number; bottom: number; left: number; right: number }) {
  const el = map.getContainer();
  if (el.clientWidth >= 768) return desktop;
  return { top: 24, left: 24, right: 24, bottom: Math.round(el.clientHeight * 0.7) + 16 };
}

export function TrafficLayer({
  flights,
  selectedId,
  hideIds = [],
  onSelect,
}: {
  flights: LiveFlight[];
  selectedId?: string | null;
  hideIds?: string[];
  onSelect?: (id: string) => void;
}) {
  const [tick, setTick] = useState(0);
  const received = useRef(new Map<string, { at: number; stamp: string }>());
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const data = useMemo(() => {
    const now = Date.now();
    const features = [];
    for (const f of flights) {
      if (hideIds.includes(f.id) || f.latitude === null || f.longitude === null) continue;
      const seen = received.current.get(f.id);
      if (!seen || seen.stamp !== f.last_update_at) received.current.set(f.id, { at: now, stamp: f.last_update_at });
      const since = (now - received.current.get(f.id)!.at) / 1000;
      const [lat, lon] =
        (f.ground_speed_kt ?? 0) > 30
          ? deadReckon(f.latitude, f.longitude, f.heading_deg ?? 0, f.ground_speed_kt ?? 0, Math.min(since, 20))
          : [f.latitude, f.longitude];
      features.push({
        type: "Feature" as const,
        properties: { id: f.id, heading: f.heading_deg ?? 0, label: label(f), selected: f.id === selectedId },
        geometry: { type: "Point" as const, coordinates: [lon, lat] },
      });
    }
    return { type: "FeatureCollection" as const, features };
    // tick drives the animation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flights, selectedId, hideIds.join(","), tick]);

  useGeoJsonLayer(
    "traffic",
    data,
    [
      {
        id: "traffic",
        type: "symbol",
        layout: {
          "icon-image": ["case", ["get", "selected"], "nimbus-plane-selected", "nimbus-plane"],
          "icon-size": ["case", ["get", "selected"], 1.1, 0.8],
          "icon-rotate": ["get", "heading"],
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "text-field": ["step", ["zoom"], "", 4, ["get", "label"]],
          "text-size": 11,
        "text-font": LABEL_FONT,
          "text-offset": [0, 1.5],
          "text-anchor": "top",
          "text-optional": true,
        },
        paint: { "text-color": palette.text, "text-halo-color": palette.halo, "text-halo-width": 1.5 },
      },
    ],
    { onClick: (e) => onSelect?.(e.features?.[0]?.properties?.id as string) },
  );
  return null;
}

/** Your own aircraft from the local tracker, with the path flown so far. */
export function OwnshipLayer({ status, follow = false }: { status: TrackerStatus | null; follow?: boolean }) {
  const map = useMapInstance();
  const { terrain3d } = useLayers();
  const [trail, setTrail] = useState<{ lon: number; lat: number; alt: number }[]>([]);
  const flightId = status?.flight?.id ?? null;
  const sample = status?.sample ?? null;
  const lastPush = useRef(0);

  useEffect(() => setTrail([]), [flightId]);
  useEffect(() => {
    if (!sample || !flightId || Date.now() - lastPush.current < 4000) return;
    lastPush.current = Date.now();
    setTrail((t) => [...t.slice(-3000), { lon: sample.longitude, lat: sample.latitude, alt: sample.altitudeFt }]);
  }, [sample, flightId]);

  const plane = useMemo(
    () =>
      sample
        ? {
            type: "Feature" as const,
            properties: { heading: sample.headingDeg },
            geometry: { type: "Point" as const, coordinates: [sample.longitude, sample.latitude] },
          }
        : EMPTY_FC,
    [sample],
  );
  const path = status?.flight?.plan?.path;
  const planned = useMemo(
    () => (path && path.length > 1 ? { type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: unwrap(path) } } : EMPTY_FC),
    [path],
  );
  const flown = useMemo(() => altitudeSegments(trail), [trail]);
  const curtain = useMemo(() => (terrain3d ? altitudeCurtain(trail) : EMPTY_FC), [trail, terrain3d]);
  useGeoJsonLayer("own-curtain", curtain, [CURTAIN_LAYER("own-curtain")]);

  // Chase cam: sit behind the aircraft, looking along its heading.
  useEffect(() => {
    if (!map || !follow || !sample) return;
    map.easeTo({
      center: [sample.longitude, sample.latitude],
      elevation: terrain3d ? Math.max(0, sample.altitudeFt * 0.3048) : 0,
      bearing: terrain3d ? sample.headingDeg : 0,
      pitch: terrain3d ? 72 : 0,
      zoom: terrain3d ? 9.5 : Math.max(map.getZoom(), 7),
      duration: 900,
      essential: false,
    });
  }, [map, follow, sample, terrain3d]);

  useGeoJsonLayer("own-planned", planned, [
    { id: "own-planned", type: "line", paint: { "line-color": palette.labelText, "line-opacity": 0.7, "line-width": 1.5, "line-dasharray": [2, 2] } },
  ]);
  useGeoJsonLayer("own-trail", flown, [
    { id: "own-trail", type: "line", layout: { "line-cap": "round" }, paint: { "line-color": accentColor(), "line-width": 3 } },
  ]);
  useGeoJsonLayer("own-plane", plane, [
    {
      id: "own-plane",
      type: "symbol",
      layout: {
        "icon-image": "nimbus-plane-own",
        "icon-size": 1.2,
        "icon-rotate": ["get", "heading"],
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    },
  ]);
  return null;
}

export interface RoutePair {
  from: string;
  to: string;
}

/** Every route flown, as great-circle arcs, with the airports as markers. */
export function RoutesLayer({
  routes,
  airports,
  highlight,
  fit = true,
}: {
  routes: RoutePair[];
  airports: Map<string, Airport> | undefined;
  highlight?: RoutePair | null;
  fit?: boolean;
}) {
  const map = useMapInstance();
  const { lines, points, bounds } = useMemo(() => {
    const seen = new Map<string, number>();
    const pts = new Map<string, [number, number]>();
    for (const r of routes) {
      const a = airports?.get(r.from);
      const b = airports?.get(r.to);
      if (a) pts.set(a.ident, [a.longitude, a.latitude]);
      if (b) pts.set(b.ident, [b.longitude, b.latitude]);
      if (!a || !b || a.ident === b.ident) continue;
      const key = [a.ident, b.ident].sort().join("-");
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    // Large networks (an airport's routes) get thinner lines and smaller markers.
    const many = seen.size > 40;
    const features = [...seen.entries()].map(([key, count]) => {
      const [x, y] = key.split("-");
      const a = pts.get(x)!;
      const b = pts.get(y)!;
      const hl = highlight && [highlight.from, highlight.to].sort().join("-") === key;
      return {
        type: "Feature" as const,
        properties: { count, hl: Boolean(hl), many },
        geometry: { type: "LineString" as const, coordinates: greatCircle(a, b) },
      };
    });
    const hlIds = highlight ? [highlight.from, highlight.to] : [];
    return {
      lines: { type: "FeatureCollection" as const, features },
      points: {
        type: "FeatureCollection" as const,
        features: [...pts.entries()].map(([ident, c]) => ({
          type: "Feature" as const,
          properties: { ident, hl: hlIds.includes(ident), many },
          geometry: { type: "Point" as const, coordinates: c },
        })),
      },
      bounds: boundsOf([...pts.values()]),
    };
  }, [routes, airports, highlight]);

  useGeoJsonLayer("routes", lines, [
    {
      id: "routes",
      type: "line",
      paint: {
        "line-color": ["case", ["get", "hl"], accentColor(), palette.text],
        "line-width": ["case", ["get", "hl"], 2.5, ["get", "many"], 0.8, ["interpolate", ["linear"], ["get", "count"], 1, 1, 10, 2.5]],
        "line-opacity": ["case", ["get", "hl"], 1, ["get", "many"], 0.3, 0.55],
      },
    },
  ]);
  useGeoJsonLayer("route-airports", points, [
    {
      id: "route-airports",
      type: "symbol",
      layout: {
        "icon-image": ["case", ["get", "hl"], "nimbus-airport-hl", "nimbus-airport"],
        "icon-size": ["case", ["get", "many"], 0.5, 1],
        "icon-allow-overlap": true,
        "text-field": ["step", ["zoom"], "", 4.5, ["get", "ident"]],
        "text-size": 11,
        "text-font": LABEL_FONT,
        "text-offset": [0, 1.1],
        "text-anchor": "top",
        "text-optional": true,
      },
      paint: { "text-color": palette.text, "text-halo-color": palette.halo, "text-halo-width": 1.5 },
    },
  ]);

  const fitted = useRef(false);
  useEffect(() => {
    if (!map || !bounds || !fit || fitted.current) return;
    fitted.current = true;
    map.fitBounds(bounds, { padding: fitPadding(map, { top: 60, bottom: 60, left: 460, right: 60 }), maxZoom: 6, duration: 800 });
  }, [map, bounds, fit]);
  return null;
}

/** One flight's recorded path, coloured by altitude, with a replay cursor. */
export function TrackLayer({
  positions,
  planned,
  cursor,
  chase = false,
}: {
  positions: Position[];
  planned: [number, number][] | null;
  cursor: number | null;
  chase?: boolean;
}) {
  const map = useMapInstance();
  const { terrain3d } = useLayers();
  const curtain = useMemo(
    () => (terrain3d ? altitudeCurtain(positions.map((p) => ({ lon: p.longitude, lat: p.latitude, alt: p.altitude_ft }))) : EMPTY_FC),
    [positions, terrain3d],
  );
  useGeoJsonLayer("track-curtain", curtain, [CURTAIN_LAYER("track-curtain")]);
  const segments = useMemo(
    () => altitudeSegments(positions.map((p) => ({ lon: p.longitude, lat: p.latitude, alt: p.altitude_ft }))),
    [positions],
  );
  const plan = useMemo(
    () => (planned && planned.length > 1 ? { type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: unwrap(planned) } } : EMPTY_FC),
    [planned],
  );
  const p = cursor !== null ? positions[cursor] : undefined;
  const plane = useMemo(
    () =>
      p
        ? { type: "Feature" as const, properties: { heading: p.heading_deg ?? 0 }, geometry: { type: "Point" as const, coordinates: [p.longitude, p.latitude] } }
        : EMPTY_FC,
    [p],
  );

  useGeoJsonLayer("track-planned", plan, [
    { id: "track-planned", type: "line", paint: { "line-color": palette.labelText, "line-opacity": 0.7, "line-width": 1.5, "line-dasharray": [2, 2] } },
  ]);
  useGeoJsonLayer("track", segments, [
    { id: "track", type: "line", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": accentColor(), "line-width": 3.5 } },
  ]);
  useGeoJsonLayer("track-plane", plane, [
    {
      id: "track-plane",
      type: "symbol",
      layout: { "icon-image": "nimbus-plane-track", "icon-rotate": ["get", "heading"], "icon-rotation-alignment": "map", "icon-allow-overlap": true },
    },
  ]);

  // Chase cam during replay.
  useEffect(() => {
    if (!map || !chase || !p) return;
    map.easeTo({
      center: [p.longitude, p.latitude],
      elevation: terrain3d ? Math.max(0, p.altitude_ft * 0.3048) : 0,
      bearing: terrain3d ? p.heading_deg ?? 0 : 0,
      pitch: terrain3d ? 72 : 0,
      zoom: terrain3d ? 11 : Math.max(map.getZoom(), 8),
      duration: 300,
    });
  }, [map, chase, p, terrain3d]);

  const key = positions.length ? `${positions[0].recorded_at}-${positions.length > 0}` : "";
  useEffect(() => {
    if (!map || !positions.length) return;
    const b = boundsOf([...positions.map((x) => [x.longitude, x.latitude] as [number, number]), ...(planned ?? [])]);
    if (b) map.fitBounds(b, { padding: fitPadding(map, { top: 60, bottom: 300, left: 480, right: 60 }), maxZoom: 10, duration: 800 });
    // fit once per flight
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, key]);
  return null;
}

/** Fly to an airport and mark it (from search). */
export function AirportFocus({ airport }: { airport: Airport | null | undefined }) {
  const map = useMapInstance();
  useEffect(() => {
    if (!map || !airport) return;
    map.flyTo({ center: [airport.longitude, airport.latitude], zoom: 10, duration: 1500 });
    // Built with DOM nodes (not HTML strings): airport names are external data.
    const box = document.createElement("div");
    const title = document.createElement("div");
    title.style.fontWeight = "600";
    title.textContent = `${airport.ident}${airport.iata_code ? ` / ${airport.iata_code}` : ""}`;
    const sub = document.createElement("div");
    sub.style.cssText = `font-size:12px;color:${palette.muted}`;
    sub.textContent = `${airport.name} · ${[airport.municipality, airport.iso_country].filter(Boolean).join(", ")}`;
    box.append(title, sub);
    const popup = new Popup({ closeOnClick: true, offset: 10, focusAfterOpen: false }).setLngLat([airport.longitude, airport.latitude]).setDOMContent(box).addTo(map);
    return () => {
      popup.remove();
    };
  }, [map, airport]);
  return null;
}

const SOURCE_ICON: Record<TrafficTarget["source"], string> = {
  vatsim: "nimbus-plane-vatsim",
  ivao: "nimbus-plane-ivao",
  ai: "nimbus-plane-ai",
};

/** VATSIM, IVAO or simulator AI traffic as one symbol layer per source. */
export function NetworkLayer({
  id,
  targets,
  selectedId,
  onSelect,
}: {
  id: string;
  targets: TrafficTarget[];
  selectedId?: string | null;
  onSelect?: (t: TrafficTarget) => void;
}) {
  const byId = useRef(new Map<string, TrafficTarget>());
  const data = useMemo(() => {
    byId.current = new Map(targets.map((t) => [t.id, t]));
    return {
      type: "FeatureCollection" as const,
      features: targets.map((t) => ({
        type: "Feature" as const,
        properties: { id: t.id, heading: t.headingDeg, label: t.callsign, icon: t.id === selectedId ? "nimbus-plane-selected" : SOURCE_ICON[t.source] },
        geometry: { type: "Point" as const, coordinates: [t.longitude, t.latitude] },
      })),
    };
  }, [targets, selectedId]);

  useGeoJsonLayer(
    id,
    data,
    [
      {
        id,
        type: "symbol",
        layout: {
          "icon-image": ["get", "icon"],
          "icon-size": ["interpolate", ["linear"], ["zoom"], 2, 0.5, 6, 0.75, 10, 0.95],
          "icon-rotate": ["get", "heading"],
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "text-field": ["step", ["zoom"], "", 6, ["get", "label"]],
          "text-size": 10,
          "text-font": LABEL_FONT,
          "text-offset": [0, 1.4],
          "text-anchor": "top",
          "text-optional": true,
        },
        paint: { "text-color": palette.labelText, "text-halo-color": palette.halo, "text-halo-width": 1.2 },
      },
    ],
    {
      onClick: (e) => {
        const t = byId.current.get(e.features?.[0]?.properties?.id as string);
        if (t) onSelect?.(t);
      },
    },
  );
  return null;
}

/** Screenshot locations as camera markers; click opens the screenshot. */
export function MediaLayer({ media, onOpen }: { media: { id: string; latitude: number | null; longitude: number | null }[]; onOpen: (id: string) => void }) {
  const data = useMemo(
    () => ({
      type: "FeatureCollection" as const,
      features: media
        .filter((m) => m.latitude !== null && m.longitude !== null)
        .map((m) => ({ type: "Feature" as const, properties: { id: m.id }, geometry: { type: "Point" as const, coordinates: [m.longitude!, m.latitude!] } })),
    }),
    [media],
  );
  useGeoJsonLayer(
    "media",
    data,
    [{ id: "media", type: "symbol", layout: { "icon-image": "nimbus-camera", "icon-allow-overlap": true, "icon-size": 0.9 } }],
    { onClick: (e) => onOpen(e.features?.[0]?.properties?.id as string) },
  );
  return null;
}
