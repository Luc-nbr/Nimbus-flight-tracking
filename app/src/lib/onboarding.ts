import { useSyncExternalStore } from "react";
import { hasTracker } from "./tracker";

/**
 * The welcome wizard: shown once per device after the first sign-in (simulator,
 * screenshots and units are device settings), and again from Settings. Pilots
 * who did it before a step was added get only the new step, once.
 */
const KEY = "kronos.onboarded";
/** 2: the sceneries step (December 2026). */
const VERSION = 2;

/** Closed, every step, or only what is new since the pilot did the wizard. */
export type WelcomeMode = "closed" | "full" | "new";

function first(): WelcomeMode {
  try {
    const done = Number(localStorage.getItem(KEY) ?? 0);
    if (!done) return "full";
    // The new step is about this PC's simulator: nothing to ask on the web.
    return done < VERSION && hasTracker ? "new" : "closed";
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

export function finishWelcome() {
  try {
    localStorage.setItem(KEY, String(VERSION));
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
