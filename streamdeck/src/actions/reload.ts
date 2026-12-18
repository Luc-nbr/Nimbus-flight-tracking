import streamDeck, { action, SingletonAction, type KeyAction, type KeyDownEvent, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";

type NoSettings = Record<string, never>;
import { busyKey, messageKey, reloadKey } from "../keys.js";
import { KronosError, kronos, refreshStatus, watchStatus, type KronosStatus } from "../kronos.js";

/** Fetch the latest SimBrief plan and use it for this (or the next) flight. */
@action({ UUID: "com.kronosflight.flight.reload" })
export class ReloadAction extends SingletonAction<NoSettings> {
  private watchers = new Map<string, () => void>();
  private busy = new Set<string>();

  override onWillAppear(ev: WillAppearEvent<NoSettings>): void {
    if (!ev.action.isKey()) return;
    const key = ev.action;
    this.watchers.get(key.id)?.();
    this.watchers.set(key.id, watchStatus((s) => !this.busy.has(key.id) && this.draw(key, s)));
  }

  override onWillDisappear(ev: WillDisappearEvent<NoSettings>): void {
    this.watchers.get(ev.action.id)?.();
    this.watchers.delete(ev.action.id);
  }

  override async onKeyDown(ev: KeyDownEvent<NoSettings>): Promise<void> {
    const key = ev.action;
    if (this.busy.has(key.id)) return;
    this.busy.add(key.id);
    await key.setImage(busyKey("SIMBRIEF"));
    try {
      const r = await kronos.reloadSimbrief();
      await key.setImage(messageKey("LOADED", `${r.plan.origin}-${r.plan.destination}`, "good"));
      await key.showOk();
    } catch (e) {
      const err = e instanceof KronosError ? e : new KronosError(String(e), "FAILED");
      streamDeck.logger.warn(`SimBrief reload failed: ${err.message}`);
      await key.setImage(messageKey(err.short, "see Kronos Flight", "bad"));
      await key.showAlert();
    }
    setTimeout(() => {
      this.busy.delete(key.id);
      refreshStatus();
    }, 2_500);
  }

  private draw(key: KeyAction<NoSettings>, s: KronosStatus | null) {
    if (!s) return void key.setImage(reloadKey("SIMBRIEF", "open Kronos", "muted"));
    const route = s.plan ? `${s.plan.origin}-${s.plan.destination}` : "no plan yet";
    void key.setImage(reloadKey("SIMBRIEF", route, s.simbrief ? "accent" : "warn"));
  }
}
