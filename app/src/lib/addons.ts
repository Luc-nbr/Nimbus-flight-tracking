// Add-ons for MSFS: which are on, presets, and getting a flight ready in the
// simulator. The desktop side does the work (src-tauri/src/addons.rs).
import { invoke } from "./log";
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import { scanScenery } from "./scenery";
import { hasTracker, tracker } from "./tracker";

/** Mirrors nimbus_core::addons (camelCase over the bridge). */
export interface Addon {
  path: string;
  name: string;
  title: string;
  creator: string;
  version: string;
  kind: "aircraft" | "livery" | "scenery" | "other";
  /** The folders it is in below the library, "Aircraft/PMDG 737-800". */
  group: string;
  /** The Community folders it is on in. */
  onIn: string[];
  /** Kronos Flight can switch it. Otherwise another program put it in Community. */
  library: boolean;
  /** Without its list of files the simulator does not load it. */
  noLayout: boolean;
}

export interface AddonsState {
  addons: Addon[];
  broken: { path: string; name: string; target: string }[];
  communities: { path: string; sim: string | null }[];
  presets: Record<string, string[]>;
  always: string[];
  /** Switched on by Start: off again when the simulator closes. */
  forFlight: { path: string; community: string }[];
  /** The Community folder add-ons are switched on in. */
  community: string | null;
  /** The simulator only reads its add-ons when it starts. */
  simRuns: boolean;
  failed: { name: string; reason: string }[];
}

export type PresetMode = "only" | "add" | "remove";

interface Store {
  state: AddonsState | null;
  busy: boolean;
  error: string | null;
}

let current: Store = { state: null, busy: false, error: null };
const subs = new Set<() => void>();
const set = (next: Partial<Store>) => {
  current = { ...current, ...next };
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};
export const useAddons = () => useSyncExternalStore(subscribe, () => current);

export const addonTitle = (a: Addon) => a.title || a.name;
export const isOn = (a: Addon, s: AddonsState) => (a.library && s.community ? a.onIn.includes(s.community) : a.onIn.length > 0);

/** Runs one request at a time, in order, and shows its result. True when it worked. */
let queue: Promise<unknown> = Promise.resolve();
function run(command: string, args: Record<string, unknown> = {}, changes = false): Promise<boolean> {
  const next = queue.then(async () => {
    set({ busy: true, error: null });
    try {
      set({ state: await invoke<AddonsState>(command, args) });
      // The gold airports on the map follow what the simulator loads.
      if (changes) void scanScenery();
      return true;
    } catch (e) {
      set({ error: String(e) });
      return false;
    } finally {
      set({ busy: false });
    }
  });
  queue = next;
  return next;
}

export const loadAddons = () => run("addons_state");
export const switchAddons = (on: string[], off: string[]) => run("addons_switch", { on, off }, true);
export const setCommunity = (path: string) => run("addons_community", { path });
export const setAlways = (paths: string[], always: boolean) => run("addons_always", { paths, always });
/** What Start switched on stays on. */
export const keepForFlight = () => run("addons_keep");
export const savePreset = (name: string) => run("addons_preset_save", { name });
export const renamePreset = (from: string, to: string) => run("addons_preset_rename", { from, to });
export const deletePreset = (name: string) => run("addons_preset_delete", { name });
export const applyPreset = (name: string, mode: PresetMode) => run("addons_preset_apply", { name, mode }, true);
export const removeBroken = (paths: string[]) => run("addons_remove_broken", { paths });
// The simulator closed: the add-ons of the flight went off.
if (hasTracker) void listen("addons-changed", () => (void loadAddons(), void scanScenery()));
export const openAddon = (path: string) => invoke<void>("addons_open", { path });

// ---------------------------------------------------------------------------
// A flight in the simulator

export interface HangarAircraft {
  title: string;
  maker: string;
  /** Who builds the real one, where the add-on says so. */
  builder: string;
  /** Its type as flight plans have it, "B738", where the add-on says so. */
  icao: string;
  model: string;
  variation: string;
  family: string;
  /** The family it is a repaint of, in the older kind of add-on. */
  base: string;
  /** What it is made of: a livery may need some of it. */
  tags: string[];
  tail: string;
  /** A picture of it on this PC (flightImage). */
  image: string | null;
  addon: string;
}
export interface HangarLivery {
  name: string;
  folder: string;
  family: string;
  tail: string;
  airline: string;
  /** The parts it is painted for, by their tags. */
  needs: string[];
  image: string | null;
  addon: string;
}
export interface FlightChoices {
  /** Read from the pilot's add-ons, on or off. */
  aircraft: HangarAircraft[];
  liveries: HangarLivery[];
  /** The simulator's own list, from the last time it ran. */
  models: { aircraft: string; livery: string }[];
}
export interface Stand {
  name: string;
  kind: string;
  /** Metres east and north of the airport's own position. */
  x: number;
  y: number;
  heading: number;
  radiusM: number;
  latitude: number;
  longitude: number;
}
/** The airport from above, in the same metres. */
export interface Ground {
  runways: { x: number; y: number; heading: number; length: number; width: number; names: [string, string] }[];
  /** From x, y to x, y, and the width. */
  taxiways: [number, number, number, number, number][];
  roads: [number, number, number, number][];
  names: [string, number, number][];
  /** Only from the open map (lib/stands): the edges of the aprons and the terminals. */
  aprons?: [number, number][][];
  terminals?: [number, number][][];
}
export interface Places {
  stands: Stand[];
  runways: { name: string }[];
  ground: Ground;
}
/** What it is like when the flight starts: empty is live weather, and the time it is now. */
export interface Conditions {
  /** One of the simulator's own presets, "ScatteredClouds". */
  weather: string | null;
  /** By the clock at the airport: "2026-06-13" and the minutes since midnight. */
  at: { date: string; minutes: number } | null;
}
export interface FlightRequest {
  aircraft: string;
  livery: string;
  tail: string;
  airport: string;
  /** `near`: where the stand is, when its name comes from another map than the simulator's. */
  start: { runway: boolean; name: string; near?: [number, number] } | null;
  needs: string[];
  conditions: Conditions;
}

