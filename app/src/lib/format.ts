import type { Flight, FlightPhase } from "./types";

export const PHASE_LABEL: Record<FlightPhase, string> = {
  preflight: "Preflight",
  taxi_out: "Taxi out",
  takeoff: "Takeoff",
  climb: "Climb",
  cruise: "Cruise",
  descent: "Descent",
  approach: "Approach",
  landing: "Landing",
  taxi_in: "Taxi in",
  arrived: "Arrived",
};

export const SIM_LABEL: Record<string, string> = {
  msfs: "MSFS",
  xplane: "X-Plane",
  replay: "Demo",
  other: "Other",
};

export function formatDuration(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return "-";
  const m = Math.max(0, Math.round(minutes));
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export function minutesBetween(a: string | null, b: string | null): number | null {
  if (!a || !b) return null;
  return (new Date(b).getTime() - new Date(a).getTime()) / 60_000;
}

/** Block time if available, else time from start to end. */
export function flightMinutes(f: Pick<Flight, "block_off_at" | "block_on_at" | "started_at" | "ended_at" | "last_update_at" | "status">): number | null {
  const start = f.block_off_at ?? f.started_at;
  const end = f.block_on_at ?? f.ended_at ?? (f.status === "active" ? f.last_update_at : null);
  return minutesBetween(start, end);
}

export function formatNumber(n: number | null | undefined, digits = 0): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "-";
  return n.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "-";
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function formatTimeUtc(iso: string | null | undefined): string {
  if (!iso) return "-";
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + "Z";
}

export function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 30 * 86_400) return `${Math.floor(s / 86_400)} d ago`;
  return formatDate(iso);
}

export type LandingRating = { label: string; tone: "good" | "ok" | "warn" | "bad" | "none" };

export function rateLanding(fpm: number | null | undefined): LandingRating {
  if (fpm === null || fpm === undefined) return { label: "No landing", tone: "none" };
  const v = Math.abs(fpm);
  if (v < 60) return { label: "Butter", tone: "good" };
  if (v < 180) return { label: "Smooth", tone: "good" };
  if (v < 300) return { label: "Firm", tone: "ok" };
  if (v < 600) return { label: "Hard", tone: "warn" };
  return { label: "Very hard", tone: "bad" };
}

export function routeLabel(f: Pick<Flight, "departure_icao" | "arrival_icao" | "planned_arrival_icao" | "status">): string {
  const dep = f.departure_icao ?? "????";
  const arr = f.arrival_icao ?? (f.status === "active" ? f.planned_arrival_icao ?? "…" : "????");
  return `${dep} → ${arr}`;
}

export function pilotName(p: { display_name: string | null; username: string } | null | undefined): string {
  if (!p) return "Unknown pilot";
  return p.display_name || p.username;
}

/** "30 NOV 2026 - 17:12" in UTC. */
export function formatStamp(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso);
  const m = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][d.getUTCMonth()];
  return `${d.getUTCDate()} ${m} ${d.getUTCFullYear()} - ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** Block time as "hh:mm". */
export function formatHhMm(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return "--:--";
  const m = Math.max(0, Math.round(minutes));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Arrival compared with the scheduled block-in time from the flight plan. */
export function punctuality(f: Pick<Flight, "block_on_at" | "scheduled_in_at">): { label: string; tone: "good" | "bad" | "ok" } | null {
  if (!f.block_on_at || !f.scheduled_in_at) return null;
  const late = (new Date(f.block_on_at).getTime() - new Date(f.scheduled_in_at).getTime()) / 60_000;
  if (late <= 0) return { label: "Early", tone: "good" };
  if (late <= 5) return { label: "On time", tone: "ok" };
  return { label: "Late", tone: "bad" };
}

export const MOON_DISTANCE_NM = 207_559;
