// The sceneries installed on this PC, per airport. The desktop side searches the
// Community folders and the Addons Linker library (crates/nimbus-core/scenery);
// here the ICAO codes it found are matched with the airports we know.
import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { getPrefs } from "./prefs";
import type { Airport } from "./queries";
import { supabase } from "./supabase";
import { hasTracker } from "./tracker";

/** Mirrors nimbus_core::scenery (camelCase over the bridge). */
export interface SceneryFolder {
  path: string;
  /** A Community folder (the simulator loads what is in it), or a library such as Addons Linker's. */
  kind: "community" | "library";
  /** The simulator it belongs to ("MSFS 2024"), when known. */
  sim: string | null;
  /** Added by the pilot. */
  custom: boolean;
  /** Switched off by the pilot: not searched. */
  off: boolean;
  exists: boolean;
}

export interface SceneryPackage {
  path: string;
  name: string;
  title: string;
  creator: string;
  version: string;
  /** ICAO codes in its name, and in its scenery files. */
  named: string[];
  found: string[];
  /** In a Community folder, so the simulator loads it. */
  active: boolean;
  sims: string[];
  image: string | null;
}

interface State {
  folders: SceneryFolder[];
  packages: SceneryPackage[];
  scannedAtMs: number | null;
  communityOnly: boolean;
}

export interface AirportScenery {
  airport: Airport;
  sceneries: SceneryPackage[];
  /** At least one of them is loaded by the simulator. */
  active: boolean;
}

export interface Sceneries {
  /** False until the folders and the last scan are known. */
  ready: boolean;
  folders: SceneryFolder[];
  airports: Map<string, AirportScenery>;
  /** Sceneries that belong to no airport (libraries, landmarks, ground handling). */
  other: SceneryPackage[];
  /** Only Community counts: Kronos Flight does not manage the add-ons. */
  communityOnly: boolean;
  scanning: boolean;
  scannedAtMs: number | null;
  error: string | null;
}

