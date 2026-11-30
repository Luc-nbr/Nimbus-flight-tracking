import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useAuth } from "../lib/auth";
import { uploadScreenshot } from "../lib/media";
import { loadPositions } from "../lib/queries";
import { markHandled, screenshotFile, screenshotKey, screenshotTarget, useNewScreenshots } from "../lib/screenshots";
import { useTrackerStatus, type FoundScreenshot } from "../lib/tracker";
import { CloseIcon } from "./icons";
import { Button } from "./ui";

const THUMBS = 4;

/** Small previews of the first screenshots, read from disk. */
function useThumbnails(list: FoundScreenshot[]) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const wanted = list.slice(0, THUMBS).map((s) => s.path).join("\n");
  useEffect(() => {
    let alive = true;
    const made: string[] = [];
    void (async () => {
      const next: Record<string, string> = {};
      for (const s of list.slice(0, THUMBS)) {
        try {
          const url = URL.createObjectURL(await screenshotFile(s));
          made.push(url);
          next[s.path] = url;
        } catch {
          /* unreadable: show without a preview */
        }
      }
      if (alive) setUrls(next);
    })();
    return () => {
      alive = false;
      made.forEach((u) => URL.revokeObjectURL(u));
    };
    // Only re-read when the first few files change (list identity changes on every scan).
  }, [wanted]);
  return urls;
}

/**
 * Offers screenshots taken during the current (or just finished) flight: one
 * click adds them to the flight's screenshot page, pinned where they were taken.
 */
export function ScreenshotPrompt() {
  const status = useTrackerStatus();
  const { session } = useAuth();
  const qc = useQueryClient();
  const target = screenshotTarget(status);
  const found = useNewScreenshots(target);
  const thumbs = useThumbnails(found);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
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
      <div role="status" className="pointer-events-auto absolute left-1/2 top-3 z-30 flex -translate-x-1/2 items-center gap-3 rounded-full border border-white/[0.06] bg-panel/95 py-2 pl-4 pr-2 text-body shadow-[0_12px_40px_rgb(0_0_0/0.5)] backdrop-blur-md">
        <span className="h-1.5 w-1.5 rounded-full bg-good" aria-hidden />
        Added {added.count} screenshot{added.count === 1 ? "" : "s"} to {target.label}
        <Link to={`/flights/${added.flightId}`} className="rounded-full px-3 py-1 text-accent hover:bg-panel-3">
          View
        </Link>
      </div>
    );
  }
  if (n === 0) return null;

  const add = async () => {
    setError(null);
    const flightId = target.flightId;
    let positions: Awaited<ReturnType<typeof loadPositions>> = [];
    try {
      positions = await loadPositions(flightId);
    } catch {
      /* no track yet: screenshots are added without a map pin */
    }
    const done: string[] = [];
    for (let i = 0; i < found.length; i++) {
      setBusy(`Adding ${i + 1} of ${found.length}…`);
      try {
        await uploadScreenshot({ file: await screenshotFile(found[i]), flightId, userId: session.user.id, positions });
        done.push(screenshotKey(found[i]));
      } catch (e) {
        setError(`${found[i].name}: ${(e as Error).message}`);
        break; // keep the rest for a retry (e.g. the flight is not uploaded yet)
      }
    }
    setBusy(null);
    if (done.length) {
      markHandled(flightId, done);
      setAdded({ flightId, count: done.length });
      void qc.invalidateQueries({ queryKey: ["media", flightId] });
    }
  };

  return (
    <section
      aria-label="New screenshots"
      className="pointer-events-auto absolute left-1/2 top-3 z-30 w-[440px] max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-2xl border border-white/[0.06] bg-panel/95 p-4 shadow-[0_16px_48px_rgb(0_0_0/0.55)] backdrop-blur-md"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-body font-medium text-text">
            {n} new screenshot{n === 1 ? "" : "s"} from {target.label}
          </div>
          <div className="mt-0.5 text-[12px] text-muted">
            {target.live ? "Taken during this flight." : "Taken during your last flight."} Add {n === 1 ? "it" : "them"} to the flight? They are pinned on the map where you took them.
          </div>
        </div>
        <button
          onClick={() => markHandled(target.flightId, found.map(screenshotKey))}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted hover:bg-panel-3 hover:text-text"
          aria-label="Dismiss these screenshots"
          disabled={Boolean(busy)}
        >
          <CloseIcon width={14} height={14} />
        </button>
      </div>

      <ul className="mt-3 flex gap-1.5" aria-label="Previews">
        {found.slice(0, THUMBS).map((s) => (
          <li key={s.path} className="h-14 flex-1 overflow-hidden rounded-lg bg-panel-3" title={s.name}>
            {thumbs[s.path] && <img src={thumbs[s.path]} alt={s.name} className="h-full w-full object-cover" />}
          </li>
        ))}
        {n > THUMBS && <li className="grid h-14 w-14 shrink-0 place-items-center rounded-lg bg-panel-3 text-body text-muted">+{n - THUMBS}</li>}
      </ul>

      {error && (
        <p className="mt-2 text-[12px] text-bad" role="alert">
          {error}
        </p>
      )}

      <div className="mt-3 flex items-center justify-end gap-2">
        {busy && <span className="mr-auto text-[12px] text-muted">{busy}</span>}
        <Button variant="ghost" disabled={Boolean(busy)} onClick={() => markHandled(target.flightId, found.map(screenshotKey))}>
          Not now
        </Button>
        <Button disabled={Boolean(busy)} onClick={() => void add()}>
          Add to flight
        </Button>
      </div>
    </section>
  );
}
