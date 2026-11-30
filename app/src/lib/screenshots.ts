import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { hasTracker, tracker, type CurrentFlight, type FoundScreenshot, type TrackerStatus } from "./tracker";

/** After a flight ends, its screenshots are still offered for this long. */
const AFTER_FLIGHT_MS = 6 * 3600_000;
/** Screenshots up to this long after landing still belong to the flight. */
const GRACE_MS = 30 * 60_000;
const POLL_MS = 15_000;
const KEY = "nimbus.screenshots.handled";
const KEEP_FLIGHTS = 30;

export interface ScreenshotTarget {
  flightId: string;
  label: string;
  since: number;
  until: number | null;
  live: boolean;
}

/** The flight new screenshots belong to: the one in progress, or the one that just ended. */
export function screenshotTarget(status: TrackerStatus | null, now = Date.now()): ScreenshotTarget | null {
  const label = (f: CurrentFlight) =>
    f.plan?.flightNumber || f.plan?.callsign || [f.departure, f.arrival ?? f.plan?.destination].filter(Boolean).join(" → ") || "your flight";
  const live = status?.flight;
  if (live?.summary) return { flightId: live.id, label: label(live), since: live.summary.startedAt, until: null, live: true };
  const last = status?.lastFlight;
  const ended = last?.summary?.endedAt;
  if (last?.summary && ended && now - ended < AFTER_FLIGHT_MS) {
    return { flightId: last.id, label: label(last), since: last.summary.startedAt, until: ended + GRACE_MS, live: false };
  }
  return null;
}

export const screenshotKey = (s: Pick<FoundScreenshot, "path" | "modifiedMs">) => `${s.path}|${s.modifiedMs}`;

/* Screenshots already added or declined, per flight, remembered on this computer. */
type Handled = Record<string, string[]>;
function readHandled(): Handled {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Handled;
  } catch {
    return {};
  }
}
let handled = readHandled();
const subs = new Set<() => void>();

export function markHandled(flightId: string, keys: string[]) {
  const next: Handled = { ...handled, [flightId]: [...new Set([...(handled[flightId] ?? []), ...keys])] };
  const ids = Object.keys(next);
  for (const id of ids.slice(0, Math.max(0, ids.length - KEEP_FLIGHTS))) delete next[id];
  handled = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(handled));
  } catch {
    /* storage unavailable: remember for this session only */
  }
  subs.forEach((f) => f());
}

function useHandled(): Handled {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => handled,
  );
}

/** Screenshots taken during `target` that were neither added nor declined yet (desktop app only). */
export function useNewScreenshots(target: ScreenshotTarget | null): FoundScreenshot[] {
  const [found, setFound] = useState<FoundScreenshot[]>([]);
  const done = useHandled();
  const since = target?.since;
  const until = target?.until ?? null;
  const flightId = target?.flightId;

  useEffect(() => {
    if (!hasTracker || since == null) {
      setFound([]);
      return;
    }
    let alive = true;
    const scan = () =>
      void tracker
        .findScreenshots(since - 60_000)
        .then((list) => alive && setFound(until == null ? list : list.filter((s) => s.modifiedMs <= until)))
        .catch(() => undefined);
    scan();
    const t = setInterval(scan, POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [since, until, flightId]);

  return useMemo(() => {
    const seen = new Set(flightId ? done[flightId] ?? [] : []);
    return found.filter((s) => !seen.has(screenshotKey(s)));
  }, [found, done, flightId]);
}

/** A File for the upload pipeline, with the screenshot's own time (used to place it on the track). */
export async function screenshotFile(s: FoundScreenshot): Promise<File> {
  const bytes = await tracker.readScreenshot(s.path);
  const ext = s.name.split(".").pop()?.toLowerCase() ?? "png";
  const type = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : ext === "bmp" ? "image/bmp" : "image/png";
  return new File([bytes], s.name, { type, lastModified: s.modifiedMs });
}
