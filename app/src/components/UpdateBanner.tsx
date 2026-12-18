import { Link } from "react-router";
import { useTrackerStatus } from "../lib/tracker";
import { dismissUpdate, installUpdate, useUpdater } from "../lib/updater";
import { CloseIcon } from "./icons";
import { Button } from "./ui";

/**
 * Desktop only: a new version is out (one click installs it and restarts the
 * app), or, with automatic updates, downloaded and waiting for a quiet moment.
 */
export function UpdateBanner() {
  const { update, dismissed } = useUpdater();
  const status = useTrackerStatus();
  const flying = Boolean(status?.flight);

  if (update.state === "installing") {
    const pct = update.progress === null ? null : Math.round(update.progress * 100);
    return (
      <div role="status" className="pointer-events-auto absolute bottom-4 right-4 z-30 flex items-center gap-3 rounded-sm border border-edge bg-panel px-4 py-2 text-body">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" aria-hidden />
        Installing Kronos Flight {update.version}
        {pct !== null && <span className="tabular text-muted">{pct}%</span>}
      </div>
    );
  }
  if ((update.state !== "available" && update.state !== "ready") || dismissed) return null;
  const ready = update.state === "ready";

  return (
    <section
      aria-label="Update available"
      className="pop-enter pointer-events-auto absolute bottom-4 right-4 z-30 w-[360px] max-w-[calc(100%-2rem)] rounded-2xl border border-edge bg-panel p-4"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-body font-medium text-text">Kronos Flight {update.version} is {ready ? "ready to install" : "available"}</div>
          <div className="mt-0.5 text-[12px] text-muted">
            {ready
              ? "It installs by itself when you are not flying and Kronos Flight is in the tray, or the next time it starts."
              : flying
                ? "You can install it after this flight; the app restarts to finish."
                : "The app restarts to finish. Your settings and sign-in stay."}{" "}
            <Link to="/settings/about" className="text-accent hover:underline">
              What's new
            </Link>
          </div>
        </div>
        <button onClick={dismissUpdate} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted hover:bg-panel-3 hover:text-text" aria-label="Hide until next start">
          <CloseIcon width={14} height={14} />
        </button>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" onClick={dismissUpdate}>
          Later
        </Button>
        <Button disabled={flying} onClick={() => void installUpdate()}>
          {ready ? "Restart now" : "Install and restart"}
        </Button>
      </div>
    </section>
  );
}
