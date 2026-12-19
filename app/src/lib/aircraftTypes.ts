// Which aircraft fly a route: the types seen on the live board, or else the
// types an airline on the route flies that can cover the distance.
// SimBrief wants ICAO type designators, the live board often gives model names.

/** ICAO type designator for a model name like "Boeing 777-300ER" (or a designator as is). */
export function toIcaoType(model: string | null | undefined): string | null {
  if (!model) return null;
  const m = model.trim().toUpperCase().replace(/\s+/g, " ");
  if (/^[A-Z][A-Z0-9]{1,3}$/.test(m) && KNOWN.has(m)) return m;
  for (const [re, code] of MODELS) if (re.test(m)) return code;
  return /^[A-Z][A-Z0-9]{2,3}$/.test(m) ? m : null;
}

// Most specific first.
const MODELS: [RegExp, string][] = [
  [/A ?318/, "A318"],
  [/A ?319 ?NEO|A ?319N/, "A19N"],
  [/A ?319/, "A319"],
  [/A ?320 ?NEO|A ?320N/, "A20N"],
  [/A ?320/, "A320"],
  [/A ?321 ?(NEO|LR|XLR)|A ?321N/, "A21N"],
  [/A ?321/, "A321"],
  [/A ?220-?100|CS ?100|BD-?500-?1A10/, "BCS1"],
  [/A ?220|CS ?300|BD-?500/, "BCS3"],
  [/A ?330-?900|A ?330 ?NEO/, "A339"],
  [/A ?330-?800/, "A338"],
  [/A ?330-?300/, "A333"],
  [/A ?330-?200/, "A332"],
  [/A ?330/, "A333"],
  [/A ?340-?600/, "A346"],
  [/A ?340-?300/, "A343"],
  [/A ?340/, "A343"],
  [/A ?350-?1000/, "A35K"],
  [/A ?350/, "A359"],
  [/A ?380/, "A388"],
  [/737 ?MAX ?10|737-?10/, "B3XM"],
  [/737 ?MAX ?9|737-?9/, "B39M"],
  [/737 ?MAX ?8|737-?8 ?MAX|737-?8(?!00)/, "B38M"],
  [/737 ?MAX ?7|737-?7(?!00)/, "B37M"],
  [/737 ?MAX/, "B38M"],
  [/737-?900/, "B739"],
  [/737-?800/, "B738"],
  [/737-?700/, "B737"],
  [/737-?600/, "B736"],
  [/737-?500/, "B735"],
  [/737-?400/, "B734"],
  [/737-?300/, "B733"],
  [/737/, "B738"],
  [/747-?8/, "B748"],
  [/747-?400/, "B744"],
  [/747/, "B744"],
  [/757-?300/, "B753"],
  [/757/, "B752"],
  [/767-?400/, "B764"],
  [/767-?300/, "B763"],
  [/767-?200/, "B762"],
  [/767/, "B763"],
  [/777-?300 ?ER|777-?3.?ER|77W/, "B77W"],
  [/777-?300/, "B773"],
  [/777-?200 ?LR|77L/, "B77L"],
  [/777-?200/, "B772"],
  [/777-?9|777X/, "B779"],
  [/777/, "B77W"],
  [/787-?10/, "B78X"],
  [/787-?9/, "B789"],
  [/787-?8/, "B788"],
  [/787/, "B789"],
  [/E ?-?175|ERJ ?-?175|EMBRAER 175/, "E175"],
  [/E ?-?170|ERJ ?-?170|EMBRAER 170/, "E170"],
  [/E ?-?190 ?-?E2|E190-E2|EMBRAER 190-?E2/, "E290"],
  [/E ?-?195 ?-?E2|E195-E2|EMBRAER 195-?E2/, "E295"],
  [/E ?-?190|ERJ ?-?190|EMBRAER 190/, "E190"],
  [/E ?-?195|ERJ ?-?195|EMBRAER 195/, "E195"],
  [/ERJ ?-?145|EMBRAER 145/, "E145"],
  [/CRJ ?-?900|CRJ ?9/, "CRJ9"],
  [/CRJ ?-?700|CRJ ?7/, "CRJ7"],
  [/CRJ ?-?1000|CRJ ?X/, "CRJX"],
  [/CRJ ?-?200|CRJ ?2|CRJ/, "CRJ2"],
  [/ATR ?72/, "AT76"],
  [/ATR ?42/, "AT46"],
  [/DASH ?8-?400|Q400|DHC-?8-?400/, "DH8D"],
  [/DASH ?8|DHC-?8/, "DH8D"],
  [/FOKKER ?100/, "F100"],
  [/FOKKER ?70/, "F70"],
  [/SAAB ?2000/, "SB20"],
  [/SAAB ?340/, "SF34"],
];

