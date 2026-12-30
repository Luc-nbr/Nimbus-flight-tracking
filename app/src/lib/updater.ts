// Auto-update for the desktop app. The Tauri updater reads latest.json from the
// newest GitHub release (see plugins.updater in tauri.conf.json), checks the
// signature and installs the new version. The app checks shortly after start
// and every few hours.
//
// By default the app asks whether to install a new version, yes or no (see
// UpdateBanner), and downloads nothing before the pilot says yes. After "no" it
// asks again the next time it starts.
//
// It is always the newest version, whatever versions lie in between, and never
// an older one: also when a newer one came out while the question was on screen
// or a download was waiting.
//
// Automatic (Settings → About): a new version is downloaded in the background,
// also during a flight, and installed (the app restarts) only when no flight is
// in progress and the pilot is not using the window: it is in the tray or
// minimised, or the app has only just started. Otherwise it waits, and "Restart
// now" installs it at once. Nothing is ever installed during a flight.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useSyncExternalStore } from "react";
import { getPrefs } from "./prefs";
import { hasTracker, onTrackerStatus } from "./tracker";

export type UpdateState =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "current" }
  /** `failed`: why installing it did not work, just now. */
  | { state: "available"; version: string; notes: string | null; failed?: string }
  | { state: "downloading"; version: string; notes: string | null; progress: number | null }
  | { state: "ready"; version: string; notes: string | null }
  | { state: "installing"; version: string; progress: number | null }
  | { state: "error"; message: string };

export const RELEASES_URL = "https://github.com/luc-nbr/nimbus-flight-tracking/releases";

const FIRST_CHECK_MS = 10_000;
const RECHECK_MS = 6 * 60 * 60 * 1000;
/** Right after start nobody is in the middle of something yet: a ready update may restart the app then. */
const STARTUP_MS = 3 * 60 * 1000;
/** How often a ready update looks for a good moment to install. */
const WAIT_MS = 60_000;

let current: UpdateState = { state: "idle" };
let pending: Update | null = null;
let dismissed: string | null = null;
let flying = false;
const startedAt = Date.now();
const listeners = new Set<() => void>();

function set(next: UpdateState) {
  current = next;
  listeners.forEach((l) => l());
}

/** Ask GitHub for a newer version. Quiet: never throws. With automatic updates on, a new version is downloaded too. */
export async function checkForUpdate() {
  if (!hasTracker || ["checking", "downloading", "installing"].includes(current.state)) return;
  // A version we already asked about, or have ready, stays while we look for a newer one.
  const known = current.state === "available" || current.state === "ready" ? current : null;
  if (!known) set({ state: "checking" });
  try {
    const update = await check();
    if ((current as UpdateState).state === "installing") return void update?.close(); // "yes" in the meantime
    if (known?.state === "ready" && update?.version === known.version) return void update.close(); // still the newest
    if (pending && pending !== update) void pending.close();
    pending = update;
    if (!update) return set({ state: "current" });
    const notes = update.body?.trim() || null;
    if (getPrefs().autoUpdate) await download(update, notes);
    else set({ state: "available", version: update.version, notes });
  } catch (e) {
    if (known && current === known) return;
    set({ state: "error", message: e instanceof Error ? e.message : String(e) });
  }
}

/** Fetch the new version in the background; it is installed later (maybeInstall). */
async function download(update: Update, notes: string | null) {
  let total = 0;
  let done = 0;
  set({ state: "downloading", version: update.version, notes, progress: null });
  await update.download((e) => {
    if (e.event === "Started") total = e.data.contentLength ?? 0;
    if (e.event === "Progress") {
      done += e.data.chunkLength;
      set({ state: "downloading", version: update.version, notes, progress: total ? Math.min(1, done / total) : null });
    }
  });
  set({ state: "ready", version: update.version, notes });
  void maybeInstall();
}

/** Where the window is: in use, hidden to the tray, or minimised. */
async function windowPlace(): Promise<"shown" | "tray" | "minimized"> {
  try {
    const w = getCurrentWindow();
    if (!(await w.isVisible())) return "tray";
    return (await w.isMinimized()) ? "minimized" : "shown";
  } catch {
    return "shown";
  }
}

/** Set before an update from the tray: the restarted app goes back to the tray. */
const BACK_TO_TRAY = "kronos.update.toTray";

/** Install a downloaded update now if this is a good moment: no flight, and the window not in use (or the app just started). */
async function maybeInstall() {
  if (current.state !== "ready" || !getPrefs().autoUpdate || flying) return;
  const place = await windowPlace();
  if (Date.now() - startedAt > STARTUP_MS && place === "shown") return;
  if (current.state !== "ready" || flying) return; // changed while we asked the window
  if (place === "tray") localStorage.setItem(BACK_TO_TRAY, "1");
  await installUpdate();
  localStorage.removeItem(BACK_TO_TRAY); // still here: the install failed
}

/** Install and restart: the downloaded update, or download it first. On Windows the installer closes the app itself. */
export async function installUpdate() {
  let update = pending;
  if (!update || flying || (current.state !== "available" && current.state !== "ready")) return;
  let version = update.version;
  let notes = current.notes;
  const ready = current;
  set({ state: "installing", version, progress: null });
  // Out since we asked or downloaded: then that one, and not first the older.
  const newest = await check().catch(() => null);
  if (newest && newest.version !== version) {
    void update.close();
    pending = update = newest;
    version = newest.version;
    notes = newest.body?.trim() || null;
  } else void newest?.close();
  if (flying) return set(ready.version === version ? ready : { state: "available", version, notes }); // a flight began in the meantime
  try {
    if (ready.state === "ready" && ready.version === version) {
      set({ state: "installing", version, progress: 1 });
      await update.install();
    } else {
      let total = 0;
      let done = 0;
      set({ state: "installing", version, progress: null });
      await update.downloadAndInstall((e) => {
        if (e.event === "Started") total = e.data.contentLength ?? 0;
        if (e.event === "Progress") {
          done += e.data.chunkLength;
          set({ state: "installing", version, progress: total ? Math.min(1, done / total) : null });
        }
      });
    }
    await relaunch();
  } catch (e) {
    dismissed = null; // the pilot said yes: tell them
    set({ state: "available", version, notes, failed: e instanceof Error ? e.message : String(e) });
  }
}

/** "No": do not ask again for this version until the app restarts (Settings still shows it). */
export function dismissUpdate() {
  if (current.state === "available" || current.state === "ready") {
    dismissed = current.version;
    listeners.forEach((l) => l());
  }
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useUpdater(): { update: UpdateState; dismissed: boolean } {
  const update = useSyncExternalStore(subscribe, () => current);
  const hidden = useSyncExternalStore(subscribe, () => dismissed);
  return { update, dismissed: (update.state === "available" || update.state === "ready") && hidden === update.version };
}

if (hasTracker) {
  // Restarted by an update that was installed while the app sat in the tray: back to the tray.
  if (localStorage.getItem(BACK_TO_TRAY) === "1") {
    localStorage.removeItem(BACK_TO_TRAY);
    void getCurrentWindow().hide().catch(() => {});
  }
  onTrackerStatus((s) => {
    const was = flying;
    flying = Boolean(s?.flight);
    if (was && !flying) void maybeInstall(); // the flight just ended
  });
  setTimeout(() => void checkForUpdate(), FIRST_CHECK_MS);
  setInterval(() => void checkForUpdate(), RECHECK_MS);
  setInterval(() => void maybeInstall(), WAIT_MS);
  // Hidden to the tray or minimised: a good moment.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) void maybeInstall();
  });
}
