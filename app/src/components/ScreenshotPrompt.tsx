import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useAuth } from "../lib/auth";
import { markHandled, screenshotKey, screenshotTarget, useNewScreenshots } from "../lib/screenshots";
import { useTrackerStatus } from "../lib/tracker";
import { useTick } from "../lib/useTick";
import { CloseIcon } from "./icons";
import { ScreenshotPicker } from "./ScreenshotPicker";

/**
 * Offers screenshots taken during the current (or just finished) flight: all
 * of them, or the ones the pilot taps, go to the flight, pinned where they were taken.
 */
export function ScreenshotPrompt() {
  const status = useTrackerStatus();
  useTick(60_000); // a finished flight takes screenshots for a few hours
  const { session } = useAuth();
  const target = screenshotTarget(status);
  const found = useNewScreenshots(target);
  const [added, setAdded] = useState<{ flightId: string; count: number } | null>(null);

  useEffect(() => {
    if (!added) return;
    const t = setTimeout(() => setAdded(null), 8000);
    return () => clearTimeout(t);
  }, [added]);

  if (!session || !target) return null;
  const n = found.length;

  if (added && n === 0) {
    return (
      <div role="status" className="pointer-events-auto absolute left-1/2 top-3 z-30 flex -translate-x-1/2 items-center gap-3 rounded-sm border border-edge bg-panel py-2 pl-4 pr-2 text-body">
        <span className="h-1.5 w-1.5 rounded-full bg-good" aria-hidden />
        Added {added.count} screenshot{added.count === 1 ? "" : "s"} to {target.label}
        <Link to={`/flights/${added.flightId}`} className="rounded-sm px-3 py-1 text-accent hover:bg-panel-3">
          View
        </Link>
      </div>
    );
  }
  if (n === 0) return null;

  return (
    <section
      aria-label="New screenshots"
      className="pop-enter pointer-events-auto absolute left-1/2 top-3 z-30 w-[520px] max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-2xl border border-edge bg-panel p-4"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-body font-medium text-text">
            {n} new screenshot{n === 1 ? "" : "s"} from {target.label}
          </div>
          <div className="mt-0.5 text-[12px] text-muted">
            {target.live ? "Taken during this flight." : "Taken during your last flight."} What you add is pinned on the map where you took it.
          </div>
        </div>
        <button
          onClick={() => markHandled(target.flightId, found.map(screenshotKey))}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted hover:bg-panel-3 hover:text-text"
          aria-label="Dismiss these screenshots"
        >
          <CloseIcon width={14} height={14} />
        </button>
      </div>

      <div className="mt-3">
        <ScreenshotPicker found={found} flightId={target.flightId} userId={session.user.id} onAdded={(count) => setAdded({ flightId: target.flightId, count })} />
      </div>
    </section>
  );
}
