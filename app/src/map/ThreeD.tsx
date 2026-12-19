import { useEffect, useRef, useState } from "react";
import { CenterIcon, LayersIcon } from "../components/icons";
import { BASE_MAPS, TERRAIN_SOURCE, altScale, applyLabelTheme, ensureTerrainSource, setBaseMap } from "../lib/map";
import { setLayer, useLayers } from "../lib/networks";
import { useTrackerStatus } from "../lib/tracker";

/** Fired on the map by the centre button: whoever moves the camera by itself lets go. */
export const RECENTER_EVENT = "kronos:recenter";
import { sunLightPosition } from "../lib/sun";
import { useSpace } from "./Space";
import { useMapInstance } from "./MapProvider";

/** An on/off item in the map view menu. */
function MenuCheck({ checked, label, hint, onChange }: { checked: boolean; label: string; hint: string; onChange: (v: boolean) => void }) {
  return (
    <button
      role="menuitemcheckbox"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-body hover:bg-panel-3 ${checked ? "text-text" : "text-muted"}`}
    >
      <span
        className={`grid h-4 w-4 shrink-0 place-items-center rounded border text-[10px] leading-none ${checked ? "border-accent bg-accent text-accent-ink" : "border-hair-strong"}`}
        aria-hidden
      >
        {checked ? "✓" : ""}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block">{label}</span>
        <span className="block text-[11px] text-muted">{hint}</span>
      </span>
    </button>
  );
}

/**
 * Map controls next to the zoom buttons, on every screen: the base map picker
 * (satellite, dark, light, terrain) and the switch between the flat chart and
 * the 3D view (terrain, hillshade, a pitched camera).
 */
export function ThreeDController() {
  const map = useMapInstance();
  const { terrain3d, basemap, dayNight } = useLayers();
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
            paint: { "hillshade-shadow-color": "#000000", "hillshade-highlight-color": "#3a3a3a", "hillshade-exaggeration": 0.35 },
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

  // 3D is the globe, 2D the flat chart. MapLibre's globe turns into the flat
  // map by itself when zoomed in close, so tilting near the ground looks the same.
  useEffect(() => {
    if (!map) return;
    const want = terrain3d ? "globe" : "mercator";
    if (JSON.stringify(map.getProjection()?.type ?? "mercator") !== JSON.stringify(want)) map.setProjection({ type: want });
  }, [map, terrain3d]);

  useSpace(map, terrain3d);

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

  const btn = (on: boolean) =>
    `icon-pop press absolute right-[10px] z-10 grid h-[29px] w-[29px] cursor-pointer place-items-center rounded-lg border text-[11px] font-medium ${
      on ? "border-accent bg-accent text-accent-ink" : "border-hair bg-panel text-text hover:border-accent"
    }`;
  const current = BASE_MAPS.find((b) => b.id === basemap) ?? BASE_MAPS[0];

  // Centre button: north up, on your flight while one is active, else the whole globe.
  const status = useTrackerStatus();
  const sample = status?.flight ? (status.sample ?? null) : null;
  const recenter = () => {
    if (!map) return;
    // Hands the camera back: following and the chase cam stop (OwnshipLayer listens).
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
          <div role="menu" aria-label="Map view" className="pop-enter absolute bottom-[112px] right-[46px] z-20 w-44 rounded-xl border border-edge bg-panel p-1.5">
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
            <div className="my-1.5 border-t border-hair" role="separator" />
            <MenuCheck checked={dayNight} label="Day and night" hint="Night side shaded, now" onChange={(v) => setLayer("dayNight", v)} />
          </div>
        )}
      </div>
      <button
        onClick={recenter}
        aria-label={sample ? "Centre on your flight, north up" : "Show the whole world, north up"}
        title={sample ? "Centre on your flight, north up" : "Show the whole world, north up"}
        className={`${btn(false)} bottom-[180px]`}
      >
        <CenterIcon width={15} height={15} />
      </button>
      <button
        onClick={() => setLayer("terrain3d", !terrain3d)}
        aria-pressed={terrain3d}
        aria-label={terrain3d ? "Switch to 2D map" : "Switch to 3D view"}
        title={terrain3d ? "Switch to the flat 2D map" : "3D view: the globe, with your flight path at altitude. Right-drag to tilt and rotate."}
        className={`${btn(terrain3d)} bottom-[112px]`}
      >
        3D
      </button>
    </>
  );
}
