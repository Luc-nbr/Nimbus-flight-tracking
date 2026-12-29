import { Map as MapLibreMap, setWorkerUrl, type Map as MlMap } from "maplibre-gl";
// MapLibre computes its worker URL at runtime, which bundlers cannot follow.
// Let Vite bundle the worker and hand MapLibre the result.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { MAP_STYLE, addCameraIcon, addAirportIcon, addGoldAirportIcon, addPlaneIcon, tuneDarkStyle } from "../lib/map";
import { onAccentChange, onRouteColorChange } from "../lib/accent";
import { describe, log } from "../lib/log";
import { palette } from "../lib/palette";
import { onPlaneColorChange, planeColor } from "../lib/planeColor";
import { SCREENS_KEPT, TILES_KEPT, leanMap } from "../lib/mapMemory";
import { cacheRequest, installTileCache, prefetchTiles } from "../lib/tilecache";

setWorkerUrl(workerUrl);
installTileCache();

/**
 * A graphics card that is short of memory (a simulator beside us) or whose
 * driver starts again drops what we draw: the map would stay a white window.
 * Then it is built anew, where it was, and again until it works.
 */
const AGAIN_MS = [300, 2000, 5000, 15_000, 30_000];
/** This long without trouble, and the next time counts as the first. */
const STEADY_MS = 120_000;

function graphicsCard(m: MlMap): string {
  const gl = m.getCanvas().getContext("webgl2");
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  return String((info && gl?.getParameter(info.UNMASKED_RENDERER_WEBGL)) || "unknown graphics card");
}

const MapContext = createContext<MlMap | null>(null);

/**
 * The one world map behind every screen. Screens add their own layers with
 * useGeoJsonLayer and remove them when they close, like panels over a chart.
 */