let current: Sceneries = { ready: false, folders: [], airports: new Map(), other: [], communityOnly: false, scanning: false, scannedAtMs: null, error: null };
const subs = new Set<() => void>();
const set = (next: Partial<Sceneries>) => {
  current = { ...current, ...next };
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

export const useScenery = () => useSyncExternalStore(subscribe, () => current);
/** The pilot switches add-ons elsewhere, or not at all. */
export const useCommunityOnly = () => useSyncExternalStore(subscribe, () => current.communityOnly);
/** Changes only when the sceneries do (not while scanning), for the map. */
export const useSceneryAirports = () => useSyncExternalStore(subscribe, () => current.airports);
export const sceneryAt = (ident: string) => current.airports.get(ident);

export const sceneryTitle = (p: SceneryPackage) => p.title || p.name;
/** The website to look for a scenery, chosen by the pilot (Settings → Scenery): "{icao}" is the airport's code. */
export const findSceneryUrl = (icao: string, site = getPrefs().scenerySite) => site.replaceAll("{icao}", encodeURIComponent(icao));
/** Its name on the button: "Flightsim.to", or the address of another site. */
export function scenerySiteName(site: string) {
  try {
    const host = new URL(site).hostname.replace(/^www\./, "");
    return host === "flightsim.to" ? "Flightsim.to" : host;
  } catch {
    return "the web";
  }
}
/**
 * The address the pilot typed or pasted, as one that works for every airport.
 * A search for EHAM is the example we give, so that code becomes "{icao}".
 * Null when it is no web address.
 */
export function readScenerySite(text: string): string | null {
  const typed = text.trim();
  const url = /^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`;
  try {
    const { protocol, hostname } = new URL(url);
    if (!/^https?:$/.test(protocol) || !hostname.includes(".") || /\s/.test(typed)) return null;
  } catch {
    return null;
  }
  // Copied from a browser, the braces may come as %7B and %7D.
  const site = url.replace(/(?:\{|%7B)icao(?:\}|%7D)/gi, "{icao}");
  return site.includes("{icao}") ? site : site.replace(/\beham\b/gi, "{icao}");
}

// ---------------------------------------------------------------------------
// Which airport a code belongs to: asked once, then kept on this device

const KNOWN_KEY = "kronos.scenery.airports.v1";
const COLUMNS = "ident, name, type, latitude, longitude, municipality, iso_country, iata_code";
/** Per code: the airport, or null when there is none ("PLUS" in a name is no airport). */
type Known = Record<string, Airport | null>;

function loadKnown(): Known {
  try {
    return (JSON.parse(localStorage.getItem(KNOWN_KEY) ?? "{}") as Known) ?? {};
  } catch {
    return {};
  }
}

async function airportsFor(codes: string[]): Promise<Known> {
  const known = loadKnown();
  const missing = codes.filter((c) => !(c in known));
  for (let i = 0; i < missing.length; i += 200) {
    const part = missing.slice(i, i + 200);
    const { data, error } = await supabase.from("airports").select(COLUMNS).in("ident", part);
    if (error) throw new Error("Your sceneries were found, but not the airports they belong to. Check your internet connection.");
    for (const c of part) known[c] = null;
    for (const a of (data ?? []) as Airport[]) known[a.ident] = a;
  }
  if (missing.length) {
    try {
      localStorage.setItem(KNOWN_KEY, JSON.stringify(known));
    } catch {
      /* no room: ask again next time */
    }
  }
  return known;
}

/** The airports of a package: what its files say, else the first airport in its name. */
export function airportsOf(p: Pick<SceneryPackage, "named" | "found">, exists: (code: string) => boolean): string[] {
  const found = p.found.filter(exists);
  const both = found.filter((c) => p.named.includes(c));
  if (both.length) return both;
  if (found.length) return found;
  const named = p.named.find(exists);
  return named ? [named] : [];
}

async function show(state: State) {
  set({ ready: true, folders: state.folders, scannedAtMs: state.scannedAtMs, communityOnly: state.communityOnly });
  const known = await airportsFor([...new Set(state.packages.flatMap((p) => [...p.found, ...p.named]))]);
  const airports = new Map<string, AirportScenery>();
  const other: SceneryPackage[] = [];
  for (const p of state.packages) {
    const codes = airportsOf(p, (c) => Boolean(known[c]));
    if (!codes.length) other.push(p);
    for (const c of codes) {
      const at = airports.get(c) ?? { airport: known[c]!, sceneries: [], active: false };
      at.sceneries.push(p);
      at.active ||= p.active;
      airports.set(c, at);
    }
  }
  // What the simulator loads first.
  for (const a of airports.values()) a.sceneries.sort((x, y) => Number(y.active) - Number(x.active) || sceneryTitle(x).localeCompare(sceneryTitle(y)));
  set({ airports, other });
}

// ---------------------------------------------------------------------------
// Searching

/** Runs one request at a time, in order, and shows its result. */
let queue: Promise<void> = Promise.resolve();
function run(command: string, args?: Record<string, unknown>) {
  queue = queue.then(async () => {
    set({ scanning: true, error: null });
    try {
      const state = await invoke<State | null>(command, args);
      if (state) await show(state);
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      set({ scanning: false });
    }
  });
  return queue;
}

export const scanScenery = () => run("scenery_scan");

const save = (folders: SceneryFolder[], communityOnly = current.communityOnly) => {
  set({ folders, communityOnly }); // the switch moves at once
  const paths = (which: (f: SceneryFolder) => boolean) => folders.filter(which).map((f) => f.path);
  return run("scenery_save", {
    settings: { folders: paths((f) => f.custom && f.kind === "library"), communities: paths((f) => f.custom && f.kind === "community"), off: paths((f) => f.off), communityOnly },
  });
};
export const setCommunityOnly = (only: boolean) => save(current.folders, only);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Use this folder; `old` no longer counts. */
export function replaceSceneryFolder(old: string | null, path: string, kind: SceneryFolder["kind"]) {
  const known = current.folders.some((f) => same(f.path, path));
  const rest = current.folders
    .filter((f) => !(f.custom && f.path === old) || same(f.path, path))
    .map((f) => (same(f.path, path) ? { ...f, off: false } : f.path === old ? { ...f, off: true } : f));
  return save(known ? rest : [...rest, { path, kind, sim: null, custom: true, off: false, exists: true }]);
}
export const removeSceneryFolder = (path: string) => save(current.folders.filter((f) => f.path !== path));
export const switchSceneryFolder = (path: string, on: boolean) => save(current.folders.map((f) => (f.path === path ? { ...f, off: !on } : f)));

export const openSceneryFolder = (p: SceneryPackage) => invoke<void>("scenery_open", { path: p.path });
/** The package's own picture. The caller revokes the URL. */
export async function sceneryImage(p: SceneryPackage) {
  return URL.createObjectURL(new Blob([await invoke<ArrayBuffer>("scenery_image", { path: p.path })]));
}

const RESCAN_MS = 5 * 60_000;
let started = false;
/** The last scan at once, then a new one; again when the pilot comes back to the app (from Addons Linker, say). */
export function startScenery() {
  if (!hasTracker || started) return;
  started = true;
  void run("scenery_state").then(() => setTimeout(() => void scanScenery(), 3000));
  let last = Date.now();
  window.addEventListener("focus", () => {
    if (Date.now() - last < RESCAN_MS) return;
    last = Date.now();
    void scanScenery();
  });
}
