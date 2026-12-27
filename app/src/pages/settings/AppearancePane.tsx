import { Button } from "../../components/ui";
import { ColorWheel } from "../../components/ColorWheel";
import { ACCENT2_PRESETS, ACCENT_PRESETS, DEFAULT_ACCENT, DEFAULT_ACCENT2, hexToRgb, setAccent, setAccent2, useAccent, useAccent2 } from "../../lib/accent";
import { DEFAULT_PLANE_COLOR, PLANE_PRESETS, setPlaneColor, usePlaneColor } from "../../lib/planeColor";
import { setLayer, useLayers } from "../../lib/networks";
import { resolvedTheme, setPref, usePrefs } from "../../lib/prefs";
import { AltitudeColors } from "./AltitudeColors";
import { Group, Row, Segmented, Toggle } from "./controls";

export function AppearancePane() {
  const accent = useAccent();
  const accent2 = useAccent2();
  const rgb = hexToRgb(accent) ?? [59, 130, 246];
  const { basemap } = useLayers();
  const p = usePrefs();
  const plane = usePlaneColor();

  return (
    <div className="space-y-6">
      <Group title="View" description="Simple has only what you need for a flight. Extended has every function in sight.">
        <Row label="How much to show">
          <Segmented
            label="View"
            value={p.view}
            onChange={(v) => setPref("view", v)}
            options={[
              ["simple", "Simple"],
              ["extended", "Extended"],
            ]}
          />
        </Row>
      </Group>

      <Group title="Theme" description="Light or dark surfaces. With “System” Kronos Flight follows your computer's setting.">
        <Row label="Appearance">
          <Segmented
            label="Theme"
            value={p.theme}
            onChange={(v) => {
              setPref("theme", v);
              // Keep the map in step: a dark map in the light theme looks out of place (and the other way round).
              const light = resolvedTheme({ ...p, theme: v }) === "light";
              if (light && basemap === "dark") setLayer("basemap", "light");
              if (!light && basemap === "light") setLayer("basemap", "dark");
            }}
            options={[
              ["dark", "Dark"],
              ["light", "Light"],
              ["system", "System"],
            ]}
          />
        </Row>
      </Group>

      <Group title="Animations">
        <Row label="Animations" hint="Screens that move into each other, routes that draw themselves and a camera that flies. Always off when Windows asks for less motion.">
          <Toggle checked={!p.reduceMotion} onChange={(v) => setPref("reduceMotion", !v)} label="Animations" />
        </Row>
      </Group>

      <Group title="Accent colour" description="Badges, progress, selection and highlighted buttons; in the dark theme also the main buttons and coloured text. Pick any colour on the wheel or type a hex code; applied at once and remembered on this device.">
        <div className="space-y-3 py-3">
          <ColorWheel value={accent} onChange={setAccent} />
          <div className="flex flex-wrap items-center gap-2">
            {ACCENT_PRESETS.map((c) => (
              <button
                key={c}
                onClick={() => setAccent(c)}
                className={`h-6 w-6 rounded-full ${c === accent ? "ring-2 ring-text ring-offset-2 ring-offset-[var(--card)]" : "ring-1 ring-hair-strong"}`}
                style={{ background: c }}
                aria-label={`Use ${c}`}
                aria-pressed={c === accent}
              />
            ))}
            {accent !== DEFAULT_ACCENT && (
              <button onClick={() => setAccent(DEFAULT_ACCENT)} className="ml-auto rounded-sm px-2.5 py-1 text-[12px] text-muted hover:bg-panel-3 hover:text-text">
                Reset
              </button>
            )}
          </div>
          <div className="flex items-center gap-3">
            <Button>Example button</Button>
            <span className="tabular text-[12px] text-muted">
              {accent.toUpperCase()}, rgb({rgb.join(", ")})
            </span>
          </div>
        </div>
      </Group>

      <Group advanced title="Second accent" description="Planned routes on the map, links and outline buttons, and coloured text in the light theme.">
        <div className="flex flex-wrap items-center gap-2 py-3">
          {ACCENT2_PRESETS.map((c) => (
            <button
              key={c}
              onClick={() => setAccent2(c)}
              className={`h-6 w-6 rounded-full ${c === accent2 ? "ring-2 ring-text ring-offset-2 ring-offset-[var(--card)]" : "ring-1 ring-hair-strong"}`}
              style={{ background: c }}
              aria-label={`Second accent ${c}`}
              aria-pressed={c === accent2}
            />
          ))}
          <label className="relative ml-1 h-6 w-6 cursor-pointer overflow-hidden rounded-full ring-1 ring-hair-strong" title="Any colour">
            <span className="absolute inset-0" style={{ background: "conic-gradient(red, yellow, lime, cyan, blue, magenta, red)" }} aria-hidden />
            <input type="color" value={accent2} onChange={(e) => setAccent2(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0" aria-label="Pick any second accent colour" />
          </label>
          <span className="tabular ml-2 text-[12px] text-muted">{accent2.toUpperCase()}</span>
          <span className="text-[12px] text-accent-text">Example text</span>
          {accent2 !== DEFAULT_ACCENT2 && (
            <button onClick={() => setAccent2(DEFAULT_ACCENT2)} className="ml-auto rounded-sm px-2.5 py-1 text-[12px] text-muted hover:bg-panel-3 hover:text-text">
              Reset
            </button>
          )}
        </div>
      </Group>

      <Group advanced title="Your aircraft" description="The colour of your own aircraft on the map and in the 3D view.">
        <div className="flex flex-wrap items-center gap-2 py-3">
          {PLANE_PRESETS.map((c) => (
            <button
              key={c}
              onClick={() => setPlaneColor(c)}
              className={`h-6 w-6 rounded-full ${c === plane ? "ring-2 ring-text ring-offset-2 ring-offset-[var(--card)]" : "ring-1 ring-hair-strong"}`}
              style={{ background: c }}
              aria-label={`Aircraft colour ${c}`}
              aria-pressed={c === plane}
            />
          ))}
          <label className="relative ml-1 h-6 w-6 cursor-pointer overflow-hidden rounded-full ring-1 ring-hair-strong" title="Any colour">
            <span className="absolute inset-0" style={{ background: "conic-gradient(red, yellow, lime, cyan, blue, magenta, red)" }} aria-hidden />
            <input type="color" value={plane} onChange={(e) => setPlaneColor(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0" aria-label="Pick any aircraft colour" />
          </label>
          {plane !== DEFAULT_PLANE_COLOR && (
            <button onClick={() => setPlaneColor(DEFAULT_PLANE_COLOR)} className="ml-auto rounded-sm px-2.5 py-1 text-[12px] text-muted hover:bg-panel-3 hover:text-text">
              Reset
            </button>
          )}
        </div>
      </Group>

      <Group
        advanced
        title="Flight path colours"
        description="The colour of your flown path at each altitude: the live line behind your aircraft, recorded flights and the 3D view. Colours blend between the altitudes you set."
      >
        <AltitudeColors />
      </Group>

    </div>
  );
}
