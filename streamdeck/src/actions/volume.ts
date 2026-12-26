import streamDeck, {
  action,
  SingletonAction,
  type DialAction,
  type DialDownEvent,
  type DialRotateEvent,
  type DidReceiveSettingsEvent,
  type TouchTapEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import { dialIcon } from "../keys.js";
import { KronosError, kronos, refreshPa, watchPa, type PaState } from "../kronos.js";

/** Percent per click of the dial, and the most the PA goes to. */
const STEP = 5;
const MAX = 150;
/** How long the dial goes before what the app reports, which may be a second old. */
const SETTLE_MS = 1_500;

type VolumeSettings = { what?: string };

interface Dial {
  action: DialAction<VolumeSettings>;
  music: boolean;
  unwatch: () => void;
  /** The volume just dialled, until the app reports it. */
  target: number | null;
  turnedAt: number;
  sending: boolean;
  alertUntil: number;
}

/** A dial of the Stream Deck +: turn for the volume of the PA or the boarding music, press to mute it or switch it on and off. */
@action({ UUID: "com.kronosflight.flight.pa-volume" })
export class PaVolumeAction extends SingletonAction<VolumeSettings> {
  private dials = new Map<string, Dial>();
  private pa: PaState | null = null;
  private error: KronosError | null = null;

  override onWillAppear(ev: WillAppearEvent<VolumeSettings>): void {
    if (!ev.action.isDial()) return;
    this.dials.get(ev.action.id)?.unwatch();
    const dial: Dial = { action: ev.action, music: false, unwatch: () => undefined, target: null, turnedAt: 0, sending: false, alertUntil: 0 };
    this.dials.set(ev.action.id, dial);
    this.use(dial, ev.payload.settings);
    dial.unwatch = watchPa((s, e) => {
      this.pa = s;
      this.error = e;
      if (!dial.sending && (Date.now() - dial.turnedAt > SETTLE_MS || dial.target === this.reported(dial))) dial.target = null;
      this.draw(dial);
    });
  }

  override onWillDisappear(ev: WillDisappearEvent<VolumeSettings>): void {
    this.dials.get(ev.action.id)?.unwatch();
    this.dials.delete(ev.action.id);
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<VolumeSettings>): void {
    const dial = this.dials.get(ev.action.id);
    if (!dial) return;
    dial.target = null;
    this.use(dial, ev.payload.settings);
    this.draw(dial);
  }

  override async onDialRotate(ev: DialRotateEvent<VolumeSettings>): Promise<void> {
    const dial = this.dials.get(ev.action.id);
    if (!dial) return;
    const from = dial.target ?? this.reported(dial);
    if (from === undefined) return this.draw(dial);
    dial.target = Math.min(MAX, Math.max(0, (Math.round(from / STEP) + ev.payload.ticks) * STEP));
    dial.turnedAt = Date.now();
    this.draw(dial);
    await this.sendVolume(dial);
  }

  override onDialDown(ev: DialDownEvent<VolumeSettings>): Promise<void> {
    return this.press(ev.action.id);
  }

  override onTouchTap(ev: TouchTapEvent<VolumeSettings>): Promise<void> {
    return this.press(ev.action.id);
  }

  private use(dial: Dial, settings: VolumeSettings) {
    dial.music = settings.what === "music";
    const press = dial.music ? "Music on / off" : "Mute";
    void dial.action.setTriggerDescription({ rotate: dial.music ? "Music volume" : "PA volume", push: press, touch: press });
  }

  /** The volume the app reported; undefined when it does not run or is too old. */
  private reported(dial: Dial): number | undefined {
    return dial.music ? this.pa?.musicVolume : this.pa?.volume;
  }

  /** One request at a time, always for the last value: a fast turn does not queue up. */
  private async sendVolume(dial: Dial): Promise<void> {
    if (dial.sending) return;
    dial.sending = true;
    try {
      for (let sent: number | null = null; dial.target !== null && dial.target !== sent; ) {
        sent = dial.target;
        await kronos.pa(`${dial.music ? "music-volume" : "volume"}/${sent}`);
      }
      refreshPa();
    } catch (e) {
      this.failed(dial, e);
    } finally {
      dial.sending = false;
    }
  }

  private async press(id: string): Promise<void> {
    const dial = this.dials.get(id);
    if (!dial) return;
    try {
      await kronos.pa(dial.music ? "music" : "mute");
      dial.target = null;
      refreshPa();
    } catch (e) {
      this.failed(dial, e);
    }
  }

  private failed(dial: Dial, e: unknown) {
    const err = e instanceof KronosError ? e : new KronosError(String(e), "FAILED");
    streamDeck.logger.warn(`PA volume failed: ${err.message}`);
    dial.target = null;
    this.show(dial, err.short, 0, false);
    dial.alertUntil = Date.now() + 2_500;
    void dial.action.showAlert();
  }

  private draw(dial: Dial) {
    if (dial.alertUntil > Date.now()) return;
    const volume = dial.target ?? this.reported(dial);
    if (volume === undefined) return this.show(dial, this.pa ? "UPDATE APP" : (this.error?.short ?? "OPEN APP"), 0, false);
    // Turning the dial ends a mute, as in the app.
    const muted = !dial.music && dial.target === null && this.pa?.muted === true;
    this.show(dial, muted ? "MUTED" : `${volume}%`, volume, dial.music ? this.pa?.music === true : !muted);
  }

  private show(dial: Dial, value: string, volume: number, on: boolean) {
    const glyph = dial.music ? "music" : on ? "speaker" : "muted";
    void dial.action.setFeedback({
      title: dial.music ? "Boarding music" : "Cabin PA",
      icon: dialIcon(glyph, on ? "accent" : "muted"),
      value,
      indicator: { value: Math.round((volume / MAX) * 100) },
    });
  }
}
