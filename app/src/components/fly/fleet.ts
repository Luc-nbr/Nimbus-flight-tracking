// The pilot's aircraft, arranged: maker, aircraft, type, livery and version.
import { useEffect, useState } from "react";
import { AIRLINES } from "./airlines";
import { flightImage, flightNeeds, isOn, liveryFits, planes, switchAddons, type Addon, type AddonsState, type FlightChoices, type HangarAircraft } from "../../lib/addons";

/** One product: the pilot's own folder for it ("Fenix A320 Family"). */
export interface Fleet {
  name: string;
  maker: string;
  types: PlaneType[];
  /** It comes with the simulator or from its Marketplace: always there, nothing to switch. */
  builtIn?: boolean;
}
/** "A319": what a pilot would call another aircraft. */
export interface PlaneType {
  name: string;
  planes: HangarAircraft[];
  paints: Paint[];
}
/** A livery, with every version of the type it can be loaded on. */
export interface Paint {
  key: string;
  name: string;
  /** The registration, and what else its maker says about it. */
  detail: string;
  /** An airline or operator, not the maker's own colours or a plain one. */
  airline: boolean;
  options: Version[];
}
export interface Version {
  /** For the simulator. The livery is empty when it is part of the aircraft. */
  aircraft: string;
  livery: string;
  tail: string;
  image: string | null;
  /** "Pratt & Whitney, no winglets". */
  label: string;
  /** The add-on this livery comes in; empty for the simulator's own aircraft. */
  addon: string;
}

// Add-ons rarely say who built the real aircraft; its type does.
const MAKERS: [string, RegExp][] = [
  ["Airbus", /\bA-?(2[12]0|3[0-8]0|31[89]|32[01]|400M)|\bH1[2-7][05]\b|beluga|eurocopter/i],
  ["Boeing", /\bB?7[0-8]7\b|\bB(52|17)\b/i],
  ["Douglas", /\bDC-?3\b/i],
  ["McDonnell Douglas", /\b(MD|DC)-?\d/i],
  ["Embraer", /\bE-?(1[79][05]|70|75|90|95)\b|\bERJ|embraer|phenom|legacy/i],
  ["Bombardier", /\bCRJ|bombardier|challenger|global \d|learjet/i],
  ["De Havilland", /dash ?8|\bQ400|twin otter|DHC|beaver/i],
  ["ATR", /\bATR/i],
  ["Fokker", /fokker|\bF-?(27|28|50|70|100)\b/i],
  ["British Aerospace", /\bBAe|\b146\b|avro|jetstream|concorde/i],
  ["Cessna", /cessna|caravan|citation|\bC-?(1[5-9]\d|20[68]|3\d\d|4\d\d)(?!\d)|longitude/i],
  ["Beechcraft", /beech|king air|baron|bonanza/i],
  ["Diamond", /diamond|\bDA-?(20|40|42|50|62)/i],
  ["Honda", /honda|hjet/i],
  ["Piper", /piper|\bPA-?\d\d/i],
  ["Cirrus", /cirrus|vision jet|\bSR-?2\d/i],
  ["Pilatus", /pilatus|\bPC-?\d/i],
  ["Daher", /daher|\bTBM/i],
  ["Gulfstream", /gulfstream|\bG-?[4-7]\d0\b/i],
  ["Bell", /\bbell\b/i],
  ["CubCrafters", /\b(x|nx)cub\b/i],
  ["Zlin", /\bzlin\b/i],
  ["Robin", /\brobin\b/i],
  ["Pipistrel", /pipistrel/i],
];
const OTHER = "Other aircraft";

const REGISTRATION = /\b(?:N[1-9]\d{0,4}[A-Z]{0,2}|JA\d{2,4}[A-Z]{0,2}|HL\d{4}|(?!F-\d|A-\d)(?:[A-Z][A-Z0-9]?|\d[A-Z])-[A-Z0-9]{3,5})\b/;
/** A registration in a text: "Air France 'F-HUVG'". */
export const registration = (text: string) => REGISTRATION.exec(text)?.[0] ?? "";

