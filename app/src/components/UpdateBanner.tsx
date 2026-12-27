import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { useAuth } from "../lib/auth";
import { openLink } from "../lib/links";
import { useWelcome } from "../lib/onboarding";
import { usePrefs } from "../lib/prefs";
import { useTrackerStatus } from "../lib/tracker";
import { dismissUpdate, installUpdate, RELEASES_URL, useUpdater } from "../lib/updater";
import { useWhatsNew } from "../lib/whatsNew";
import { Logo } from "./Logo";
import { Button } from "./ui";

/**
 * Desktop only: a new version is out. Asks whether to install it, yes or no,
 * never during a flight (it asks when the flight is over). With automatic
 * updates it does not ask: a small card says that it is waiting for a quiet
 * moment.
 */
export function UpdateBanner() {
  const { update, dismissed } = useUpdater();
  const { autoUpdate } = usePrefs();
  const { session } = useAuth();
  const settingUp = useWelcome() !== "closed" && Boolean(session);
  const announcing = useWhatsNew() && Boolean(session);
  const flying = Boolean(useTrackerStatus()?.flight);

  if (update.state === "installing") return <Ask version={update.version} progress={update.progress} />;
  if ((update.state !== "available" && update.state !== "ready") || dismissed || flying || settingUp || announcing) return null;
  if (autoUpdate && update.state === "ready") return <Waiting version={update.version} />;
  return <Ask version={update.version} notes={update.notes} failed={update.state === "available" ? update.failed : undefined} />;
}

/** The question, and after "yes" the progress. */
function Ask({ version, notes, failed, progress }: { version: string; notes?: string | null; failed?: string; progress?: number | null }) {
  const installing = progress !== undefined;
  const box = useRef<HTMLDivElement>(null);
  // The box gets the focus, not a button: Enter meant for another field must not restart the app.
  useEffect(() => box.current?.focus(), []);
  const pct = progress == null ? null : Math.round(progress * 100);
  return (
    <div
      ref={box}
      tabIndex={-1}
      onKeyDown={(e) => e.key === "Escape" && !installing && dismissUpdate()}
      className="fade-enter pointer-events-auto absolute inset-0 z-50 grid place-items-center bg-bg/70 p-4 outline-none backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="update-title"
    >
      <div className="pop-enter flex max-h-full w-full max-w-[440px] flex-col overflow-hidden rounded-2xl border border-line bg-panel">
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-6 pb-5 pt-6">
          <div className="flex items-center gap-4">
            <Logo className="h-11 w-11 shrink-0" />
            <div className="min-w-0">
              <h2 id="update-title" className="display text-h3 leading-tight">
                {installing ? `Installing version ${version}` : "Install the new version?"}
              </h2>
              <p className="mt-1 text-[12px] text-muted">
                {installing ? "Kronos Flight restarts by itself when it is done." : `Version ${version} is available. You have ${__APP_VERSION__}.`}
              </p>
            </div>
          </div>
          {installing ? (
            <div className="mt-5" role="status">
              <div className="h-1.5 overflow-hidden rounded-full bg-panel-3">
                <span className={`block h-full rounded-full bg-accent transition-[width] duration-300 ${pct === null ? "animate-pulse" : ""}`} style={{ width: `${pct ?? 100}%` }} />
              </div>
              <div className="tabular mt-1.5 text-[12px] text-muted">{pct === null ? "Starting the download…" : pct < 100 ? `Downloading, ${pct}%` : "Installing…"}</div>
            </div>
          ) : (
            <>
              {failed && (
                <p role="alert" className="selectable mt-4 text-[12px] leading-relaxed text-bad">
                  The update could not be installed: {failed}
                </p>
              )}
              <p className="mt-4 text-body leading-relaxed text-text">Kronos Flight restarts to finish. Your settings, flights and sign-in stay.</p>
              {notes && <p className="scroll-thin selectable mt-3 max-h-40 overflow-y-auto whitespace-pre-line rounded-xl bg-panel-2 px-4 py-3 text-[12px] leading-relaxed text-muted">{notes}</p>}
              <button onClick={() => openLink(`${RELEASES_URL}/tag/v${version}`)} className="mt-3 text-[12px] text-accent hover:underline">
                What's new ↗
              </button>
            </>
          )}
        </div>
        {!installing && (
          <footer className="flex items-center gap-2 border-t border-hair px-6 py-4">
            <span className="text-[12px] text-muted">Later in Settings, under App and data</span>
            <div className="ml-auto flex shrink-0 gap-2">
              <Button variant="ghost" onClick={dismissUpdate}>
                No
              </Button>
              <Button onClick={() => void installUpdate()}>{failed ? "Try again" : "Yes, install"}</Button>
            </div>
          </footer>
        )}
      </div>
    </div>
  );
}

/** Automatic updates: downloaded, and waiting for a quiet moment. */
function Waiting({ version }: { version: string }) {
  return (
    <section aria-label="Update ready" className="pop-enter pointer-events-auto absolute bottom-4 right-4 z-30 w-[360px] max-w-[calc(100%-2rem)] rounded-2xl border border-edge bg-panel p-4">
      <div className="text-body font-medium text-text">Kronos Flight {version} is ready to install</div>
      <div className="mt-0.5 text-[12px] text-muted">
        It installs by itself when Kronos Flight is in the tray, or the next time it starts.{" "}
        <Link to="/settings/about" className="text-accent hover:underline">
          What's new
        </Link>
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" onClick={dismissUpdate}>
          Later
        </Button>
        <Button onClick={() => void installUpdate()}>Restart now</Button>
      </div>
    </section>
  );
}
