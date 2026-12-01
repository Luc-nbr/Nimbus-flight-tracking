import type { ReactNode } from "react";
import { PHASE_LABEL, SIM_LABEL, rateLanding } from "../lib/format";
import type { FlightPhase } from "../lib/types";
import { vsUnit, vsValue } from "../lib/units";

/** Tile readout: quiet label over a mono value. */
export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="tile px-3 py-2.5">
      <div className="label">{label}</div>
      <div className="tabular mt-1 text-lead text-text">{value}</div>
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
      {vsValue(fpm)}
      <span className="ml-0.5 text-[0.8em] uppercase opacity-70">{vsUnit()}</span>
      {withLabel && <span className="label ml-1.5 !text-current opacity-80">{r.label}</span>}
    </span>
  );
}

/** Simulator tag. */
export function SimBadge({ sim }: { sim: string }) {
  return <span className="pill !text-muted">{SIM_LABEL[sim] ?? sim}</span>;
}

export function PhasePill({ phase, live = false }: { phase: FlightPhase; live?: boolean }) {
  return (
    <span className="label inline-flex items-center gap-1.5 whitespace-nowrap !text-text">
      {live && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />}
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
    secondary: "bg-panel-3 text-text hover:bg-[var(--primary-hover)]",
    ghost: "text-muted hover:text-text",
    danger: "bg-bad/10 text-bad hover:bg-bad/20",
  }[variant];
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`press display inline-flex h-9 items-center justify-center gap-2 rounded-md px-4 text-[13px] disabled:pointer-events-none disabled:opacity-40 ${styles} ${className}`}
    >
      {children}
    </button>
  );
}

export const inputClass =
  "w-full rounded-md border border-transparent bg-panel-3 px-3 py-2 text-body text-text placeholder:text-muted/70 focus:border-accent focus:outline-none";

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
      <div className="display text-lead">{title}</div>
      {children && <div className="mx-auto mt-2 max-w-xs text-body leading-relaxed text-muted">{children}</div>}
    </div>
  );
}

export function Spinner() {
  return <div className="mx-auto my-10 h-0.5 w-24 animate-pulse rounded-full bg-accent" />;
}

/** Quiet section heading above a group of tiles. */
export function SectionTitle({ children, aside, hidden = false }: { children: ReactNode; aside?: ReactNode; hidden?: boolean }) {
  return (
    <div className={`mb-2 flex items-center gap-3 px-1 ${hidden ? "justify-end" : "justify-between"}`}>
      {!hidden && <span className="text-body font-medium text-text">{children}</span>}
      {aside}
    </div>
  );
}
