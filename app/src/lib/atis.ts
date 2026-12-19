import { useCallback } from "react";
import { useNetworkFeed } from "./networks";

/**
 * ATIS and online controllers at an airport, from the VATSIM and IVAO feeds
 * (the same fetch the traffic layers use).
 */

export type AtcPosition = "ATIS" | "DEL" | "GND" | "TWR" | "APP" | "DEP";
const POSITIONS: AtcPosition[] = ["ATIS", "DEL", "GND", "TWR", "APP", "DEP"];

export interface Atis {
  network: "VATSIM" | "IVAO";
  callsign: string;
  /** The information letter, e.g. "P". */
  letter: string | null;
  frequency: string | null;
  lines: string[];
  updated: string | null;
}

export interface Controller {
  network: "VATSIM" | "IVAO";
  callsign: string;
  position: AtcPosition;
  frequency: string | null;
  name: string | null;
}

export interface AirportAtc {
  atis: Atis[];
  controllers: Controller[];
}

/** "EHAM_TWR", "EHAM_A_ATIS", "JFK_APP" (for KJFK) belong to the airport. */
function prefixes(icao: string) {
  const p = [`${icao}_`];
  if (/^K[A-Z]{3}$/.test(icao)) p.push(`${icao.slice(1)}_`);
  return p;
}

function positionOf(callsign: string): AtcPosition | null {
  const suffix = callsign.split("_").at(-1)?.toUpperCase();
  return POSITIONS.includes(suffix as AtcPosition) ? (suffix as AtcPosition) : null;
}

const freq = (f: string | number | null | undefined) => (f == null || f === "" || f === "199.998" ? null : typeof f === "number" ? f.toFixed(3) : f);

interface VatsimStation {
  callsign: string;
  name?: string;
  frequency?: string;
  atis_code?: string | null;
  text_atis?: string[] | null;
  last_updated?: string;
}

function vatsimAtc(icao: string, json: { atis?: VatsimStation[]; controllers?: VatsimStation[] }): AirportAtc {
  const mine = (s: VatsimStation) => prefixes(icao).some((p) => s.callsign.toUpperCase().startsWith(p));
  return {
    atis: (json.atis ?? []).filter(mine).map((s) => ({
      network: "VATSIM",
      callsign: s.callsign,
      letter: s.atis_code || null,
      frequency: freq(s.frequency),
      lines: s.text_atis ?? [],
      updated: s.last_updated ?? null,
    })),
    controllers: (json.controllers ?? [])
      .filter(mine)
      .map((s) => ({ s, position: positionOf(s.callsign) }))
      .filter((x): x is { s: VatsimStation; position: AtcPosition } => x.position !== null && x.position !== "ATIS")
      .map(({ s, position }) => ({ network: "VATSIM", callsign: s.callsign, position, frequency: freq(s.frequency), name: s.name ?? null })),
  };
}

interface IvaoAtc {
  callsign: string;
  atcSession?: { frequency?: number; position?: string } | null;
  atis?: { lines?: string[]; revision?: string; timestamp?: string } | null;
}

