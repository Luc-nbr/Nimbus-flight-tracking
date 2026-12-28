import type { CurrentFlight, FlightPlan, FlightSummary, SimSample } from "./tracker";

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
export interface ArrivalInput {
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
}

/**
 * The (estimated) block-in time, ms: the actual one once arrived; in the air
 * the remaining distance at the current ground speed plus the approach and
 * taxi-in; on the ground the planned block time. Null when unknown.
 */
export function estimateArrival(x: ArrivalInput): { at: number; estimated: boolean } | null {
  const now = x.now ?? Date.now();
  const blockTime = x.schedOut && x.schedIn ? x.schedIn - x.schedOut : null;
  if (x.blockOn) return { at: x.blockOn, estimated: false };
  if (!x.live) return x.ended ? { at: x.ended, estimated: false } : null;
  let at: number | null = null;
  if (x.landing) at = x.landing + 5 * 60_000;
  else if (x.takeoff && x.remainingNm != null && x.groundSpeedKt && x.groundSpeedKt > 60)
    at = now + (x.remainingNm / x.groundSpeedKt) * 3_600_000 + TAIL_MIN * 60_000;
  else if (blockTime != null && x.blockOff) at = x.blockOff + blockTime;
  // Still at the gate: leaving now (or at the scheduled time, if that is later).
  else if (blockTime != null) at = Math.max(now, x.schedOut!) + blockTime;
  return at == null ? null : { at, estimated: true };
}

export function scheduleStatus(x: ArrivalInput): ScheduleStatus | null {
  if (!x.schedIn) return null;
  const est = estimateArrival(x);
  if (!est) return null;
  const arrival = est.at;
  const estimated = est.estimated;
  const diffMin = (arrival - x.schedIn) / 60_000;
  const kind = classify(diffMin);
  return { kind, label: LABEL[kind], diffMin, estimated };
}

/** Nautical miles between two points. */
function nm(aLat: number, aLon: number, bLat: number, bLon: number) {
  const r = Math.PI / 180;
  const h = Math.sin(((bLat - aLat) * r) / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLon - aLon) * r) / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.sqrt(h));
}

/**
 * Distance still to fly along a planned path ([lon, lat] points) from a
 * position: to the next point of the leg you are on, then point to point.
 */
export function remainingAlongPath(path: [number, number][], lat: number, lon: number): number | null {
  if (path.length < 2) return null;
  // The leg you are on: where going via its end adds the least to the straight line.
  let best = 1;
  let bestExtra = Infinity;
  for (let i = 1; i < path.length; i++) {
    const [aLon, aLat] = path[i - 1];
    const [bLon, bLat] = path[i];
    const extra = nm(aLat, aLon, lat, lon) + nm(lat, lon, bLat, bLon) - nm(aLat, aLon, bLat, bLon);
    if (extra < bestExtra) {
      bestExtra = extra;
      best = i;
    }
  }
  let total = nm(lat, lon, path[best][1], path[best][0]);
  for (let i = best + 1; i < path.length; i++) total += nm(path[i - 1][1], path[i - 1][0], path[i][1], path[i][0]);
  return total;
}

type Place = { latitude: number; longitude: number };

/** Still to fly: along the planned route, else straight to the destination, else the plan's distance minus what is flown. */
export function stillToFly(s: FlightSummary, plan: FlightPlan | null, x: SimSample | null, destination?: Place | null): number | null {
  if (s.landingAt) return 0;
  if (x && plan?.path?.length) return remainingAlongPath(plan.path, x.latitude, x.longitude);
  if (x && destination) return nm(x.latitude, x.longitude, destination.latitude, destination.longitude);
  return plan?.distanceNm != null ? Math.max(0, plan.distanceNm - s.distanceNm) : null;
}

/** The times of the flight you are in, how it does against its schedule and how far it is: the same wherever it shows. */
export function flightTimes({ summary: s, plan, sample }: CurrentFlight, destination?: Place | null) {
  const schedOut = plan?.schedOut ? plan.schedOut * 1000 : null;
  const schedIn = plan?.schedIn ? plan.schedIn * 1000 : null;
  const remainingNm = s && stillToFly(s, plan, sample, destination);
  const input: ArrivalInput | null = s && {
    schedOut,
    schedIn,
    blockOff: s.blockOffAt,
    takeoff: s.takeoffAt,
    landing: s.landingAt,
    blockOn: s.blockOnAt,
    live: true,
    remainingNm,
    groundSpeedKt: sample?.groundSpeedKt,
  };
  const est = input && estimateArrival(input);
  return {
    /** Off blocks, or when that is planned. */
    out: s?.blockOffAt ?? schedOut,
    left: Boolean(s?.blockOffAt),
    /** On blocks: actual, expected or planned. */
    arrival: est?.at ?? schedIn,
    arrived: Boolean(s?.blockOnAt),
    schedule: input && scheduleStatus(input),
    remainingNm,
    /** 0 to 1; halfway when nobody knows. */
    share: s?.landingAt ? 1 : plan?.distanceNm && s ? Math.min(0.97, s.distanceNm / plan.distanceNm) : s?.takeoffAt || !sample?.onGround ? 0.5 : 0,
  };
}

/** "1h 23m", "42 min". */
export function formatRemaining(min: number): string {
  const m = Math.max(0, Math.round(min));
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m} min`;
}

/** "+23 min", "−8 min", "+1h 12m". */
export function formatDiff(diffMin: number): string {
  const m = Math.round(Math.abs(diffMin));
  const sign = diffMin < 0 ? "−" : "+";
  if (m === 0) return "±0 min";
  return m >= 60 ? `${sign}${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${sign}${m} min`;
}

export const toMs = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : null);