/** Practical range in nm with a full cabin (rounded, for picking types, not for planning). */
const RANGE: Record<string, number> = {
  A318: 3100, A319: 3300, A19N: 3600, A320: 3100, A20N: 3400, A321: 3000, A21N: 3800,
  BCS1: 3100, BCS3: 3300,
  A332: 6600, A333: 5600, A338: 7500, A339: 6500, A343: 7000, A346: 7500, A359: 8000, A35K: 8400, A388: 8000,
  B736: 3000, B737: 3000, B738: 2900, B739: 2900, B37M: 3800, B38M: 3500, B39M: 3500, B3XM: 3100,
  B744: 7200, B748: 7700, B752: 3900, B753: 3400, B762: 6000, B763: 5900, B764: 5600,
  B772: 5200, B77L: 8500, B773: 6000, B77W: 7300, B779: 7200, B788: 7300, B789: 7500, B78X: 6300,
  E170: 2100, E175: 2200, E190: 2400, E195: 2300, E290: 2800, E295: 2600, E145: 1500,
  CRJ2: 1500, CRJ7: 1400, CRJ9: 1500, CRJX: 1600, AT46: 700, AT76: 800, DH8D: 1100, F100: 1300, F70: 1100, SB20: 1200, SF34: 900,
  B734: 2300, B733: 2200, B735: 2400,
};
const KNOWN = new Set(Object.keys(RANGE));
const WIDE = new Set(["A332", "A333", "A338", "A339", "A343", "A346", "A359", "A35K", "A388", "B744", "B748", "B762", "B763", "B764", "B772", "B77L", "B773", "B77W", "B779", "B788", "B789", "B78X"]);

/**
 * The types an airline would put on a route this long, most likely first (at
 * most three): they must cover the distance, short routes get its narrowbodies
 * and long ones its widebodies when it has them.
 */
function fleetFor(airline: string, nm: number | null): string[] {
  const fleet = (FLEETS[airline] ?? []).filter((t) => KNOWN.has(t));
  if (nm == null) return fleet.slice(0, 3);
  const fits = fleet.filter((t) => (RANGE[t] ?? 3000) >= nm * 1.05);
  const narrow = fits.filter((t) => !WIDE.has(t));
  const wide = fits.filter((t) => WIDE.has(t));
  const pick = nm < 1000 ? (narrow.length ? narrow : wide) : nm > 2200 ? (wide.length ? wide : narrow) : fits;
  return pick.slice(0, 3);
}

/**
 * Main passenger fleets of larger airlines (by IATA code), as ICAO types, most
 * common first. A guide for picking an aircraft, not a schedule.
 */
