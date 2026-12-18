import { useState } from "react";
import { inputClass } from "../../components/ui";
import {
  DEFAULT_ALTITUDE_STOPS,
  MAX_ALTITUDE_STOPS,
  resetAltitudeStops,
  setAltitudeStops,
  useAltitudeStops,
  type AltitudeStop,
} from "../../lib/altitudeColors";
import { usePrefs } from "../../lib/prefs";

const M_PER_FT = 0.3048;

/** A CSS gradient of the stops, from the lowest to the highest altitude. */
function gradient(stops: AltitudeStop[]) {
  if (stops.length === 1) return stops[0].color;
  const lo = stops[0].ft;
  const span = stops[stops.length - 1].ft - lo || 1;
  return `linear-gradient(90deg, ${stops.map((s) => `${s.color} ${(((s.ft - lo) / span) * 100).toFixed(1)}%`).join(", ")})`;
}

/** One stop: its colour and altitude (typed in the pilot's altitude unit, applied on Enter or leaving the field). */
function StopRow({ stop, unit, onChange, onRemove }: { stop: AltitudeStop; unit: "ft" | "m"; onChange: (s: AltitudeStop) => void; onRemove?: () => void }) {
  const shown = unit === "m" ? Math.round(stop.ft * M_PER_FT) : stop.ft;
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = Number(draft.replace(",", "."));
    setDraft(null);
    if (Number.isFinite(v) && v >= 0) onChange({ ...stop, ft: unit === "m" ? Math.round(v / M_PER_FT) : Math.round(v) });
  };
  return (
    <div className="flex items-center gap-3 py-2">
      <label className="relative h-8 w-8 shrink-0 cursor-pointer overflow-hidden rounded-full ring-1 ring-hair-strong" title="Pick a colour">
        <span className="absolute inset-0" style={{ background: stop.color }} aria-hidden />
        <input
          type="color"
          value={stop.color}
          onChange={(e) => onChange({ ...stop, color: e.target.value })}
          className="absolute inset-0 cursor-pointer opacity-0"
          aria-label={`Colour at ${shown} ${unit}`}
        />
      </label>
      <div className="flex w-40 items-center gap-2">
        <input
          inputMode="numeric"
          value={draft ?? String(shown)}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && commit()}
          className={`${inputClass} tabular !px-3 !py-1.5`}
          aria-label="Altitude"
        />
        <span className="text-[12px] text-muted">{unit}</span>
      </div>
      <span className="code flex-1 text-[12px] text-muted">{stop.color.toUpperCase()}</span>
      {onRemove && (
        <button onClick={onRemove} className="rounded-sm px-2 py-1 text-[12px] text-muted hover:bg-panel-3 hover:text-text" aria-label={`Remove the colour at ${shown} ${unit}`}>
          Remove
        </button>
      )}
    </div>
  );
}

/**
 * The colours of the flown path by altitude, for the live trail, recorded
 * tracks and the 3D path. Colours blend between the stops.
 */
export function AltitudeColors() {
  const stops = useAltitudeStops();
  const unit = usePrefs().altitude === "m" ? "m" : "ft";
  const isDefault = JSON.stringify(stops) === JSON.stringify(DEFAULT_ALTITUDE_STOPS);
  const replace = (i: number, s: AltitudeStop) => setAltitudeStops(stops.map((x, j) => (j === i ? s : x)));
  const add = () => {
    // Halfway up the largest gap, or 5,000 ft above the top.
    let ft = stops[stops.length - 1].ft + 5000;
    let gap = 0;
    for (let i = 1; i < stops.length; i++) {
      if (stops[i].ft - stops[i - 1].ft > gap) {
        gap = stops[i].ft - stops[i - 1].ft;
        if (gap >= 2000) ft = Math.round((stops[i].ft + stops[i - 1].ft) / 2 / 500) * 500;
      }
    }
    setAltitudeStops([...stops, { ft, color: "#38bdf8" }]);
  };

  return (
    <div className="py-3">
      <div className="mb-1 h-3 rounded-full ring-1 ring-hair-strong" style={{ background: gradient(stops) }} aria-hidden />
      <div className="mb-2 flex justify-between text-[11px] text-muted tabular">
        <span>
          {unit === "m" ? Math.round(stops[0].ft * M_PER_FT) : stops[0].ft} {unit}
        </span>
        <span>
          {unit === "m" ? Math.round(stops[stops.length - 1].ft * M_PER_FT) : stops[stops.length - 1].ft} {unit}
        </span>
      </div>
      <div className="divide-y divide-hair">
        {stops.map((s, i) => (
          <StopRow
            key={`${i}-${s.ft}`}
            stop={s}
            unit={unit}
            onChange={(next) => replace(i, next)}
            onRemove={stops.length > 1 ? () => setAltitudeStops(stops.filter((_, j) => j !== i)) : undefined}
          />
        ))}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <button
          onClick={add}
          disabled={stops.length >= MAX_ALTITUDE_STOPS}
          className="rounded-sm px-2.5 py-1 text-[12px] font-medium text-accent hover:bg-panel-3 disabled:opacity-40"
        >
          + Add a colour
        </button>
        {!isDefault && (
          <button onClick={resetAltitudeStops} className="ml-auto rounded-sm px-2.5 py-1 text-[12px] text-muted hover:bg-panel-3 hover:text-text">
            Reset
          </button>
        )}
      </div>
    </div>
  );
}