function ivaoAtc(icao: string, json: { clients?: { atcs?: IvaoAtc[] } }): AirportAtc {
  const all = (json.clients?.atcs ?? []).filter((s) => prefixes(icao).some((p) => s.callsign.toUpperCase().startsWith(p)));
  const atis: Atis[] = [];
  const controllers: Controller[] = [];
  for (const s of all) {
    const position = positionOf(s.callsign);
    // The first line is often the voice server address, not information.
    const lines = (s.atis?.lines ?? []).filter((l) => l.trim() && !/^[\w.-]+\.ivao\.aero\//i.test(l.trim()));
    if (lines.length) {
      atis.push({ network: "IVAO", callsign: s.callsign, letter: s.atis?.revision || null, frequency: freq(s.atcSession?.frequency), lines, updated: s.atis?.timestamp ?? null });
    }
    if (position && position !== "ATIS") controllers.push({ network: "IVAO", callsign: s.callsign, position, frequency: freq(s.atcSession?.frequency), name: null });
  }
  return { atis, controllers };
}

const ORDER = (p: AtcPosition) => POSITIONS.indexOf(p);

/** ATIS and controllers for `icao` on VATSIM and IVAO, refreshed every minute. */
export function useAirportAtc(icao: string) {
  const code = icao.toUpperCase();
  const v = useNetworkFeed("vatsim", Boolean(code), useCallback((j: never) => vatsimAtc(code, j), [code]), 60_000);
  const i = useNetworkFeed("ivao", Boolean(code), useCallback((j: never) => ivaoAtc(code, j), [code]), 60_000);
  const atis = [...(v.data?.atis ?? []), ...(i.data?.atis ?? [])];
  const controllers = [...(v.data?.controllers ?? []), ...(i.data?.controllers ?? [])].sort((a, b) => ORDER(a.position) - ORDER(b.position));
  return { atis, controllers, loading: v.isLoading && i.isLoading };
}

/** Quick facts from an ATIS text: runways, wind, QNH, transition level. */
export function atisFacts(text: string) {
  const t = text.toUpperCase();

  // Wind: "15007KT", "VRB01KT", "WIND 290 DEGREES 1 KNOT", "WIND TDZ 020 DEG 03 KT", "WIND VRB 02 KT".
  let wind: string | null = null;
  const w1 = /\b(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(?:KT|MPS)\b/.exec(t);
  const w2 = /\bWIND\s+(?:TDZ\s+|RWY\s*\d{2}[LRC]?\s+)?(\d{3}|VRB)\s*(?:DEGREES|DEG)?\s*(?:AT\s+)?(\d{1,3})\s*(?:KNOTS?|KT)(?:\s*(?:MAXIMUM|GUSTING|GUSTS?)\s*(\d{1,3}))?/.exec(t);
  const w = w1 ?? w2;
  if (w) wind = `${w[1] === "VRB" ? "VRB" : `${w[1]}°`} ${Number(w[2])}${w[3] ? `G${Number(w[3])}` : ""} kt`;

  const qnh = /\bQ(\d{4})(?!\d)/.exec(t) ?? /\bQNH\s*(\d{3,4})\b/.exec(t);
  const alt = /\bA(\d{4})\b/.exec(t) ?? /\bALTIMETER\s*(\d{4})\b/.exec(t);

  // Runways, per sentence: arrival words, departure words, or just "in use".
  const arr = new Set<string>();
  const dep = new Set<string>();
  const use = new Set<string>();
  for (const seg of t.split(/\.\s|\s\.\.\s|\.$/)) {
    // Whole words: "SECONDARY LANDING RUNWAY" is not a runway condition.
    if (/\b(?:COND|CLOSED|CLSD|HOLD SHORT|NOTAM|WIP|WORK)/.test(seg)) continue;
    const rwys: string[] = [];
    for (const m of seg.matchAll(/\b(?:RWYS?|RUNWAYS?)\s*,?\s*(\d{2}[LRC]?(?:\s*(?:,|AND|\/|&)\s*(?:ILS,?\s*)?(?:RWY,?\s*)?\d{2}[LRC]?)*)/g)) {
      rwys.push(...(m[1].match(/\d{2}[LRC]?/g) ?? []));
    }
    if (!rwys.length) continue;
    const isArr = /ARR|LANDING|APCH|APPROACH|\bAPP\b|\bILS\b|\bRNP\b|\bVOR\b/.test(seg);
    const isDep = /DEP|TAKE\s*-?OFF|TKOF/.test(seg);
    for (const r of rwys) {
      if (isArr) arr.add(r);
      if (isDep) dep.add(r);
      if (!isArr && !isDep) use.add(r);
    }
  }
  const list = (s: Set<string>) => (s.size ? [...s].join(", ") : null);

  return {
    wind,
    pressure: qnh ? `Q${qnh[1]}` : alt ? `A${alt[1].slice(0, 2)}.${alt[1].slice(2)}` : null,
    arrival: list(arr),
    departure: list(dep),
    inUse: !arr.size && !dep.size ? list(use) : null,
    tl: /\b(?:TL|TRL)\s*(?:FL)?\s*(\d{2,3})\b/.exec(t)?.[1] ?? /TRANSITION LEVEL\s*(?:FL)?\s*(\d{2,3})/.exec(t)?.[1] ?? null,
  };
}
