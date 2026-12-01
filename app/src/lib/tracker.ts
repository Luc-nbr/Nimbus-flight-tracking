import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import type { FlightPhase } from "./types";

/** Mirrors nimbus_core::tracker types (camelCase over the bridge). */
export interface SimSample {
  time: number;
  latitude: number;
  longitude: number;
  altitudeFt: number;
  altitudeAglFt: number;
  groundSpeedKt: number;
  indicatedAirspeedKt: number;
  verticalSpeedFpm: number;
  headingDeg: number;
  onGround: boolean;
  parkingBrake: boolean;
  enginesRunning: boolean;
  fuelKg: number | null;
}

export interface FlightSummary {
  status: "active" | "completed" | "aborted";
  phase: FlightPhase;
  startedAt: number;
  blockOffAt: number | null;
  takeoffAt: number | null;
  landingAt: number | null;
  blockOnAt: number | null;
  endedAt: number | null;
  distanceNm: number;
  maxAltitudeFt: number;
  fuelUsedKg: number | null;
  landingRateFpm: number | null;
  landingG: number | null;
  bounces: number;
}

export interface FlightPlan {
  origin: string;
  destination: string;
  callsign: string | null;
  flightNumber: string | null;
  aircraftIcao: string | null;
  registration: string | null;
  route: string | null;
  distanceNm: number | null;
  schedOut: number | null;
  schedIn: number | null;
  path: [number, number][];
  /** Unix ms when the plan was made (desktop app). */
  generatedAt?: number;
  /** Initial cruise altitude. */
  cruiseAltitudeFt: number | null;
  /** Top of climb and top of descent, as distance from the origin along the route. */
  tocNm: number | null;
  todNm: number | null;
}

/** What happened to an imported plan: attached to the flight in progress, or kept for the next one. */
export type PlanImport = "attached" | "armed";

export interface CurrentFlight {
  id: string;
  summary: FlightSummary | null;
  sample: SimSample | null;
  departure: string | null;
  arrival: string | null;
  plan: FlightPlan | null;
}

export interface TrackerStatus {
  sim: "msfs" | "xplane" | "replay" | null;
  simDescription: string | null;
  aircraft: { title: string; icao: string | null; callsign: string | null } | null;
  sample: SimSample | null;
  flight: CurrentFlight | null;
  lastFlight: CurrentFlight | null;
  pendingUploads: number;
  signedIn: boolean;
  demoRunning: boolean;
  /** A plan imported while not flying, used for the next flight. */
  armedPlan: FlightPlan | null;
  aiTraffic: AiAircraft[];
  aiTrafficAt: number | null;
  sayIntentions: { trafficEnabled: boolean | null; trafficDensity: string | null; trafficRadiusNm: number | null; currentAirport: string | null } | null;
}

export interface AiAircraft {
  id: string;
  callsign: string | null;
  model: string | null;
  latitude: number;
  longitude: number;
  altitudeFt: number;
  headingDeg: number;
  groundSpeedKt: number;
  onGround: boolean;
}

export interface TrackerSettings {
  sim: "auto" | "msfs" | "xplane" | "off";
  xplaneHost: string;
  xplanePort: number;
  msfsHost: string;
  msfsPort: number;
  publicFlights: boolean;
  simbriefUsername: string | null;
  screenshotDetection: boolean;
  screenshotFolders: string[];
}

/** An image found in a screenshot folder (nimbus_core::screenshots). */
export interface FoundScreenshot {
  path: string;
  name: string;
  modifiedMs: number;
  size: number;
}

export interface ScreenshotFolder {
  path: string;
  custom: boolean;
}

export interface LogLine {
  time: number;
  message: string;
}

/** False when the UI runs in a normal browser (development preview). */
export const hasTracker = isTauri();