const HOUSE = "House colours";
const PLAIN = /\b(house|white|black|blue|red|green|yellow|silver|gr[ea]y|orange|default|standard|plain|blank|factory|stripes?|ribbon|flow|claws|move|wings|split|deluxe|dreamline)\b/i;

const WORDS: [RegExp, string][] = [
  [/\bPAX\b/g, "Passenger"],
  [/\bSSW\b/g, "Split scimitar winglets"],
  [/\bN\/W\b|\bNon-winglet\b/g, "No winglets"],
  [/\bScimitar\/W\b/g, "Scimitar winglets"],
  [/\bBW\b/g, "Blended winglets"],
  [/\bSL\b/g, "Sharklets"],
  [/\bWF\b/g, "Wingtip fences"],
  [/\bCFM\b/g, "CFM engines"],
  [/\bIAE\b/g, "IAE engines"],
  [/\bPW\b/g, "Pratt & Whitney"],
  [/\bRR\b|\bRolls Royce\b/g, "Rolls-Royce"],
  [/\bGE\b/g, "General Electric"],
  [/\bEA\b/g, "Engine Alliance"],
  [/\bAWE\b|\b(?:4|Four)[ -]?Door(?: Config)?\b/gi, "Four doors"],
  [/(\d+) ?Seats?\b/gi, "$1 seats"],
  [/\bULR\b/g, "Ultra long range"],
  [/\bhouse\b/gi, ""],
];
/** Names, which keep their capitals inside a sentence. */
const NAMES = /^(Pratt|Rolls|General|Engine|Trent|CFM|IAE)/;

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pieces = (s: string) => s.split(/\s*\|\s*|\s*[()[\]]\s*|\s+-\s+/).filter(Boolean);

/** "737-800 | PAX | BW" is the type 737-800, and then the version. */
function typeAndRest(p: HangarAircraft): [string, string[]] {
  const parts = pieces(p.model || p.title).filter((x) => x !== p.maker);
  const first = parts[0] ?? p.title;
  // The word with a number in it is the type: "BBJ2" after it is a version.
  const type = /[\w-]*\d[\w-]*/.exec(first)?.[0];
  if (!type) return [first, parts.slice(1)];
  return [type.replace(/^B(?=7\d7)/, ""), [first.slice(first.indexOf(type) + type.length).trim(), ...parts.slice(1)]];
}

function versionLabel(type: string, rest: string[], variation: string, maker: string): string {
  const own = pieces(variation).filter((x) => x !== maker).map((x) => x.replace(type, "").trim());
  const words = [...rest, ...own]
    .flatMap((x) => WORDS.reduce((s, [from, to]) => s.replace(from, `|${to}|`), x).split("|"))
    .map((x) => x.trim())
    .filter(Boolean);
  // Said twice, or once shorter: only the longest stays.
  const said = words.filter((x, i) => !words.some((y, j) => i !== j && y.toLowerCase().includes(x.toLowerCase()) && (y.length > x.length || j < i)));
  const text = said.map((x) => (NAMES.test(x) || !/^[A-Z][a-z]|^NO /.test(x) ? x : x.toLowerCase())).join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1) || "Standard";
}

