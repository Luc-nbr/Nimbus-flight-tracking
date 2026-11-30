import { Link } from "react-router";
import { flightMinutes, formatDuration, punctuality } from "../lib/format";
import type { Airport } from "../lib/queries";
import type { FlightWithPilot } from "../lib/types";
import { AirlineMark, RouteProgress, airlineCode, cityOf, shortCode } from "./FlightBits";
import { LandingRate, PhasePill, SimBadge } from "./ui";

const PUNCT = { good: "text-good", ok: "text-text", bad: "text-bad" };

const SHORT_DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" });
/** "26 Nov, 22:29Z": compact enough for the card footer. */
const shortStamp = (iso: string | null) => (iso ? `${SHORT_DATE.format(new Date(iso))}Z` : "");

/** How far along its route a flight is, 0..1. */
export function flightProgress(f: Pick<FlightWithPilot, "status" | "distance_nm" | "planned_distance_nm">): number {
  if (f.status === "completed") return 1;
  const planned = f.planned_distance_nm ?? 0;
  if (planned > 0) return Math.min(0.97, f.distance_nm / planned);
  return f.status === "active" ? 0.5 : 0.35;
}

/**
 * A flight as a route card: airline mark and flight number, tags for aircraft
 * and registration, city over a large airport code on both ends and the route
 * line with the aircraft where it is. Live flights carry the accent border.
 */
export function FlightCard({
  flight: f,
  airports,
  showPilot = false,
  onHover,
}: {
  flight: FlightWithPilot;
  airports?: Map<string, Airport>;
  showPilot?: boolean;
  onHover?: (hovering: boolean) => void;
}) {
  const live = f.status === "active";
  const aborted = f.status === "aborted";
  const number = f.flight_number || f.callsign || f.aircraft_icao || "Flight";
  const p = punctuality(f);
  // Where it went, or for live and aborted flights where it was going (shown dimmed when not reached).
  const arrival = f.arrival_icao ?? f.planned_arrival_icao;
  const reached = Boolean(f.arrival_icao) || live;
  return (
    <Link
      to={`/flights/${f.id}`}
      onMouseEnter={() => onHover?.(true)}
      onMouseLeave={() => onHover?.(false)}
      className={`group block rounded-xl border-2 bg-panel-2 px-3.5 py-3 ${live ? "border-accent" : "border-transparent hover:border-accent/60"}`}
    >
      <div className="flex items-center gap-2.5">
        <AirlineMark code={airlineCode(f.callsign, f.flight_number)} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-body text-text">{number}</div>
          {showPilot && f.pilot && <div className="truncate text-micro text-muted">{f.pilot.display_name || f.pilot.username}</div>}
        </div>
        <span className="flex shrink-0 items-center gap-1.5">
          {f.aircraft_icao && <span className="pill">{f.aircraft_icao}</span>}
          {f.registration && <span className="pill">{f.registration}</span>}
        </span>
      </div>

      <div className="mt-3 flex items-end justify-between gap-3 text-micro text-muted">
        <span className="truncate">{cityOf(f.departure_icao, airports)}</span>
        <span className="truncate text-right">{cityOf(arrival, airports)}</span>
      </div>
      <div className="flex items-center gap-3">
        <span className="display text-h2 leading-none text-text">{shortCode(f.departure_icao, airports) ?? "····"}</span>
        <RouteProgress progress={flightProgress(f)} tone={aborted ? "bad" : "accent"} />
        <span className={`display text-h2 leading-none ${arrival && reached ? "text-text" : "text-muted"}`}>{shortCode(arrival, airports) ?? "····"}</span>
      </div>

      <div className="mt-3 flex items-center justify-between gap-2 text-micro text-muted">
        <span className="tabular flex min-w-0 items-center gap-2 truncate">
          <span>{shortStamp(f.started_at)}</span>
          <span aria-hidden>·</span>
          <span>{formatDuration(flightMinutes(f))}</span>
          {p && <span className={PUNCT[p.tone]}>{p.label}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {live ? <PhasePill phase={f.phase} live /> : aborted ? <span className="text-bad">Aborted</span> : <LandingRate fpm={f.landing_rate_fpm} />}
          <SimBadge sim={f.sim} />
        </span>
      </div>
    </Link>
  );
}
