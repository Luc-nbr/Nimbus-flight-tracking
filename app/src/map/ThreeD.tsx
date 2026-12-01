import { useEffect, useRef, useState } from "react";
import { LayersIcon } from "../components/icons";
import { BASE_MAPS, TERRAIN_SOURCE, applyLabelTheme, ensureTerrainSource, setBaseMap } from "../lib/map";
import { setLayer, useLayers } from "../lib/networks";
import { useMapInstance } from "./MapProvider";

/**
 * Map controls next to the zoom buttons, on every screen: the base map picker
 * (satellite, dark, light, terrain) and the switch between the flat chart and
 * the 3D view (terrain, hillshade, a pitched camera, a globe when zoomed out).
 */
export function ThreeDController() {
  const map = useMapInstance();
  const { terrain3d, basemap } = useLayers();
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
            paint: { "hillshade-shadow-color": "#000000", "hillshade-highlight-color": "#3a3a3e", "hillshade-exaggeration": 0.35 },
          },
          firstSymbol,
        );
      }
      map.setProjection({ type: "globe" });
      map.setTerrain({ source: TERRAIN_SOURCE, exaggeration: 1.4 });
      // Night-sky horizon in the graphite palette.
      map.setSky({ "sky-color": "#0b0b0c", "horizon-color": "#202022", "fog-color": "#0e0e0f", "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.4, "fog-ground-blend": 0.8 });
      map.touchZoomRotate.enableRotation();
      // From the button: tilt to a 3D angle. Already tilted by hand: stay there.
      if (map.getPitch() < 20) map.easeTo({ pitch: 60, duration: 900 });
    } else {
      map.setTerrain(null);
      if (map.getLayer("nimbus-hillshade")) map.removeLayer("nimbus-hillshade");
      map.setProjection({ type: "mercator" });
      map.easeTo({ pitch: 0, bearing: 0, elevation: 0, duration: 600 });
      map.touchZoomRotate.disableRotation();
    }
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

  const btn = (on: boolean) =>
    `icon-pop press absolute right-[10px] z-10 grid h-[29px] w-[29px] cursor-pointer place-items-center rounded-lg border text-[11px] font-medium ${
      on ? "border-accent bg-accent text-accent-ink" : "border-hair bg-panel text-text hover:border-accent"
    }`;
  const current = BASE_MAPS.find((b) => b.id === basemap) ?? BASE_MAPS[0];

  return (
    <>
      <div ref={menu}>
        <button
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={`Map view: ${current.name}`}
          title={`Map view: ${current.name}`}
          className={`${btn(open)} bottom-[146px]`}
        >
          <LayersIcon width={15} height={15} />
        </button>
        {open && (
          <div role="menu" aria-label="Map view" className="pop-enter absolute bottom-[112px] right-[46px] z-20 w-44 rounded-xl border border-hair bg-panel/95 p-1.5 shadow-[0_16px_48px_rgb(0_0_0/0.5)] backdrop-blur-md">
            {BASE_MAPS.map((b) => (
              <button
                key={b.id}
                role="menuitemradio"
                aria-checked={b.id === basemap}
                onClick={() => {
                  setLayer("basemap", b.id);
                  setOpen(false);
                }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-body hover:bg-panel-3 ${b.id === basemap ? "text-text" : "text-muted"}`}
              >
                <span className={`h-7 w-7 shrink-0 rounded-md border ${b.id === basemap ? "border-accent" : "border-hair-strong"}`} style={{ background: b.swatch }} aria-hidden />
                <span className="flex-1">{b.name}</span>
                {b.id === basemap && <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden />}
              </button>
            ))}
          </div>
        )}
      </div>
      <button
        onClick={() => setLayer("terrain3d", !terrain3d)}
        aria-pressed={terrain3d}
        aria-label={terrain3d ? "Switch to 2D map" : "Switch to 3D view"}
        title={terrain3d ? "Switch to 2D map" : "3D view: your flight path at altitude. Right-drag to tilt and rotate."}
        className={`${btn(terrain3d)} bottom-[112px]`}
      >
        3D
      </button>
    </>
  );
}
