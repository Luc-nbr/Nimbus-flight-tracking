// Cabin PA profiles: a complete set of announcements (and PA sound) for an
// airline and its aircraft, and the rules that pick one for the aircraft that
// is loaded in the simulator.

import { toIcaoType } from "../aircraftTypes";
import { splitFlight } from "../simbriefLink";
import type { TrackerStatus } from "../tracker";
import type { Fx } from "./engine";
import { PHASES, phaseReady, type PhaseConfig } from "./phases";

export const DEFAULT_PROFILE = "default";

export interface PaProfile {
  id: string;
  name: string;
  /** Airline ICAO code ("TRA"), or "" for any airline. */
  airline: string;
  /** Airline name as it appears in a livery ("Transavia"), or "". */
  airlineName: string;
  /** Aircraft families (ids of FAMILIES) or ICAO types; empty for every aircraft. */
  types: string[];
  phases: Record<string, PhaseConfig>;
  fx: Fx;
  /** Boarding music (sounds in the library); none: that of the default profile. */
  music?: string[];
  /** Came from a shared profile. */
  sharedId?: string;
}

export interface Family {
  id: string;
  label: string;
  group: "Boeing" | "Airbus" | "Regional" | "Classic";
  types: string[];
  /** The PA sound preset of this aircraft. */
  preset: string;
}

const family = (id: string, label: string, group: Family["group"], types: string, preset: string): Family => ({ id, label, group, types: types.split(" "), preset });

export const FAMILIES: Family[] = [
  family("b737cl", "737 Classic", "Boeing", "B733 B734 B735", "analog"),
  family("b737ng", "737 (600–900)", "Boeing", "B736 B737 B738 B739", "analog"),
  family("b737max", "737 MAX", "Boeing", "B37M B38M B39M B3XM", "b737sky"),
  family("b744", "747-400", "Boeing", "B744 B74D BLCF", "analog"),
  family("b748", "747-8", "Boeing", "B748", "boeingnet"),
  family("b757", "757", "Boeing", "B752 B753", "analog"),
  family("b767", "767", "Boeing", "B762 B763 B764", "analog"),
  family("b777", "777", "Boeing", "B772 B77L B773 B77W", "analog"),
  family("b777x", "777X", "Boeing", "B778 B779", "boeingnet"),
  family("b787", "787", "Boeing", "B788 B789 B78X", "boeingnet"),
  family("a320", "A320 family", "Airbus", "A318 A319 A320 A321 A19N A20N A21N", "airbusnarrow"),
  family("a220", "A220", "Airbus", "BCS1 BCS3", "a220"),
  family("a330", "A330", "Airbus", "A332 A333 A338 A339", "airbuswide"),
  family("a340", "A340", "Airbus", "A342 A343 A345 A346", "airbuswide"),
  family("a350", "A350", "Airbus", "A359 A35K", "a350"),
  family("a380", "A380", "Airbus", "A388", "airbuswide"),
  family("ejet", "E-Jets (E170–E195)", "Regional", "E170 E75L E75S E175 E190 E195 E290 E295", "regional"),
  family("erj", "ERJ-135/145", "Regional", "E135 E145", "regional"),
  family("crj", "CRJ", "Regional", "CRJ1 CRJ2 CRJ7 CRJ9 CRJX", "regional"),
  family("atr", "ATR 42/72", "Regional", "AT43 AT45 AT46 AT72 AT73 AT75 AT76", "turboprop"),
  family("dash8", "Dash 8", "Regional", "DH8A DH8B DH8C DH8D", "turboprop"),
  family("prop", "Fokker 50, Saab 340/2000", "Regional", "F27 F50 SF34 SB20", "turboprop"),
  family("fokker", "Fokker 70/100", "Regional", "F70 F100", "analog"),
  family("bae146", "BAe 146 / Avro RJ", "Regional", "B461 B462 B463 RJ70 RJ85 RJ1H", "analog"),
  family("md80", "MD-80/90, 717", "Classic", "MD81 MD82 MD83 MD87 MD88 MD90 B712", "analog"),
  family("md11", "MD-11", "Classic", "MD11", "analog"),
  family("classic", "707, 727, 737-200, 747 Classic, DC-9, DC-10, A300/A310", "Classic", "B703 B721 B722 B731 B732 B741 B742 B743 B74S DC91 DC92 DC93 DC94 DC95 DC10 A30B A306 A310 F28", "vintage"),
];

