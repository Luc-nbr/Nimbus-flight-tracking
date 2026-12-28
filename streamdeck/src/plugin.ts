import streamDeck from "@elgato/streamdeck";
import { ControlAction } from "./actions/control.js";
import { PaChimeAction, PaLiveAction, PaMusicAction, PaPlayAction, PaRecordAction, PaReplayAction, PaResetAction, PaStopAction } from "./actions/pa.js";
import { PaVolumeAction } from "./actions/volume.js";
import { PrintAction } from "./actions/print.js";
import { ReloadAction } from "./actions/reload.js";
import { StartAction } from "./actions/start.js";
import { StatusAction } from "./actions/status.js";

// Kronos Flight for the Stream Deck: every key talks to the desktop app on this PC.
streamDeck.actions.registerAction(new PrintAction());
streamDeck.actions.registerAction(new ReloadAction());
streamDeck.actions.registerAction(new StatusAction());
streamDeck.actions.registerAction(new StartAction());
// The cabin PA.
streamDeck.actions.registerAction(new PaPlayAction());
streamDeck.actions.registerAction(new PaLiveAction());
streamDeck.actions.registerAction(new PaRecordAction());
streamDeck.actions.registerAction(new PaReplayAction());
streamDeck.actions.registerAction(new PaMusicAction());
streamDeck.actions.registerAction(new PaStopAction());
streamDeck.actions.registerAction(new PaChimeAction());
streamDeck.actions.registerAction(new PaResetAction());
streamDeck.actions.registerAction(new PaVolumeAction());
// Whatever the pilot chose for it on the Controls page.
streamDeck.actions.registerAction(new ControlAction());
await streamDeck.connect();
