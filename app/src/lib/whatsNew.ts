import { useSyncExternalStore } from "react";
import { hasTracker } from "./tracker";

/**
 * The announcement of a big release: shown once per PC after the update, and
 * again from Settings → About. New pilots get the welcome wizard instead.
 */
const RELEASE = 3;
const KEY = "kronos.whatsNew";

/** This build is the announced release (or later): the screen and its row in Settings exist. */
export const hasWhatsNew = hasTracker && Number.parseInt(__APP_VERSION__, 10) >= RELEASE;

function first(): boolean {
  if (!hasWhatsNew) return false;
  try {
    if (Number(localStorage.getItem(KEY) ?? 0) >= RELEASE) return false;
    // Never set up on this PC: everything is new, so there is nothing to announce.
    if (!localStorage.getItem("kronos.onboarded")) {
      localStorage.setItem(KEY, String(RELEASE));
      return false;
    }
    return true;
  } catch {
    return false; // no storage: do not show it on every start
  }
}

let open = first();
const subs = new Set<() => void>();

function set(next: boolean) {
  open = next;
  subs.forEach((f) => f());
}

export const openWhatsNew = () => set(true);

export function closeWhatsNew() {
  try {
    localStorage.setItem(KEY, String(RELEASE));
  } catch {
    /* keep it closed for this session */
  }
  set(false);
}

export function useWhatsNew() {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => open,
  );
}
