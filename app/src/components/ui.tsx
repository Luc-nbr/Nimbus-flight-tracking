import type { ReactNode, Ref } from "react";
import { PHASE_LABEL, rateLanding } from "../lib/format";
import type { FlightPhase } from "../lib/types";
import { vsUnit, vsValue } from "../lib/units";

/** A reading: a quiet label over its value. Side by side in a `cells` grid. */
export function Stat({ label, value, hint, big = false }: { label: string; value: ReactNode; hint?: ReactNode; big?: boolean }) {
  return (
    <div className="stat">
      <div className="label">{label}</div>
      <div className={`tabular truncate leading-tight text-text ${big ? "mt-1 text-[26px]" : "mt-0.5 text-[16px]"}`}>{value}</div>
      {hint && <div className="mt-0.5 text-[12px] text-muted">{hint}</div>}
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

export function LandingRate({ fpm, withLabel = false, unit = true }: { fpm: number | null | undefined; withLabel?: boolean; unit?: boolean }) {
  if (fpm === null || fpm === undefined) return <span className="tabular text-muted">---</span>;
  const r = rateLanding(fpm);
  return (
    <span className={`tabular ${TONE[r.tone]}`}>
      {vsValue(fpm)}
      {unit && <span className="ml-1 text-[0.8em] opacity-70">{vsUnit()}</span>}
      {withLabel && <span className="label ml-1.5 !text-current opacity-80">{r.label}</span>}
    </span>
  );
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
  ref,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "primary" | "secondary" | "outline" | "ghost" | "danger";
  disabled?: boolean;
  type?: "button" | "submit";
  className?: string;
  ref?: Ref<HTMLButtonElement>;
}) {
  const styles = {
    primary: "border border-transparent bg-solid text-solid-ink hover:opacity-90",
    secondary: "border border-transparent bg-panel-3 text-text hover:bg-[var(--primary-hover)]",
    outline: "border border-info bg-transparent text-info hover:bg-info/10",
    ghost: "border border-transparent text-muted hover:text-text",
    danger: "border border-bad bg-transparent text-bad hover:bg-bad/10",
  }[variant];
  return (
    <button
      ref={ref}
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`press inline-flex h-10 items-center justify-center gap-2 rounded-full px-5 text-[13px] font-medium disabled:pointer-events-none disabled:opacity-40 ${styles} ${className}`}
    >
      {children}
    </button>
  );
}

/** Something else you can do here: an icon and words on a tile, two beside each other in an `actions` grid. */
export function Action({ icon, children, onClick, danger = false, wide = false }: { icon: ReactNode; children: ReactNode; onClick: () => void; danger?: boolean; wide?: boolean }) {
  return (
    <button type="button" onClick={onClick} className={`press action ${danger ? "is-danger" : ""} ${wide ? "is-wide" : ""}`}>
      <span aria-hidden>{icon}</span>
      {children}
    </button>
  );
}

export const inputClass =
  "w-full rounded-lg border border-transparent bg-panel-3 px-4 py-2.5 text-body text-text placeholder:text-muted/80 focus:border-solid focus:outline-none";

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

/** A short wait inside a screen: the lights that run towards a runway (shell.css). A whole screen has Loading. */
export function Spinner() {
  return <div className="light-run" role="status" aria-label="Loading" />;
}

/** Quiet section heading above a group of tiles. */
export function SectionTitle({ children, aside, hidden = false }: { children: ReactNode; aside?: ReactNode; hidden?: boolean }) {
  return (
    <div className={`mb-2 flex items-center gap-3 px-1 ${hidden ? "justify-end" : "justify-between"}`}>
      {!hidden && <span className="caps">{children}</span>}
      {aside}
    </div>
  );
}