export function MapProvider({ children }: { children: ReactNode }) {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MlMap | null>(null);
  const [round, setRound] = useState(0);
  const [gone, setGone] = useState(false);
  const tries = useRef(0);
  const view = useRef<{ center: [number, number]; zoom: number; bearing?: number; pitch?: number }>({ center: [10, 35], zoom: 2.2 });

  useEffect(() => {
    const box = container.current;
    if (!box) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      const wait = AGAIN_MS[Math.min(tries.current++, AGAIN_MS.length - 1)];
      setGone(true);
      clearTimeout(timer);
      timer = setTimeout(() => setRound((r) => r + 1), wait);
    };
    let m: MlMap;
    try {
      m = make(box);
    } catch (e) {
      log("error", "map", `The map could not be made (try ${tries.current + 1}): ${describe(e)}`);
      box.replaceChildren();
      again();
      return () => clearTimeout(timer);
    }
    function make(box: HTMLDivElement) {
      return new MapLibreMap({
        container: box,
        style: MAP_STYLE,
        ...view.current,
        minZoom: 1.2,
        attributionControl: { compact: true },
        // Right-drag (or Ctrl-drag) rotates and tilts; tilting switches to 3D (ThreeD.tsx).
        dragRotate: true,
        pitchWithRotate: true,
        maxPitch: 80,
        renderWorldCopies: true,
        // Lets the chase cam put the camera target at flight altitude.
        centerClampedToGround: false,
        // Fast map: tiles from the persistent cache (lib/tilecache), no fade-in,
        // and tiles requested mid-zoom still finish. Few tiles are kept in
        // memory: the cache on disk is quick enough (lib/mapMemory).
        transformRequest: cacheRequest,
        maxTileCacheSize: TILES_KEPT,
        maxTileCacheZoomLevels: SCREENS_KEPT,
        fadeDuration: 0,
        cancelPendingTileRequestsWhileZooming: false,
        // Multisampling: smooth edges on the 3D flight path (curtain and lines) and the globe's rim.
        canvasContextAttributes: { antialias: true },
      });
    }
    let stopPrefetch = () => {};
    let stopLean = () => {};
    m.touchZoomRotate.disableRotation();
    // Without this MapLibre writes them to the console; the same place, with the source.
    m.on("error", (e) => log("warn", "map", `${(e as { sourceId?: string }).sourceId ?? "map"}: ${e.error?.message ?? "unknown error"}`.replace(/\d+\/\d+\/\d+/g, "z/x/y")));
    m.on("load", () => {
      log("info", "map", `${round ? "The map is back" : "Map loaded"} (${graphicsCard(m)}).`);
      setGone(false);
      timer = setTimeout(() => (tries.current = 0), STEADY_MS);
      tuneDarkStyle(m);
      addPlaneIcon(m, "nimbus-plane", palette.planeOther);
      addPlaneIcon(m, "nimbus-plane-own", planeColor());
      addPlaneIcon(m, "nimbus-plane-selected", palette.plane);
      addPlaneIcon(m, "nimbus-plane-track", palette.plane);
      addPlaneIcon(m, "nimbus-plane-vatsim", palette.vatsim);
      addPlaneIcon(m, "nimbus-plane-ivao", palette.ivao);
      addPlaneIcon(m, "nimbus-plane-ai", palette.ai);
      addCameraIcon(m);
      addAirportIcon(m, "nimbus-airport", palette.airport);
      addAirportIcon(m, "nimbus-airport-hl", palette.airportHighlight);
      addGoldAirportIcon(m, "nimbus-airport-gold", false);
      addGoldAirportIcon(m, "nimbus-airport-gold-idle", true);
      stopPrefetch = prefetchTiles(m);
      stopLean = leanMap(m);
      setMap(m);
    });
    // A new accent or route colour: recolour the app's layers that use the old one.
    const recolour = (next: string, prev: string) => {
      // Only the colour property of each layer's own type (asking a layer for
      // another type's property throws in MapLibre).
      const COLOR: Record<string, string> = { line: "line-color", fill: "fill-color", circle: "circle-color", "fill-extrusion": "fill-extrusion-color", symbol: "text-color" };
      for (const l of m.getStyle()?.layers ?? []) {
        const prop = COLOR[l.type];
        if (!prop) continue;
        const v = m.getPaintProperty(l.id, prop as never);
        if (v === undefined) continue;
        const json = JSON.stringify(v);
        if (json.toLowerCase().includes(prev.toLowerCase())) m.setPaintProperty(l.id, prop as never, JSON.parse(json.split(prev).join(next)) as never);
      }
    };
    const offAccentOnly = onAccentChange(recolour);
    const offRoute = onRouteColorChange(recolour);
    const offAccent = () => {
      offAccentOnly();
      offRoute();
    };
    const offPlane = onPlaneColorChange(() => {
      if (m.hasImage("nimbus-plane-own")) addPlaneIcon(m, "nimbus-plane-own", planeColor());
    });
    (window as unknown as { __nimbusMap?: MlMap }).__nimbusMap = m;
    let over = false;
    const stop = () => {
      if (over) return;
      over = true;
      box.removeEventListener("webglcontextlost", lost, true);
      offAccent();
      offPlane();
      stopPrefetch();
      stopLean();
      try {
        m.remove();
      } catch (e) {
        log("warn", "map", `The old map could not be put away: ${describe(e)}`);
        box.replaceChildren();
      }
    };
    // Before MapLibre hears it: that would take its style away under the
    // layers of the app, and then wait for a card that may never come back.
    const lost = (e: Event) => {
      e.stopPropagation();
      const { lng, lat } = m.getCenter();
      view.current = { center: [lng, lat], zoom: m.getZoom(), bearing: m.getBearing(), pitch: m.getPitch() };
      log("error", "map", `The graphics card dropped the map: ${(e as WebGLContextEvent).statusMessage || "no reason given"}. Zoom ${m.getZoom().toFixed(1)}, ${m.getTerrain() ? "3D" : "2D"}, try ${tries.current + 1}.`);
      // Every screen takes its own layers away first.
      flushSync(() => setMap(null));
      stop();
      again();
    };
    box.addEventListener("webglcontextlost", lost, true);
    return () => {
      clearTimeout(timer);
      setMap(null);
      stop();
    };
  }, [round]);

  return (
    <MapContext.Provider value={map}>
      {/* MapLibre sets position: relative on its container, so size it from a wrapper. */}
      <div className="absolute inset-0">
        <div ref={container} className="h-full w-full" data-testid="map" />
      </div>
      {children}
      {gone && (
        <p className="map-back" role="status">
          Your graphics card let go of the map. It comes back by itself.
        </p>
      )}
    </MapContext.Provider>
  );
}

export const useMapInstance = () => useContext(MapContext);
