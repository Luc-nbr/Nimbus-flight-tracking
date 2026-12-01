import { Button } from "../../components/ui";
import { ColorWheel } from "../../components/ColorWheel";
import { ACCENT_PRESETS, DEFAULT_ACCENT, hexToRgb, setAccent, useAccent } from "../../lib/accent";
import { BASE_MAPS } from "../../lib/map";
import { setLayer, useLayers } from "../../lib/networks";
import { resolvedTheme, setPref, usePrefs } from "../../lib/prefs";
import { Group, Row, Segmented, Toggle } from "./controls";

export function AppearancePane() {
  const accent = useAccent();
  const rgb = hexToRgb(accent) ?? [59, 130, 246];
  const { basemap } = useLayers();
  const p = usePrefs();

  return (
    <div className="space-y-6">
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

      <Group title="Accent colour" description="Routes, progress, selection and buttons. Pick any colour on the wheel or type a hex code; applied at once and remembered on this device.">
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
              <button onClick={() => setAccent(DEFAULT_ACCENT)} className="ml-auto rounded-full px-2.5 py-1 text-[12px] text-muted hover:bg-panel-3 hover:text-text">
                Reset
              </button>
            )}
          </div>
          <div className="flex items-center gap-3">
            <Button>Example button</Button>
            <span className="tabular text-[12px] text-muted">
              {accent.toUpperCase()} · rgb({rgb.join(", ")})
            </span>
          </div>
        </div>
      </Group>

      <Group title="Map style" description="Also available from the layers button on the map.">
        <div className="grid grid-cols-4 gap-2 py-3 max-sm:grid-cols-2" role="radiogroup" aria-label="Map style">
          {BASE_MAPS.map((b) => (
            <button
              key={b.id}
              role="radio"
              aria-checked={b.id === basemap}
              onClick={() => setLayer("basemap", b.id)}
              className={`rounded-xl p-1.5 text-left transition-colors ${b.id === basemap ? "bg-panel-3 ring-1 ring-accent" : "hover:bg-panel-3"}`}
            >
              <span className="block h-14 rounded-lg border border-hair-strong" style={{ background: b.swatch }} aria-hidden />
              <span className={`mt-1.5 block px-1 text-[12px] ${b.id === basemap ? "text-text" : "text-muted"}`}>{b.name}</span>
            </button>
          ))}
        </div>
      </Group>

      <Group title="Motion">
        <Row label="Reduce motion" hint="Fewer animations: no pulsing, sliding or camera easing. Also follows your system setting.">
          <Toggle checked={p.reduceMotion} onChange={(v) => setPref("reduceMotion", v)} label="Reduce motion" />
        </Row>
      </Group>
    </div>
  );
}
