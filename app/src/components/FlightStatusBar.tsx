import type { ReactNode } from "react";
import type { FlightPhase } from "../lib/types";

const STEPS = ["Preflight", "Taxi", "Takeoff", "Climb", "Cruise", "Descent", "Approach", "Landed"] as const;

/** Which step of the bar a tracker phase belongs to. */
const STEP_OF: Record<FlightPhase, number> = {
  preflight: 0,
  taxi_out: 1,
  takeoff: 2,
  climb: 3,
  cruise: 4,
  descent: 5,
  approach: 6,
  landing: 7,
  taxi_in: 7,
  arrived: 7,
};

const LABEL: Partial<Record<FlightPhase, string>> = { taxi_out: "Taxi out", taxi_in: "Taxi in", landing: "Landing", arrived: "Arrived" };

/** Fades the bar out at both ends, like the banner it sits in. */
const EDGE_FADE = "linear-gradient(to right, transparent 0%, #000 9%, #000 91%, transparent 100%)";
/** Steps sit inside the unfaded middle, so the first and last stay visible. */
const pos = (t: number) => 7 + t * 86;

/**
 * The flight's status as a bar in the banner: the phases from preflight to
 * landed, the part flown in the accent colour with a soft glow where the
 * aircraft is now, fading out at both ends.
 */
export function FlightStatusBar({
  phase,
  status,
  progress,
  detail,
  extra,
}: {
  phase: FlightPhase;
  status: "active" | "completed" | "aborted";
  /** 0..1 of the planned distance, used to move the marker through the cruise. */
  progress?: number | null;
  /** Right-hand text: altitude and speed, or the arrival time. */
  detail?: ReactNode;
  /** Small text under the bar (e.g. the photo credit). */
  extra?: ReactNode;
}) {
  const done = status === "completed";
  const aborted = status === "aborted";
  const step = done ? STEPS.length - 1 : STEP_OF[phase] ?? 0;
  // Inside a step: the cruise follows the distance flown, other steps sit in their middle.
  // Between this step's tick and the next: the cruise follows the distance flown.
  const within = done ? 0 : phase === "cruise" && progress != null ? Math.min(0.9, Math.max(0.1, (progress - 0.15) / 0.7)) : 0;
  const at = Math.min(1, (step + within) / (STEPS.length - 1));
  const label = done ? "Arrived" : aborted ? "Aborted" : (LABEL[phase] ?? STEPS[step]);
  const fill = aborted ? "var(--destructive)" : "var(--accent)";

  return (
    <div className="pointer-events-none px-4 [text-shadow:0_1px_8px_rgb(0_0_0/0.7)]">
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <span className="flex items-center gap-2 text-body font-medium text-white">
          {status === "active" && <span className="h-2 w-2 animate-pulse rounded-full" style={{ background: fill, boxShadow: `0 0 10px ${fill}` }} aria-hidden />}
          {label}
        </span>
        {detail && <span className="tabular truncate text-[12px] text-white/80">{detail}</span>}
      </div>

      <div className="relative h-5" style={{ maskImage: EDGE_FADE, WebkitMaskImage: EDGE_FADE }} role="img" aria-label={`Flight status: ${label}`}>
        {/* track */}
        <div className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-white/20" />
        {/* flown part: transparent at the start, full colour at the aircraft */}
        <div
          className="absolute left-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full"
          style={{ width: `${pos(at)}%`, background: `linear-gradient(to right, transparent, ${fill} 35%, ${fill})` }}
        />
        {/* step ticks */}
        {STEPS.map((s, i) => {
          const t = i / (STEPS.length - 1);
          const x = pos(t);
          const passed = t <= at + 1e-6;
          return (
            <span
              key={s}
              className="absolute top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{ left: `${x}%`, background: passed ? fill : "rgb(255 255 255 / 0.35)" }}
              title={s}
            />
          );
        })}
        {/* where the aircraft is now: a soft glow */}
        <span
          className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white"
          style={{ left: `${pos(at)}%`, background: fill, boxShadow: `0 0 14px 3px ${fill}` }}
        />
      </div>

      {/* Names under the ticks: first, last and the current step only, so nothing is cut off. */}
      <div className="relative mt-1 h-3.5 text-[10.5px] text-white/55">
        {STEPS.map((name, i) => {
          const show = i === step || ((i === 0 || i === STEPS.length - 1) && Math.abs(i - step) > 1);
          if (!show) return null;
          const x = pos(i / (STEPS.length - 1));
          const align = i === 0 ? "translate-x-[-30%]" : i === STEPS.length - 1 ? "translate-x-[-70%]" : "-translate-x-1/2";
          return (
            <span key={name} className={`absolute top-0 whitespace-nowrap ${align} ${i === step ? "font-medium text-white" : ""}`} style={{ left: `${x}%` }}>
              {name}
            </span>
          );
        })}
      </div>
      {extra && <div className="mt-1 flex justify-end">{extra}</div>}
    </div>
  );
}