export const flightChoices = () => invoke<FlightChoices>("flight_choices");
/** MSFS told which aircraft it has. Gives back how to stop listening. */
export function onModels(f: () => void): () => void {
  const stop = listen("models-changed", f);
  return () => void stop.then((s) => s());
}
export const flightImage = (path: string) => invoke<ArrayBuffer>("flight_image", { path });
/** Keep the ground plans of these airports, while the simulator runs to ask it. */
export const preloadPlaces = (icaos: string[]) => invoke<number>("flight_preload", { icaos });
export const flightPlaces = (icao: string) => invoke<Places | null>("flight_places", { icao });
export const flightNeeds = (aircraft: string, livery: string | null) => invoke<string[]>("flight_needs", { aircraft, livery });

export interface PlaneChoice {
  title: string;
  /** "Boeing 737-800 | PAX | BW". */
  detail: string;
  /** From the pilot's add-ons; the others come with the simulator. */
  own: boolean;
}

/** The pilot's own aircraft, then the simulator's. */
export function planes(c: FlightChoices): PlaneChoice[] {
  const own = new Set(c.aircraft.map((a) => a.title));
  const rest = [...new Set(c.models.map((m) => m.aircraft))].filter((t) => !own.has(t)).sort((a, b) => a.localeCompare(b));
  return [
    ...c.aircraft.map((a) => ({ title: a.title, detail: [a.maker, a.model, a.variation].filter(Boolean).join(" "), own: true })),
    ...rest.map((title) => ({ title, detail: "", own: false })),
  ];
}

/** A livery may be painted for the shape, the engines or the winglets of some versions only. */
export const liveryFits = (l: HangarLivery, a: HangarAircraft) => l.family === a.family && (!a.tags.length || l.needs.every((n) => a.tags.includes(n)));

/**
 * How many liveries the simulator has besides the ones in the pilot's add-ons.
 * They cannot be asked for: a flight file names a livery by its folder, which
 * is not known for what the simulator streams.
 */
export function otherLiveries(c: FlightChoices, title: string): number {
  const own = new Set(c.liveries.map((l) => l.name));
  return new Set(c.models.filter((m) => m.aircraft === title && m.livery && !own.has(m.livery)).map((m) => m.livery)).size;
}

export type StartStep = "addons" | "simulator" | "menu" | "flight";
export interface Preparing {
  /** Where the flight leaves from. */
  airport: string;
  step: StartStep | "ready" | "failed";
  since: number;
  /** "stand G 12", once ready. */
  place?: string;
  missing?: string | null;
  /** Add-ons that could not be switched on. */
  without?: { name: string; reason: string }[];
  error?: string;
  about?: FlightAddons;
}

/** What a flight does with the add-ons, to show the pilot. */
export interface FlightAddons {
  /** Goes on for this flight, and what was on already. */
  on: { label: string; name: string }[];
  already: { label: string; name: string }[];
  /** What the pilot does not have, and what is used in its place. */
  gaps: { title: string; text: string }[];
}

// Kept here, not in the page: it goes on while the pilot looks at something else.
let preparing: Preparing | null = null;
const startSubs = new Set<() => void>();
const setPreparing = (p: Preparing | null) => {
  preparing = p;
  startSubs.forEach((f) => f());
};
export const usePreparing = () =>
  useSyncExternalStore(
    (f) => (startSubs.add(f), () => void startSubs.delete(f)),
    () => preparing,
  );
export const clearPreparing = () => setPreparing(null);
export const cancelPreparing = () => invoke<void>("flight_start_cancel");

/** `record`: the flight goes into the logbook. Otherwise Kronos Flight only gets it ready. */
export async function prepareFlight({ conditions: { weather, at }, ...rest }: FlightRequest, record = true, about?: FlightAddons) {
  const { airport } = rest;
  const [year, month, day] = (at?.date ?? "").split("-").map(Number);
  const flight = { ...rest, conditions: { weather, when: at ? { year, month, day, hours: Math.floor(at.minutes / 60), minutes: at.minutes % 60 } : null } };
  const since = Date.now();
  setPreparing({ step: "addons", airport, since, about });
  let stop: (() => void) | undefined;
  try {
    await tracker.holdRecording(!record);
    stop = await listen<StartStep>("msfs-start", (e) => setPreparing({ step: e.payload, airport, since, about }));
    const ready = await invoke<Pick<Preparing, "place" | "missing" | "without"> | null>("flight_start", { flight });
    setPreparing(ready ? { step: "ready", airport, since, ...ready } : null);
    // Only now: in the menu of the simulator there is no flight to record yet. It may have started by itself.
    if (ready && record) await tracker.startFlight().catch(() => {});
    if (!ready) await tracker.holdRecording(false);
  } catch (e) {
    void tracker.holdRecording(false).catch(() => {});
    setPreparing({ step: "failed", airport, since, error: String(e) });
  } finally {
    stop?.();
    void loadAddons();
    void scanScenery();
  }
}
