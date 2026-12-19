import { useSyncExternalStore } from "react";
import { palette } from "./palette";

/**
 * The pilot's own accent colours, remembered on this computer:
 * - the accent (lime by default): badges, bars, selection, highlighted buttons,
 *   and in the dark theme also the primary buttons and accent-coloured text;
 * - the second accent (lavender by default): planned routes, links and outline
 *   buttons, and accent-coloured text on the light theme.
 * CSS reads them from variables (set by a style element, so each theme gets a
 * version it can read); the map and charts read accentColor() / routeColor()
 * and are told when they change.
 */
const KEY = "nimbus.accent";
const KEY2 = "nimbus.accent2";
export const DEFAULT_ACCENT = palette.accent;
export const DEFAULT_ACCENT2 = palette.lavender;
const DEFAULT_ROUTE = palette.route;

export const ACCENT_PRESETS = ["#d9f064", "#bbb2f5", "#5a41fd", "#009ed8", "#3b82f6", "#22d3ee", "#4ade80", "#f5b82e", "#ff6b3d", "#a78bfa", "#ec4899", "#f4f4f5"];
export const ACCENT2_PRESETS = ["#bbb2f5", "#8f7ff2", "#5a41fd", "#3b82f6", "#22d3ee", "#14b8a6", "#4ade80", "#f5b82e", "#ff6b3d", "#ec4899", "#f43f5e", "#94a3b8"];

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

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Text on the accent: near-black on light colours (like the lime default), white on darker ones. */
export function inkOn(rgb: Rgb): string {
  return luminance(rgb) > 0.26 ? "#161616" : "#ffffff";
}

const mix = ([r, g, b]: Rgb, [r2, g2, b2]: Rgb, t: number): Rgb => [r + (r2 - r) * t, g + (g2 - g) * t, b + (b2 - b) * t];
const lighten = (rgb: Rgb, amount: number) => mix(rgb, [255, 255, 255], amount);

/** The colour moved toward black or white until it reads on the background (text-level contrast). */
function readableOn(rgb: Rgb, bg: Rgb, ratio: number): Rgb {
  const toward: Rgb = luminance(bg) > 0.5 ? [0, 0, 0] : [255, 255, 255];
  for (let t = 0; t <= 1; t += 0.04) {
    const c = mix(rgb, toward, t);
    if (contrast(c, bg) >= ratio) return c;
  }
  return toward;
}

const WHITE: Rgb = [255, 255, 255];
const DARK_CARD: Rgb = [34, 33, 36]; // --card in the dark theme
const FRAME_CARD: Rgb = [43, 42, 46]; // --card in the dark frame

function load(key: string, fallback: string): string {
  try {
    const v = localStorage.getItem(key);
    return v && hexToRgb(v) ? v.toLowerCase() : fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: string, fallback: string) {
  try {
    if (value === fallback) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: this session only */
  }
}

let current = load(KEY, DEFAULT_ACCENT);
let current2 = load(KEY2, DEFAULT_ACCENT2);

/** Planned routes on the map: a deeper shade of the second accent. */
function routeFor(hex2: string): string {
  if (hex2 === DEFAULT_ACCENT2) return DEFAULT_ROUTE;
  const rgb = hexToRgb(hex2)!;
  return rgbToHex(mix(rgb, readableOn(rgb, WHITE, 3), 0.6));
}

/** The CSS for both colours, per theme. The defaults are left to styles.css. */
function css(): string {
  const out: string[] = [];
  if (current !== DEFAULT_ACCENT) {
    const rgb = hexToRgb(current)!;
    const ink = inkOn(rgb);
    out.push(`:root:root{--accent:${current};--accent-strong:${rgbToHex(lighten(rgb, 0.18))};--on-accent:${ink}}`);
    out.push(
      `:root:root[data-theme="dark"]{--accent-text:${rgbToHex(readableOn(rgb, DARK_CARD, 4.5))};--solid:${current};--on-solid:${ink};--ring:${current}}`,
    );
    out.push(`.frame.frame{--accent-text:${rgbToHex(readableOn(rgb, FRAME_CARD, 4.5))}}`);
  }
  if (current2 !== DEFAULT_ACCENT2) {
    const rgb = hexToRgb(current2)!;
    const deep = rgbToHex(readableOn(rgb, WHITE, 5));
    out.push(`:root:root{--lavender:${current2};--route:${routeFor(current2)};--info:${deep};--accent-text:${deep}}`);
    out.push(`:root:root[data-theme="dark"]{--info:${rgbToHex(readableOn(rgb, DARK_CARD, 4.5))}}`);
  }
  return out.join("\n");
}

function applyCss() {
  let el = document.getElementById("kronos-accent") as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = "kronos-accent";
    document.head.appendChild(el);
  }
  el.textContent = css();
}

type Listener = (next: string, prev: string) => void;
const subs = new Set<Listener>();
const routeSubs = new Set<Listener>();

export const accentColor = () => current;
/** The second accent colour in use now. */
export const accent2Color = () => current2;
/** Planned routes on the map, from the second accent. */
export const routeColor = () => routeFor(current2);

export function setAccent(hex: string) {
  const next = hexToRgb(hex) ? hex.toLowerCase() : DEFAULT_ACCENT;
  if (next === current) return;
  const prev = current;
  current = next;
  save(KEY, next, DEFAULT_ACCENT);
  applyCss();
  subs.forEach((f) => f(next, prev));
}

export function setAccent2(hex: string) {
  const next = hexToRgb(hex) ? hex.toLowerCase() : DEFAULT_ACCENT2;
  if (next === current2) return;
  const prevRoute = routeColor();
  current2 = next;
  save(KEY2, next, DEFAULT_ACCENT2);
  applyCss();
  const nextRoute = routeColor();
  routeSubs.forEach((f) => f(nextRoute, prevRoute));
}

/** Called for every change of the accent with the new and the previous colour. */
export function onAccentChange(f: Listener) {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
}

/** Called for every change of the route colour (the second accent) with the new and the previous colour. */
export function onRouteColorChange(f: Listener) {
  routeSubs.add(f);
  return () => {
    routeSubs.delete(f);
  };
}

/** The accent colour in use now. */
export const getAccent = () => current;

/** The current accent, re-rendering on change (for charts). */
export function useAccent(): string {
  return useSyncExternalStore((f) => onAccentChange(() => f()), accentColor);
}

/** The current second accent, re-rendering on change. */
export function useAccent2(): string {
  return useSyncExternalStore((f) => onRouteColorChange(() => f()), accent2Color);
}

/** Apply the saved colours before the first paint. */
export function initAccent() {
  if (current !== DEFAULT_ACCENT || current2 !== DEFAULT_ACCENT2) applyCss();
}
