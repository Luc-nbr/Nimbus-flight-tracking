import { useSyncExternalStore } from "react";
import { loadPositions } from "./queries";
import { onTrackerStatus, type TrackerStatus } from "./tracker";

/**
 * The path flown so far in the flight in progress, kept for the whole app
 * (not per screen), so the line behind the aircraft survives switching pages
 * and hiding the window to the tray. Fed from the tracker status events, which
 * the app listens to from startup. Cleared when the flight ends or a new one
 * starts. After a reload of the window mid-flight it is rebuilt from the
 * positions already uploaded for this flight.
 */
export type TrackPoint = { lon: number; lat: number; alt: number; t: number };

/** A point at most every this many ms (wall clock). */
const EVERY_MS = 4000;
/** Above this many points the older half is thinned, so a long flight keeps its whole path. */
const MAX_POINTS = 4000;

let flightId: string | null = null;
let points: TrackPoint[] = [];
let lastAt = 0;
const subs = new Set<() => void>();

function publish(next: TrackPoint[]) {
  points = next;
  subs.forEach((f) => f());
}

/** Halve the older part of a long track (every other point), keep the recent part as it is. */
function thin(list: TrackPoint[]): TrackPoint[] {
  if (list.length <= MAX_POINTS) return list;
  const keep = Math.floor(MAX_POINTS / 2);
  const old = list.slice(0, list.length - keep).filter((_, i, a) => i % 2 === 0 || i === a.length - 1);
  return [...old, ...list.slice(list.length - keep)];
}

/** Points uploaded for this flight before this window started recording (a reload mid-flight). */
async function backfill(id: string, tries = 4) {
  // Right after the app starts you may not be signed in yet: a few tries.
  const again = () => {
    if (tries > 1) setTimeout(() => flightId === id && void backfill(id, tries - 1), 5000);
  };
  try {
    const rows = await loadPositions(id);
    if (flightId !== id) return;
    if (!rows.length) return again();
    const first = points[0]?.t ?? Infinity;
    const earlier = rows
      .map((r) => ({ lon: r.longitude, lat: r.latitude, alt: r.altitude_ft, t: Date.parse(r.recorded_at) }))
      .filter((p) => Number.isFinite(p.lon) && Number.isFinite(p.lat) && p.t < first);
    if (earlier.length) publish(thin([...earlier, ...points]));
  } catch {
    again(); // offline or signed out: after the last try the path starts from now
  }
}

function update(s: TrackerStatus | null) {
  const f = s?.flight ?? null;
  const ended = !f || f.summary?.status === "completed" || f.summary?.status === "aborted";
  if (ended) {
    if (flightId !== null || points.length) {
      flightId = null;
      lastAt = 0;
      publish([]);
    }
    return;
  }
  if (f.id !== flightId) {
    flightId = f.id;
    lastAt = 0;
    publish([]);
    // A flight that started long before this window did (the app reloaded mid-flight).
    if (f.summary && Date.now() - f.summary.startedAt > 60_000) void backfill(f.id);
  }
  const sample = s?.sample ?? f.sample;
  if (!sample || !Number.isFinite(sample.latitude) || !Number.isFinite(sample.longitude)) return;
  const now = Date.now();
  if (now - lastAt < EVERY_MS) return;
  lastAt = now;
  // t on the sample's clock, the one the uploaded positions carry (backfill).
  publish(thin([...points, { lon: sample.longitude, lat: sample.latitude, alt: sample.altitudeFt, t: sample.time }]));
}

onTrackerStatus(update);

/** The path flown so far in the flight in progress ([] when not flying). */
export function useOwnTrack(): TrackPoint[] {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => points,
  );
}
