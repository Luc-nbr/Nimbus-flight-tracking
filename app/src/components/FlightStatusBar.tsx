import { SCHEDULE_COLOR, formatDiff, type ScheduleStatus } from "../lib/schedule";
import type { FlightPhase } from "../lib/types";
import { fmtDist } from "../lib/units";
import { FlightProfile } from "./FlightProfile";

const PHASE_NAME: Record<FlightPhase, string> = {
  preflight: "Preflight",
  taxi_out: "Taxi out",
  takeoff: "Takeoff",
  climb: "Climb",
  cruise: "Cruise",
  descent: "Descent",
  approach: "Approach",
  landing: "Landing",
  taxi_in: "Taxi in",
  arrived: "Arrived",
};

const NEUTRAL = "#a1a1aa";
const ABORTED = "#ef4444";
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const nm = (v: number) => fmtDist(v);
const mins = (m: number) => {
  const r = Math.max(1, Math.round(m));
  return r >= 60 ? `${Math.floor(r / 60)}h ${String(r % 60).padStart(2, "0")}m` : `${r} min`;
};
/** Status text: the colour itself on dark, darkened on light surfaces so it stays readable. */
const shade = (c: string) => `color-mix(in srgb, ${c}, #000 var(--status-shade))`;

export interface FlightStatusBarProps {
  phase: FlightPhase;
  status: "active" | "completed" | "aborted";
  /** Early / on time / delayed / late against the schedule, when the plan has one. */
  schedule: ScheduleStatus | null;
  /** Share of the route flown, 0–1. */
  progress: number;
  flownNm?: number | null;
  totalNm?: number | null;
  /** Top of climb and top of descent from the plan, as distance from the origin. */
  tocNm?: number | null;
  todNm?: number | null;
  /** Planned cruise altitude, to estimate T/C and T/D while flying when the plan has none. */
  cruiseFt?: number | null;
  /** Current ground speed, for the expected time at T/C and T/D. */
  groundSpeedKt?: number | null;
}

/**
 * The flight from the side (FlightProfile) in the colour of the schedule
 * status (early, on time, delayed, late; grey without a schedule), and under
 * it that status with the minutes against schedule, and what comes next.
 */
export function FlightStatusBar({ phase, status, schedule, progress, flownNm, totalNm, tocNm, todNm, cruiseFt, groundSpeedKt }: FlightStatusBarProps) {
  const done = status === "completed";
  const aborted = status === "aborted";
  const live = status === "active";
  const color = aborted ? ABORTED : schedule ? SCHEDULE_COLOR[schedule.kind] : NEUTRAL;

  const total = totalNm && totalNm > 0 ? totalNm : null;
  const fl = cruiseFt && cruiseFt > 1000 ? cruiseFt : null;
  // From the plan; while flying without one, about 2.3 nm per 1000 ft climbing and 3 nm per 1000 ft descending.
  let toc = tocNm ?? (live && total && fl ? (fl / 1000) * 2.3 : null);
  let tod = todNm ?? (live && total && fl ? total - (fl / 1000) * 3 : null);
  if (total && toc != null && tod != null && toc > tod) toc = tod = (toc / (toc + (total - tod))) * total;

  // Left: the schedule status (or the phase without a schedule). Right: what
  // comes next (T/C, T/D, miles to go), else the phase.
  const left = aborted ? "Aborted" : schedule ? schedule.label : done ? "Arrived" : PHASE_NAME[phase];
  const diff = !aborted && schedule ? formatDiff(schedule.diffMin) : null;
  const flown = flownNm ?? 0;
  let next: string | null = null;
  if (live && total) {
    // Minutes until it at the current ground speed; the distance without one.
    const when = (dist: number) => (groundSpeedKt && groundSpeedKt > 60 ? `in ${mins((dist / groundSpeedKt) * 60)}` : nm(dist));
    if (phase === "climb" && toc != null && flown < toc) next = `Top of climb ${when(toc - flown)}`;
    else if ((phase === "climb" || phase === "cruise") && tod != null && flown < tod) next = `Top of descent ${when(tod - flown)}`;
    else if (phase === "descent" || phase === "approach") next = `${nm(Math.max(0, total - flown))} to go`;
  }
  const right = done
    ? fl
      ? `Cruise FL${Math.round(fl / 100)}`
      : null
    : (next ?? (schedule || aborted ? PHASE_NAME[phase] : null));

  return (
    <div className="w-full" role="img" aria-label={`Flight status: ${left}${diff ? ` (${diff})` : ""}${right ? `, ${right}` : ""}`}>
      <FlightProfile progress={clamp(done ? 1 : progress, 0, 1)} toc={total && toc != null ? toc / total : null} tod={total && tod != null ? tod / total : null} color={color} live={live} />
      <div className="mt-2 flex items-baseline justify-between gap-3 text-[13px]" aria-hidden>
        <span className="font-medium" style={{ color: shade(color) }}>
          {left}
          {diff && <span className="ml-1.5 font-normal [font-variant-numeric:tabular-nums]">{diff}</span>}
        </span>
        {right && <span className="min-w-0 truncate text-muted [font-variant-numeric:tabular-nums]">{right}</span>}
      </div>
    </div>
  );
}
