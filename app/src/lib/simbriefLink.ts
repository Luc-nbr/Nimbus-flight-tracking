// Open SimBrief's dispatch form filled in: route, airline, flight number,
// callsign, aircraft and times. SimBrief wants the airline as an ICAO code
// (KLM, not KL), so IATA codes are translated here.

/** IATA → ICAO for common airlines. Codes seen on the live board are added by `learnAirlineCodes`. */
const IATA_TO_ICAO: Record<string, string> = {
  // Europe
  KL: "KLM", HV: "TRA", TO: "TVF", AF: "AFR", LH: "DLH", EW: "EWG", DE: "CFG", "4Y": "OCN", EN: "DLA", LX: "SWR", WK: "EDW",
  "2L": "OAW", OS: "AUA", SN: "BEL", BA: "BAW", VS: "VIR", EI: "EIN", IB: "IBE", I2: "IBS", UX: "AEA", VY: "VLG", V7: "VOE",
  NT: "IBB", YW: "ANE", TP: "TAP", AZ: "ITY", SK: "SAS", DY: "NOZ", D8: "NSZ", AY: "FIN", FI: "ICE", OG: "FPY", WF: "WIF",
  LO: "LOT", OK: "CSA", QS: "TVS", RO: "ROT", A3: "AEE", GQ: "SEH", BT: "BTI", JU: "ASL", OU: "CTN", LG: "LGL", LM: "LOG",
  T3: "EZE", U2: "EZY", EC: "EJU", DS: "EZS", FR: "RYR", RK: "RUK", W6: "WZZ", W4: "WMT", W9: "WUK", LS: "EXS", BY: "TOM",
  X3: "TUI", OR: "TFL", TB: "JAF", "6B": "BLX", CD: "CND", XC: "CAI", TK: "THY", PC: "PGT", XQ: "SXS", VF: "TKJ",
  PS: "AUI", A9: "TGZ", J2: "AHY", KC: "KZR", HY: "UZB",
  // Middle East and Africa
  EK: "UAE", FZ: "FDB", QR: "QTR", EY: "ETD", G9: "ABY", "3O": "MAC", SV: "SVA", XY: "KNE", F3: "FAD", GF: "GFA", WY: "OMA",
  KU: "KAC", J9: "JZR", RJ: "RJA", ME: "MEA", MS: "MSR", SM: "MSC", AT: "RAM", AH: "DAH", TU: "TAR", BJ: "LBT", IR: "IRA",
  ET: "ETH", KQ: "KQA", SA: "SAA", WB: "RWD",
  // Asia and Oceania
  AI: "AIC", "6E": "IGO", SG: "SEJ", SQ: "SIA", TR: "TGW", CX: "CPA", UO: "HKE", NH: "ANA", JL: "JAL", KE: "KAL", OZ: "AAR",
  CA: "CCA", MU: "CES", CZ: "CSN", MF: "CXA", HU: "CHH", "3U": "CSC", ZH: "CSZ", BR: "EVA", CI: "CAL", TG: "THA", VN: "HVN",
  VJ: "VJC", MH: "MAS", AK: "AXM", GA: "GIA", PR: "PAL", "5J": "CEB", QF: "QFA", JQ: "JST", VA: "VOZ", NZ: "ANZ",
  // Americas
  AA: "AAL", DL: "DAL", UA: "UAL", WN: "SWA", B6: "JBU", AS: "ASA", NK: "NKS", F9: "FFT", G4: "AAY", HA: "HAL", AC: "ACA",
  WS: "WJA", TS: "TSC", AM: "AMX", Y4: "VOI", VB: "VIV", CM: "CMP", AV: "AVA", LA: "LAN", JJ: "TAM", G3: "GLO", AD: "AZU",
  AR: "ARG",
};

/** Pairs seen on the live board ("VY8611" flown as "VLG8611"): more airlines than the list above. */
export function learnAirlineCodes(flights: { number: string | null; callsign: string | null }[]) {
  for (const f of flights) {
    const n = /^([A-Z0-9]{2})(\d{1,4}[A-Z]?)$/.exec(f.number ?? "");
    const c = /^([A-Z]{3})(\d{1,4}[A-Z]?)$/.exec(f.callsign ?? "");
    if (n && c && n[2] === c[2] && !IATA_TO_ICAO[n[1]]) IATA_TO_ICAO[n[1]] = c[1];
  }
}

export const icaoAirline = (iata: string | null | undefined) => (iata ? IATA_TO_ICAO[iata.toUpperCase()] ?? null : null);

/**
 * Airline (ICAO) and flight number from a callsign ("VLG8611") or a flight
 * number ("VY8611", "KL 1234"). Null parts when unknown.
 */
export function splitFlight(callsign: string | null | undefined, number: string | null | undefined): { airline: string | null; number: string | null } {
  const c = /^([A-Z]{3})(\d{1,4}[A-Z]?)$/.exec((callsign ?? "").toUpperCase().replace(/\s/g, ""));
  if (c) return { airline: c[1], number: c[2] };
  const n = /^([A-Z0-9]{2}|[A-Z]{3})(\d{1,4}[A-Z]?)$/.exec((number ?? "").toUpperCase().replace(/\s/g, ""));
  if (n) return { airline: n[1].length === 3 ? n[1] : icaoAirline(n[1]), number: n[2] };
  return { airline: null, number: null };
}

export interface SimbriefPlan {
  orig: string;
  dest: string;
  /** ICAO airline code, e.g. KLM. */
  airline?: string | null;
  /** The number without the airline, e.g. 1234. */
  number?: string | null;
  callsign?: string | null;
  /** ICAO aircraft type, e.g. A320. */
  aircraft?: string | null;
  /** Departure, Unix ms (SimBrief takes the UTC hour and minute). */
  departure?: number | null;
  /** Block time in minutes. */
  minutes?: number | null;
}

/** SimBrief's dispatch form with this flight filled in. */
export function simbriefDispatchUrl(p: SimbriefPlan) {
  const q = new URLSearchParams({ orig: p.orig, dest: p.dest });
  if (p.airline) q.set("airline", p.airline);
  if (p.number) q.set("fltnum", p.number);
  if (p.callsign) q.set("callsign", p.callsign);
  if (p.aircraft) q.set("type", p.aircraft);
  if (p.departure) {
    const d = new Date(p.departure);
    q.set("deph", String(d.getUTCHours()));
    q.set("depm", String(d.getUTCMinutes()));
  }
  if (p.minutes) {
    q.set("steh", String(Math.floor(p.minutes / 60)));
    q.set("stem", String(Math.round(p.minutes % 60)));
  }
  return `https://dispatch.simbrief.com/options/custom?${q.toString()}`;
}

// The aircraft you fly, remembered for the next plan.
const TYPE_KEY = "kronos.simbrief.type";
export const lastAircraft = () => {
  try {
    return localStorage.getItem(TYPE_KEY) ?? "";
  } catch {
    return "";
  }
};
export const rememberAircraft = (t: string) => {
  try {
    if (t) localStorage.setItem(TYPE_KEY, t);
  } catch {
    /* storage unavailable */
  }
};