const FLEETS: Record<string, string[]> = {
  // Europe
  KL: ["B738", "B739", "B77W", "B789", "B78X", "A332", "A333", "A21N", "B772"],
  WA: ["E190", "E195", "E295", "E175"],
  HV: ["B738", "B38M", "B737"],
  AF: ["A320", "A319", "A321", "A20N", "BCS3", "B77W", "A359", "B772", "B789"],
  LH: ["A320", "A20N", "A321", "A21N", "A319", "A333", "A343", "A346", "A359", "B748", "B789"],
  LX: ["BCS3", "BCS1", "A320", "A20N", "A321", "A21N", "A333", "A343", "B77W"],
  OS: ["A320", "A20N", "A321", "E195", "B763", "B772"],
  SN: ["A320", "A319", "A20N", "A333"],
  BA: ["A320", "A20N", "A319", "A321", "A21N", "E190", "B772", "B77W", "B789", "B78X", "A35K", "A388"],
  IB: ["A320", "A20N", "A321", "A21N", "A333", "A359"],
  VY: ["A320", "A20N", "A321", "A21N"],
  TP: ["A20N", "A21N", "A320", "A321", "E195", "A339"],
  AZ: ["A20N", "A320", "A319", "A21N", "A339", "A359", "B77W"],
  SK: ["A20N", "A21N", "A320", "CRJ9", "A333", "A359"],
  AY: ["A320", "A321", "A319", "AT76", "E190", "A359", "A333"],
  LO: ["B38M", "B738", "E195", "E175", "E170", "BCS3", "B789", "B788"],
  TK: ["A21N", "A321", "A20N", "B38M", "B738", "B39M", "A333", "A359", "B77W", "B789"],
  PC: ["A20N", "A21N", "A320"],
  U2: ["A320", "A20N", "A319", "A21N"],
  EC: ["A320", "A20N", "A21N"],
  FR: ["B738", "B38M"],
  W6: ["A21N", "A321", "A320"],
  EW: ["A320", "A319", "A20N"],
  DE: ["A320", "A321", "A333", "A339"],
  X3: ["B38M", "B738"],
  EI: ["A320", "A20N", "A21N", "A333"],
  VS: ["B789", "A35K", "A339"],
  LS: ["B738", "A21N", "A321"],
  // Middle East
  EK: ["B77W", "A388"],
  FZ: ["B38M", "B738", "B39M"],
  QR: ["B77W", "A359", "A35K", "B789", "B788", "A320", "A21N", "B38M", "A388", "B77L"],
  EY: ["B789", "B78X", "B77W", "A35K", "A320", "A321", "A21N", "A388"],
  G9: ["A320", "A20N", "A21N"],
  SV: ["A320", "A20N", "A21N", "B77W", "B789", "B78X", "A333"],
  XY: ["A20N", "A21N", "A320"],
  GF: ["A20N", "A21N", "A320", "B789"],
  WY: ["B38M", "B738", "B789", "B788", "A332"],
  RJ: ["A320", "A20N", "E195", "B788"],
  ME: ["A20N", "A21N", "A320", "A333"],
  J9: ["A20N", "A320", "A21N"],
  KU: ["A20N", "A320", "A332", "A339", "B77W"],
  OV: ["A20N", "A21N", "B38M"],
  "3L": ["A20N", "A320"],
  F3: ["A20N", "A21N"],
  PK: ["A320", "B77W", "B772", "AT76"],
  IR: ["A320", "A321", "A333", "A343"],
  MS: ["A20N", "A21N", "B738", "A333", "B789", "B77W", "BCS3"],
  // Asia and Pacific
  SQ: ["A359", "B78X", "B38M", "B77W", "A388"],
  TR: ["A20N", "A21N", "A320", "B788", "B789"],
  CX: ["A333", "A359", "A35K", "B77W", "A21N", "A321"],
  NH: ["B788", "B789", "B78X", "A20N", "A21N", "B738", "B77W", "B772", "A388"],
  JL: ["B738", "B789", "B788", "A359", "A35K", "B763", "B77W"],
  KE: ["B77W", "A333", "B789", "B78X", "B738", "B38M", "A21N", "A388", "B748"],
  OZ: ["A321", "A21N", "A333", "A359", "B77W", "A388"],
  CI: ["A21N", "A333", "A359", "B77W", "B78X"],
  BR: ["A21N", "A321", "A333", "B78X", "B789", "B77W"],
  CA: ["A320", "A321", "A20N", "B738", "B38M", "A333", "B789", "B77W", "B748"],
  MU: ["A320", "A20N", "A321", "B738", "A333", "A359", "B77W", "B789"],
  CZ: ["A320", "A20N", "A321", "B738", "B38M", "A333", "B788", "B789", "B77W", "A359"],
  TG: ["A20N", "A333", "A359", "B788", "B789", "B77W"],
  VN: ["A321", "A21N", "A359", "B789", "B78X"],
  MH: ["B738", "B38M", "A333", "A339", "A359"],
  GA: ["B738", "A333", "A339", "B77W"],
  PR: ["A321", "A21N", "A333", "A359"],
  AI: ["A20N", "A21N", "A320", "A321", "B788", "B77W", "B77L", "A359"],
  "6E": ["A20N", "A21N", "A320", "AT76"],
  QF: ["B738", "A21N", "A332", "A333", "B789", "A388"],
  VA: ["B738", "B38M"],
  NZ: ["A20N", "A21N", "A320", "B789", "B77W", "AT76"],
  AK: ["A320", "A20N", "A21N"],
  // Americas
  AA: ["A321", "A21N", "B738", "B38M", "A319", "A320", "B788", "B789", "B772", "B77W", "E175", "CRJ9"],
  DL: ["A321", "A21N", "B739", "B752", "A320", "A319", "BCS1", "BCS3", "A333", "A339", "A359", "B763", "E175", "CRJ9"],
  UA: ["B738", "B739", "B38M", "B39M", "A320", "A319", "A21N", "B752", "B763", "B772", "B77W", "B789", "B78X", "B788", "E175"],
  WN: ["B737", "B38M", "B738"],
  B6: ["A320", "A321", "A21N", "BCS3"],
  AS: ["B739", "B38M", "B39M", "B738", "E175"],
  NK: ["A20N", "A320", "A21N"],
  F9: ["A20N", "A21N", "A320"],
  AC: ["A320", "A321", "A319", "BCS3", "B38M", "B789", "B788", "B77W", "A333", "E175", "DH8D"],
  WS: ["B38M", "B738", "B737", "B789", "DH8D"],
  AM: ["B38M", "B39M", "B738", "B789", "B788", "E190"],
  LA: ["A320", "A321", "A20N", "A21N", "A319", "B789", "B788", "B763", "B77W"],
  AV: ["A20N", "A320", "A319", "B788"],
  CM: ["B38M", "B738", "B39M"],
  G3: ["B38M", "B737", "B738"],
  AD: ["A20N", "E195", "E295", "AT76", "A339"],
  // Africa
  ET: ["B38M", "B738", "DH8D", "B788", "B789", "A359", "B77W"],
  AT:["B738", "B38M", "E190", "B788", "B789"],
  SA: ["A320", "A20N", "A333", "A359"],
  KQ: ["B738", "E190", "B788"],
};

