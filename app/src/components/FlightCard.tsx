import { memo } from "react";
import { Link } from "react-router";
import { flightMinutes, formatDuration } from "../lib/format";
import type { Airport } from "../lib/queries";
import type { FlightWithPilot } from "../lib/types";
import { LandingRate, PhasePill, SimBadge } from "./ui";
import { usePrefs } from "../lib/prefs";
import { SCHEDULE_COLOR, scheduleStatus, toMs } from "../lib/schedule";
import { fmtDayTime } from "../lib/units";

/** "26 NOV, 22:29Z" (or local time), set in small capitals at the top right. */
const shortStamp = (iso: string | null) => (iso ? fmtDayTime(iso).toUpperCase() : "");

/** How far along its route a flight is, 0..1. */
export function flightProgress(f: Pick<FlightWithPilot, "status" | "distance_nm" | "planned_distance_nm">): number {
  if (f.status === "completed") return 1;
  const planned = f.planned_distance_nm ?? 0;
  if (planned > 0) return Math.min(0.97, f.distance_nm / planned);
  return f.status === "active" ? 0.5 : 0.35;
}

/** "EHAM/AMS": ICAO with the IATA code when the airport has one. */
function airportCode(icao: string | null | undefined, airports?: Map<string, Airport>): string {
  if (!icao) return "····";
  const iata = airports?.get(icao)?.iata_code;
  return iata && iata !== icao ? `${icao}/${iata}` : icao;
}

const Dot = () => <span className="text-muted/70">•</span>;

/**
 * A flight as a compact logbook row: callsign and flight number over the
 * route, block time and punctuality, then type and registration; the date and
 * landing rate on the right, the simulator tag in the corner. Live flights
 * carry the accent border. Built again only when its own flight changes: give it
 * an `onHover` that stays the same function.
 */
export const FlightCard = memo(function FlightCard({
  flight: f,
  airports,
  showPilot = false,
  onHover,
}: {
  flight: FlightWithPilot;
  airports?: Map<string, Airport>;
  showPilot?: boolean;
  onHover?: (flight: FlightWithPilot | null) => void;
}) {
  usePrefs(); // units and time zone
  const live = f.status === "active";
  const aborted = f.status === "aborted";
  const title = [f.callsign, f.flight_number].filter((v, i, a) => v && a.indexOf(v) === i).join("/") || f.aircraft_icao || "No callsign";
  // Where it went, or for live and aborted flights where it was going (shown dimmed when not reached).
  const arrival = f.arrival_icao ?? f.planned_arrival_icao;
  const reached = Boolean(f.arrival_icao) || live;
  // Early or late against the SimBrief schedule, once the flight is over.
  const schedule =
    f.status === "completed"
      ? scheduleStatus({
          schedOut: toMs(f.scheduled_out_at),
          schedIn: toMs(f.scheduled_in_at),
          blockOff: toMs(f.block_off_at),
          takeoff: toMs(f.takeoff_at),
          landing: toMs(f.landing_at),
          blockOn: toMs(f.block_on_at),
          ended: toMs(f.ended_at),
          live: false,
        })
      : null;
  const aircraft = [f.aircraft_icao, f.registration].filter(Boolean);
  return (
    <Link
      to={`/flights/${f.id}`}
      onMouseEnter={() => onHover?.(f)}
      onMouseLeave={() => onHover?.(null)}
      className={`group block rounded-xl border-2 [contain-intrinsic-size:auto_96px] [content-visibility:auto] bg-panel-2 px-4 py-3 ${live ? "border-accent" : "border-transparent hover:border-hair-strong"}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-[16px] font-medium leading-snug text-highlight">{title}</div>
          {showPilot && f.pilot && <div className="truncate text-micro text-muted">{f.pilot.display_name || f.pilot.username}</div>}
        </div>
        <span className="tabular shrink-0 pt-0.5 text-[11px] !font-normal text-text/85">{shortStamp(f.started_at)}</span>
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-3 text-[11.5px] text-text/90">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">
            {airportCode(f.departure_icao, airports)} <span className="text-muted">→</span>{" "}
            <span className={arrival && reached ? "" : "text-muted"}>{airportCode(arrival, airports)}</span>
          </span>
          <Dot />
          <span className="tabular shrink-0 !font-normal">{formatDuration(flightMinutes(f))}</span>
          {schedule && (
            <>
              <Dot />
              <span className="inline-flex shrink-0 items-center gap-1" title={`${Math.abs(Math.round(schedule.diffMin))} min ${schedule.diffMin < 0 ? "before" : "after"} the scheduled arrival`}>
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: SCHEDULE_COLOR[schedule.kind] }} />
                {schedule.label}
              </span>
            </>
          )}
        </span>
        <span className="shrink-0 text-[11.5px]">
          {live ? <PhasePill phase={f.phase} live /> : aborted ? <span className="text-bad">Aborted</span> : <LandingRate fpm={f.landing_rate_fpm} />}
        </span>
      </div>

      <div className="mt-1 flex items-center justify-between gap-3 text-[11.5px] text-text/90">
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          {aircraft.length ? aircraft.map((a, i) => (
            <span key={a} className="flex items-center gap-1.5">
              {i > 0 && <Dot />}
              {a}
            </span>
          )) : <span className="text-muted">Unknown aircraft</span>}
        </span>
        {f.sim && f.sim !== "other" && <SimBadge sim={f.sim} />}
      </div>
    </Link>
  );
});
