import { useEffect, useRef, useState } from "react";
import { CenterIcon, LayersIcon } from "../components/icons";
import { MapMenu } from "../components/LayerBar";
import { TERRAIN_SOURCE, altScale, applyLabelTheme, ensureTerrainSource, setBaseMap } from "../lib/map";
import { setLayer, useLayers } from "../lib/networks";
import { useTrackerStatus } from "../lib/tracker";

/** Fired on the map by the centre button: whoever moves the camera by itself lets go. */
export const RECENTER_EVENT = "kronos:recenter";
import { sunLightPosition } from "../lib/sun";
import { useSpace } from "./Space";
import { useMapInstance } from "./MapProvider";

/** Black shadows suit the dark views; on the light chart they look like smudges. */
const RELIEF = {
  dark: { "hillshade-shadow-color": "#000000", "hillshade-highlight-color": "#3a3a3a", "hillshade-accent-color": "#000000", "hillshade-exaggeration": 0.35 },
  light: { "hillshade-shadow-color": "#5f7590", "hillshade-highlight-color": "#ffffff", "hillshade-accent-color": "#8a9bb0", "hillshade-exaggeration": 0.22 },
};

/**
 * The tools of the map, one group on every screen: everything about how it
 * looks (MapMenu), the flat chart or the 3D view (the globe, terrain, a pitched
 * camera), back to your flight or the whole world, and the zoom.
 */
