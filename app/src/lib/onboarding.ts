import { useSyncExternalStore } from "react";

/**
 * The welcome wizard: shown once per device after the first sign-in (simulator,
 * screenshots and units are device settings), and again from Settings.
 */
const KEY = "kronos.onboarded";

function stored() {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return true; // no storage: do not nag on every start
  }
}

let open = !stored();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function openWelcome() {
  open = true;
  emit();
}

export function finishWelcome() {
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    /* keep it closed for this session */
  }
  open = false;
  emit();
}

export function useWelcomeOpen() {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => open,
  );
}
