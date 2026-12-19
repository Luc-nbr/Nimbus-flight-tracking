import { invoke } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { hasTracker } from "./tracker";

/** The latest METAR at an airport, as the desktop app fetches it (aviationweather.gov). */
interface AirportWind {
  icao: string;
  dir: number | null;
  speed: number;
  gust: number | null;
  raw: string;
}

export type FlightCategory = "VFR" | "MVFR" | "IFR" | "LIFR";

/** The facts a pilot reads first, picked from a raw METAR. */
export interface MetarFacts {
  raw: string;
  qnhHpa: number | null;
  tempC: number | null;
  wind: string | null;
  category: FlightCategory | null;
}

const num = (s: string) => (s.startsWith("M") ? -Number(s.slice(1)) : Number(s));

/** Pressure, temperature, wind and flight category (FAA limits) from a raw METAR. */
export function metarFacts(raw: string, w?: Pick<AirportWind, "dir" | "speed" | "gust">): MetarFacts {
  const r = ` ${raw.replace(/\s+/g, " ")} `;
  const q = r.match(/ Q(\d{4}) /);
  const a = r.match(/ A(\d{4}) /);
  const qnhHpa = q ? Number(q[1]) : a ? Math.round((Number(a[1]) / 100) * 33.8639) : null;
  const t = r.match(/ (M?\d{2})\/(M?\d{2})? /);
  const tempC = t ? num(t[1]) : null;
  let wind: string | null = null;
  if (w) {
    if (w.speed < 1) wind = "Calm";
    else wind = `${w.dir == null ? "VRB" : String(Math.round(w.dir)).padStart(3, "0") + "°"} ${Math.round(w.speed)}${w.gust ? `G${Math.round(w.gust)}` : ""} kt`;
  }
  // Visibility in statute miles, ceiling in feet (lowest broken or overcast layer).
  let visSm: number | null = null;
  if (/ CAVOK /.test(r)) visSm = 10;
  else {
    // Metres: the four digits right after the wind (and its variation), 9999 = 10 km or more.
    const metres = r.match(/ (?:\d{3}|VRB)\d{2,3}(?:G\d{2,3})?(?:KT|MPS) (?:\d{3}V\d{3} )?(\d{4}) /);
    if (metres) visSm = Number(metres[1]) / 1609;
    // Statute miles (US): "10SM", "1 1/2SM", "3/4SM".
    const sm = r.match(/ (?:(\d+) )?(?:(\d+)\/(\d+)|(\d+))SM /);
    if (sm) visSm = (sm[1] ? Number(sm[1]) : 0) + (sm[2] ? Number(sm[2]) / Number(sm[3]) : Number(sm[4] ?? 0));
  }
  const layers = [...r.matchAll(/ (?:BKN|OVC|VV)(\d{3})/g)].map((x) => Number(x[1]) * 100);
  const ceiling = layers.length ? Math.min(...layers) : / CAVOK | NSC | SKC | CLR | NCD /.test(r) ? 99999 : null;
  let category: FlightCategory | null = null;
  if (visSm != null || ceiling != null) {
    const v = visSm ?? 99;
    const c = ceiling ?? 99999;
    category = c < 500 || v < 1 ? "LIFR" : c < 1000 || v < 3 ? "IFR" : c <= 3000 || v <= 5 ? "MVFR" : "VFR";
  }
  return { raw, qnhHpa, tempC, wind, category };
}

/** The latest METAR facts at an airport (desktop app; refreshed every 15 minutes). */
export function useMetar(icao: string) {
  return useQuery({
    queryKey: ["metar", icao],
    enabled: hasTracker && /^[A-Z0-9]{3,4}$/.test(icao),
    staleTime: 15 * 60_000,
    queryFn: async () => {
      const list = await invoke<AirportWind[]>("airport_winds", { icaos: [icao] });
      const w = list.find((x) => x.icao === icao) ?? list[0];
      return w ? metarFacts(w.raw, w) : null;
    },
  });
}
