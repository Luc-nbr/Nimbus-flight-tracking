import { useSyncExternalStore } from "react";
import { hasTracker } from "./tracker";

/**
 * The welcome wizard: shown once per device after the first sign-in (simulator,
 * screenshots and units are device settings), and again from Settings. Pilots
 * who did it before a step was added get only the new step, once.
 */
const KEY = "kronos.onboarded";
/** The steps that came later, and since which version. */
const SINCE: Record<string, number> = { scenery: 2, motion: 3, view: 4, import: 5, addons: 6, sharing: 7 };
const VERSION = 7;

/** Closed, every step, or only what is new since the pilot did the wizard. */
export type WelcomeMode = "closed" | "full" | "new";

let done = 0;
/** Whether a step is new for this pilot. Sceneries are about this PC's simulator: nothing to ask on the web. */
export const isNewStep = (id: string) => done < (SINCE[id] ?? 0) && (hasTracker || (id !== "scenery" && id !== "addons"));

function first(): WelcomeMode {
  try {
    done = Number(localStorage.getItem(KEY) ?? 0);
    if (!done) return "full";
    return done < VERSION ? "new" : "closed";
  } catch {
    return "closed"; // no storage: do not nag on every start
  }
}

let mode = first();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function openWelcome() {
  mode = "full";
  emit();
}

/** Closes the wizard; with `remember` off it looks again at the next start. */
export function finishWelcome(remember = true) {
  try {
    if (remember) localStorage.setItem(KEY, String(VERSION));
  } catch {
    /* keep it closed for this session */
  }
  mode = "closed";
  emit();
}

export function useWelcome() {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => mode,
  );
}
