import { isTauri } from "@tauri-apps/api/core";
import { invoke } from "./log";
import { listen } from "@tauri-apps/api/event";
import { replaceEqualDeep } from "@tanstack/react-query";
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
  /** How many engines run (0 when unknown). */
  enginesRunningCount?: number;
  fuelKg: number | null;
  /** Cabin and switch state for the cabin PA; null where the simulator does not report it. */
  cabin?: CabinState;
}

/** Mirrors nimbus_core::types::CabinState. */
export interface CabinState {
  indicatedAltitudeFt: number | null;
  pushback: boolean | null;
  gearDown: boolean | null;
  strobe: boolean | null;
  seatbeltSign: boolean | null;
  doorOpen: boolean | null;
  /** Local time at the aircraft in the simulator, seconds after midnight. */
  localTimeS?: number | null;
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
  /** Part of the flight nobody tracked (the app or the simulator was gone), in ms; it counts in the times. */
  untrackedMs?: number;
  /** The simulator was paused this long since leaving the gate, in ms; it does not count in the flight time. */
  pausedMs?: number;
  /** Paused right now, since when (Unix ms); not in pausedMs yet. */
  pauseStartedAt?: number | null;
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
  /** Every navlog fix (missing on plans saved by older versions). */
  fixes?: PlanFix[];
  /** Departure and arrival procedures, e.g. ANDIK1S and LOGAN2H. */
  sid?: string | null;
  star?: string | null;
  originRunway?: string | null;
  destinationRunway?: string | null;
  /** ILS of the planned landing runway (MHz) and its magnetic course, when it has one. */
  landingIlsMhz?: number | null;
  landingIlsCourse?: number | null;
  /** SimBrief's runway analysis was in the plan: no ILS above really means none. */
  runwayAnalysis?: boolean;
}

export const sameRunway = (a: string, b: string) => a.trim().replace(/^0+/, "").toUpperCase() === b.trim().replace(/^0+/, "").toUpperCase();

/** Same as nimbus_core::simbrief::runway_ils: the ILS of a runway in SimBrief's runway analysis. */
function runwayIls(section: { runway?: unknown } | undefined, rwy: string | null) {
  if (!rwy || !section?.runway) return { mhz: null, course: null };
  const all = (Array.isArray(section.runway) ? section.runway : [section.runway]) as { identifier?: string; ils_frequency?: string; magnetic_course?: string }[];
  const r = all.find((x) => x.identifier && sameRunway(x.identifier, rwy));
  let f = Number(r?.ils_frequency);
  if (f > 1000) f /= 100;
  const mhz = f >= 108 && f <= 112 ? f : null;
  return { mhz, course: mhz != null && r?.magnetic_course ? Number(r.magnetic_course) : null };
}

/** One fix of a planned route. */
export interface PlanFix {
  ident: string;
  lon: number;
  lat: number;
  /** wpt, vor, ndb, apt, ltlg; "toc" / "tod" for top of climb / descent. */
  kind: string;
  /** Airway or procedure flown to this fix. */
  via: string | null;
  /** The part of the route the leg to this fix belongs to. */
  part: "sid" | "enroute" | "star";
  altitudeFt: number | null;
}

interface OfpFix {
  ident?: string;
  type?: string;
  via_airway?: string;
  is_sid_star?: string | number | boolean;
  altitude_feet?: string;
  distance?: string;
  pos_long: string;
  pos_lat: string;
}

