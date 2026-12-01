import { Button } from "../../components/ui";
import { ACCENT_PRESETS, DEFAULT_ACCENT, hexToRgb, rgbToHex, setAccent, useAccent, type Rgb } from "../../lib/accent";
import { BASE_MAPS } from "../../lib/map";
import { setLayer, useLayers } from "../../lib/networks";
import { setPref, usePrefs } from "../../lib/prefs";
import { Group, Row, Toggle } from "./controls";

export function AppearancePane() {
  const accent = useAccent();
  const rgb = hexToRgb(accent) ?? [255, 107, 61];
  const { basemap } = useLayers();
  const p = usePrefs();
  const setChannel = (i: number, v: number) => {
    const next = [...rgb] as Rgb;
    next[i] = Number.isFinite(v) ? Math.max(0, Math.min(255, v)) : 0;
    setAccent(rgbToHex(next));
  };

  return (
    <div className="space-y-6">
      <Group title="Accent colour" description="Routes, progress, selection and buttons. Applied at once and remembered on this device.">
        <div className="space-y-3 py-3">
          <div className="flex items-center gap-3">
            <label className="relative h-10 w-10 shrink-0 cursor-pointer overflow-hidden rounded-full ring-2 ring-white/10" title="Pick a colour">
              <span className="absolute inset-0" style={{ background: accent }} />
              <input type="color" value={accent} onChange={(e) => setAccent(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" aria-label="Accent colour" />
            </label>
            <div className="grid flex-1 grid-cols-3 gap-2">
              {(["R", "G", "B"] as const).map((c, i) => (
                <label key={c} className="flex items-center gap-2 rounded-md bg-panel-3 px-2.5 py-1.5">
                  <span className="text-[12px] text-muted">{c}</span>
                  <input
                    type="number"
                    min={0}
                    max={255}
                    value={rgb[i]}
                    onChange={(e) => setChannel(i, Number(e.target.value))}
                    className="tabular w-full min-w-0 bg-transparent text-body text-text focus:outline-none"
                    aria-label={`${c} (0-255)`}
                  />
                </label>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {ACCENT_PRESETS.map((c) => (
              <button
                key={c}
                onClick={() => setAccent(c)}
                className={`h-6 w-6 rounded-full ${c === accent ? "ring-2 ring-white ring-offset-2 ring-offset-[var(--card)]" : "ring-1 ring-white/10"}`}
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
              <span className="block h-14 rounded-lg border border-white/10" style={{ background: b.swatch }} aria-hidden />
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
