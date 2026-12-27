import { type ExpressionSpecification, Popup, type Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { FollowIcon } from "../components/icons";
import { accentColor, routeColor } from "../lib/accent";
import { palette } from "../lib/palette";
import { altitudeColorExpr, useAltitudeStops } from "../lib/altitudeColors";
import { useOwnTrack } from "../lib/ownTrack";
import { EMPTY_FC, altScale, altitudeSegments, boundsOf, deadReckon, greatCircle, unwrap } from "../lib/map";
import { RECENTER_EVENT } from "./ThreeD";
import { useLayers } from "../lib/networks";
import type { TrafficTarget } from "../lib/networks";
import type { Airport, LiveFlight } from "../lib/queries";
import type { FlightPlan, PlanFix, TrackerStatus } from "../lib/tracker";
import type { Position } from "../lib/types";
import { useMapInstance } from "./MapProvider";
import { useGeoJsonLayer } from "./useGeoJsonLayer";
import { useFlightPath3D } from "./FlightPath3D";
import { AircraftHover } from "./AircraftHover";
import { useTilted } from "./useTilted";
import { usePlaneColor } from "../lib/planeColor";
import { prefersReducedMotion, usePrefs } from "../lib/prefs";
import { useSceneryAirports } from "../lib/scenery";
import { approachLabel, usePlanRunways, type RunwayInUse } from "../lib/runways";
import { RunwayLightsLayer, offsetPoint, threshold } from "./RunwayLights";

/** A font the OpenFreeMap glyph server has. */
const LABEL_FONT = ["Noto Sans Regular"];

const label = (f: LiveFlight) => f.callsign || f.flight_number || f.pilot?.username || "";

/** Other pilots, moved along their heading between updates so they glide smoothly. */
/**
 * Map padding that keeps a route clear of the panels: beside the panel on a
 * desktop, above the bottom sheet (the lower 70%) on a phone.
 */
function fitPadding(map: MapLibreMap, desktop: { top: number; bottom: number; left: number; right: number }) {
  const el = map.getContainer();
  // Beside a page the map is what is left of the window.
  const page = document.querySelector<HTMLElement>(".page.is-beside");
  if (el.clientWidth >= 768) return page ? { ...desktop, left: page.offsetWidth + 50 } : desktop;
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
  const positions = useRef(new Map<string, [number, number]>());
  const [hovered, setHovered] = useState<string | null>(null);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const data = useMemo(() => {
    const now = Date.now();
    const features = [];
    positions.current = new Map();
    for (const f of flights) {
      if (hideIds.includes(f.id) || f.latitude === null || f.longitude === null) continue;
      const seen = received.current.get(f.id);
      if (!seen || seen.stamp !== f.last_update_at) received.current.set(f.id, { at: now, stamp: f.last_update_at });
      const since = (now - received.current.get(f.id)!.at) / 1000;
      const [lat, lon] =
        (f.ground_speed_kt ?? 0) > 30
          ? deadReckon(f.latitude, f.longitude, f.heading_deg ?? 0, f.ground_speed_kt ?? 0, Math.min(since, 20))
          : [f.latitude, f.longitude];
      positions.current.set(f.id, [lon, lat]);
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
    {
      onClick: (e) => onSelect?.(e.features?.[0]?.properties?.id as string),
      onHover: (e) => setHovered((e?.features?.[0]?.properties?.id as string | undefined) ?? null),
    },
  );
  const h = hovered ? flights.find((f) => f.id === hovered) : undefined;
  return (
    <AircraftHover
      at={h ? positions.current.get(h.id) ?? null : null}
      info={
        h
          ? {
              callsign: label(h) || "Flight",
              source: "Kronos Flight",
              color: palette.text,
              aircraft: h.aircraft_icao,
              from: h.departure_icao,
              to: h.planned_arrival_icao,
              altitudeFt: h.altitude_ft,
              speedKt: h.ground_speed_kt,
              sub: [h.pilot?.display_name || h.pilot?.username, h.phase].filter(Boolean).join(", "),
            }
          : null
      }
    />
  );
}

/** Recolour an altitude-coloured line layer when the pilot changes the altitude colours. */
function useAltitudeLineColor(layerId: string, stops: ReturnType<typeof useAltitudeStops>) {
  const map = useMapInstance();
  useEffect(() => {
    if (map?.getLayer(layerId)) map.setPaintProperty(layerId, "line-color", altitudeColorExpr(stops) as never);
  }, [map, layerId, stops]);
}

/**
 * Your own aircraft from the local tracker, with the path flown so far.
 * `follow` is the chase cam (behind the aircraft); the Follow flight button on
 * the map keeps the aircraft in the middle and leaves zoom, tilt and rotation
 * to you. Dragging the map stops either.
 */
export function OwnshipLayer({ status, follow = false, setFollow }: { status: TrackerStatus | null; follow?: boolean; setFollow?: (v: boolean) => void }) {
  const map = useMapInstance();
  const { terrain3d } = useLayers();
  const [centered, setCentered] = useState(false);
  const flying = Boolean(status?.flight);
  // Kept app-wide (lib/ownTrack), so it survives switching screens until the flight ends.
  const trail = useOwnTrack();
  const sample = status?.sample ?? null;

  const tilted = useTilted();
  const color = usePlaneColor();
  // In 3D the aircraft sits on its path (FlightPath3D), not on the ground.
  const plane = useMemo(
    () =>
      sample && !tilted
        ? {
            type: "Feature" as const,
            properties: { heading: sample.headingDeg },
            geometry: { type: "Point" as const, coordinates: [sample.longitude, sample.latitude] },
          }
        : EMPTY_FC,
    [sample, tilted],
  );
  // The recorded path changes every few seconds; only the short piece from its
  // last point to the aircraft follows every sample (twice a second). Sending
  // the whole path (thousands of pieces) each time kept the map busy.
  const flown = useMemo(() => altitudeSegments(trail), [trail]);
  const tail = useMemo(() => {
    const last = trail[trail.length - 1];
    if (!sample || !last) return EMPTY_FC;
    const from = flown.features[flown.features.length - 1]?.geometry.coordinates[1] ?? [last.lon, last.lat];
    // On the same side of the date line as the path's end.
    let lon = sample.longitude;
    while (lon - from[0] > 180) lon -= 360;
    while (lon - from[0] < -180) lon += 360;
    return {
      type: "FeatureCollection" as const,
      features: [
        {
          type: "Feature" as const,
          properties: { alt: (last.alt + sample.altitudeFt) / 2 },
          geometry: { type: "LineString" as const, coordinates: [from, [lon, sample.latitude]] },
        },
      ],
    };
  }, [flown, trail, sample]);
  const stops = useAltitudeStops();
  useAltitudeLineColor("own-trail", stops);
  useAltitudeLineColor("own-trail-tail", stops);
  useFlightPath3D(
    "own-path-3d",
    trail,
    tilted,
    sample ? { lon: sample.longitude, lat: sample.latitude, alt: sample.altitudeFt, heading: sample.headingDeg, color, extend: true } : null,
  );

  // Chase cam: sit behind the aircraft, looking along its heading.
  useEffect(() => {
    if (!map || !follow || !sample) return;
    map.easeTo({
      center: [sample.longitude, sample.latitude],
      elevation: terrain3d ? Math.max(0, sample.altitudeFt * 0.3048 * altScale(9.5)) : 0,
      bearing: terrain3d ? sample.headingDeg : 0,
      pitch: terrain3d ? 72 : 0,
      zoom: terrain3d ? 9.5 : Math.max(map.getZoom(), 7),
      duration: 900,
      essential: false,
    });
  }, [map, follow, sample, terrain3d]);

  // Follow flight: the aircraft stays in the middle (on its path, at altitude, in 3D).
  const following = centered && !follow && flying;
  const firstFollow = useRef(true);
  useEffect(() => {
    if (!following) firstFollow.current = true;
  }, [following]);
  useEffect(() => {
    if (!map || !following || !sample) return;
    const zoom = firstFollow.current ? Math.max(map.getZoom(), 6) : map.getZoom();
    firstFollow.current = false;
    map.easeTo({
      center: [sample.longitude, sample.latitude],
      elevation: terrain3d ? Math.max(0, sample.altitudeFt * 0.3048 * altScale(zoom)) : 0,
      zoom,
      duration: 900,
      easing: (t) => t,
      essential: false,
    });
  }, [map, following, sample, terrain3d]);
  // Chase cam on: the button hands over to it.
  useEffect(() => {
    if (follow) setCentered(false);
  }, [follow]);
  // Moving the map by hand ends following (turning and tilting do not).
  useEffect(() => {
    if (!map) return;
    const stop = (e: { originalEvent?: unknown }) => {
      if (!e.originalEvent) return;
      setCentered(false);
      setFollow?.(false);
    };
    // The centre button takes the camera over too.
    const recentered = () => {
      setCentered(false);
      setFollow?.(false);
    };
    map.on("dragstart", stop);
    map.on(RECENTER_EVENT as never, recentered);
    return () => {
      map.off("dragstart", stop);
      map.off(RECENTER_EVENT as never, recentered);
    };
  }, [map, setFollow]);

  // Coloured by altitude, like the 3D path and recorded tracks (Settings → Appearance).
  useGeoJsonLayer("own-trail", flown, [
    {
      id: "own-trail",
      type: "line",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": altitudeColorExpr(stops) as string, "line-width": 3.5 },
    },
  ]);
  useGeoJsonLayer("own-trail-tail", tail, [
    {
      id: "own-trail-tail",
      type: "line",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": altitudeColorExpr(stops) as string, "line-width": 3.5 },
    },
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
  // The SimBrief plan of this flight, or the one ready for the next flight.
  // Mounted as a child, so its layers lie under the trail and the aircraft.
  const on = following || (follow && flying);
  const host = map?.getContainer().parentElement;
  return (
    <>
      <PlanRouteLayer plan={status?.flight?.plan ?? status?.armedPlan ?? null} id="own-plan" />
      {host &&
        flying &&
        sample &&
        createPortal(
          <button
            onClick={() => {
              if (on) {
                setCentered(false);
                setFollow?.(false);
              } else setCentered(true);
            }}
            aria-pressed={on}
            title={on ? "Stop following your aircraft" : "Follow flight: keep your aircraft in the middle of the map"}
            className={`lift press absolute bottom-[232px] right-3 z-10 flex h-9 cursor-pointer items-center gap-2 rounded-full px-3.5 text-[13px] font-medium ${on ? "bg-accent text-accent-ink" : "bg-panel text-text hover:bg-panel-3"}`}
          >
            <FollowIcon width={16} height={16} />
            {on ? "Following" : "Follow flight"}
          </button>,
          host,
        )}
    </>
  );
}

type RoutePart = PlanFix["part"] | "final";
/** SID green, STAR amber, the rest in the route colour (the second accent, Settings → Appearance). */
const partColor = () => ["match", ["get", "part"], "sid", palette.good, "star", palette.caution, routeColor()] as unknown as string;

/** Nautical miles between two [lon, lat] points. */
function nmBetween(a: [number, number], b: [number, number]) {
  const r = Math.PI / 180;
  const h = Math.sin(((b[1] - a[1]) * r) / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(((b[0] - a[0]) * r) / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.sqrt(h));
}

/** Where the final approach joins the runway's extended centre line. */
const FINAL_NM = 8;

/**
 * Lines per route part and a point per fix (plus runway labels), for
 * PlanRouteLayer. With the runways known the route starts with the takeoff
 * roll and ends with a straight-in final on the landing runway's centre line.
 */
function planRouteFeatures(plan: FlightPlan | null, runways: { departure: RunwayInUse | null; arrival: RunwayInUse | null }) {
  if (!plan || plan.path.length < 2) return { lines: EMPTY_FC, points: EMPTY_FC };
  const fixes = plan.fixes ?? [];
  const origin = plan.path[0];
  const dest = plan.path[plan.path.length - 1];
  // Older saved plans have only the path: one line, no fixes.
  if (!fixes.length) {
    return {
      lines: { type: "Feature" as const, properties: { part: "enroute", name: "" }, geometry: { type: "LineString" as const, coordinates: unwrap(plan.path) } },
      points: EMPTY_FC,
    };
  }
  // Each leg takes the part of the fix it flies to; the leg from the last fix to the runway is the approach.
  const { departure: dep, arrival: arr } = runways;
  const start: { c: [number, number]; part: RoutePart }[] = dep
    ? [
        { c: [dep.end.lon, dep.end.lat], part: fixes[0].part },
        { c: [dep.far.lon, dep.far.lat], part: fixes[0].part },
      ]
    : [{ c: origin, part: fixes[0].part }];
  let finish: { c: [number, number]; part: RoutePart }[] = [{ c: dest, part: "final" }];
  if (arr) {
    const thr = threshold(arr);
    const last = fixes[fixes.length - 1];
    const join = offsetPoint(thr[1], thr[0], (arr.end.heading + 180) % 360, FINAL_NM * 1852);
    // Far enough out: join the centre line first; close in: straight to the runway.
    finish = nmBetween([last.lon, last.lat], thr) > FINAL_NM + 1 ? [{ c: join, part: "final" }, { c: thr, part: "final" }] : [{ c: thr, part: "final" }];
  }
  const stops: { c: [number, number]; part: RoutePart }[] = [
    ...start,
    ...fixes.map((f) => ({ c: [f.lon, f.lat] as [number, number], part: f.part as RoutePart })),
    ...finish,
  ];
  const coords = unwrap(stops.map((s) => s.c));
  const first = start.length; // index of the first fix in coords
  const groups: { part: RoutePart; coords: [number, number][] }[] = [];
  for (let i = 1; i < stops.length; i++) {
    const g = groups[groups.length - 1];
    if (g && g.part === stops[i].part) g.coords.push(coords[i]);
    else groups.push({ part: stops[i].part, coords: [coords[i - 1], coords[i]] });
  }
  const lines = {
    type: "FeatureCollection" as const,
    features: groups.map((g) => ({
      type: "Feature" as const,
      properties: { part: g.part, name: (g.part === "sid" ? plan.sid : g.part === "star" ? plan.star : null) ?? "" },
      geometry: { type: "LineString" as const, coordinates: g.coords },
    })),
  };
  const point = (c: [number, number], properties: Record<string, string | boolean>) => ({
    type: "Feature" as const,
    properties,
    geometry: { type: "Point" as const, coordinates: c },
  });
  // Runway labels for the overview; zoomed in, RunwayLightsLayer labels the exact runway.
  const runway = (c: [number, number], rwy: string | null | undefined, exact: boolean) =>
    rwy ? [point(c, { kind: "rwy", part: "enroute", label: `RWY ${rwy}`, pseudo: false, exact })] : [];
  const points = {
    type: "FeatureCollection" as const,
    features: [
      ...fixes.map((f, i) => {
        const pseudo = f.kind === "toc" || f.kind === "tod";
        return point(coords[first + i], { kind: f.kind, part: f.part, label: f.kind === "toc" ? "T/C" : f.kind === "tod" ? "T/D" : f.ident, pseudo, exact: false });
      }),
      ...runway(coords[0], plan.originRunway, Boolean(dep)),
      ...runway(coords[coords.length - 1], plan.destinationRunway, Boolean(arr)),
    ],
  };
  return { lines, points };
}

/**
 * A SimBrief plan as it will be flown: the SID (green), the airways and the
 * STAR (amber) with every waypoint named, top of climb / descent, the
 * procedure names along the line and the planned runways.
 */
export function PlanRouteLayer({ plan, id = "plan-route" }: { plan: FlightPlan | null; id?: string }) {
  const runways = usePlanRunways(plan?.origin, plan?.originRunway, plan?.destination, plan?.destinationRunway);
  const { departure, arrival } = runways;
  const { lines, points } = useMemo(() => planRouteFeatures(plan, { departure, arrival }), [plan, departure, arrival]);
  const arrivalLabel = plan ? `RWY ${plan.destinationRunway ?? ""}\n${approachLabel(plan)}` : "";
  useGeoJsonLayer(id, lines, [
    { id: `${id}-casing`, type: "line", layout: { "line-join": "round", "line-cap": "round" }, paint: { "line-color": palette.halo, "line-opacity": 0.55, "line-width": 5 } },
    {
      id,
      type: "line",
      filter: ["!=", ["get", "part"], "final"],
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": partColor(), "line-width": ["case", ["==", ["get", "part"], "enroute"], 2, 2.5], "line-opacity": 0.95 },
    },
    {
      id: `${id}-final`,
      type: "line",
      filter: ["==", ["get", "part"], "final"],
      paint: { "line-color": palette.caution, "line-width": 2, "line-opacity": 0.8, "line-dasharray": [1.5, 1.5] },
    },
  ]);
  useGeoJsonLayer(`${id}-fixes`, points, [
    {
      id: `${id}-fixes`,
      type: "circle",
      filter: ["!=", ["get", "kind"], "rwy"],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, ["case", ["get", "pseudo"], 3, 1.8], 8, ["case", ["get", "pseudo"], 5, 4]],
        "circle-color": ["case", ["get", "pseudo"], palette.halo, partColor()],
        "circle-stroke-color": ["case", ["get", "pseudo"], palette.text, palette.halo],
        "circle-stroke-width": ["case", ["get", "pseudo"], 1.8, 1.2],
      },
    },
    {
      id: `${id}-labels`,
      type: "symbol",
      layout: {
        // Runways and top of climb / descent always; waypoint names once zoomed in a little.
        // Zoomed in further an exactly known runway is labelled by RunwayLightsLayer instead.
        "text-field": [
          "step",
          ["zoom"],
          ["case", ["any", ["get", "pseudo"], ["==", ["get", "kind"], "rwy"]], ["get", "label"], ""],
          4.5,
          ["get", "label"],
          8,
          ["case", ["get", "exact"], "", ["get", "label"]],
        ],
        "text-font": LABEL_FONT,
        "text-size": ["case", ["==", ["get", "kind"], "rwy"], 11.5, 10.5],
        "text-anchor": ["case", ["==", ["get", "kind"], "rwy"], "bottom", "top"],
        "text-offset": ["case", ["==", ["get", "kind"], "rwy"], ["literal", [0, -1.3]], ["literal", [0, 0.7]]],
        "text-padding": 1,
        // Runways first, then T/C and T/D, then waypoint names where there is room.
        "symbol-sort-key": ["case", ["==", ["get", "kind"], "rwy"], 0, ["get", "pseudo"], 1, 2],
      },
      paint: {
        "text-color": ["case", ["==", ["get", "kind"], "rwy"], palette.text, partColor()],
        "text-halo-color": palette.halo,
        "text-halo-width": 1.5,
      },
    },
  ]);
  // SID and STAR names, added last so they win label space over waypoint names.
  useGeoJsonLayer(`${id}-proc`, lines, [
    {
      id: `${id}-proc`,
      type: "symbol",
      filter: ["!=", ["get", "name"], ""],
      layout: {
        // One name per procedure, halfway along it, beside the line.
        "symbol-placement": "line-center",
        "text-field": ["get", "name"],
        "text-font": LABEL_FONT,
        "text-size": 11.5,
        "text-offset": [0, -1],
        "text-max-angle": 80,
        "text-keep-upright": true,
      },
      paint: { "text-color": partColor(), "text-halo-color": palette.halo, "text-halo-width": 1.8 },
    },
  ]);
  // The runways in use, with their approach lights on the side you use them from.
  return (
    <>
      <RunwayLightsLayer id={`${id}-dep`} rwy={departure} kind="departure" label={`RWY ${plan?.originRunway ?? ""}\nDEPARTURE`} />
      <RunwayLightsLayer id={`${id}-arr`} rwy={arrival} kind="arrival" label={arrivalLabel} />
    </>
  );
}

export interface RoutePair {
  from: string;
  to: string;
  /** A recorded flight on this route: clicking the line opens it (lists are newest first, so the first one wins). */
  flightId?: string;
}

const pairKey = (a: string, b: string) => [a, b].sort().join("~");

/**
 * Airport markers on route maps grow quickly as you zoom in; large networks
 * (the "many" property) get smaller ones. MapLibre allows one zoom curve per
 * expression, so the choice sits inside each stop.
 */
const ROUTE_AIRPORT_SIZE = [
  "interpolate",
  ["linear"],
  ["zoom"],
  2,
  ["case", ["get", "many"], 0.42, 0.6],
  5,
  ["case", ["get", "many"], 0.7, 0.9],
  8,
  ["case", ["get", "many"], 1.15, 1.3],
  11,
  ["case", ["get", "many"], 1.5, 1.6],
] as unknown as number;

/** More routes than this simply appear: drawing them would cost the map its smoothness. */
const DRAW_MOST = 120;

/** A route line that is highlighted or under the pointer (set as feature state, see RoutesLayer). */
const LINE_ON = ["boolean", ["feature-state", "on"], false] as unknown as boolean;

/**
 * Every route, as great-circle arcs, with the airports as markers. Click a
 * line: open its flight (when the route has one) or call onRouteClick. Click
 * an airport: open its board.
 */
export function RoutesLayer({
  routes,
  airports,
  highlight,
  fit = true,
  onRouteClick,
  id = "routes",
  arcs = true,
}: {
  routes: RoutePair[];
  airports: Map<string, Airport> | undefined;
  highlight?: RoutePair | null;
  fit?: boolean;
  onRouteClick?: (route: RoutePair) => void;
  /** Map source/layer id; give a second RoutesLayer on the same screen its own. */
  id?: string;
  /** false: only the airports (the route itself is drawn elsewhere, e.g. a flight plan). */
  arcs?: boolean;
}) {
  const map = useMapInstance();
  const navigate = useNavigate();
  const [hovered, setHovered] = useState<string | null>(null);
  const byKey = useRef(new Map<string, RoutePair>());
  const hlFrom = highlight?.from;
  const hlTo = highlight?.to;
  const hlKey = hlFrom && hlTo ? pairKey(hlFrom, hlTo) : null;
  const { lines, pts, many, bounds } = useMemo(() => {
    // Per line: how many routes, and both ends (kept here: idents such as "NL-0012" contain the key's "-").
    const seen = new Map<string, { count: number; a: [number, number]; b: [number, number] }>();
    const pts = new Map<string, [number, number]>();
    const first = new Map<string, RoutePair>();
    for (const r of routes) {
      const a = airports?.get(r.from);
      const b = airports?.get(r.to);
      if (a) pts.set(a.ident, [a.longitude, a.latitude]);
      if (b) pts.set(b.ident, [b.longitude, b.latitude]);
      if (!arcs || !a || !b || a.ident === b.ident) continue;
      const key = pairKey(a.ident, b.ident);
      const line = seen.get(key);
      if (line) line.count++;
      else seen.set(key, { count: 1, a: [a.longitude, a.latitude], b: [b.longitude, b.latitude] });
      if (!first.has(key) || (!first.get(key)!.flightId && r.flightId)) first.set(key, r);
    }
    byKey.current = first;
    // Large networks (an airport's routes) get thinner lines and smaller markers.
    const many = seen.size > 40;
    const features = [...seen.entries()].map(([key, { count, a, b }]) => ({
      type: "Feature" as const,
      properties: { key, count, many },
      geometry: { type: "LineString" as const, coordinates: greatCircle(a, b) },
    }));
    return { lines: { type: "FeatureCollection" as const, features }, pts, many, bounds: boundsOf([...pts.values()]) };
  }, [routes, airports, arcs]);
  // Airports with a scenery on this PC are gold here too.
  const { goldAirports } = usePrefs();
  const sceneries = useSceneryAirports();
  const points = useMemo(
    () => ({
      type: "FeatureCollection" as const,
      features: [...pts.entries()].map(([ident, c]) => ({
        type: "Feature" as const,
        properties: { ident, hl: ident === hlFrom || ident === hlTo, many, gold: goldAirports ? (sceneries.get(ident)?.active ?? null) : null },
        geometry: { type: "Point" as const, coordinates: c },
      })),
    }),
    [pts, many, hlFrom, hlTo, sceneries, goldAirports],
  );

  const clickable = Boolean(onRouteClick) || routes.some((r) => r.flightId);
  useGeoJsonLayer(
    id,
    lines,
    [
      {
        id,
        type: "line",
        paint: {
          "line-color": ["case", LINE_ON, accentColor(), palette.text],
          // Thicker the more often it is flown.
          "line-width": [
            "case",
            LINE_ON,
            5,
            ["get", "many"],
            ["interpolate", ["linear"], ["get", "count"], 1, 2.2, 5, 3.4, 20, 5],
            ["interpolate", ["linear"], ["get", "count"], 1, 2.6, 10, 5],
          ],
          "line-opacity": ["case", LINE_ON, 1, ["get", "many"], 0.5, 0.75],
        },
      },
      // A line is hard to hit: a wide invisible line takes the clicks.
      { id: `${id}-hit`, type: "line", paint: { "line-color": "#000000", "line-opacity": 0, "line-width": 12 } },
    ],
    {
      source: { promoteId: "key" },
      clickLayers: [`${id}-hit`],
      onHover: clickable ? (e) => setHovered((e?.features?.[0]?.properties?.key as string | undefined) ?? null) : undefined,
      onClick: clickable
        ? (e) => {
            const r = byKey.current.get(e.features?.[0]?.properties?.key as string);
            if (!r) return;
            if (r.flightId) navigate(`/flights/${r.flightId}`);
            else onRouteClick?.(r);
          }
        : undefined,
    },
  );
  // The highlighted and the hovered line: a flag on the line itself, so the
  // map only recolours it and the routes are not sent and cut into tiles again.
  useEffect(() => {
    if (!map?.getSource(id)) return;
    const on = [...new Set([hlKey, hovered])].filter((k): k is string => Boolean(k));
    for (const k of on) map.setFeatureState({ source: id, id: k }, { on: true });
    return () => {
      if (map.getSource(id)) for (const k of on) map.removeFeatureState({ source: id, id: k }, "on");
    };
  }, [map, id, hlKey, hovered]);
  useGeoJsonLayer(
    `${id}-airports`,
    points,
    [
      {
        id: `${id}-airports`,
        type: "symbol",
        layout: {
        "icon-image": ["case", ["==", ["get", "gold"], true], "nimbus-airport-gold", ["==", ["get", "gold"], false], "nimbus-airport-gold-idle", ["get", "hl"], "nimbus-airport-hl", "nimbus-airport"],
        "icon-size": ROUTE_AIRPORT_SIZE,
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
    ],
    { onClick: (e) => navigate(`/airports/${e.features?.[0]?.properties?.ident}`) },
  );

  // The first time the routes draw themselves, from where each flight left. A
  // copy does that (it needs the length along the line); the layer itself is
  // held back until it is done.
  const drawn = useRef(false);
  useEffect(() => {
    if (!map || drawn.current || !lines.features.length || !map.getLayer(id)) return;
    drawn.current = true;
    if (prefersReducedMotion() || lines.features.length > DRAW_MOST) return;
    const copy = `${id}-draw`;
    const [width, opacity] = [map.getPaintProperty(id, "line-width"), map.getPaintProperty(id, "line-opacity")] as [number, number];
    const color = palette.text;
    const gradient = (t: number) => ["interpolate", ["linear"], ["line-progress"], t, color, t + 0.02, "rgba(255,255,255,0)"] as unknown as ExpressionSpecification;
    map.addSource(copy, { type: "geojson", data: lines, lineMetrics: true });
    map.addLayer({ id: copy, type: "line", source: copy, paint: { "line-width": width, "line-opacity": opacity, "line-gradient": gradient(0) } }, id);
    map.setPaintProperty(id, "line-opacity-transition", { duration: 0 });
    map.setPaintProperty(id, "line-opacity", 0);
    const begin = performance.now();
    let frame = 0;
    const done = () => {
      cancelAnimationFrame(frame);
      if (map.getLayer(id)) map.setPaintProperty(id, "line-opacity", opacity);
      if (map.getLayer(copy)) map.removeLayer(copy);
      if (map.getSource(copy)) map.removeSource(copy);
    };
    const draw = () => {
      const t = Math.min(1, (performance.now() - begin) / 1200);
      if (t === 1 || !map.getLayer(copy)) return done();
      map.setPaintProperty(copy, "line-gradient", gradient((1 - (1 - t) ** 3) * 0.98));
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return done;
  }, [map, id, lines]);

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
  own = false,
}: {
  positions: Position[];
  planned: [number, number][] | null;
  cursor: number | null;
  chase?: boolean;
  /** Your own flight: the aircraft in your colour. */
  own?: boolean;
}) {
  const map = useMapInstance();
  const { terrain3d } = useLayers();
  const tilted = useTilted();
  const ownColor = usePlaneColor();
  const path3d = useMemo(() => positions.map((p) => ({ lon: p.longitude, lat: p.latitude, alt: p.altitude_ft })), [positions]);
  const at = cursor !== null ? positions[cursor] : undefined;
  useFlightPath3D(
    "track-path-3d",
    path3d,
    tilted,
    at ? { lon: at.longitude, lat: at.latitude, alt: at.altitude_ft, heading: at.heading_deg ?? 0, color: own ? ownColor : palette.plane } : null,
  );
  const segments = useMemo(
    () => altitudeSegments(positions.map((p) => ({ lon: p.longitude, lat: p.latitude, alt: p.altitude_ft }))),
    [positions],
  );
  const plan = useMemo(
    () => (planned && planned.length > 1 ? { type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: unwrap(planned) } } : EMPTY_FC),
    [planned],
  );
  const p = at;
  // In 3D the aircraft sits on the path (FlightPath3D) instead.
  const plane = useMemo(
    () =>
      p && !tilted
        ? {
            type: "Feature" as const,
            properties: { heading: p.heading_deg ?? 0, icon: own ? "nimbus-plane-own" : "nimbus-plane-track" },
            geometry: { type: "Point" as const, coordinates: [p.longitude, p.latitude] },
          }
        : EMPTY_FC,
    [p, tilted, own],
  );

  useGeoJsonLayer("track-planned", plan, [
    { id: "track-planned", type: "line", paint: { "line-color": routeColor(), "line-opacity": 0.7, "line-width": 1.5, "line-dasharray": [2, 2] } },
  ]);
  const stops = useAltitudeStops();
  useAltitudeLineColor("track", stops);
  useGeoJsonLayer("track", segments, [
    // Coloured by altitude, in the pilot's colours (Settings → Appearance).
    { id: "track", type: "line", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": altitudeColorExpr(stops) as string, "line-width": 3.5 } },
  ]);
  useGeoJsonLayer("track-plane", plane, [
    {
      id: "track-plane",
      type: "symbol",
      layout: { "icon-image": ["get", "icon"], "icon-rotate": ["get", "heading"], "icon-rotation-alignment": "map", "icon-allow-overlap": true },
    },
  ]);

  // Chase cam during replay.
  useEffect(() => {
    if (!map || !chase || !p) return;
    map.easeTo({
      center: [p.longitude, p.latitude],
      elevation: terrain3d ? Math.max(0, p.altitude_ft * 0.3048 * altScale(11)) : 0,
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

/** What the map showed before it flew to an airport. */
let beforeAirport: (() => void) | null = null;
/** Fly back to what the map showed before the airport was opened. */
export const leaveAirport = () => beforeAirport?.();

/** Fly to an airport and mark it (from search). `onClose`: the cross on its card. */
export function AirportFocus({ airport, onClose }: { airport: Airport | null | undefined; onClose: () => void }) {
  const map = useMapInstance();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => () => void (beforeAirport = null), [map]);
  useEffect(() => {
    if (!map || !airport) return;
    // From one airport to the next: keep the view from before the first.
    if (!beforeAirport) {
      const view = { center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() };
      beforeAirport = () => map.flyTo({ ...view, duration: 1200 });
    }
    // In the middle of the part of the map that is in sight.
    const page = map.getContainer().clientWidth >= 768 ? (document.querySelector<HTMLElement>(".page.is-beside")?.offsetWidth ?? 0) : 0;
    map.flyTo({ center: [airport.longitude, airport.latitude], zoom: 10, duration: 1500, offset: [page / 2, 0] });
    // Built with DOM nodes (not HTML strings): airport names are external data.
    const box = document.createElement("div");
    const title = document.createElement("div");
    title.style.fontWeight = "600";
    title.textContent = `${airport.ident}${airport.iata_code ? ` / ${airport.iata_code}` : ""}`;
    const sub = document.createElement("div");
    sub.style.cssText = `font-size:12px;color:${palette.muted}`;
    sub.textContent = `${airport.name}, ${[airport.municipality, airport.iso_country].filter(Boolean).join(", ")}`;
    box.append(title, sub);
    const popup = new Popup({ closeOnClick: true, offset: 10, focusAfterOpen: false }).setLngLat([airport.longitude, airport.latitude]).setDOMContent(box).addTo(map);
    // Only the cross leaves the airport; a click on the map just hides the card.
    popup.getElement()?.querySelector(".maplibregl-popup-close-button")?.addEventListener("click", () => close.current());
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
  const positions = useRef(new Map<string, [number, number]>());
  const [hovered, setHovered] = useState<string | null>(null);
  // The feeds update every 15 s: glide along the heading in between, like Kronos Flight traffic.
  const [tick, setTick] = useState(0);
  const receivedAt = useRef({ targets, at: Date.now() });
  if (receivedAt.current.targets !== targets) receivedAt.current = { targets, at: Date.now() };
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const data = useMemo(() => {
    byId.current = new Map(targets.map((t) => [t.id, t]));
    positions.current = new Map();
    const since = Math.min(30, (Date.now() - receivedAt.current.at) / 1000);
    return {
      type: "FeatureCollection" as const,
      features: targets.map((t) => {
        const [lat, lon] = t.groundSpeedKt > 40 ? deadReckon(t.latitude, t.longitude, t.headingDeg, t.groundSpeedKt, since) : [t.latitude, t.longitude];
        positions.current.set(t.id, [lon, lat]);
        return {
          type: "Feature" as const,
          properties: { id: t.id, heading: t.headingDeg, label: t.callsign, icon: t.id === selectedId ? "nimbus-plane-selected" : SOURCE_ICON[t.source] },
          geometry: { type: "Point" as const, coordinates: [lon, lat] },
        };
      }),
    };
    // tick drives the animation
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targets, selectedId, tick]);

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
      onHover: (e) => setHovered((e?.features?.[0]?.properties?.id as string | undefined) ?? null),
    },
  );
  const h = hovered ? byId.current.get(hovered) : undefined;
  return (
    <AircraftHover
      at={h ? positions.current.get(h.id) ?? null : null}
      info={
        h
          ? {
              callsign: h.callsign,
              source: SOURCE_LABEL[h.source],
              color: SOURCE_COLOR[h.source],
              aircraft: h.aircraft,
              from: h.departure,
              to: h.arrival,
              altitudeFt: h.altitudeFt,
              speedKt: h.groundSpeedKt,
              sub: h.pilotName ?? h.details?.aircraftFull ?? undefined,
            }
          : null
      }
    />
  );
}

const SOURCE_LABEL: Record<TrafficTarget["source"], string> = { vatsim: "VATSIM", ivao: "IVAO", ai: "Simulator AI traffic" };
const SOURCE_COLOR: Record<TrafficTarget["source"], string> = { vatsim: "var(--t-vatsim)", ivao: "var(--t-ivao)", ai: "var(--t-ai)" };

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
