import { useSyncExternalStore } from "react";

/**
 * The colours of a flown path by altitude (2D track lines and the 3D path),
 * chosen by the pilot under Settings → Appearance and remembered on this
 * device. Colours blend smoothly between the stops.
 */
export interface AltitudeStop {
  /** Altitude in feet. */
  ft: number;
  /** #rrggbb */
  color: string;
}

/** Green on the ground, through yellow and orange, to red and violet at cruise. */
export const DEFAULT_ALTITUDE_STOPS: AltitudeStop[] = [
  { ft: 0, color: "#22c55e" },
  { ft: 5000, color: "#a3e635" },
  { ft: 15000, color: "#facc15" },
  { ft: 25000, color: "#f97316" },
  { ft: 35000, color: "#ef4444" },
  { ft: 45000, color: "#a78bfa" },
];

export const MAX_ALTITUDE_STOPS = 10;

const KEY = "kronos.altitudeColors";
const HEX = /^#[0-9a-f]{6}$/i;

/** Sorted by altitude, valid colours only, distinct altitudes; at least one stop. */
export function cleanStops(list: AltitudeStop[]): AltitudeStop[] {
  const seen = new Set<number>();
  const out = list
    .filter((s) => Number.isFinite(s.ft) && HEX.test(s.color))
    .map((s) => ({ ft: Math.max(0, Math.min(60000, Math.round(s.ft))), color: s.color.toLowerCase() }))
    .sort((a, b) => a.ft - b.ft)
    .filter((s) => (seen.has(s.ft) ? false : (seen.add(s.ft), true)))
    .slice(0, MAX_ALTITUDE_STOPS);
  return out.length ? out : DEFAULT_ALTITUDE_STOPS;
}

function load(): AltitudeStop[] {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "null") as AltitudeStop[] | null;
    return Array.isArray(stored) ? cleanStops(stored) : DEFAULT_ALTITUDE_STOPS;
  } catch {
    return DEFAULT_ALTITUDE_STOPS;
  }
}

let stops = load();
const subs = new Set<() => void>();

export function setAltitudeStops(next: AltitudeStop[]) {
  stops = cleanStops(next);
  try {
    localStorage.setItem(KEY, JSON.stringify(stops));
  } catch {
    /* storage unavailable: keep in memory */
  }
  subs.forEach((f) => f());
}

export const resetAltitudeStops = () => setAltitudeStops(DEFAULT_ALTITUDE_STOPS);

export const getAltitudeStops = () => stops;

export function useAltitudeStops(): AltitudeStop[] {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => stops,
  );
}

/** MapLibre expression: a feature's `alt` property (feet) → colour. */
export function altitudeColorExpr(list: AltitudeStop[] = stops): unknown {
  if (list.length === 1) return list[0].color;
  return ["interpolate", ["linear"], ["get", "alt"], ...list.flatMap((s) => [s.ft, s.color])];
}

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];

/** The colour at an altitude, as 0..1 RGB (for WebGL). */
export function altitudeRgb(ft: number, list: AltitudeStop[] = stops): [number, number, number] {
  if (ft <= list[0].ft) return rgb(list[0].color);
  for (let i = 1; i < list.length; i++) {
    if (ft <= list[i].ft) {
      const k = (ft - list[i - 1].ft) / (list[i].ft - list[i - 1].ft);
      const a = rgb(list[i - 1].color);
      const b = rgb(list[i].color);
      return [0, 1, 2].map((j) => a[j] + (b[j] - a[j]) * k) as [number, number, number];
    }
  }
  return rgb(list[list.length - 1].color);
}
