import type { ReactNode } from "react";

/** A labelled slider with its value. `log` maps the track logarithmically between min and max. */
export function Slider({
  label,
  value,
  onChange,
  min,
  max,
  step = 0.01,
  log = false,
  round = (v: number) => v,
  format,
  dim = false,
  compact = false,
}: {
  label: ReactNode;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  log?: boolean;
  round?: (v: number) => number;
  format: (v: number) => string;
  dim?: boolean;
  compact?: boolean;
}) {
  const toPos = (v: number) => (log ? Math.round((1000 * Math.log(v / min)) / Math.log(max / min)) : v);
  const fromPos = (p: number) => round(log ? min * Math.pow(max / min, p / 1000) : p);
  return (
    <label className={`block ${dim ? "opacity-40" : ""} ${compact ? "space-y-0.5" : "space-y-1"}`}>
      <span className="flex items-baseline justify-between gap-2">
        <span className={compact ? "text-[11.5px] text-muted" : "text-[12.5px] text-text"}>{label}</span>
        <output className="tabular text-[11.5px] text-muted">{format(value)}</output>
      </span>
      <input
        type="range"
        min={log ? 0 : min}
        max={log ? 1000 : max}
        step={log ? 1 : step}
        value={toPos(value)}
        onChange={(e) => onChange(fromPos(Number(e.target.value)))}
        className="block h-4 w-full cursor-pointer accent-[var(--solid)]"
      />
    </label>
  );
}

/** A small check box with a label. */
export function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-muted hover:text-text">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-3.5 w-3.5 accent-[var(--solid)]" />
      {children}
    </label>
  );
}

export const smallSelect = "rounded-full border border-transparent bg-panel-3 px-3 py-1 text-[12px] text-text focus:border-solid focus:outline-none";

export const fmtHz = (f: number) => (f < 1000 ? `${Math.round(f)} Hz` : `${(f / 1000).toFixed(f < 10000 ? 2 : 1)} kHz`);
export const fmtDb = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB`;
export const fmtPct = (v: number) => `${Math.round(v * 100)}%`;
export const fmtMs = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`;
export const fmtDuration = (d?: number) => (d ? `${Math.floor(d / 60)}:${String(Math.round(d % 60)).padStart(2, "0")}` : "");

// Icons for the cabin PA (24x24 strokes, like components/icons).
const svg = (path: ReactNode, size = 16) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {path}
  </svg>
);
export const PlayIcon = ({ size }: { size?: number }) => svg(<path d="M7 5v14l11-7L7 5Z" fill="currentColor" />, size);
export const StopIcon = ({ size }: { size?: number }) => svg(<rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" />, size);
export const NextIcon = ({ size }: { size?: number }) => svg(<><path d="M5 5v14l10-7L5 5Z" fill="currentColor" /><path d="M19 5v14" /></>, size);
export const MusicIcon = ({ size }: { size?: number }) => svg(<><path d="M9 18V5l11-2v13" /><circle cx="6.5" cy="18" r="2.5" /><circle cx="17.5" cy="16" r="2.5" /></>, size);
export const WaveIcon = ({ size }: { size?: number }) => svg(<path d="M3 12h2M7 8v8M11 5v14M15 9v6M19 11v2" />, size);
export const TrashIcon = ({ size }: { size?: number }) => svg(<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />, size);
export const MicIcon = ({ size }: { size?: number }) => svg(<><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></>, size);
export const ReplayIcon = ({ size }: { size?: number }) => svg(<><path d="M4 12a8 8 0 1 0 2.3-5.6" /><path d="M4 4v4h4" /></>, size);
export const FolderIcon = ({ size }: { size?: number }) => svg(<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />, size);
export const UploadIcon = ({ size }: { size?: number }) => svg(<path d="M12 16V4M7 9l5-5 5 5M4 16v4h16v-4" />, size);
export const SlidersIcon = ({ size }: { size?: number }) => svg(<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M14 4v4M8 10v4M16 16v4" />, size);
export const XIcon = ({ size }: { size?: number }) => svg(<path d="M6 6l12 12M18 6 6 18" />, size);
