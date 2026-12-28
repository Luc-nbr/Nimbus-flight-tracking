import { useEffect, useState, type ReactNode } from "react";
import { useExtended } from "../../lib/prefs";
import { hasTracker, tracker, type TrackerSettings } from "../../lib/tracker";

/** A titled group of rows in one tile, with hairlines between rows. An `advanced` one is only in the extended view. */
export function Group({ title, description, children, action, advanced }: { title: string; description?: ReactNode; children: ReactNode; action?: ReactNode; advanced?: boolean }) {
  const extended = useExtended();
  if (advanced && !extended) return null;
  return (
    <section className="space-y-2">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h3 className="caps">{title}</h3>
          {description && <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{description}</p>}
        </div>
        {action}
      </div>
      <div className="tile divide-y divide-hair px-4">{children}</div>
    </section>
  );
}

/** One setting: label and explanation on the left, the control on the right (below on phones). */
export function Row({ label, hint, children, stack }: { label: ReactNode; hint?: ReactNode; children: ReactNode; stack?: boolean }) {
  return (
    <div className={`flex gap-4 py-3 ${stack ? "flex-col" : "items-center justify-between max-sm:flex-col max-sm:items-start"}`}>
      <div className="min-w-0">
        <div className="text-body text-text">{label}</div>
        {hint && <div className="mt-0.5 text-[12px] leading-relaxed text-muted">{hint}</div>}
      </div>
      <div className={stack ? "" : "shrink-0"}>{children}</div>
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-40 ${checked ? "bg-solid" : "bg-panel-3 ring-1 ring-inset ring-hair-strong"}`}
    >
      <span className={`absolute left-0 top-0.5 h-5 w-5 rounded-full shadow transition-transform ${checked ? "translate-x-[1.375rem] bg-[var(--on-solid)]" : "translate-x-0.5 bg-white"}`} />
    </button>
  );
}

/** A few mutually exclusive choices as one segmented control. */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="segmented inline-flex gap-0.5 rounded-full bg-panel-3 p-1">
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={v === value}
          onClick={() => onChange(v)}
          className={`rounded-full px-3.5 py-1 text-[12px] font-medium transition-colors ${v === value ? "text-text" : "text-muted hover:text-text"}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export type Tone = "good" | "muted" | "warn" | "accent";
export function StatusPill({ tone, children }: { tone: Tone; children: ReactNode }) {
  const cls = { good: "bg-good/15 text-good", muted: "bg-panel-3 text-muted", warn: "bg-warn/15 text-warn", accent: "bg-accent/15 text-accent" }[tone];
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-medium ${cls}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
      {children}
    </span>
  );
}

/** A third-party service: monogram, name, what it is for, its status, and its settings. */
export function ConnectionCard({
  name,
  mark,
  color,
  description,
  status,
  children,
}: {
  name: string;
  mark: string;
  color: string;
  description: ReactNode;
  status: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="tile p-4">
      <div className="flex items-start gap-3">
        <span className="display grid h-10 w-10 shrink-0 place-items-center rounded-full text-[13px] font-semibold text-black" style={{ background: color }} aria-hidden>
          {mark}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="caps">{name}</h3>
            {status}
          </div>
          <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{description}</p>
        </div>
      </div>
      {children && <div className="mt-3 space-y-3 border-t border-hair pt-3">{children}</div>}
    </section>
  );
}

export function Msg({ msg }: { msg: { ok: boolean; text: string } | null }) {
  if (!msg) return null;
  return <span className={`text-[12px] ${msg.ok ? "text-good" : "text-bad"}`}>{msg.text}</span>;
}

/**
 * The desktop tracker's settings, saved as soon as they change (always on top
 * of the latest stored settings, so separate forms do not overwrite each other).
 */
export function useTrackerSettings(): [TrackerSettings | null, (patch: Partial<TrackerSettings>) => Promise<void>] {
  const [s, setS] = useState<TrackerSettings | null>(null);
  useEffect(() => {
    if (hasTracker) void tracker.getSettings().then(setS);
  }, []);
  const save = async (patch: Partial<TrackerSettings>) => {
    const fresh = await tracker.getSettings();
    if (!fresh) return;
    const next = { ...fresh, ...patch };
    await tracker.saveSettings(next);
    setS(next);
  };
  return [s, save];
}
