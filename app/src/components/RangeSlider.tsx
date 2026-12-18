/**
 * Two-thumb slider for a min-max filter (distance, flight time). Two native
 * range inputs share one track, so keyboard and screen readers work as usual.
 */
export function RangeSlider({
  label,
  min,
  max,
  step = 1,
  value,
  onChange,
  format,
}: {
  label: string;
  min: number;
  max: number;
  step?: number;
  value: [number, number];
  onChange: (v: [number, number]) => void;
  format: (v: number) => string;
}) {
  // A missing value (e.g. settings saved by an older version) shows the full range.
  const [lo, hi] = Array.isArray(value) && value.length === 2 ? value : [min, max];
  const span = Math.max(1, max - min);
  const left = ((lo - min) / span) * 100;
  const right = ((hi - min) / span) * 100;
  const full = lo <= min && hi >= max;
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="label">{label}</span>
        <span className={`tabular text-[12px] ${full ? "text-muted" : "text-text"}`}>{full ? "Any" : `${format(lo)} – ${format(hi)}`}</span>
      </div>
      <div className="dual-range relative h-5">
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-panel-3" />
        <div className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-accent" style={{ left: `${left}%`, right: `${100 - right}%` }} />
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={lo}
          aria-label={`${label}: minimum`}
          aria-valuetext={format(lo)}
          onChange={(e) => onChange([Math.min(Number(e.target.value), hi), hi])}
        />
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={hi}
          aria-label={`${label}: maximum`}
          aria-valuetext={format(hi)}
          onChange={(e) => onChange([lo, Math.max(Number(e.target.value), lo)])}
        />
      </div>
    </div>
  );
}
