import streamDeck from "@elgato/streamdeck";
import { PrintAction } from "./actions/print.js";
import { ReloadAction } from "./actions/reload.js";
import { StartAction } from "./actions/start.js";
import { StatusAction } from "./actions/status.js";

// Kronos Flight for the Stream Deck: every key talks to the desktop app on this PC.
streamDeck.actions.registerAction(new PrintAction());
streamDeck.actions.registerAction(new ReloadAction());
streamDeck.actions.registerAction(new StatusAction());
streamDeck.actions.registerAction(new StartAction());
await streamDeck.connect();
