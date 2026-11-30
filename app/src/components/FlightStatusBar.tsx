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
 * The flight's status, small and quiet, for the top-left of the banner: the
 * phase with altitude / speed (or arrival) on one line, and under it a thin
 * bar through the phases from preflight to landed, the part flown in the
 * accent up to a small glowing dot, fading out at both ends.
 */
export function FlightStatusBar({
  phase,
  status,
  progress,
  detail,
}: {
  phase: FlightPhase;
  status: "active" | "completed" | "aborted";
  /** 0..1 of the planned distance, used to move the dot through the cruise. */
  progress?: number | null;
  /** Altitude and speed, or the arrival time. */
  detail?: ReactNode;
}) {
  const done = status === "completed";
  const aborted = status === "aborted";
  const step = done ? STEPS.length - 1 : STEP_OF[phase] ?? 0;
  // Between this step's tick and the next: the cruise follows the distance flown.
  const within = done ? 0 : phase === "cruise" && progress != null ? Math.min(0.9, Math.max(0.1, (progress - 0.15) / 0.7)) : 0;
  const at = Math.min(1, (step + within) / (STEPS.length - 1));
  const label = done ? "Arrived" : aborted ? "Aborted" : (LABEL[phase] ?? STEPS[step]);
  const fill = aborted ? "var(--destructive)" : "var(--accent)";

  return (
    <div className="pointer-events-none max-w-full" role="img" aria-label={`Flight status: ${label}${typeof detail === "string" ? `, ${detail}` : ""}`}>
      <div className="flex items-center gap-1.5 truncate text-[11px] leading-tight text-white/85">
        {status === "active" && <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full" style={{ background: fill, boxShadow: `0 0 6px ${fill}` }} aria-hidden />}
        <span className="font-medium">{label}</span>
        {detail && <span className="tabular truncate text-white/55">· {detail}</span>}
      </div>
      <div className="relative mt-1 h-2.5 w-[208px] max-w-full" style={{ maskImage: EDGE_FADE, WebkitMaskImage: EDGE_FADE }} aria-hidden>
        <div className="absolute inset-x-0 top-1/2 h-[2px] -translate-y-1/2 rounded-full bg-white/15" />
        <div
          className="absolute left-0 top-1/2 h-[2px] -translate-y-1/2 rounded-full"
          style={{ width: `${pos(at)}%`, background: `linear-gradient(to right, transparent, ${fill} 40%, ${fill})` }}
        />
        {STEPS.map((s, i) => {
          const t = i / (STEPS.length - 1);
          return (
            <span
              key={s}
              className="absolute top-1/2 h-[3px] w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full"
              style={{ left: `${pos(t)}%`, background: t <= at + 1e-6 ? fill : "rgb(255 255 255 / 0.3)" }}
            />
          );
        })}
        <span
          className="absolute top-1/2 h-[7px] w-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full"
          style={{ left: `${pos(at)}%`, background: "#fff", boxShadow: `0 0 0 2px ${fill}, 0 0 8px 2px ${fill}` }}
        />
      </div>
    </div>
  );
}
