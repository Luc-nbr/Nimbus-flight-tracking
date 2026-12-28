import streamDeck, {
  action,
  SingletonAction,
  type DialDownEvent,
  type DialRotateEvent,
  type DialUpEvent,
  type DidReceiveSettingsEvent,
  type KeyDownEvent,
  type KeyUpEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import { controlKey, dialIcon } from "../keys.js";
import { KronosError, kronos } from "../kronos.js";

/** `name` is what the key is called on the Controls page; it is made up once, so that every key has its own. */
type ControlSettings = { name?: string; label?: string; text?: string };

type Shown = WillAppearEvent<ControlSettings>["action"];

interface Key {
  action: Shown;
  settings: ControlSettings;
  /** What it shows now, so that it is only drawn when that changes. */
  drawn: string;
  alertUntil: number;
}

/** How often the text on a key is asked for. */
const LOOK_MS = 300;

/** A key or dial that does what the pilot chose for it on the Controls page of Kronos Flight. */
@action({ UUID: "com.kronosflight.flight.control" })
export class ControlAction extends SingletonAction<ControlSettings> {
  private keys = new Map<string, Key>();
  private timer: NodeJS.Timeout | null = null;
  private looking = false;

  override async onWillAppear(ev: WillAppearEvent<ControlSettings>): Promise<void> {
    const settings = { ...ev.payload.settings };
    if (!settings.name?.trim()) {
      settings.name = `${ev.action.isDial() ? "Dial" : "Key"} ${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      await ev.action.setSettings(settings);
    }
    const key: Key = { action: ev.action, settings, drawn: "", alertUntil: 0 };
    this.keys.set(ev.action.id, key);
    this.draw(key, "");
    this.timer ??= setInterval(() => void this.look(), LOOK_MS);
  }

  override onWillDisappear(ev: WillDisappearEvent<ControlSettings>): void {
    this.keys.delete(ev.action.id);
    if (!this.keys.size && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<ControlSettings>): void {
    const key = this.keys.get(ev.action.id);
    if (!key) return;
    key.settings = ev.payload.settings;
    this.draw(key, "");
  }

  override onKeyDown(ev: KeyDownEvent<ControlSettings>): Promise<void> {
    return this.send(ev.action.id, (name) => kronos.press(name, true));
  }

  override onKeyUp(ev: KeyUpEvent<ControlSettings>): Promise<void> {
    return this.send(ev.action.id, (name) => kronos.press(name, false));
  }

  override onDialDown(ev: DialDownEvent<ControlSettings>): Promise<void> {
    return this.send(ev.action.id, (name) => kronos.press(`${name} push`, true));
  }

  override onDialUp(ev: DialUpEvent<ControlSettings>): Promise<void> {
    return this.send(ev.action.id, (name) => kronos.press(`${name} push`, false));
  }

  override onDialRotate(ev: DialRotateEvent<ControlSettings>): Promise<void> {
    return this.send(ev.action.id, (name) => kronos.turn(name, ev.payload.ticks));
  }

  private async send(id: string, what: (name: string) => Promise<unknown>): Promise<void> {
    const key = this.keys.get(id);
    const name = key?.settings.name?.trim();
    if (!key || !name) return;
    try {
      await what(name);
    } catch (e) {
      const err = e instanceof KronosError ? e : new KronosError(String(e), "FAILED");
      streamDeck.logger.warn(`Control ${name} failed: ${err.message}`);
      this.draw(key, err.short);
      key.alertUntil = Date.now() + 2_500;
      if (key.action.isKey() || key.action.isDial()) void key.action.showAlert();
    }
  }

  /** Fill in the texts with values of the aircraft: "{altitude}". */
  private async look(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    try {
      for (const key of [...this.keys.values()]) {
        const text = key.settings.text?.trim();
        if (key.alertUntil > Date.now()) continue;
        if (!text) this.draw(key, "");
        else this.draw(key, text.includes("{") ? (await kronos.text(text)).text : text);
      }
    } catch (e) {
      const short = e instanceof KronosError ? e.short : "FAILED";
      for (const key of this.keys.values()) if (key.settings.text?.includes("{") && key.alertUntil <= Date.now()) this.draw(key, short);
    } finally {
      this.looking = false;
    }
  }

  private draw(key: Key, value: string) {
    const label = key.settings.label?.trim() || key.settings.name?.trim() || "Kronos";
    const now = `${label}\n${value}`;
    if (now === key.drawn) return;
    key.drawn = now;
    if (key.action.isDial()) void key.action.setFeedback({ title: label, icon: dialIcon("dial", "accent"), value });
    else if (key.action.isKey()) void key.action.setImage(controlKey(label, value));
  }
}
