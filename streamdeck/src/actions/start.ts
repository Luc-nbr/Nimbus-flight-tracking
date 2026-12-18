import streamDeck, { action, SingletonAction, type KeyAction, type KeyDownEvent, type WillAppearEvent, type WillDisappearEvent } from "@elgato/streamdeck";

type NoSettings = Record<string, never>;
import { busyKey, messageKey, startKey } from "../keys.js";
import { KronosError, kronos, refreshStatus, watchStatus, type KronosStatus } from "../kronos.js";

/** Start the flight now, at the aircraft's position. */
@action({ UUID: "com.kronosflight.flight.start" })
export class StartAction extends SingletonAction<NoSettings> {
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
    await key.setImage(busyKey("STARTING"));
    try {
      await kronos.startFlight();
      await key.setImage(messageKey("STARTED", "have a good flight", "good"));
      await key.showOk();
    } catch (e) {
      const err = e instanceof KronosError ? e : new KronosError(String(e), "FAILED");
      streamDeck.logger.warn(`Start flight failed: ${err.message}`);
      await key.setImage(messageKey(err.short, "see Kronos Flight", "bad"));
      await key.showAlert();
    }
    setTimeout(() => {
      this.busy.delete(key.id);
      refreshStatus();
    }, 2_500);
  }

  private draw(key: KeyAction<NoSettings>, s: KronosStatus | null) {
    if (!s) return void key.setImage(startKey("START", "open Kronos", "muted"));
    if (s.flying) return void key.setImage(startKey("FLYING", "flight started", "good"));
    void key.setImage(startKey("START", s.sim ? "flight" : "no simulator", s.sim ? "accent" : "muted"));
  }
}