export const FAMILY_GROUPS: Family["group"][] = ["Boeing", "Airbus", "Regional", "Classic"];

export const familyOf = (type: string | null | undefined) => (type ? FAMILIES.find((f) => f.types.includes(type)) : undefined);
export const typeLabel = (t: string) => FAMILIES.find((f) => f.id === t)?.label ?? t;

/** The aircraft in the simulator, as far as the PA is concerned. */
export interface PaAircraft {
  /** ICAO type, like "B738". */
  type: string | null;
  /** Airline ICAO code of the flight plan or callsign. */
  airline: string | null;
  /** The airline as the simulator names it. */
  airlineName: string | null;
  /** Title and livery. */
  title: string;
  /** What a choice made by hand is remembered for. */
  key: string;
}

/** Lower case, without accents and signs, with a space around every word. */
const words = (s: string) =>
  ` ${s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;

/** Add-ons fill in the type in their own way ("B738", "737-800", nothing): take the first that is a known aircraft. */
function icaoType(icao: string | null, title: string): string | null {
  const code = icao?.trim().toUpperCase() || null;
  if (familyOf(code)) return code;
  for (const guess of [toIcaoType(code), toIcaoType(title)]) if (familyOf(guess)) return guess;
  return code;
}

export function aircraftOf(status: Pick<TrackerStatus, "aircraft" | "flight" | "armedPlan">): PaAircraft | null {
  const a = status.aircraft;
  if (!a?.title) return null;
  const title = [a.title, a.livery].filter(Boolean).join(" ");
  const type = icaoType(a.icao, a.title);
  const plan = status.flight?.plan ?? status.armedPlan;
  const airline = splitFlight(plan?.callsign, plan?.flightNumber).airline ?? splitFlight(a.callsign, null).airline;
  const airlineName = a.airline?.trim() || null;
  return { type, airline, airlineName, title, key: `${type ?? words(title).trim()}|${airline ?? (airlineName ? words(airlineName).trim() : "")}` };
}

export const matchesType = (p: Pick<PaProfile, "types">, type: string | null) => Boolean(type) && p.types.some((t) => t === type || t === familyOf(type)?.id);

/**
 * How well a profile fits the aircraft; 0 when it does not. A profile for
 * certain aircraft or an airline only fits those. When the simulator does not
 * tell the airline, the aircraft alone is enough.
 */
export function profileFit(p: Pick<PaProfile, "airline" | "airlineName" | "types">, a: PaAircraft): number {
  let fit = 0;
  if (p.types.length) {
    if (!matchesType(p, a.type)) return 0;
    fit += 3;
  }
  if (p.airline || p.airlineName) {
    const name = words(p.airlineName);
    const named = name.trim().length >= 3 && (words(a.title).includes(name) || words(a.airlineName ?? "").includes(name));
    if (p.airline && p.airline === a.airline) fit += 8;
    else if (named) fit += 4;
    else if (!p.types.length || (p.airline && a.airline) || (p.airlineName && a.airlineName)) return 0;
    else fit -= 1; // the airline is unknown: a profile without an airline goes first
  }
  return fit;
}

/** The profile for an aircraft: the best fit (the newest of equals), else the default one. */
export function bestProfile(profiles: PaProfile[], a: PaAircraft): string {
  let best = DEFAULT_PROFILE;
  let top = 0;
  for (const p of profiles) {
    if (p.id === DEFAULT_PROFILE) continue;
    const fit = profileFit(p, a);
    if (fit && fit >= top) [best, top] = [p.id, fit];
  }
  return best;
}

/** How many of the switched-on announcements have a sound; a complete profile has them all. */
export function completeness(p: Pick<PaProfile, "phases">) {
  const on = PHASES.filter((x) => p.phases[x.id]?.enabled);
  const missing = on.filter((x) => !phaseReady(p.phases[x.id]));
  return { total: on.length, filled: on.length - missing.length, missing, complete: on.length > 0 && missing.length === 0 };
}

/** "Transavia · 737 (600–900)". */
export const profileFor = (p: Pick<PaProfile, "airline" | "airlineName" | "types">) =>
  [p.airlineName || p.airline || null, p.types.length ? p.types.map(typeLabel).join(", ") : null].filter(Boolean).join(" · ");
