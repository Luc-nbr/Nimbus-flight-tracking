import { useEffect, useState } from "react";
import { setLayer, useLayers } from "../../lib/networks";
import { setPref, setPrefs, usePrefs } from "../../lib/prefs";
import { hasTracker } from "../../lib/tracker";
import { useAppSettings, type AppSettings } from "../../lib/appShell";
import { fmtAlt, fmtClock, fmtDist, fmtSpeed, fmtVs, fmtWeight } from "../../lib/units";
import { Group, Row, Segmented, Toggle, useTrackerSettings } from "./controls";

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** Tray and start-with-Windows: only in the desktop app. */
function WindowGroup() {
  const [s, save] = useAppSettings();
  const [error, setError] = useState<string | null>(null);
  if (!s) return null;
  const set = async (patch: Partial<AppSettings>) => setError(await save(patch));
  return (
    <Group title="Desktop app" description={error ?? undefined}>
      <Row label="Keep running in the tray when closed" hint="The close button hides Kronos Flight next to the clock, so it keeps tracking. Quit from the tray icon. Off: closing quits.">
        <Toggle checked={s.closeToTray} onChange={(v) => void set({ closeToTray: v })} label="Keep running in the tray when closed" />
      </Row>
      <Row label="Start with Windows" hint="Kronos Flight starts in the tray when you sign in to Windows, ready for your next flight.">
        <Toggle checked={s.startAtLogin} onChange={(v) => void set({ startAtLogin: v })} label="Start with Windows" />
      </Row>
    </Group>
  );
}

export function PreferencesPane() {
  const p = usePrefs();
  const layers = useLayers();
  const [tracker, saveTracker] = useTrackerSettings();
  const now = useNow();
  const aviation = p.altitude === "ft" && p.distance === "nm" && p.speed === "kt" && p.vspeed === "fpm";

  return (
    <div className="space-y-6">
      <Group
        title="Units"
        description={`Example: ${fmtAlt(37000)} · ${fmtSpeed(452)} · ${fmtDist(790)} · ${fmtWeight(3150)} · ${fmtVs(-142)}`}
        action={
          <div className="flex gap-1 text-[12px]">
            <button onClick={() => setPrefs({ altitude: "ft", distance: "nm", speed: "kt", vspeed: "fpm", weight: "kg" })} className={`rounded-sm px-2.5 py-1 ${aviation ? "bg-panel-3 text-text" : "text-muted hover:text-text"}`}>
              Aviation
            </button>
            <button onClick={() => setPrefs({ altitude: "m", distance: "km", speed: "kmh", vspeed: "ms", weight: "kg" })} className={`rounded-sm px-2.5 py-1 ${p.altitude === "m" && p.distance === "km" ? "bg-panel-3 text-text" : "text-muted hover:text-text"}`}>
              Metric
            </button>
          </div>
        }
      >
        <Row label="Altitude">
          <Segmented label="Altitude" value={p.altitude} onChange={(v) => setPref("altitude", v)} options={[["ft", "Feet"], ["m", "Metres"]]} />
        </Row>
        <Row label="Distance">
          <Segmented label="Distance" value={p.distance} onChange={(v) => setPref("distance", v)} options={[["nm", "nm"], ["km", "km"], ["mi", "mi"]]} />
        </Row>
        <Row label="Speed">
          <Segmented label="Speed" value={p.speed} onChange={(v) => setPref("speed", v)} options={[["kt", "kt"], ["kmh", "km/h"], ["mph", "mph"]]} />
        </Row>
        <Row label="Vertical speed and landing rate">
          <Segmented label="Vertical speed" value={p.vspeed} onChange={(v) => setPref("vspeed", v)} options={[["fpm", "ft/min"], ["ms", "m/s"]]} />
        </Row>
        <Row label="Weight" hint="Fuel used.">
          <Segmented label="Weight" value={p.weight} onChange={(v) => setPref("weight", v)} options={[["kg", "kg"], ["lb", "lb"]]} />
        </Row>
      </Group>

      <Group title="Time">
        <Row label="Show times in" hint={`Now: ${fmtClock(now)}. Applies to the clock, block times, schedules and the flight timeline.`}>
          <Segmented label="Time zone" value={p.time} onChange={(v) => setPref("time", v)} options={[["utc", "UTC (Zulu)"], ["local", "Local time"]]} />
        </Row>
      </Group>

      <Group title="Map and live flight">
        <Row label="Follow my aircraft" hint="The camera follows your aircraft while a flight is in progress (chase cam). You can still switch it in the live panel.">
          <Toggle checked={p.chaseCam} onChange={(v) => setPref("chaseCam", v)} label="Follow my aircraft" />
        </Row>
        <Row label="End a flight with one click" hint="Off: hold the End flight button for a moment, so a stray click can't end a long flight.">
          <Toggle checked={p.endWithClick} onChange={(v) => setPref("endWithClick", v)} label="End a flight with one click" />
        </Row>
        <Row label="Kronos Flight pilots" hint="Other pilots flying with Kronos Flight.">
          <Toggle checked={layers.nimbus} onChange={(v) => setLayer("nimbus", v)} label="Show Kronos Flight pilots" />
        </Row>
        <Row label="VATSIM traffic">
          <Toggle checked={layers.vatsim} onChange={(v) => setLayer("vatsim", v)} label="Show VATSIM traffic" />
        </Row>
        <Row label="IVAO traffic">
          <Toggle checked={layers.ivao} onChange={(v) => setLayer("ivao", v)} label="Show IVAO traffic" />
        </Row>
        <Row label="Simulator AI traffic" hint="AI and multiplayer aircraft from your simulator, including SayIntentions.AI traffic.">
          <Toggle checked={layers.ai} onChange={(v) => setLayer("ai", v)} label="Show simulator AI traffic" />
        </Row>
        <Row label="3D terrain">
          <Toggle checked={layers.terrain3d} onChange={(v) => setLayer("terrain3d", v)} label="3D terrain" />
        </Row>
        <Row label="Wall under the 3D flight path" hint="How see-through the coloured wall from the ground up to your path is. 0%: only the line.">
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round((p.pathWallOpacity ?? 0.5) * 100)}
              onChange={(e) => setPref("pathWallOpacity", Number(e.target.value) / 100)}
              className="w-32 accent-[var(--accent)]"
              aria-label="Wall opacity"
            />
            <span className="tabular w-10 text-right text-[12px] text-muted">{Math.round((p.pathWallOpacity ?? 0.5) * 100)}%</span>
          </div>
        </Row>
      </Group>

      <Group title="Privacy">
        <Row label="New flights are public" hint={hasTracker ? "Each flight can still be made private afterwards on its page." : "Set in the desktop app, which records your flights."}>
          <Toggle checked={tracker?.publicFlights ?? true} disabled={!tracker} onChange={(v) => void saveTracker({ publicFlights: v })} label="New flights are public" />
        </Row>
      </Group>

      <WindowGroup />

    </div>
  );
}