/** "[EA] Emirates A6-EOE Arsenal" is Emirates, A6-EOE, Arsenal. */
function readable(full: string, type: string, fleet: string): { name: string; detail: string; tail: string; airline: boolean } {
  const tail = registration(full);
  const text = full.replace(/^\s*\[[^\]]*\]\s*/, "").replace(new RegExp(`\\s*${escaped(type)}\\b`, "g"), "").replace(/\bdefault\b| -\d{3,4}\b/gi, "").trim();
  if (/\bhouse\b/i.test(text)) return { name: HOUSE, detail: "", tail, airline: false };
  const ends = [tail ? text.indexOf(tail) : -1, text.search(/\s*['‘(|]/)].filter((i) => i > 0);
  const name = (ends.length ? text.slice(0, Math.min(...ends)) : text).trim();
  if (!name || name === tail) return { name: tail || "Standard", detail: "", tail, airline: false };
  const more = text
    .slice(name.length)
    .replace(tail, "")
    .split(/['‘’"()|]+/)
    .map((x) => x.trim())
    .filter((x) => x && !/^((19|20)\d\d|standard|[OA]WE|RR|PW)$/i.test(x));
  const own = fleet.toLowerCase().startsWith(name.toLowerCase().split(" ")[0]!);
  return { name: name.charAt(0).toUpperCase() + name.slice(1), detail: [tail, ...more].filter(Boolean).join(", "), tail, airline: !own && !PLAIN.test(name) };
}

function paintsOf(c: FlightChoices, fleet: string, type: string, planes: HangarAircraft[]): Paint[] {
  const by = new Map<string, Paint>();
  const add = (full: string, tail: string, version: Omit<Version, "tail">) => {
    const { tail: read, ...r } = readable(full, type, fleet);
    // Its own registration tells two aircraft of one airline apart.
    if (r.airline && !read) r.detail = [registration(tail), r.detail].filter(Boolean).join(", ");
    const key = `${r.name} ${r.detail}`;
    const option = { ...version, tail: tail || read };
    const p = by.get(key);
    if (!p) by.set(key, { key, ...r, options: [option] });
    else if (!p.options.some((o) => o.aircraft === option.aircraft)) p.options.push(option);
  };
  for (const a of planes) {
    const [, rest] = typeAndRest(a);
    const liveries = c.liveries.filter((l) => liveryFits(l, a));
    if (liveries.length) {
      const label = versionLabel(type, rest, a.variation, a.maker);
      for (const l of liveries) add(l.name, l.tail, { aircraft: a.title, livery: l.folder, image: l.image, label, addon: l.addon });
      continue;
    }
    // An older add-on: every livery is an aircraft of its own, and its variation is the livery's name.
    const model = new Set(pieces(a.model));
    const named = /\bhouse\b/i.test(a.variation) || pieces(a.variation).some((x) => !model.has(x) && x !== a.maker && x !== type);
    add(named ? a.variation : "Standard", a.tail, { aircraft: a.title, livery: "", image: a.image, label: versionLabel(type, rest, "", a.maker), addon: a.addon });
  }
  return [...by.values()].sort((a, b) => Number(b.airline) - Number(a.airline) || a.name.localeCompare(b.name) || a.detail.localeCompare(b.detail));
}

const makerOf = (text: string, builder = "") => MAKERS.find(([, like]) => like.test(text))?.[0] ?? (builder ? builder.charAt(0) + builder.slice(1).toLowerCase() : OTHER);

/** By maker, and by the number in the name: the 737 before the 757. The pilot's add-ons before what MSFS has. */
function arranged(all: Fleet[]): Fleet[] {
  const number = (f: Fleet) => /\d+/.exec(f.name)?.[0] ?? f.name;
  const last = (f: Fleet) => Number(f.maker === OTHER);
  return all.sort((a, b) => last(a) - last(b) || a.maker.localeCompare(b.maker) || Number(a.builtIn ?? false) - Number(b.builtIn ?? false) || number(a).localeCompare(number(b), undefined, { numeric: true }) || a.name.localeCompare(b.name));
}

/** Where the name of an aircraft ends, and how it is fitted out begins. */
const FITTED =
  /\s+(?=(?:passengers?|cargo|freighter|vip|bbj|eis\d|private|aerial(?:app)?|scientific|skydive|medic|medevac|floats?|skis?|wheels|tow|rescue|firefighting|air ambulance|ambulance|search|sightseeing|highline|stol|classic|g1000|ifd|g950|gauge|amphibious|fairing|standard|tundra|lite|winglets|complete|executive|family|default|lifting|reno|race|spray|pro|manchester|oberon|tristan|asobo|microsoft)\b)|\s*[:(/]|\s+-\s/i;
/** Not what most flights are made with: after the others. */
const SPECIAL = /freight|cargo|vip|bbj|charter|aerial|rescue|medic|medevac|skydive|scientific|float|ski|tow|fire|ambulance|search|p2f|beluga|\dF$/i;

/** "A340-300 VIP EIS1" is an A340, of the type A340-300, fitted out as "VIP EIS1". */
function simulatorName(title: string): { product: string; type: string; fitted: string } {
  const t = title.replace(/_/g, " ").replace(/\s*\[[^\]]*\]/g, "").replace(/^(asobo|microsoft|fsreborn)\s+/i, "").replace("PC-12NGX", "PC-12 NGX").trim();
  // Of these every livery is an aircraft of its own.
  const at = /^(Douglas DC-3|Edge540)(?=\s)/.exec(t)?.[0].length ?? FITTED.exec(t)?.index ?? t.length;
  const type = t.slice(0, at) || t;
  const words = pieces(t.slice(at).replace(/^[\s:/-]+/, ""));
  return { product: /^(A3\d0|7\d7)(?=[-\s])/.exec(type)?.[0] ?? type, type, fitted: words.map((w) => WORDS.reduce((s, [from, to]) => s.replace(from, to), w)).join(", ") };
}

/**
 * The aircraft that come with MSFS or from its Marketplace. Their files are
 * closed, so this is what the simulator told about them: no pictures, and its
 * liveries cannot be asked for. Those only for traffic, its own and those of
 * FSLTL and the like, are not for flying.
 */
const TRAFFIC = /passive|^(FSLTL|FAIB|AIG(AIM)?)[ _-]/i;
export function simulatorFleets(c: FlightChoices, own: Fleet[]): Fleet[] {
  const products = new Map<string, Map<string, { title: string; fitted: string }[]>>();
  for (const { title } of planes(c).filter((p) => !p.own && !TRAFFIC.test(p.title))) {
    const { product, type, fitted } = simulatorName(title);
    const types = products.get(product) ?? new Map<string, { title: string; fitted: string }[]>();
    products.set(product, types.set(type, [...(types.get(type) ?? []), { title, fitted }]));
  }
  const taken = new Set(own.map((f) => f.name));
  // The plain one first, then with passengers.
  const special = (s: string) => (!s || /^standard/i.test(s) ? -2 : /^passengers?$/i.test(s) ? -1 : Number(SPECIAL.test(s)));
  return [...products].map(([product, types]): Fleet => ({
    name: taken.has(product) ? `${product} (MSFS)` : product,
    maker: makerOf(product),
    builtIn: true,
    types: [...types]
      .sort(([a], [b]) => special(a) - special(b) || a.localeCompare(b, undefined, { numeric: true }))
      .map(([type, list]) => {
        const sorted = list.sort((a, b) => special(a.fitted) - special(b.fitted) || a.fitted.localeCompare(b.fitted));
        const options = sorted.map(({ title, fitted }): Version => ({ aircraft: title, livery: "", tail: "", image: null, label: fitted || "Standard", addon: "" }));
        return {
          name: type,
          planes: sorted.map(({ title }) => ({ title, maker: "", builder: "", icao: "", model: type, variation: "", family: `msfs ${title}`, base: "", tags: [], tail: "", image: null, addon: "" })),
          paints: [{ key: "Standard", name: "Standard", detail: "", airline: false, options }],
        };
      }),
  }));
}

/** Everything there is to fly: the pilot's add-ons and what MSFS has itself. */
export function wholeFleet(c: FlightChoices, addons: Addon[]): Fleet[] {
  const own = fleets(c, addons);
  return arranged([...own, ...simulatorFleets(c, own)]);
}

/** The pilot's add-ons. */
export function fleets(c: FlightChoices, addons: Addon[]): Fleet[] {
  const byPath = new Map(addons.map((a) => [a.path, a]));
  const by = new Map<string, HangarAircraft[]>();
  const families = new Map<string, HangarAircraft>();
  for (const p of c.aircraft) if (!families.has(p.family)) families.set(p.family, p);
  /** A repaint belongs to the aircraft it is painted on, wherever its add-on is. */
  const real = (p: HangarAircraft) => {
    const seen = new Set([p.family]);
    for (let next = families.get(p.base); next && !seen.has(next.family); next = families.get(next.base)) (seen.add(next.family), (p = next));
    return p;
  };
  for (const p of c.aircraft) {
    const addon = byPath.get(real(p).addon);
    // "Aircraft/PMDG 737-800/…": the second folder is the product. Loose in the first one, the add-on itself is.
    const name = addon?.group.split("/")[1] || addon?.title || addon?.name || p.maker || p.title;
    by.set(name, [...(by.get(name) ?? []), p]);
  }
  const all = [...by.entries()].map(([name, planes]): Fleet => {
    const text = `${name} ${planes[0]!.model} ${planes[0]!.title}`;
    const builder = planes.find((p) => p.builder)?.builder ?? "";
    const maker = makerOf(text, builder);
    const types = new Map<string, HangarAircraft[]>();
    for (const p of planes) {
      const type = typeAndRest(p)[0];
      types.set(type, [...(types.get(type) ?? []), p]);
    }
    // "757" next to "757-200" is the same one, written shorter.
    for (const [short, list] of [...types]) {
      const all = [...types.keys()].filter((t) => t.startsWith(`${short}-`));
      // With a 757-300 there too, the code for flight plans tells which one it is.
      const codes = new Set(list.map((p) => p.icao).filter(Boolean));
      const longer = all.length > 1 ? all.filter((t) => types.get(t)!.some((p) => codes.has(p.icao))) : all;
      if (longer.length !== 1) continue;
      types.set(longer[0]!, [...types.get(longer[0]!)!, ...list]);
      types.delete(short);
    }
    const sorted = [...types].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
    return { name, maker, types: sorted.map(([type, list]) => ({ name: type, planes: list, paints: paintsOf(c, name, type, list) })) };
  });
  return arranged(all);
}

/** What an aircraft is made of in the Community folder. */
export interface Parts {
  aircraft: Addon[];
  /** Add-ons with nothing but liveries for it. */
  liveries: Addon[];
  /** The simulator has it. */
  on: boolean;
  /** Kronos Flight can switch it: it is in the library. */
  own: boolean;
}
export function partsOf(f: Fleet, c: FlightChoices, s: AddonsState): Parts {
  const planes = f.types.flatMap((t) => t.planes);
  const of = new Set(planes.map((p) => p.addon));
  const painted = new Set(c.liveries.filter((l) => !of.has(l.addon) && planes.some((p) => liveryFits(l, p))).map((l) => l.addon));
  const all = s.addons.filter((a) => of.has(a.path));
  // An older livery is an aircraft of its own, but it does nothing without the real one.
  const real = all.filter((a) => a.kind !== "livery");
  const aircraft = real.length ? real : all;
  const liveries = s.addons.filter((a) => painted.has(a.path) || (all.includes(a) && !aircraft.includes(a)));
  return { aircraft, liveries, on: Boolean(f.builtIn) || aircraft.some((a) => isOn(a, s)), own: aircraft.some((a) => a.library) };
}

/** Into the Community folder with everything it needs, or out of it with its liveries. */
export async function switchFleet(f: Fleet, parts: Parts, on: boolean) {
  const mine = [...parts.aircraft, ...parts.liveries].filter((a) => a.library).map((a) => a.path);
  if (!on) return switchAddons([], mine);
  const onNow = [...parts.aircraft, ...parts.liveries].filter((a) => a.library && a.onIn.length).map((a) => a.path);
  // Its sounds or data may be an add-on of their own.
  const titles = parts.aircraft.map((a) => f.types.flatMap((t) => t.planes).find((p) => p.addon === a.path)?.title);
  const more = await Promise.all(titles.map((t) => (t ? flightNeeds(t, null).catch(() => []) : [])));
  // Two add-ons with the same folder name cannot be on together: one of them is enough.
  const folder = (path: string) => path.split(/[\\/]/).pop()!.toLowerCase();
  const all = [...new Set([...onNow, ...mine, ...more.flat()])];
  return switchAddons(all.filter((p, i) => all.findIndex((q) => folder(q) === folder(p)) === i), []);
}

const DESIGNATORS: Record<string, string> = {
  A20N: "A320", A21N: "A321", A332: "A330-200", A333: "A330-300", A339: "A330-900", A342: "A340-200", A343: "A340-300", A345: "A340-500", A346: "A340-600", A359: "A350-900", A35K: "A350-1000", A388: "A380", BCS1: "A220-100", BCS3: "A220-300",
  B37M: "737-MAX7", B38M: "737-MAX8", B39M: "737-MAX9", B77L: "777F", B77W: "777-300ER", B78X: "787-10", C208: "caravan", HDJT: "honda",
  AT46: "ATR 42-600", AT76: "ATR 72-600", B350: "king air", BE36: "bonanza", BE58: "baron", C25C: "CJ4", C700: "longitude", C750: "citation x", E55P: "phenom", PC12: "PC-12", SF50: "vision jet", TBM9: "TBM",
};
/** A flight plan says "B738"; that is this type of the pilot's fleet. */
export function typeFor(icao: string, fleet: Fleet[]): { fleet: Fleet; type: PlaneType } | undefined {
  const boeing = /^B7([0-8])([2-9])$/.exec(icao);
  // "737 Max 8" and "737-MAX8" are the same.
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const like = plain(DESIGNATORS[icao] ?? (boeing ? `7${boeing[1]}7-${boeing[2]}` : icao));
  if (like.length < 3) return undefined;
  const find = (builtIn: boolean) => {
    const all = fleet.filter((f) => Boolean(f.builtIn) === builtIn).flatMap((f) => f.types.map((t) => ({ fleet: f, type: t })));
    return all.find((x) => plain(x.type.name).startsWith(like)) ?? all.find((x) => plain(x.fleet.name).includes(like));
  };
  // An add-on of the pilot goes before what MSFS has itself.
  return find(false) ?? find(true);
}

/** Without a neo of the pilot's own, the older one is the nearest. */
const NEO: Record<string, string> = { A19N: "A319", A20N: "A320", A21N: "A321", A339: "A330" };

/**
 * The aircraft of a flight plan, from the pilot's fleet: of its type, with its
 * registration, else in the colours of its airline, else as it was chosen the
 * last time. `same` is false when it is only the nearest type there is;
 * nothing when there is none.
 */
export function plannedFor(
  plan: { aircraftIcao: string | null; registration: string | null; flightNumber: string | null; callsign: string | null },
  fleet: Fleet[],
  last: { aircraft: string; each: Record<string, [aircraft: string, livery: string]> },
): { version: Version; same: boolean } | undefined {
  const plain = (s: string) => s.replace(/[^\p{L}\d]/gu, "").toLowerCase();
  const tail = plain(plan.registration ?? "");
  const all = fleet.flatMap((f) => f.types.map((type) => ({ fleet: f, type })));
  const versions = (types: typeof all) => types.flatMap((t) => t.type.paints.flatMap((paint) => paint.options.map((version) => ({ ...t, paint, version }))));
  const icao = plan.aircraftIcao?.trim().toUpperCase() ?? "";

  let types = icao ? all.filter((t) => t.type.planes.some((p) => p.icao === icao)) : [];
  let same = true;
  if (!types.length && icao) {
    // Not every add-on says its type: then its name tells.
    const neo = NEO[icao];
    const named = all.filter((t) => !neo || new RegExp(`${neo}.*neo|${icao}|${neo}-9|${neo} ?X?LR`, "i").test(`${t.fleet.name} ${t.type.name} ${t.type.planes[0]?.title}`)).map((t) => ({ ...t.fleet, types: [t.type] }));
    let found = typeFor(icao, named);
    if (!found && neo) [found, same] = [typeFor(neo, fleet), false];
    // The other products with this type as well: the airline may be on one of those.
    if (found) types = all.filter((t) => t.type.name === found.type.name && Boolean(t.fleet.builtIn) === Boolean(found.fleet.builtIn));
  }
  if (!types.length) {
    const version = tail ? versions(all).find((v) => plain(v.version.tail) === tail)?.version : undefined;
    return version && { version, same: true };
  }
  const code = /^[A-Z]{3}(?=\d)/.exec(plan.flightNumber ?? "")?.[0] ?? /^[A-Z]{3}(?=\d)/.exec(plan.callsign ?? "")?.[0] ?? "";
  const names = AIRLINES[code] ?? [];
  const score = ({ fleet: f, type, paint, version: v }: ReturnType<typeof versions>[number]) => {
    const airline = code && (names.some((n) => plain(paint.name).startsWith(n)) || v.livery.toUpperCase().split(/[^A-Z\d]+/).includes(code));
    const [a, l] = last.each[f.name] ?? [];
    return (
      (tail && plain(v.tail) === tail ? 100 : 0) +
      // Rather no airline than another one.
      (airline ? 40 : paint.airline ? 0 : 2) +
      (v.aircraft === a && v.livery === l ? 8 : 0) +
      (type.planes.some((p) => p.title === last.aircraft) ? 4 : 0) -
      (SPECIAL.test(type.name) || /bbj|vip|freighter/i.test(v.label) ? 2 : 0) -
      (/no cabin|no winglets|basic/i.test(v.label) ? 1 : 0)
    );
  };
  const best = versions(types).reduce<{ version: Version; score: number } | null>((b, v) => (b && b.score >= score(v) ? b : { version: v.version, score: score(v) }), null);
  return best ? { version: best.version, same } : undefined;
}

/** What the types of an aircraft are called next to each other: without the words they all begin with. */
export function typeNames(types: PlaneType[]): string[] {
  const words = types.map((t) => t.name.split(" "));
  let n = 0;
  while (words.length > 1 && words.every((w) => w.length > n + 1 && w[n] === words[0]![n])) n++;
  return words.map((w) => w.slice(n).join(" "));
}

/** A picture made ready: cut out ones know where the aircraft is in it. */
export interface Picture {
  url: string;
  /** See-through around the aircraft. Otherwise it is a photo with a background. */
  cutout: boolean;
  /** Its own width in pixels, and width by height. */
  width: number;
  ratio: number;
  /** The aircraft in it, as parts of the width and height. */
  box: { left: number; top: number; right: number; bottom: number };
  /** The nose points right. */
  right: boolean;
}

async function load(path: string): Promise<Picture> {
  const blob = new Blob([await flightImage(path)]);
  const bitmap = await createImageBitmap(blob);
  const { width } = bitmap;
  const ratio = width / bitmap.height;
  const w = 240;
  const h = Math.max(1, Math.round(w / ratio));
  const ctx = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const { data } = ctx.getImageData(0, 0, w, h);
  const solid = (x: number, y: number) => data[(y * w + x) * 4 + 3]! > 90;
  let [left, top, right, bottom] = [w, h, 0, 0];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (solid(x, y)) {
        left = Math.min(left, x);
        right = Math.max(right, x + 1);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y + 1);
      }
  const cutout = right > left && !solid(1, 1) && !solid(w - 2, 1);
  // The fin is the highest part of an aircraft, so the nose is on the other side.
  let [fin, count] = [0, 0];
  for (let y = top; y < top + (bottom - top) * 0.15; y++) for (let x = left; x < right; x++) if (solid(x, y)) [fin, count] = [fin + x, count + 1];
  // A little room: the small copy may have missed the tip of the nose.
  const box = { left: Math.max(0, left - 1) / w, top: Math.max(0, top - 1) / h, right: Math.min(w, right + 1) / w, bottom: bottom / h };
  return {
    url: URL.createObjectURL(blob),
    cutout,
    width,
    ratio,
    box: cutout ? box : { left: 0, top: 0, right: 1, bottom: 1 },
    right: !count || fin / count < (left + right) / 2,
  };
}

const pictures = new Map<string, Promise<Picture | null>>();
const picture = (path: string) => {
  let p = pictures.get(path);
  if (!p) pictures.set(path, (p = load(path).catch(() => null)));
  return p;
};
/** The pictures take memory: gone when the screen closes. */
export function dropPictures() {
  for (const p of pictures.values()) void p.then((x) => x && URL.revokeObjectURL(x.url));
  pictures.clear();
}

/** Undefined while it loads, null when there is none. */
export function usePicture(path: string | null | undefined, wanted = true): Picture | null | undefined {
  const [got, setGot] = useState<{ path: string; picture: Picture | null } | null>(null);
  useEffect(() => {
    if (!path || !wanted) return;
    let current = true;
    void picture(path).then((p) => current && setGot({ path, picture: p }));
    return () => {
      current = false;
    };
  }, [path, wanted]);
  if (!path) return null;
  return got?.path === path ? got.picture : undefined;
}
