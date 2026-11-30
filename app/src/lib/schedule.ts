/** How a flight is doing against its scheduled block-in time (from the SimBrief plan). */
export type ScheduleKind = "early" | "ontime" | "delayed" | "late";

export interface ScheduleStatus {
  kind: ScheduleKind;
  label: string;
  /** Minutes after (positive) or before (negative) the scheduled arrival. */
  diffMin: number;
  /** True while the arrival is still an estimate. */
  estimated: boolean;
}

export const SCHEDULE_COLOR: Record<ScheduleKind, string> = {
  early: "#38bdf8",
  ontime: "#4ade80",
  delayed: "#f59e0b",
  late: "#ef4444",
};

const LABEL: Record<ScheduleKind, string> = { early: "Early", ontime: "On time", delayed: "Delayed", late: "Late" };

/**
 * More than 5 minutes ahead of schedule is early, up to 15 minutes behind on
 * time (the usual airline margin), up to 45 minutes behind delayed, beyond that late.
 */
export function classify(diffMin: number): ScheduleKind {
  if (diffMin < -5) return "early";
  if (diffMin <= 15) return "ontime";
  if (diffMin <= 45) return "delayed";
  return "late";
}

/** Minutes after taxi-in and the approach, added to an en-route estimate. */
const TAIL_MIN = 8;

/**
 * The flight's schedule status: from the actual block-in time once arrived,
 * otherwise from an estimate (the remaining distance at the current ground
 * speed in the air, the planned block time on the ground). All times in ms.
 * Null without a scheduled arrival.
 */
export function scheduleStatus(x: {
  schedOut: number | null;
  schedIn: number | null;
  blockOff: number | null;
  takeoff: number | null;
  landing: number | null;
  blockOn: number | null;
  /** End of a completed flight, when there is no block-in. */
  ended?: number | null;
  live: boolean;
  remainingNm?: number | null;
  groundSpeedKt?: number | null;
  now?: number;
}): ScheduleStatus | null {
  if (!x.schedIn) return null;
  const now = x.now ?? Date.now();
  const blockTime = x.schedOut ? x.schedIn - x.schedOut : null;
  let arrival: number | null = null;
  let estimated = false;
  if (x.blockOn) arrival = x.blockOn;
  else if (!x.live) arrival = x.ended ?? null;
  else {
    estimated = true;
    if (x.landing) arrival = x.landing + 5 * 60_000;
    else if (x.takeoff && x.remainingNm != null && x.groundSpeedKt && x.groundSpeedKt > 60)
      arrival = now + (x.remainingNm / x.groundSpeedKt) * 3_600_000 + TAIL_MIN * 60_000;
    else if (blockTime != null && x.blockOff) arrival = x.blockOff + blockTime;
    // Still at the gate: leaving now (or at the scheduled time, if that is later).
    else if (blockTime != null) arrival = Math.max(now, x.schedOut!) + blockTime;
  }
  if (arrival == null) return null;
  const diffMin = (arrival - x.schedIn) / 60_000;
  const kind = classify(diffMin);
  return { kind, label: LABEL[kind], diffMin, estimated };
}

/** "+23 min", "−8 min", "+1h 12m". */
export function formatDiff(diffMin: number): string {
  const m = Math.round(Math.abs(diffMin));
  const sign = diffMin < 0 ? "−" : "+";
  if (m === 0) return "±0 min";
  return m >= 60 ? `${sign}${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${sign}${m} min`;
}

export const toMs = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : null);