/** Same as nimbus_core::simbrief::plan_fixes, for the web preview. */
function planFixes(fixes: OfpFix[]): { fixes: PlanFix[]; sid: string | null; star: string | null } {
  const pseudo = (f: OfpFix) => f.ident === "TOC" || f.ident === "TOD";
  const onProc = (f: OfpFix) => f.is_sid_star === true || Number(f.is_sid_star) === 1;
  const real = fixes.map((_, i) => i).filter((i) => !pseudo(fixes[i]));
  const enroute = real.filter((i) => !onProc(fixes[i]));
  const [a, b] = [enroute[0], enroute[enroute.length - 1]];
  const firstVia = real.length ? fixes[real[0]].via_airway : undefined;
  const partOf = (i: number): PlanFix["part"] =>
    !onProc(fixes[i]) ? "enroute" : a != null ? (i < a ? "sid" : i > b ? "star" : "enroute") : fixes[i].via_airway === firstVia ? "sid" : "star";
  const parts = fixes.map((f, i) => {
    if (!pseudo(f)) return partOf(i);
    const next = real.find((j) => j > i) ?? [...real].reverse().find((j) => j < i);
    return next != null ? partOf(next) : "enroute";
  });
  const proc = (v?: string) => (v && !["DCT", "SID", "STAR"].includes(v) ? v : null);
  const sidAt = fixes.findIndex((f, i) => parts[i] === "sid" && !pseudo(f));
  let starAt = -1;
  fixes.forEach((f, i) => {
    if (parts[i] === "star" && !pseudo(f)) starAt = i;
  });
  return {
    fixes: fixes.map((f, i) => ({
      ident: f.ident ?? "",
      lon: Number(f.pos_long),
      lat: Number(f.pos_lat),
      kind: f.ident === "TOC" ? "toc" : f.ident === "TOD" ? "tod" : f.type || "wpt",
      via: f.via_airway || null,
      part: parts[i],
      altitudeFt: Number(f.altitude_feet) || null,
    })),
    sid: sidAt >= 0 ? proc(fixes[sidAt].via_airway) : null,
    star: starAt >= 0 ? proc(fixes[starAt].via_airway) : null,
  };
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
  /** Unix ms when the simulator went away mid-flight; it carries on when the flight is loaded again. */
  pausedAt: number | null;
  /** Carried on from before Kronos Flight closed or crashed. */
  restored?: boolean;
  /** Paused: until when (Unix ms) the flight waits for the simulator. */
  waitsUntil?: number | null;
  /** Ended because Kronos Flight or the simulator stayed away for too long. */
  endedWhileAway?: boolean;
}

export interface TrackerStatus {
  sim: "msfs" | "xplane" | "replay" | null;
  simDescription: string | null;
  aircraft: { title: string; icao: string | null; callsign: string | null; airline?: string | null; livery?: string | null } | null;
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
  /** Start was pressed before the simulator sent data: the flight starts once it does. */
  startWaiting?: boolean;
  /** The pilot keeps this flight out of the logbook (free flight). */
  unrecorded?: boolean;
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
  /** Start a flight by itself when the engines start or the aircraft moves. */
  autoStart: boolean;
  /** With autoStart: start as soon as the simulator is in a flight, even cold and dark. */
  startOnConnect: boolean;
  /** End the flight by itself once parked after landing. */
  autoEnd: boolean;
  /** End the flight when the aircraft is moved to another place. */
  endOnTeleport: boolean;
  /** Keep the flight when the simulator closes or crashes. */
  pauseOnDisconnect: boolean;
  /** Minutes a flight waits for Kronos Flight or the simulator to come back (at most 15; 0 = ends when Kronos Flight closes). */
  resumeMinutes: number;
  /** Take a flight that ended without a landing out of the logbook. */
  deleteUnfinished: boolean;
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
  /** Start a flight now, at the aircraft's position (rejects with a reason). */
  startFlight: () => invoke<void>("start_flight"),
  cancelStart: () => invoke<void>("cancel_start"),
  /** Fly without the logbook: no flight starts until the pilot starts one or the simulator closes. */
  holdRecording: (on: boolean) => invoke<void>("hold_recording", { on }),
  /** Pause the simulator (the active pause in MSFS), or let it fly on. The status follows once it did. */
  setPaused: (on: boolean) => invoke<void>("set_paused", { on }),
  /** End the flight in progress now: completed when it has landed, else aborted. */
  endFlight: () => invoke<void>("end_flight"),
  fetchSimbrief: async (username: string): Promise<FlightPlan | null> => {
    if (hasTracker) return invoke<FlightPlan | null>("fetch_simbrief", { username });
    // A SimBrief Pilot ID is all digits; anything else is a (Navigraph) username.
    const key = /^\d+$/.test(username) ? "userid" : "username";
    const res = await fetch(`https://www.simbrief.com/api/xml.fetcher.php?${key}=${encodeURIComponent(username)}&json=v2`);
    if (!res.ok) return null;
    const o = await res.json();
    if (!o?.origin?.icao_code) return null;
    const pt = (x: { pos_long: string; pos_lat: string }) => [Number(x.pos_long), Number(x.pos_lat)] as [number, number];
    // JSON v2 gives the navlog as the list of fixes itself; older replies as { fix: [...] } or { fix: {...} }.
    const fixes: OfpFix[] = Array.isArray(o.navlog) ? o.navlog : Array.isArray(o.navlog?.fix) ? o.navlog.fix : o.navlog?.fix ? [o.navlog.fix] : [];
    const route = planFixes(fixes);
    const originRunway: string | null = o.origin?.plan_rwy || o.tlr?.takeoff?.conditions?.planned_runway || null;
    const destinationRunway: string | null = o.destination?.plan_rwy || o.tlr?.landing?.conditions?.planned_runway || null;
    const ils = runwayIls(o.tlr?.landing, destinationRunway);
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
      ...route,
      originRunway,
      destinationRunway,
      landingIlsMhz: ils.mhz,
      landingIlsCourse: ils.course,
      runwayAnalysis: Boolean(o.tlr?.landing?.runway),
    };
  },
  /**
   * Fetch the latest SimBrief plan and attach it to the flight in progress,
   * or keep it for the next flight. Desktop app only.
   */
  importSimbrief: (username: string) => invoke<{ plan: FlightPlan | null; result: PlanImport | null }>("import_simbrief", { username }),
  /** A plan made by hand: attached to the flight in progress, or kept for the next one. */
  attachPlan: (plan: FlightPlan) => invoke<PlanImport | null>("attach_plan", { plan }),
  screenshotFolders: () => (hasTracker ? invoke<ScreenshotFolder[]>("screenshot_folders") : Promise.resolve([] as ScreenshotFolder[])),
  findScreenshots: (sinceMs: number) => (hasTracker ? invoke<FoundScreenshot[]>("find_screenshots", { sinceMs }) : Promise.resolve([] as FoundScreenshot[])),
  /** Raw bytes of a screenshot (only from a watched folder). */
  readScreenshot: (path: string) => invoke<ArrayBuffer>("read_screenshot", { path }),
  /** A page of FsHub's API, read with the pilot's own access token (FsHub does not allow it from a web page). */
  fshub: (path: string, token: string) => invoke<unknown>("fshub", { path, token }),
  /** Asks where to save a picture; the path, or null when cancelled. */
  savePicture: async (defaultName: string, picture: Blob) =>
    hasTracker ? invoke<string | null>("save_picture", new Uint8Array(await picture.arrayBuffer()), { headers: { "x-name": defaultName } }) : downloadInBrowser(defaultName, picture),
  saveTextFile: (defaultName: string, contents: string) =>
    hasTracker ? invoke<string | null>("save_text_file", { defaultName, contents }) : Promise.resolve(downloadInBrowser(defaultName, contents)),
};

