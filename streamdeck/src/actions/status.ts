import { action, SingletonAction, type KeyDownEvent, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";
import { statusKey } from "../keys.js";
import { refreshStatus, watchStatus, type KronosStatus } from "../kronos.js";

const PHASES: Record<string, string> = {
  preflight: "PREFLIGHT",
  taxi_out: "TAXI OUT",
  takeoff: "TAKEOFF",
  climb: "CLIMB",
  cruise: "CRUISE",
  descent: "DESCENT",
  approach: "APPROACH",
  landing: "LANDING",
  taxi_in: "TAXI IN",
  arrived: "ARRIVED",
};

/** The flight at a glance: callsign, phase and route. */
@action({ UUID: "com.kronosflight.flight.status" })
export class StatusAction extends SingletonAction {
  private watchers = new Map<string, () => void>();

  override onWillAppear(ev: WillAppearEvent): void {
    if (!ev.action.isKey()) return;
    const key = ev.action;
    this.watchers.get(key.id)?.();
    this.watchers.set(key.id, watchStatus((s) => void key.setImage(draw(s))));
  }

  override onWillDisappear(ev: WillDisappearEvent): void {
    this.watchers.get(ev.action.id)?.();
    this.watchers.delete(ev.action.id);
  }

  override onKeyDown(_ev: KeyDownEvent): void {
    refreshStatus();
  }
}

function draw(s: KronosStatus | null): string {
  if (!s) return statusKey("KRONOS", "OFFLINE", "open the app", "muted");
  const p = s.plan;
  const callsign = p?.callsign || p?.flightNumber || "NO PLAN";
  const route = p ? `${p.origin}-${p.destination}` : s.simbrief ? "plan on SimBrief" : "link SimBrief";
  if (s.flying) return statusKey(callsign, PHASES[s.phase ?? ""] ?? "FLYING", route, "accent");
  return statusKey(callsign, s.sim ? "READY" : "NO SIM", route, s.sim ? "good" : "muted");
}