export function ThreeDController() {
  const map = useMapInstance();
  const { terrain3d, basemap } = useLayers();
  const light = basemap === "light";
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!map) return;
    setBaseMap(map, basemap);
    // Screens add their own labelled layers later: keep their text readable on this base.
    const relabel = () => applyLabelTheme(map, basemap);
    relabel();
    map.on("styledata", relabel);
    return () => {
      map.off("styledata", relabel);
    };
  }, [map, basemap]);

  // Close the picker on a click elsewhere or Escape.
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  useEffect(() => {
    if (!map) return;
    ensureTerrainSource(map);
    if (terrain3d) {
      if (!map.getLayer("nimbus-hillshade")) {
        // Below the first symbol layer so labels stay on top.
        const firstSymbol = map.getStyle().layers?.find((l) => l.type === "symbol")?.id;
        map.addLayer(
          {
            id: "nimbus-hillshade",
            type: "hillshade",
            source: TERRAIN_SOURCE,
            paint: light ? RELIEF.light : RELIEF.dark,
          },
          firstSymbol,
        );
      }
      // The 3D view is the globe (see the projection effect below).
      map.setTerrain({ source: TERRAIN_SOURCE, exaggeration: 1.4 });
      // Space and sky: see Space.ts (stars behind the globe, blue sky lower down).
      map.touchZoomRotate.enableRotation();
      // From the button: tilt to a 3D angle. Already tilted by hand: stay there.
      if (map.getPitch() < 20) map.easeTo({ pitch: 60, duration: 900 });
    } else {
      map.setTerrain(null);
      if (map.getLayer("nimbus-hillshade")) map.removeLayer("nimbus-hillshade");
      map.easeTo({ pitch: 0, bearing: 0, elevation: 0, duration: 600 });
      map.touchZoomRotate.disableRotation();
    }
  }, [map, terrain3d]);

  // The relief in the tones of the chart under it.
  useEffect(() => {
    if (!map?.getLayer("nimbus-hillshade")) return;
    for (const [prop, value] of Object.entries(light ? RELIEF.light : RELIEF.dark)) map.setPaintProperty("nimbus-hillshade", prop as keyof typeof RELIEF.light, value);
  }, [map, terrain3d, light]);

  // 3D is the globe, 2D the flat chart. MapLibre's globe turns into the flat
  // map by itself when zoomed in close, so tilting near the ground looks the same.
  useEffect(() => {
    if (!map) return;
    const want = terrain3d ? "globe" : "mercator";
    if (JSON.stringify(map.getProjection()?.type ?? "mercator") !== JSON.stringify(want)) map.setProjection({ type: want });
  }, [map, terrain3d]);

  useSpace(map, terrain3d, light);

  // The globe's atmosphere glows where the sun really is (as on the day and
  // night shading), so it stays put when the camera turns. Moved every minute.
  useEffect(() => {
    if (!map || !terrain3d) return;
    const place = () => map.setLight({ anchor: "map", position: sunLightPosition(Date.now()) });
    place();
    const timer = setInterval(place, 60_000);
    return () => {
      clearInterval(timer);
      map.setLight({ anchor: "viewport", position: [1.15, 210, 30] });
    };
  }, [map, terrain3d]);

  // Tilting the flat map by hand (right-drag, Ctrl-drag, two-finger drag)
  // switches to 3D when the gesture ends, so the path rises into view.
  useEffect(() => {
    if (!map || terrain3d) return;
    let byHand = false;
    const start = (e: { originalEvent?: Event }) => (byHand = Boolean(e.originalEvent));
    const end = () => {
      if (byHand && map.getPitch() > 8) setLayer("terrain3d", true);
      byHand = false;
    };
    map.on("pitchstart", start);
    map.on("pitchend", end);
    return () => {
      map.off("pitchstart", start);
      map.off("pitchend", end);
    };
  }, [map, terrain3d]);


  // Centre button: north up, on your flight while one is active, else the whole globe.
  const status = useTrackerStatus();
  const sample = status?.flight ? (status.sample ?? null) : null;
  const recenter = () => {
    if (!map) return;
    // The camera no longer flies along with the aircraft (OwnshipLayer listens).
    map.fire(RECENTER_EVENT as never);
    if (sample) {
      const zoom = Math.max(map.getZoom(), 7);
      map.easeTo({
        center: [sample.longitude, sample.latitude],
        zoom,
        bearing: 0,
        pitch: terrain3d ? Math.min(map.getPitch(), 60) : 0,
        elevation: terrain3d ? Math.max(0, sample.altitudeFt * 0.3048 * altScale(zoom)) : 0,
        duration: 900,
      });
    } else {
      // The globe fills about 85% of the window; the flat chart shows the world's width.
      const { clientWidth: w, clientHeight: h } = map.getContainer();
      const zoom = terrain3d ? Math.log2((0.85 * Math.min(w, h) * Math.PI) / 512) : Math.log2(w / 512);
      map.easeTo({ center: [10, 25], zoom: Math.min(3, Math.max(1.2, zoom)), bearing: 0, pitch: 0, elevation: 0, duration: 1100 });
    }
  };

  const centre = sample ? "Your aircraft from above, north up" : "Show the whole world";
  return (
    <div ref={menu}>
      {open && (
        <section aria-label="Map" className="pop-enter lift absolute bottom-9 right-[60px] z-20 w-[336px] max-w-[calc(100%-72px)] origin-bottom-right rounded-2xl bg-panel p-4">
          <MapMenu />
        </section>
      )}
      <div role="toolbar" aria-label="Map" className="map-tools lift">
        <button onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label="Map style and traffic" title="Map style and traffic">
          <LayersIcon width={17} height={17} />
        </button>
        <button onClick={() => setLayer("terrain3d", !terrain3d)} aria-pressed={terrain3d} aria-label={terrain3d ? "Switch to 2D map" : "Switch to 3D view"} title={terrain3d ? "Switch to the flat map" : "Switch to the globe. Right-drag to tilt and turn."}>
          {terrain3d ? "2D" : "3D"}
        </button>
        <button onClick={recenter} aria-label={centre} title={centre}>
          <CenterIcon width={17} height={17} />
        </button>
        <button onClick={() => map?.zoomIn()} aria-label="Zoom in" title="Zoom in">
          <svg width="13" height="13" aria-hidden><path d="M6.5 1v11M1 6.5h11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
        <button onClick={() => map?.zoomOut()} aria-label="Zoom out" title="Zoom out">
          <svg width="13" height="13" aria-hidden><path d="M1 6.5h11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
      </div>
    </div>
  );
}
