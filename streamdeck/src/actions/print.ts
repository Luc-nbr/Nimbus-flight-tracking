import streamDeck, { action, SingletonAction, type KeyAction, type KeyDownEvent, type WillAppearEvent, type WillDisappearEvent, type DidReceiveSettingsEvent } from "@elgato/streamdeck";
import { busyKey, messageKey, printKey } from "../keys.js";
import { KronosError, kronos, watchStatus, type KronosStatus } from "../kronos.js";

type Settings = { doc?: string };

/** What each choice prints, as shown on the key. */
const LABELS: Record<string, [string, string]> = {
  phase: ["NEXT", "for this phase"],
  preflight: ["PREFLIGHT", "OFP + loadsheet"],
  departure: ["DEPARTURE", "ATIS + takeoff"],
  arrival: ["ARRIVAL", "ATIS + runways"],
  ofp: ["OFP", "summary"],
  loadsheet: ["LOADSHEET", "final"],
  "dep-atis": ["DEP ATIS", "departure"],
  takeoff: ["TAKEOFF", "performance"],
  "arr-atis": ["ARR ATIS", "arrival"],
  landing: ["RUNWAYS", "landing analysis"],
  all: ["ALL", "every paper"],
};
const PACK_LABEL = { preflight: "PREFLIGHT", departure: "DEPARTURE", arrival: "ARRIVAL" } as const;

const docOf = (s: Settings) => (s.doc && LABELS[s.doc] ? s.doc : "phase");

/** Print flight papers from the latest SimBrief plan on the receipt printer. */
@action({ UUID: "com.kronosflight.flight.print" })
export class PrintAction extends SingletonAction<Settings> {
  private watchers = new Map<string, () => void>();
  private busy = new Set<string>();
  private status: KronosStatus | null = null;

  override onWillAppear(ev: WillAppearEvent<Settings>): void {
    if (!ev.action.isKey()) return;
    const key = ev.action;
    this.draw(key, ev.payload.settings);
    // "Next" shows which papers that are, so it follows the flight.
    this.watchers.get(key.id)?.();
    this.watchers.set(
      key.id,
      watchStatus((s) => {
        this.status = s;
        if (!this.busy.has(key.id)) void key.getSettings().then((settings) => this.draw(key, settings));
      }),
    );
  }

  override onWillDisappear(ev: WillDisappearEvent<Settings>): void {
    this.watchers.get(ev.action.id)?.();
    this.watchers.delete(ev.action.id);
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<Settings>): void {
    if (ev.action.isKey()) this.draw(ev.action, ev.payload.settings);
  }

  override async onKeyDown(ev: KeyDownEvent<Settings>): Promise<void> {
    const key = ev.action;
    if (this.busy.has(key.id)) return;
    const doc = docOf(ev.payload.settings);
    this.busy.add(key.id);
    await key.setImage(busyKey("PRINTING"));
    try {
      const r = await kronos.print(doc);
      streamDeck.logger.info(`Printed ${r.printed.join(", ")} for ${r.flight}`);
      await key.setImage(messageKey("PRINTED", r.flight.split(" ")[0] ?? "", "good"));
      await key.showOk();
    } catch (e) {
      const err = e instanceof KronosError ? e : new KronosError(String(e), "FAILED");
      streamDeck.logger.warn(`Print ${doc} failed: ${err.message}`);
      await key.setImage(messageKey(err.short, "see Kronos Flight", "bad"));
      await key.showAlert();
    }
    setTimeout(() => {
      this.busy.delete(key.id);
      this.draw(key, ev.payload.settings);
    }, 2_500);
  }

  private draw(key: KeyAction<Settings>, settings: Settings) {
    const doc = docOf(settings);
    const [label, sub] = LABELS[doc]!;
    if (!this.status) return void key.setImage(printKey(label, doc === "phase" ? "open Kronos" : sub, "muted"));
    if (doc === "phase") return void key.setImage(printKey(PACK_LABEL[this.status.nextPack], "papers", this.status.printer.ready ? "accent" : "warn"));
    void key.setImage(printKey(label, sub, this.status.printer.ready ? "accent" : "warn"));
  }
}