export interface RouteType {
  type: string;
  /** Seen on the live board this many times; 0 for a type from an airline's fleet. */
  seen: number;
  /** Airlines (IATA) on the route that fly it, for fleet types. */
  airlines: string[];
}

/** The types that fly a route: seen ones first, then fleet types that cover the distance. */
export function routeTypes(seen: [string, number][], carriers: string[], nm: number | null): RouteType[] {
  const out = new Map<string, RouteType>();
  for (const [model, n] of seen) {
    const t = toIcaoType(model);
    if (!t) continue;
    const r = out.get(t) ?? { type: t, seen: 0, airlines: [] };
    r.seen += n;
    out.set(t, r);
  }
  // Fleet types in airline order: each airline's most likely type comes early.
  const lists = carriers.map((c) => ({ c, types: fleetFor(c, nm) }));
  for (let i = 0; lists.some((l) => i < l.types.length); i++)
    for (const { c, types } of lists) {
      const t = types[i];
      if (!t) continue;
      const r = out.get(t) ?? { type: t, seen: 0, airlines: [] };
      if (!r.airlines.includes(c)) r.airlines.push(c);
      out.set(t, r);
    }
  return [...out.values()].sort((a, b) => b.seen - a.seen);
}

/**
 * The type an airline (IATA) most likely flies on this route: the one seen most
 * on its own live flights, else its most common fleet type that covers the distance.
 */
export function likelyType(
  airline: string | null,
  nm: number | null,
  flights: { number: string | null; aircraft: string | null }[],
  types: RouteType[],
): string | null {
  if (airline) {
    const count = new Map<string, number>();
    for (const f of flights) {
      const t = toIcaoType(f.aircraft);
      if (t && f.number?.replace(/\s+/g, "").toUpperCase().startsWith(airline)) count.set(t, (count.get(t) ?? 0) + 1);
    }
    const best = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best) return best[0];
    const fleet = fleetFor(airline, nm)[0];
    if (fleet) return fleet;
    // An airline we know nothing about: no other airline's type.
    return types.find((t) => t.seen > 0)?.type ?? null;
  }
  return types[0]?.type ?? null;
}
