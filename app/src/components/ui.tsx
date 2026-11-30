import type { ReactNode } from "react";
import { PHASE_LABEL, SIM_LABEL, rateLanding } from "../lib/format";
import type { FlightPhase } from "../lib/types";

/** Instrument readout: micro label over a mono value. */
export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="border-l-2 border-line bg-panel-2 px-3 py-2">
      <div className="label">{label}</div>
      <div className="tabular mt-0.5 text-lead text-text">{value}</div>
      {hint && <div className="mt-0.5 text-micro text-muted">{hint}</div>}
    </div>
  );
}

const TONE: Record<string, string> = {
  good: "text-good",
  ok: "text-text",
  warn: "text-warn",
  bad: "text-bad",
  none: "text-muted",
};

export function LandingRate({ fpm, withLabel = false }: { fpm: number | null | undefined; withLabel?: boolean }) {
  if (fpm === null || fpm === undefined) return <span className="tabular text-muted">---</span>;
  const r = rateLanding(fpm);
  return (
    <span className={`tabular ${TONE[r.tone]}`}>
      {fpm}
      <span className="ml-0.5 text-[0.8em] opacity-70">FPM</span>
      {withLabel && <span className="label ml-1.5 !text-current opacity-80">{r.label}</span>}
    </span>
  );
}

/** Simulator tag, set like a strip annotation. */
export function SimBadge({ sim }: { sim: string }) {
  return (
    <span className="tabular border border-line px-1.5 py-px text-[10px] uppercase tracking-wider text-muted">
      {SIM_LABEL[sim] ?? sim}
    </span>
  );
}

export function PhasePill({ phase, live = false }: { phase: FlightPhase; live?: boolean }) {
  return (
    <span className="label inline-flex items-center gap-1.5 whitespace-nowrap !text-text">
      {live && <span className="h-1.5 w-1.5 animate-pulse bg-accent" />}
      {PHASE_LABEL[phase]}
    </span>
  );
}

export function Button({
  children,
  onClick,
  variant = "primary",
  disabled,
  type = "button",
  className = "",
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "primary" | "secondary" | "ghost" | "danger";
  disabled?: boolean;
  type?: "button" | "submit";
  className?: string;
}) {
  const styles = {
    primary: "bg-accent text-accent-ink hover:bg-accent-strong",
    secondary: "border border-line bg-panel-2 text-text hover:border-accent/70",
    ghost: "text-muted hover:text-text",
    danger: "border border-bad/40 text-bad hover:bg-bad/10",
  }[variant];
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`display inline-flex h-9 items-center justify-center gap-2 rounded-sm px-4 text-[13px] uppercase tracking-[0.08em] disabled:pointer-events-none disabled:opacity-40 ${styles} ${className}`}
    >
      {children}
    </button>
  );
}

export const inputClass =
  "w-full rounded-sm border border-line bg-panel-3 px-3 py-2 text-body text-text placeholder:text-muted/70 focus:border-accent focus:outline-none";

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="label block">{label}</span>
      {children}
      {hint && <span className="block text-micro text-muted">{hint}</span>}
    </label>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-6 py-10 text-center">
      <div className="display text-lead uppercase tracking-wider">{title}</div>
      {children && <div className="mx-auto mt-2 max-w-xs text-body leading-relaxed text-muted">{children}</div>}
    </div>
  );
}

export function Spinner() {
  return <div className="mx-auto my-10 h-px w-24 animate-pulse bg-accent" />;
}

/** Hairline section heading inside panels. */
export function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center gap-3">
      <span className="label">{children}</span>
      <span className="h-px flex-1 bg-line" />
      {aside}
    </div>
  );
}
