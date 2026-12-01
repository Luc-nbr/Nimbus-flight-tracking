import { SCHEDULE_COLOR, formatDiff, type ScheduleStatus } from "../lib/schedule";
import type { FlightPhase } from "../lib/types";
import { fmtDist } from "../lib/units";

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
const tint = (c: string, pct: number) => `color-mix(in srgb, ${c} ${pct}%, transparent)`;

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
 * The flight status as one semi-transparent bar under the line between the two
 * airports, in the colour of the schedule status (early, on time, delayed,
 * late; grey without a schedule): the flown part a little stronger, the status
 * and the minutes against schedule inside on the left, the current phase and
 * the next milestone on the right, and ticks for the top of climb (T/C) and
 * top of descent (T/D).
 */
export function FlightStatusBar({ phase, status, schedule, progress, flownNm, totalNm, tocNm, todNm, cruiseFt, groundSpeedKt }: FlightStatusBarProps) {
  const done = status === "completed";
  const aborted = status === "aborted";
  const live = status === "active";
  const color = aborted ? ABORTED : schedule ? SCHEDULE_COLOR[schedule.kind] : NEUTRAL;
  const at = clamp(done ? 1 : progress, 0, 1) * 100;

  const total = totalNm && totalNm > 0 ? totalNm : null;
  const fl = cruiseFt && cruiseFt > 1000 ? cruiseFt : null;
  // From the plan; while flying without one, about 2.3 nm per 1000 ft climbing and 3 nm per 1000 ft descending.
  let toc = tocNm ?? (live && total && fl ? (fl / 1000) * 2.3 : null);
  let tod = todNm ?? (live && total && fl ? total - (fl / 1000) * 3 : null);
  if (total && toc != null && tod != null && toc > tod) toc = tod = (toc / (toc + (total - tod))) * total;
  const ticks = total
    ? ([
        ["T/C", "Top of climb", toc],
        ["T/D", "Top of descent", tod],
      ] as const).filter(([, , v]) => v != null && v > 0 && v < total)
    : [];

  // Left: the schedule status (or the phase without a schedule). Right: what
  // comes next (T/C, T/D, miles to go), else the phase.
  const left = aborted ? "Aborted" : schedule ? schedule.label : done ? "Arrived" : PHASE_NAME[phase];
  const diff = !aborted && schedule ? formatDiff(schedule.diffMin) : null;
  const flown = flownNm ?? 0;
  let next: string | null = null;
  if (live && total) {
    // Minutes until it at the current ground speed; the distance without one.
    const when = (dist: number) => (groundSpeedKt && groundSpeedKt > 60 ? `in ${mins((dist / groundSpeedKt) * 60)}` : nm(dist));
    if (phase === "climb" && toc != null && flown < toc) next = `T/C ${when(toc - flown)}`;
    else if ((phase === "climb" || phase === "cruise") && tod != null && flown < tod) next = `T/D ${when(tod - flown)}`;
    else if (phase === "descent" || phase === "approach") next = `${nm(Math.max(0, total - flown))} to go`;
  }
  const right = done
    ? fl
      ? `Cruise FL${Math.round(fl / 100)}`
      : null
    : (next ?? (schedule || aborted ? PHASE_NAME[phase] : null));

  return (
    <div className="w-full" role="img" aria-label={`Flight status: ${left}${diff ? ` (${diff})` : ""}${right ? `, ${right}` : ""}`}>
      <div className="relative h-[22px] overflow-hidden rounded-full" style={{ background: tint(color, 12), boxShadow: `inset 0 0 0 1px ${tint(color, 22)}` }}>
        {/* the flown part, fading softly into the rest */}
        <div
          className="absolute inset-y-0 left-0"
          style={{
            width: `${Math.min(100, at + 6)}%`,
            background: `linear-gradient(to right, ${tint(color, 30)} 0%, ${tint(color, 30)} ${((at / Math.min(100, at + 6)) * 100).toFixed(1)}%, transparent 100%)`,
          }}
          aria-hidden
        />
        <div className="relative flex h-full items-center justify-between gap-2 px-2.5 text-[11px] leading-none" aria-hidden>
          <span className="flex min-w-0 items-center gap-1.5 font-medium" style={{ color: shade(color) }}>
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${live ? "motion-safe:animate-pulse" : ""}`} style={{ background: color }} />
            <span className="shrink-0">{left}</span>
            {diff && <span className="shrink-0 font-normal opacity-80 [font-variant-numeric:tabular-nums]">{diff}</span>}
          </span>
          {right && <span className="min-w-0 truncate text-text/75 [font-variant-numeric:tabular-nums]">{right}</span>}
        </div>
      </div>
      {ticks.length > 0 && (
        <div className="relative mt-[3px] h-4" aria-hidden>
          {ticks.map(([short, long, v]) => {
            const pos = (v! / total!) * 100;
            return (
              <span
                key={short}
                title={`${tocNm == null || todNm == null ? "Expected " : ""}${long.toLowerCase()} · ${nm(v!)} from departure`}
                className="absolute top-0 flex flex-col items-center" style={{ left: `${pos}%`, transform: "translateX(-50%)" }}>
                <span className="h-[4px] w-px bg-hair-strong" />
                <span className="mt-px whitespace-nowrap text-[9.5px] font-medium leading-3 tracking-wide text-muted">{short}</span>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
