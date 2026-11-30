import { useEffect } from "react";
import { setLayer, useLayers } from "../lib/networks";
import { setSatellite } from "../lib/map";
import { useMapInstance } from "./MapProvider";

/** Open elevation data (AWS Terrain Tiles, Terrarium encoding), no key needed. */
export const TERRAIN_SOURCE = "nimbus-terrain";
const TERRAIN_TILES = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";

/**
 * Switches the shared map between the flat chart and the 3D view: terrain,
 * hillshade, a pitched camera that can be rotated, and a globe when zoomed out.
 */
export function ThreeDController() {
  const map = useMapInstance();
  const { terrain3d, satellite } = useLayers();

  useEffect(() => {
    if (map) setSatellite(map, satellite);
  }, [map, satellite]);

  useEffect(() => {
    if (!map) return;
    if (!map.getSource(TERRAIN_SOURCE)) {
      map.addSource(TERRAIN_SOURCE, { type: "raster-dem", tiles: [TERRAIN_TILES], encoding: "terrarium", tileSize: 256, maxzoom: 14 });
    }
    if (terrain3d) {
      if (!map.getLayer("nimbus-hillshade")) {
        // Below the first symbol layer so labels stay on top.
        const firstSymbol = map.getStyle().layers?.find((l) => l.type === "symbol")?.id;
        map.addLayer(
          {
            id: "nimbus-hillshade",
            type: "hillshade",
            source: TERRAIN_SOURCE,
            paint: { "hillshade-shadow-color": "#000000", "hillshade-highlight-color": "#3a3a3e", "hillshade-exaggeration": 0.35 },
          },
          firstSymbol,
        );
      }
      map.setProjection({ type: "globe" });
      map.setTerrain({ source: TERRAIN_SOURCE, exaggeration: 1.4 });
      // Night-sky horizon in the graphite palette.
      map.setSky({ "sky-color": "#0b0b0c", "horizon-color": "#202022", "fog-color": "#0e0e0f", "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.4, "fog-ground-blend": 0.8 });
      map.dragRotate.enable();
      map.touchZoomRotate.enableRotation();
      map.setMaxPitch(80);
      map.easeTo({ pitch: 60, duration: 900 });
    } else {
      map.setTerrain(null);
      if (map.getLayer("nimbus-hillshade")) map.removeLayer("nimbus-hillshade");
      map.setProjection({ type: "mercator" });
      map.easeTo({ pitch: 0, bearing: 0, elevation: 0, duration: 600 });
      map.dragRotate.disable();
      map.touchZoomRotate.disableRotation();
    }
  }, [map, terrain3d]);

  // Global switches next to the zoom buttons, so they work on every screen.
  const btn = (on: boolean) =>
    `tabular absolute right-[10px] z-10 grid h-[29px] w-[29px] cursor-pointer place-items-center rounded-md border text-[10px] ${
      on ? "border-accent bg-accent text-accent-ink" : "border-white/[0.08] bg-panel text-text hover:border-accent"
    }`;
  return (
    <>
      <button
        onClick={() => setLayer("satellite", !satellite)}
        aria-pressed={satellite}
        aria-label={satellite ? "Switch to the plain map" : "Switch to satellite imagery"}
        title={satellite ? "Plain map" : "Satellite imagery"}
        className={`${btn(satellite)} bottom-[146px]`}
      >
        SAT
      </button>
      <button
        onClick={() => setLayer("terrain3d", !terrain3d)}
        aria-pressed={terrain3d}
        aria-label={terrain3d ? "Switch to 2D map" : "Switch to 3D view"}
        title={terrain3d ? "Switch to 2D map" : "Switch to 3D view (right-drag to rotate)"}
        className={`${btn(terrain3d)} bottom-[112px]`}
      >
        3D
      </button>
    </>
  );
}
