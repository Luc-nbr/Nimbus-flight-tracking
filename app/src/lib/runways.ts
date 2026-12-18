// Runway ends (position, true heading, displaced threshold) from OurAirports
// (public domain). The list (~4 MB) is downloaded once, kept in the browser
// cache for a month, and parsed once per session.
import { useQuery } from "@tanstack/react-query";
import { sameRunway, type FlightPlan } from "./tracker";

/**
 * The approach to the landing runway: "ILS 109.50 · 271°" when it has an ILS,
 * "RNAV / VISUAL" when SimBrief's runway analysis shows none, else "ARRIVAL".
 */
export function approachLabel(plan: FlightPlan) {
  if (plan.landingIlsMhz) return `ILS ${plan.landingIlsMhz.toFixed(2)}${plan.landingIlsCourse != null ? ` · ${String(Math.round(plan.landingIlsCourse)).padStart(3, "0")}°` : ""}`;
  return plan.runwayAnalysis ? "RNAV / VISUAL" : "ARRIVAL";
}

const SOURCE = "https://davidmegginson.github.io/ourairports-data/runways.csv";
const CACHE = "kronos-runways-v1";
const MAX_AGE = 30 * 86_400_000;

export interface RunwayEnd {
  ident: string;
  lat: number;
  lon: number;
  /** True heading when landing or taking off in this direction. */
  heading: number;
  displacedFt: number;
}

export interface Runway {
  lengthFt: number | null;
  widthFt: number | null;
  ends: [RunwayEnd, RunwayEnd];
}

/** The runway end in use and the far end of the same runway. */
export interface RunwayInUse {
  end: RunwayEnd;
  far: RunwayEnd;
  widthFt: number | null;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      out.push(field);
      field = "";
    } else field += c;
  }
  out.push(field);
  return out;
}

/** Bearing in degrees from a to b. */
function bearing(aLat: number, aLon: number, bLat: number, bLon: number) {
  const r = Math.PI / 180;
  const y = Math.sin((bLon - aLon) * r) * Math.cos(bLat * r);
  const x = Math.cos(aLat * r) * Math.sin(bLat * r) - Math.sin(aLat * r) * Math.cos(bLat * r) * Math.cos((bLon - aLon) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}

async function download(): Promise<string> {
  try {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(SOURCE);
    const at = Number(hit?.headers.get("x-kronos-saved") ?? 0);
    if (hit && Date.now() - at < MAX_AGE) return await hit.text();
    try {
      const res = await fetch(SOURCE);
      if (!res.ok) throw new Error(String(res.status));
      const text = await res.text();
      await cache.put(SOURCE, new Response(text, { headers: { "x-kronos-saved": String(Date.now()) } }));
      return text;
    } catch (e) {
      // Offline: an old copy is better than none.
      if (hit) return await hit.text();
      throw e;
    }
  } catch {
    // No cache storage here: just download.
    const res = await fetch(SOURCE);
    if (!res.ok) throw new Error(`Runways: ${res.status}`);
    return res.text();
  }
}

let all: Promise<Map<string, Runway[]>> | null = null;

/** Every open runway with both ends known, by airport ident. */
export function loadRunways(): Promise<Map<string, Runway[]>> {
  all ??= download()
    .then((text) => {
      const lines = text.split("\n");
      const head = parseCsvLine(lines[0].trim());
      const c = Object.fromEntries(head.map((h, i) => [h, i]));
      const byAirport = new Map<string, Runway[]>();
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim()) continue;
        const r = parseCsvLine(line.replace(/\r$/, ""));
        if (r[c.closed] === "1") continue;
        const end = (p: "le" | "he"): RunwayEnd | null => {
          const lat = parseFloat(r[c[`${p}_latitude_deg`]]);
          const lon = parseFloat(r[c[`${p}_longitude_deg`]]);
          const ident = r[c[`${p}_ident`]];
          if (!ident || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
          return { ident, lat, lon, heading: parseFloat(r[c[`${p}_heading_degT`]]), displacedFt: parseFloat(r[c[`${p}_displaced_threshold_ft`]]) || 0 };
        };
        const le = end("le");
        const he = end("he");
        if (!le || !he) continue;
        // Missing headings: the direction from one end to the other.
        if (!Number.isFinite(le.heading)) le.heading = bearing(le.lat, le.lon, he.lat, he.lon);
        if (!Number.isFinite(he.heading)) he.heading = bearing(he.lat, he.lon, le.lat, le.lon);
        const ap = r[c.airport_ident];
        const list = byAirport.get(ap) ?? [];
        list.push({ lengthFt: parseFloat(r[c.length_ft]) || null, widthFt: parseFloat(r[c.width_ft]) || null, ends: [le, he] });
        byAirport.set(ap, list);
      }
      return byAirport;
    })
    .catch((e) => {
      all = null; // try again next time
      throw e;
    });
  return all;
}

/** The runway end called `ident` at an airport (e.g. "06" or "6", "27L"), with the far end. */
export function findRunway(runways: Runway[] | undefined, ident: string | null | undefined): RunwayInUse | null {
  if (!runways || !ident) return null;
  for (const r of runways) {
    const [a, b] = r.ends;
    if (sameRunway(a.ident, ident)) return { end: a, far: b, widthFt: r.widthFt };
    if (sameRunway(b.ident, ident)) return { end: b, far: a, widthFt: r.widthFt };
  }
  return null;
}

/** The planned departure and landing runways of a plan, when known. */
export function usePlanRunways(origin: string | null | undefined, depRwy: string | null | undefined, dest: string | null | undefined, arrRwy: string | null | undefined) {
  const { data } = useQuery({
    queryKey: ["plan-runways", origin, depRwy, dest, arrRwy],
    enabled: Boolean((origin && depRwy) || (dest && arrRwy)),
    staleTime: Infinity,
    retry: 1,
    queryFn: async () => {
      const rw = await loadRunways();
      return {
        departure: origin ? findRunway(rw.get(origin), depRwy) : null,
        arrival: dest ? findRunway(rw.get(dest), arrRwy) : null,
      };
    },
  });
  return data ?? { departure: null, arrival: null };
}
