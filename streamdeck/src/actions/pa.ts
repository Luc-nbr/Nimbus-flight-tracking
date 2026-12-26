import streamDeck, {
  action,
  SingletonAction,
  type DidReceiveSettingsEvent,
  type KeyAction,
  type KeyDownEvent,
  type KeyUpEvent,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";
import { paKey, type PaGlyph, type Tone } from "../keys.js";
import { KronosError, kronos, refreshPa, watchPa, type PaState } from "../kronos.js";

/** What a key shows: glyph, two lines, colour, and whether it is lit. */
type Face = [PaGlyph, string, string, Tone, boolean?];

const clock = (since: number | null) => {
  const s = since ? Math.max(0, Math.floor((Date.now() - since) / 1000)) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * A cabin PA key: follows the PA's state (polled every second while visible),
 * and sends its command when pressed.
 */
type NoSettings = Record<string, never>;

abstract class PaAction<S extends Record<string, string | undefined> = NoSettings> extends SingletonAction<S> {
  private watchers = new Map<string, () => void>();
  private settings = new Map<string, S>();
  private alertUntil = new Map<string, number>();
  protected pa: PaState | null = null;
  protected error: KronosError | null = null;

  /** The key face for this state. */
  protected abstract face(s: PaState, settings: S): Face;
  /** The command to send on a press, or null for none. */
  protected abstract command(s: PaState | null, settings: S): string | null;
  protected abstract idle: Face;

  override onWillAppear(ev: WillAppearEvent<S>): void {
    if (!ev.action.isKey()) return;
    const key = ev.action;
    this.settings.set(key.id, ev.payload.settings);
    this.watchers.get(key.id)?.();
    this.watchers.set(
      key.id,
      watchPa((s, e) => {
        this.pa = s;
        this.error = e;
        this.draw(key);
      }),
    );
  }

  override onWillDisappear(ev: WillDisappearEvent<S>): void {
    this.watchers.get(ev.action.id)?.();
    this.watchers.delete(ev.action.id);
    this.settings.delete(ev.action.id);
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<S>): void {
    if (!ev.action.isKey()) return;
    this.settings.set(ev.action.id, ev.payload.settings);
    this.draw(ev.action);
  }

  override async onKeyDown(ev: KeyDownEvent<S>): Promise<void> {
    const command = this.command(this.pa, ev.payload.settings);
    if (command) await this.send(ev.action, command);
  }

  protected async send(key: KeyAction<S>, command: string): Promise<boolean> {
    try {
      await kronos.pa(command);
      refreshPa();
      return true;
    } catch (e) {
      const err = e instanceof KronosError ? e : new KronosError(String(e), "FAILED");
      streamDeck.logger.warn(`PA ${command} failed: ${err.message}`);
      this.alertUntil.set(key.id, Date.now() + 2_500);
      const [glyph] = this.idle;
      await key.setImage(paKey(glyph, err.short, "see Kronos Flight", "bad"));
      await key.showAlert();
      return false;
    }
  }

  protected draw(key: KeyAction<S>): void {
    if ((this.alertUntil.get(key.id) ?? 0) > Date.now()) return;
    const [glyph, top] = this.idle;
    if (!this.pa) {
      const short = this.error?.short ?? "OPEN APP";
      return void key.setImage(paKey(glyph, top, short === "OPEN APP" ? "open Kronos" : short.toLowerCase(), "muted"));
    }
    const [g, t, b, tone, lit] = this.face(this.pa, this.settings.get(key.id) ?? ({} as S));
    void key.setImage(paKey(g, t, b, tone, lit));
  }
}

/** Live PA: talk through the cabin speakers while the key is held. */
@action({ UUID: "com.kronosflight.flight.pa-live" })
export class PaLiveAction extends PaAction {
  protected idle: Face = ["mic", "LIVE PA", "hold to talk", "accent"];
  private held = new Set<string>();

  protected face(s: PaState): Face {
    if (s.recording === "ptt") return ["mic", "ON AIR", clock(s.recordingSince), "bad", true];
    if (s.recording === "rec") return ["mic", "LIVE PA", "recordingâ€¦", "muted"];
    return this.idle;
  }

  protected command() {
    return null;
  }

  override async onKeyDown(ev: KeyDownEvent<NoSettings>): Promise<void> {
    this.held.add(ev.action.id);
    await ev.action.setImage(paKey("mic", "ON AIR", "0:00", "bad", true));
    if (!(await this.send(ev.action, "ptt-down"))) this.held.delete(ev.action.id);
  }

  override async onKeyUp(ev: KeyUpEvent<NoSettings>): Promise<void> {
    if (!this.held.delete(ev.action.id)) return;
    await this.send(ev.action, "ptt-up");
  }

  override onWillDisappear(ev: WillDisappearEvent<NoSettings>): void {
    // A page switch while talking: stop talking.
    if (this.held.delete(ev.action.id)) void kronos.pa("ptt-up").catch(() => undefined);
    super.onWillDisappear(ev);
  }
}

/** Record an announcement (start / stop); the take is kept for instant replay. */
@action({ UUID: "com.kronosflight.flight.pa-record" })
export class PaRecordAction extends PaAction {
  protected idle: Face = ["rec", "RECORD", "start", "accent"];

  protected face(s: PaState): Face {
    if (s.recording === "rec") return ["rec", "REC", clock(s.recordingSince), "bad", true];
    if (s.recording === "ptt") return ["rec", "RECORD", "live PA on", "muted"];
    if (s.take != null) return ["rec", "RECORD", `take ${s.take.toFixed(1)} s`, "accent"];
    return this.idle;
  }

  protected command(s: PaState | null) {
    return s?.recording === "ptt" ? null : "record";
  }
}

/** Play the last recording through the PA. */
@action({ UUID: "com.kronosflight.flight.pa-replay" })
export class PaReplayAction extends PaAction {
  protected idle: Face = ["replay", "REPLAY", "last recording", "accent"];

  protected face(s: PaState): Face {
    if (s.take == null) return ["replay", "REPLAY", "no recording", "muted"];
    if (s.playing === "") return ["replay", "REPLAY", "playing", "accent", true];
    return ["replay", "REPLAY", `${s.take.toFixed(1)} s`, "accent"];
  }

  protected command(s: PaState | null) {
    return s && s.take == null ? null : "replay";
  }
}

/** Boarding music on or off. */
@action({ UUID: "com.kronosflight.flight.pa-music" })
export class PaMusicAction extends PaAction {
  protected idle: Face = ["music", "MUSIC", "boarding", "accent"];

  protected face(s: PaState): Face {
    if (s.music == null) return ["music", "MUSIC", s.music === null ? "add music" : "update app", "muted"];
    return s.music ? ["music", "MUSIC", "playing", "accent", true] : this.idle;
  }

  protected command() {
    return "music";
  }
}

/** Stop every announcement, now and in the queue; when nobody speaks, the boarding music. */
@action({ UUID: "com.kronosflight.flight.pa-stop" })
export class PaStopAction extends PaAction {
  protected idle: Face = ["stop", "STOP", "all sounds", "accent"];

  protected face(s: PaState): Face {
    if (s.playing !== null) return ["stop", "STOP", "playing", "warn", true];
    if (s.music) return ["stop", "STOP", "music", "warn", true];
    return ["stop", "STOP", "quiet", "muted"];
  }

  protected command() {
    return "stop";
  }
}

/** The cabin chime (ding dong). */
@action({ UUID: "com.kronosflight.flight.pa-chime" })
export class PaChimeAction extends PaAction {
  protected idle: Face = ["chime", "CHIME", "ding dong", "accent"];

  protected face(): Face {
    return this.idle;
  }

  protected command() {
    return "chime";
  }
}

/** New flight: every announcement is armed again. */
@action({ UUID: "com.kronosflight.flight.pa-reset" })
export class PaResetAction extends PaAction {
  protected idle: Face = ["reset", "NEW FLIGHT", "re-arm all", "accent"];

  protected face(s: PaState): Face {
    const played = s.phases.filter((p) => p.fired).length;
    return ["reset", "NEW FLIGHT", played ? `${played} played` : "all armed", played ? "accent" : "muted"];
  }

  protected command() {
    return "reset";
  }
}

/** Short names for the keys, by phase. */
const SHORT: Record<string, string> = {
  boarding: "BOARDING",
  doors_closed: "DOORS",
  pushback: "PUSHBACK",
  engine_start: "ENGINES",
  taxi_out: "SAFETY",
  before_takeoff: "SEATS",
  takeoff: "TAKEOFF",
  climb_10000: "10K CLIMB",
  seatbelt_off: "BELTS OFF",
  cruise: "CRUISE",
  top_of_descent: "DESCENT",
  seatbelt_on: "BELTS ON",
  descent_10000: "10K DESC",
  approach: "APPROACH",
  landing: "TOUCHDOWN",
  taxi_in: "WELCOME",
  arrival: "GATE",
};

type PlaySettings = { phase?: string };
const phaseOf = (s: PlaySettings) => (s.phase && SHORT[s.phase] ? s.phase : "boarding");

/** Play one announcement now; again while it plays to stop it. */
@action({ UUID: "com.kronosflight.flight.pa-play" })
export class PaPlayAction extends PaAction<PlaySettings> {
  protected idle: Face = ["speaker", "ANNOUNCE", "choose one", "accent"];

  protected face(s: PaState, settings: PlaySettings): Face {
    const id = phaseOf(settings);
    const name = SHORT[id]!;
    const phase = s.phases.find((p) => p.id === id);
    if (!phase) return ["speaker", name, "unknown", "muted"];
    if (s.playing === id) return ["speaker", name, "playing", "accent", true];
    if (!phase.sounds) return ["speaker", name, "no sound", "muted"];
    return ["speaker", name, phase.fired ? "played" : "announce", phase.fired ? "good" : "accent"];
  }

  protected command(s: PaState | null, settings: PlaySettings) {
    const id = phaseOf(settings);
    return s?.playing === id ? "stop" : `play/${id}`;
  }

  protected override draw(key: KeyAction<PlaySettings>) {
    // Before the app answers, still show which announcement the key plays.
    if (!this.pa) {
      void key.getSettings().then((settings) => {
        const short = this.error?.short ?? "OPEN APP";
        void key.setImage(paKey("speaker", SHORT[phaseOf(settings)]!, short === "OPEN APP" ? "open Kronos" : short.toLowerCase(), "muted"));
      });
      return;
    }
    super.draw(key);
  }
}
