import { useSyncExternalStore } from "react";
import { palette } from "./palette";

/**
 * The pilot's own accent colour (routes, progress, selection, primary buttons),
 * remembered on this computer. CSS reads it from variables; the map and charts
 * read accentColor() and are told when it changes.
 */
const KEY = "nimbus.accent";
export const DEFAULT_ACCENT = palette.accent;

export const ACCENT_PRESETS = ["#d9f064", "#bbb2f5", "#5a41fd", "#009ed8", "#3b82f6", "#22d3ee", "#4ade80", "#f5b82e", "#ff6b3d", "#a78bfa", "#ec4899", "#f4f4f5"];

export type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex([r, g, b]: Rgb): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** Relative luminance (WCAG), 0..1. */
function luminance([r, g, b]: Rgb): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Text on the accent: near-black on light colours (like the lime default), white on darker ones. */
export function inkOn(rgb: Rgb): string {
  return luminance(rgb) > 0.26 ? "#161616" : "#ffffff";
}

function lighten([r, g, b]: Rgb, amount: number): Rgb {
  return [r + (255 - r) * amount, g + (255 - g) * amount, b + (255 - b) * amount];
}

function load(): string {
  try {
    const v = localStorage.getItem(KEY);
    return v && hexToRgb(v) ? v.toLowerCase() : DEFAULT_ACCENT;
  } catch {
    return DEFAULT_ACCENT;
  }
}

let current = load();
const subs = new Set<(next: string, prev: string) => void>();

function applyCss(hex: string) {
  const rgb = hexToRgb(hex)!;
  const root = document.documentElement.style;
  root.setProperty("--accent", hex);
  root.setProperty("--accent-strong", rgbToHex(lighten(rgb, 0.18)));
  root.setProperty("--on-accent", inkOn(rgb));
}

export const accentColor = () => current;

export function setAccent(hex: string) {
  const next = hexToRgb(hex) ? hex.toLowerCase() : DEFAULT_ACCENT;
  if (next === current) return;
  const prev = current;
  current = next;
  try {
    if (next === DEFAULT_ACCENT) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch {
    /* storage unavailable: this session only */
  }
  applyCss(next);
  subs.forEach((f) => f(next, prev));
}

/** Called for every change with the new and the previous colour. */
export function onAccentChange(f: (next: string, prev: string) => void) {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
}

/** The current accent, re-rendering on change (for charts). */
/** The accent colour in use now. */
export const getAccent = () => current;

export function useAccent(): string {
  return useSyncExternalStore((f) => onAccentChange(() => f()), accentColor);
}

/** Apply the saved colour before the first paint. */
export function initAccent() {
  if (current !== DEFAULT_ACCENT) applyCss(current);
}
