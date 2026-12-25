import { Map as MapLibreMap, NavigationControl, setWorkerUrl, type Map as MlMap } from "maplibre-gl";
// MapLibre computes its worker URL at runtime, which bundlers cannot follow.
// Let Vite bundle the worker and hand MapLibre the result.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { MAP_STYLE, addCameraIcon, addAirportIcon, addGoldAirportIcon, addPlaneIcon, tuneDarkStyle } from "../lib/map";
import { onAccentChange, onRouteColorChange } from "../lib/accent";
import { palette } from "../lib/palette";
import { onPlaneColorChange, planeColor } from "../lib/planeColor";
import { SCREENS_KEPT, TILES_KEPT, leanMap } from "../lib/mapMemory";
import { cacheRequest, installTileCache, prefetchTiles } from "../lib/tilecache";

setWorkerUrl(workerUrl);
installTileCache();

const MapContext = createContext<MlMap | null>(null);

/**
 * The one world map behind every screen. Screens add their own layers with
 * useGeoJsonLayer and remove them when they close, like panels over a chart.
 */
export function MapProvider({ children }: { children: ReactNode }) {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<MlMap | null>(null);

  useEffect(() => {
    if (!container.current) return;
    const m = new MapLibreMap({
      container: container.current,
      style: MAP_STYLE,
      center: [10, 35],
      zoom: 2.2,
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
    let stopPrefetch = () => {};
    let stopLean = () => {};
    m.touchZoomRotate.disableRotation();
    m.addControl(new NavigationControl({ showCompass: false }), "bottom-right");
    m.on("load", () => {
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
    return () => {
      offAccent();
      offPlane();
      stopPrefetch();
      stopLean();
      setMap(null);
      m.remove();
    };
  }, []);

  return (
    <MapContext.Provider value={map}>
      {/* MapLibre sets position: relative on its container, so size it from a wrapper. */}
      <div className="absolute inset-0">
        <div ref={container} className="h-full w-full" data-testid="map" />
      </div>
      {children}
    </MapContext.Provider>
  );
}

export const useMapInstance = () => useContext(MapContext);
