import { useSyncExternalStore } from "react";
import { getPrefs } from "./prefs";
import { onTrackerStatus } from "./tracker";

/**
 * Whether the camera of the map flies along with your own aircraft. Kept for
 * the whole app: the blue aircraft (shell/OwnFlight) is on every screen, the
 * camera itself is the map's (map/useFlyAlong).
 */
interface FlyAlong {
  on: boolean;
  /** Counts up with every press: also when it is on, the camera goes back to the aircraft. */
  press: number;
}

let state: FlyAlong = { on: false, press: 0 };
const subs = new Set<() => void>();
const set = (next: FlyAlong) => {
  state = next;
  subs.forEach((f) => f());
};

export const startFlyAlong = () => set({ on: true, press: state.press + 1 });
export const stopFlyAlong = () => state.on && set({ ...state, on: false });

export const useFlyAlongState = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
    () => state,
  );

// Every flight starts the way the pilot wants it (Settings, Preferences).
let flight: string | null = null;
onTrackerStatus((s) => {
  const id = s?.flight?.id ?? null;
  if (id === flight) return;
  flight = id;
  if (id && getPrefs().chaseCam) startFlyAlong();
  else stopFlyAlong();
});