export const tracker = {
  status: () => (hasTracker ? invoke<TrackerStatus>("tracker_status") : Promise.resolve(null)),
  setSession: (args: { url: string; anonKey: string; accessToken: string; userId: string }) =>
    hasTracker ? invoke("set_session", args) : Promise.resolve(),
  clearSession: () => (hasTracker ? invoke("clear_session") : Promise.resolve()),
  getSettings: () => (hasTracker ? invoke<TrackerSettings>("get_settings") : Promise.resolve(null)),
  saveSettings: (settings: TrackerSettings) => (hasTracker ? invoke("save_settings", { settings }) : Promise.resolve()),
  startDemo: (speed: number) => (hasTracker ? invoke("start_demo", { speed }) : Promise.resolve()),
  stopDemo: () => (hasTracker ? invoke("stop_demo") : Promise.resolve()),
  fetchSimbrief: async (username: string): Promise<FlightPlan | null> => {
    if (hasTracker) return invoke<FlightPlan | null>("fetch_simbrief", { username });
    // A SimBrief Pilot ID is all digits; anything else is a (Navigraph) username.
    const key = /^\d+$/.test(username) ? "userid" : "username";
    const res = await fetch(`https://www.simbrief.com/api/xml.fetcher.php?${key}=${encodeURIComponent(username)}&json=v2`);
    if (!res.ok) return null;
    const o = await res.json();
    if (!o?.origin?.icao_code) return null;
    const pt = (x: { pos_long: string; pos_lat: string }) => [Number(x.pos_long), Number(x.pos_lat)] as [number, number];
    const fixes: { ident?: string; distance?: string; pos_long: string; pos_lat: string }[] = Array.isArray(o.navlog?.fix) ? o.navlog.fix : [];
    let run = 0;
    let tocNm: number | null = null;
    let todNm: number | null = null;
    for (const f of fixes) {
      run += Number(f.distance) || 0;
      if (f.ident === "TOC" && tocNm == null) tocNm = run;
      if (f.ident === "TOD") todNm = run;
    }
    return {
      origin: o.origin.icao_code,
      destination: o.destination.icao_code,
      callsign: o.atc?.callsign ?? null,
      flightNumber: `${o.general?.icao_airline ?? ""}${o.general?.flight_number ?? ""}` || null,
      aircraftIcao: o.aircraft?.icaocode ?? null,
      registration: o.aircraft?.reg ?? null,
      route: o.general?.route ?? null,
      distanceNm: Number(o.general?.route_distance) || null,
      schedOut: Number(o.times?.sched_out) || null,
      schedIn: Number(o.times?.sched_in) || null,
      path: [pt(o.origin), ...fixes.map(pt), pt(o.destination)],
      cruiseAltitudeFt: Number(o.general?.initial_altitude) || null,
      tocNm,
      todNm,
    };
  },
  /**
   * Fetch the latest SimBrief plan and attach it to the flight in progress,
   * or keep it for the next flight. Desktop app only.
   */
  importSimbrief: (username: string) => invoke<{ plan: FlightPlan | null; result: PlanImport | null }>("import_simbrief", { username }),
  screenshotFolders: () => (hasTracker ? invoke<ScreenshotFolder[]>("screenshot_folders") : Promise.resolve([] as ScreenshotFolder[])),
  findScreenshots: (sinceMs: number) => (hasTracker ? invoke<FoundScreenshot[]>("find_screenshots", { sinceMs }) : Promise.resolve([] as FoundScreenshot[])),
  /** Raw bytes of a screenshot (only from a watched folder). */
  readScreenshot: (path: string) => invoke<ArrayBuffer>("read_screenshot", { path }),
  saveTextFile: (defaultName: string, contents: string) =>
    hasTracker ? invoke<string | null>("save_text_file", { defaultName, contents }) : Promise.resolve(downloadInBrowser(defaultName, contents)),
};

function downloadInBrowser(name: string, contents: string): string {
  const url = URL.createObjectURL(new Blob([contents], { type: name.endsWith(".json") ? "application/json" : "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
  return name;
}

/**
 * One subscription per event for the whole app, made once at startup. (Effects
 * with async listen() leak duplicate listeners when React mounts twice.)
 */
function createStore<T>(initial: T) {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      subs.forEach((f) => f());
    },
    subscribe(f: () => void) {
      subs.add(f);
      return () => subs.delete(f);
    },
  };
}

const statusStore = createStore<TrackerStatus | null>(null);
const logStore = createStore<LogLine[]>([]);
const LOG_LIMIT = 50;

if (hasTracker) {
  void tracker.status().then((s) => s && statusStore.set(s));
  void listen<TrackerStatus>("tracker://status", (e) => statusStore.set(e.payload));
  void listen<LogLine>("tracker://log", (e) => logStore.set([...logStore.get().slice(-(LOG_LIMIT - 1)), e.payload]));
}

/** Live tracker status (null outside the desktop app). */
export function useTrackerStatus(): TrackerStatus | null {
  return useSyncExternalStore(statusStore.subscribe, statusStore.get);
}

/** The most recent tracker log lines. */
export function useTrackerLog(limit = LOG_LIMIT): LogLine[] {
  const lines = useSyncExternalStore(logStore.subscribe, logStore.get);
  return lines.length > limit ? lines.slice(-limit) : lines;
}
