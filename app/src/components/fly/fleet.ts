// The pilot's aircraft, arranged: maker, aircraft, type, livery and version.
import { useEffect, useState } from "react";
import { flightImage, flightNeeds, isOn, liveryFits, switchAddons, type Addon, type AddonsState, type FlightChoices, type HangarAircraft } from "../../lib/addons";

/** One product: the pilot's own folder for it ("Fenix A320 Family"). */
export interface Fleet {
  name: string;
  maker: string;
  types: PlaneType[];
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
  ["Airbus", /\bA-?(2[12]0|3[0-8]0|31[89]|32[01]|400M)|\bH1[2-7][05]\b|beluga/i],
  ["Boeing", /\bB?7[0-8]7\b|\bB(52|17)\b/i],
  ["McDonnell Douglas", /\b(MD|DC)-?\d/i],
  ["Embraer", /\bE-?(1[79][05]|70|75|90|95)\b|\bERJ|embraer|phenom|legacy/i],
  ["Bombardier", /\bCRJ|bombardier|challenger|global \d|learjet/i],
  ["De Havilland", /dash ?8|\bQ400|twin otter|DHC|beaver/i],
  ["ATR", /\bATR/i],
  ["Fokker", /fokker|\bF-?(27|28|50|70|100)\b/i],
  ["British Aerospace", /\bBAe|\b146\b|avro|jetstream|concorde/i],
  ["Cessna", /cessna|caravan|citation|\bC-?(1[5-9]\d|20[68]|3\d\d|4\d\d)\b|longitude/i],
  ["Beechcraft", /beech|king air|baron|bonanza/i],
  ["Diamond", /diamond|\bDA-?(20|40|42|50|62)/i],
  ["Honda", /honda|hjet/i],
  ["Piper", /piper|\bPA-?\d\d/i],
  ["Cirrus", /cirrus|\bSR-?2\d/i],
  ["Pilatus", /pilatus|\bPC-?\d/i],
  ["Daher", /daher|\bTBM/i],
  ["Gulfstream", /gulfstream|\bG-?[4-7]\d0\b/i],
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

/** Everything the pilot has, by maker, and by the number in the name: the 737 before the 757. */
export function fleets(c: FlightChoices, addons: Addon[]): Fleet[] {
  const byPath = new Map(addons.map((a) => [a.path, a]));
  const by = new Map<string, HangarAircraft[]>();
  for (const p of c.aircraft) {
    const addon = byPath.get(p.addon);
    // "Aircraft/PMDG 737-800/…": the second folder is the product. Loose in the first one, the add-on itself is.
    const name = addon?.group.split("/")[1] || addon?.title || addon?.name || p.maker || p.title;
    by.set(name, [...(by.get(name) ?? []), p]);
  }
  const all = [...by.entries()].map(([name, planes]): Fleet => {
    const text = `${name} ${planes[0]!.model} ${planes[0]!.title}`;
    const builder = planes.find((p) => p.builder)?.builder ?? "";
    const maker = MAKERS.find(([, like]) => like.test(text))?.[0] ?? (builder ? builder.charAt(0) + builder.slice(1).toLowerCase() : OTHER);
    const types = new Map<string, HangarAircraft[]>();
    for (const p of planes) {
      const type = typeAndRest(p)[0];
      types.set(type, [...(types.get(type) ?? []), p]);
    }
    // "757" next to "757-200" is the same one, written shorter.
    for (const [short, list] of [...types]) {
      const longer = [...types.keys()].filter((t) => t.startsWith(`${short}-`));
      if (longer.length !== 1) continue;
      types.set(longer[0]!, [...types.get(longer[0]!)!, ...list]);
      types.delete(short);
    }
    const sorted = [...types].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
    return { name, maker, types: sorted.map(([type, list]) => ({ name: type, planes: list, paints: paintsOf(c, name, type, list) })) };
  });
  const number = (f: Fleet) => /\d+/.exec(f.name)?.[0] ?? f.name;
  const last = (f: Fleet) => Number(f.maker === OTHER);
  return all.sort((a, b) => last(a) - last(b) || a.maker.localeCompare(b.maker) || number(a).localeCompare(number(b), undefined, { numeric: true }) || a.name.localeCompare(b.name));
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
  return { aircraft, liveries, on: aircraft.some((a) => isOn(a, s)), own: aircraft.some((a) => a.library) };
}

/** Into the Community folder with everything it needs, or out of it with its liveries. */
export async function switchFleet(f: Fleet, parts: Parts, on: boolean) {
  const mine = [...parts.aircraft, ...parts.liveries].filter((a) => a.library).map((a) => a.path);
  if (!on) return switchAddons([], mine);
  // Its sounds or data may be an add-on of their own.
  const titles = parts.aircraft.map((a) => f.types.flatMap((t) => t.planes).find((p) => p.addon === a.path)?.title);
  const more = await Promise.all(titles.map((t) => (t ? flightNeeds(t, null).catch(() => []) : [])));
  return switchAddons([...new Set([...mine, ...more.flat()])], []);
}

const DESIGNATORS: Record<string, string> = {
  A20N: "A320", A21N: "A321", A332: "A330-200", A333: "A330-300", A339: "A330-900", A359: "A350-900", A35K: "A350-1000", A388: "A380", BCS1: "A220-100", BCS3: "A220-300",
  B37M: "737-MAX7", B38M: "737-MAX8", B39M: "737-MAX9", B77L: "777F", B77W: "777-300ER", B78X: "787-10", C208: "caravan", HDJT: "honda",
};
/** A flight plan says "B738"; that is this type of the pilot's fleet. */
export function typeFor(icao: string, fleet: Fleet[]): { fleet: Fleet; type: PlaneType } | undefined {
  const boeing = /^B7([0-8])([2-9])$/.exec(icao);
  const like = (DESIGNATORS[icao] ?? (boeing ? `7${boeing[1]}7-${boeing[2]}` : icao)).toLowerCase();
  if (like.length < 3) return undefined;
  const all = fleet.flatMap((f) => f.types.map((t) => ({ fleet: f, type: t })));
  return all.find((x) => x.type.name.toLowerCase().startsWith(like)) ?? all.find((x) => x.fleet.name.toLowerCase().includes(like));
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
