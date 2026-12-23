import { getPrefs } from "./prefs";

/**
 * Values are stored in aviation units (ft, nm, kt, kg, fpm); these format them
 * in the units the pilot chose under Settings → Preferences.
 */
// Formatters are made once: toLocaleString with options makes a new one on every call, which a long list of flights notices.
const numbers: Intl.NumberFormat[] = [];
const n = (v: number, digits = 0) => (numbers[digits] ??= new Intl.NumberFormat("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits })).format(v);
const inZones = (o: Intl.DateTimeFormatOptions) => ({ utc: new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }), local: new Intl.DateTimeFormat("en-GB", o) });
const CLOCK = inZones({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const DAY_TIME = inZones({ day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const ok = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v);

export function altValue(ft: number) {
  return getPrefs().altitude === "m" ? ft * 0.3048 : ft;
}
export const altUnit = () => (getPrefs().altitude === "m" ? "m" : "ft");
export function fmtAlt(ft: number | null | undefined): string {
  return ok(ft) ? `${n(altValue(ft))} ${altUnit()}` : "-";
}

export function distValue(nm: number) {
  const u = getPrefs().distance;
  return u === "km" ? nm * 1.852 : u === "mi" ? nm * 1.150779 : nm;
}
export const distUnit = () => getPrefs().distance;
export function fmtDist(nm: number | null | undefined): string {
  return ok(nm) ? `${n(distValue(nm))} ${distUnit()}` : "-";
}
/** Short form for large distances: 4.4k nm. */
export function fmtDistShort(nm: number): string {
  const v = distValue(nm);
  return v >= 10_000 ? `${n(v / 1000, 0)}k ${distUnit()}` : v >= 1000 ? `${n(v / 1000, 1)}k ${distUnit()}` : `${n(v)} ${distUnit()}`;
}

export function speedValue(kt: number) {
  const u = getPrefs().speed;
  return u === "kmh" ? kt * 1.852 : u === "mph" ? kt * 1.150779 : kt;
}
export const speedUnit = () => ({ kt: "kt", kmh: "km/h", mph: "mph" })[getPrefs().speed];
export function fmtSpeed(kt: number | null | undefined): string {
  return ok(kt) ? `${n(speedValue(kt))} ${speedUnit()}` : "-";
}

export function fmtWeight(kg: number | null | undefined): string {
  if (!ok(kg)) return "-";
  return getPrefs().weight === "lb" ? `${n(kg * 2.20462)} lb` : `${n(kg)} kg`;
}

/** Vertical speed / landing rate as a bare number (sign kept) and its unit. */
export function vsValue(fpm: number): string {
  return getPrefs().vspeed === "ms" ? n(fpm * 0.00508, 1) : n(fpm);
}
export const vsUnit = () => (getPrefs().vspeed === "ms" ? "m/s" : "fpm");
export function fmtVs(fpm: number | null | undefined): string {
  return ok(fpm) ? `${vsValue(fpm)} ${vsUnit()}` : "-";
}

/** A clock time: "14:32Z" in UTC, "16:32" in local time. */
export function fmtClock(t: string | number | Date | null | undefined): string {
  if (t === null || t === undefined) return "-";
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return "-";
  const utc = getPrefs().time === "utc";
  const s = CLOCK[utc ? "utc" : "local"].format(d);
  return utc ? `${s}Z` : s;
}

/** Day and time, e.g. "30 Nov, 22:43Z". */
export function fmtDayTime(t: string | number | Date): string {
  const utc = getPrefs().time === "utc";
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return "-";
  const s = DAY_TIME[utc ? "utc" : "local"].format(d);
  return utc ? `${s}Z` : s;
}
