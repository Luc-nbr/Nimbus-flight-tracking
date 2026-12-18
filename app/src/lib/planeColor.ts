import { useSyncExternalStore } from "react";
import { hexToRgb } from "./accent";

/**
 * The colour of your own aircraft on the map (2D icon and the 3D view),
 * purple unless you pick another, remembered on this computer.
 */
const KEY = "kronos.planeColor";
export const DEFAULT_PLANE_COLOR = "#b066ff";
export const PLANE_PRESETS = ["#b066ff", "#ec4899", "#f5b82e", "#ff6b3d", "#4ade80", "#22d3ee", "#3b82f6", "#f4f4f5"];

function load(): string {
  try {
    const v = localStorage.getItem(KEY);
    return v && hexToRgb(v) ? v.toLowerCase() : DEFAULT_PLANE_COLOR;
  } catch {
    return DEFAULT_PLANE_COLOR;
  }
}

let current = load();
const subs = new Set<() => void>();

export const planeColor = () => current;

export function setPlaneColor(hex: string) {
  const next = hexToRgb(hex) ? hex.toLowerCase() : DEFAULT_PLANE_COLOR;
  if (next === current) return;
  current = next;
  try {
    if (next === DEFAULT_PLANE_COLOR) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch {
    /* storage unavailable: this session only */
  }
  subs.forEach((f) => f());
}

export function onPlaneColorChange(f: () => void) {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
}

export function usePlaneColor(): string {
  return useSyncExternalStore(onPlaneColorChange, planeColor);
}
