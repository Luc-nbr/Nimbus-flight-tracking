import type { Airport } from "../lib/queries";
import { PlaneSolid } from "./icons";

const MARK_COLORS = ["#e5484d", "#1e6fd9", "#f5b82e", "#30a46c", "#8e4ec6", "#ff6b3d", "#0d9488", "#d6409f"];

/** Airline code from a callsign (KLM1701 -> KLM) or flight number (KL1701 -> KL). */
export function airlineCode(callsign: string | null | undefined, flightNumber?: string | null): string | null {
  const cs = callsign?.trim().toUpperCase().match(/^([A-Z]{3})\d/);
  if (cs) return cs[1];
  const fn = flightNumber?.trim().toUpperCase().match(/^([A-Z0-9]{2})\s?\d/);
  return fn ? fn[1] : null;
}

/** Round airline monogram, coloured per airline (stands in for a logo). */
export function AirlineMark({ code, size = 28 }: { code: string | null; size?: number }) {
  const text = code ?? "✈";
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const bg = code ? MARK_COLORS[h % MARK_COLORS.length] : "#2a2a2d";
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-mono font-semibold text-white"
      style={{ width: size, height: size, background: bg, fontSize: size * (text.length > 2 ? 0.3 : 0.38), letterSpacing: "-0.03em" }}
      aria-hidden
    >
      {text}
    </span>
  );
}

/** IATA code when the airport has one, else ICAO. */
export function shortCode(icao: string | null | undefined, airports?: Map<string, Airport>): string | null {
  if (!icao) return null;
  return airports?.get(icao)?.iata_code || icao;
}

export function countryOf(icao: string | null | undefined, airports?: Map<string, Airport>): string | null {
  return (icao && airports?.get(icao)?.iso_country) || null;
}

export function cityOf(icao: string | null | undefined, airports?: Map<string, Airport>): string {
  if (!icao) return "";
  const a = airports?.get(icao);
  return a?.municipality || a?.name || "";
}

/** Route line: orange for the part flown, grey for the rest, the aircraft at the boundary. */
export function RouteProgress({ progress, tone = "accent", className = "" }: { progress: number; tone?: "accent" | "bad"; className?: string }) {
  const p = Math.min(1, Math.max(0, progress));
  const color = tone === "bad" ? "bg-bad" : "bg-accent";
  return (
    <div className={`relative h-4 min-w-12 flex-1 ${className}`} role="img" aria-label={`${Math.round(p * 100)}% flown`}>
      <div className="absolute left-0 right-0 top-1/2 h-px -translate-y-1/2 bg-[var(--track)]" />
      <div className={`absolute left-0 top-1/2 h-[2px] -translate-y-1/2 rounded-full ${color}`} style={{ width: `${p * 100}%` }} />
      <PlaneSolid
        width={16}
        height={16}
        className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 ${tone === "bad" ? "text-bad" : "text-text"}`}
        style={{ left: `${Math.min(97, Math.max(3, p * 100))}%` }}
      />
    </div>
  );
}
