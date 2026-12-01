// Auto-update for the desktop app. The Tauri updater reads latest.json from the
// newest GitHub release (see plugins.updater in tauri.conf.json), checks the
// signature and installs the new version. The app checks shortly after start
// and every few hours; installing is always one click, never during a flight.
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { useSyncExternalStore } from "react";
import { hasTracker } from "./tracker";

export type UpdateState =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "current" }
  | { state: "available"; version: string; notes: string | null }
  | { state: "installing"; version: string; progress: number | null }
  | { state: "error"; message: string };

const FIRST_CHECK_MS = 10_000;
const RECHECK_MS = 6 * 60 * 60 * 1000;

let current: UpdateState = { state: "idle" };
let pending: Update | null = null;
let dismissed: string | null = null;
const listeners = new Set<() => void>();

function set(next: UpdateState) {
  current = next;
  listeners.forEach((l) => l());
}

/** Ask GitHub for a newer version. Quiet: never throws. */
export async function checkForUpdate() {
  if (!hasTracker || current.state === "checking" || current.state === "installing") return;
  set({ state: "checking" });
  try {
    const update = await check();
    if (pending && pending !== update) void pending.close();
    pending = update;
    set(update ? { state: "available", version: update.version, notes: update.body?.trim() || null } : { state: "current" });
  } catch (e) {
    set({ state: "error", message: e instanceof Error ? e.message : String(e) });
  }
}

/** Download, install and restart. On Windows the installer closes the app itself. */
export async function installUpdate() {
  const update = pending;
  if (!update || current.state === "installing") return;
  let total = 0;
  let done = 0;
  set({ state: "installing", version: update.version, progress: null });
  try {
    await update.downloadAndInstall((e) => {
      if (e.event === "Started") total = e.data.contentLength ?? 0;
      if (e.event === "Progress") {
        done += e.data.chunkLength;
        set({ state: "installing", version: update.version, progress: total ? Math.min(1, done / total) : null });
      }
    });
    await relaunch();
  } catch (e) {
    set({ state: "error", message: e instanceof Error ? e.message : String(e) });
  }
}

/** Hide the banner for this version until the app restarts (Settings still shows it). */
export function dismissUpdate() {
  if (current.state === "available") {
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
  return { update, dismissed: update.state === "available" && hidden === update.version };
}

if (hasTracker) {
  setTimeout(() => void checkForUpdate(), FIRST_CHECK_MS);
  setInterval(() => void checkForUpdate(), RECHECK_MS);
}