function downloadInBrowser(name: string, contents: string | Blob): string {
  const url = URL.createObjectURL(typeof contents === "string" ? new Blob([contents], { type: name.endsWith(".json") ? "application/json" : "text/csv" }) : contents);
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
/**
 * The tracker reports twice a second, changed or not. Parts that are the same
 * keep their object (the plan, the AI traffic), and a report without any
 * change is dropped: else every screen and map layer was built again each time.
 */
function setStatus(next: TrackerStatus) {
  const prev = statusStore.get();
  const merged = replaceEqualDeep(prev, next) as TrackerStatus;
  if (merged !== prev) statusStore.set(merged);
}
const logStore = createStore<LogLine[]>([]);
const LOG_LIMIT = 50;

if (hasTracker) {
  void tracker.status().then((s) => s && setStatus(s));
  void listen<TrackerStatus>("tracker://status", (e) => setStatus(e.payload));
  void listen<LogLine>("tracker://log", (e) => logStore.set([...logStore.get().slice(-(LOG_LIMIT - 1)), e.payload]));
}

/** Every tracker status update, outside React (for app-wide stores such as lib/ownTrack). */
export function onTrackerStatus(f: (s: TrackerStatus | null) => void): () => void {
  const off = statusStore.subscribe(() => f(statusStore.get()));
  f(statusStore.get());
  return () => void off();
}

/** On the web: the flight in progress on your PC, as if the tracker were here (lib/liveFlight). */
export function showFlight(next: TrackerStatus | null) {
  if (hasTracker) return;
  if (next) setStatus(next);
  else if (statusStore.get()) statusStore.set(null);
}

/** Live tracker status. On the web null, or only the flight you are in (lib/liveFlight). */
export function useTrackerStatus(): TrackerStatus | null {
  return useSyncExternalStore(statusStore.subscribe, statusStore.get);
}

/** The most recent tracker log lines. */
export function useTrackerLog(limit = LOG_LIMIT): LogLine[] {
  const lines = useSyncExternalStore(logStore.subscribe, logStore.get);
  return lines.length > limit ? lines.slice(-limit) : lines;
}
