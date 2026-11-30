import { Map as MapLibreMap, NavigationControl, setWorkerUrl, type Map as MlMap } from "maplibre-gl";
// MapLibre computes its worker URL at runtime, which bundlers cannot follow.
// Let Vite bundle the worker and hand MapLibre the result.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { MAP_STYLE, addCameraIcon, addDiamondIcon, addPlaneIcon, tuneDarkStyle } from "../lib/map";

setWorkerUrl(workerUrl);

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
      dragRotate: false,
      pitchWithRotate: false,
      renderWorldCopies: true,
      // Lets the chase cam put the camera target at flight altitude.
      centerClampedToGround: false,
    });
    m.touchZoomRotate.disableRotation();
    m.addControl(new NavigationControl({ showCompass: false }), "bottom-right");
    m.on("load", () => {
      tuneDarkStyle(m);
      addPlaneIcon(m, "nimbus-plane", "#f8fafc");
      addPlaneIcon(m, "nimbus-plane-own", "#22c55e");
      addPlaneIcon(m, "nimbus-plane-selected", "#22c55e");
      addPlaneIcon(m, "nimbus-plane-track", "#22c55e");
      addPlaneIcon(m, "nimbus-plane-vatsim", "#38bdf8");
      addPlaneIcon(m, "nimbus-plane-ivao", "#a78bfa");
      addPlaneIcon(m, "nimbus-plane-ai", "#94a3b8");
      addCameraIcon(m);
      addDiamondIcon(m, "nimbus-airport", "#22c55e");
      addDiamondIcon(m, "nimbus-airport-hl", "#f8fafc");
      setMap(m);
    });
    (window as unknown as { __nimbusMap?: MlMap }).__nimbusMap = m;
    return () => {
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
