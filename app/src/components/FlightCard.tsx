import { memo } from "react";
import { Link } from "react-router";
import { flightMinutes, formatDuration } from "../lib/format";
import type { Airport } from "../lib/queries";
import type { FlightWithPilot } from "../lib/types";
import { shortCode } from "./FlightBits";
import { LandingRate, PhasePill } from "./ui";
import { getPrefs, usePrefs } from "../lib/prefs";
import { SCHEDULE_COLOR, scheduleStatus, toMs } from "../lib/schedule";
import { fmtDist, fmtDayTime } from "../lib/units";

/** How far along its route a flight is, 0..1. */
export function flightProgress(f: Pick<FlightWithPilot, "status" | "distance_nm" | "planned_distance_nm">): number {
  if (f.status === "completed") return 1;
  const planned = f.planned_distance_nm ?? 0;
  if (planned > 0) return Math.min(0.97, f.distance_nm / planned);
  return f.status === "active" ? 0.5 : 0.35;
}

/** "3 Dec", in the pilot's time zone. */
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(getPrefs().time === "utc" ? { timeZone: "UTC" } : {}) });

/** "Amsterdam, EHAM", for who hovers over a code. */
const place = (icao: string | null | undefined, airports?: Map<string, Airport>) => (icao ? [airports?.get(icao)?.municipality, icao].filter(Boolean).join(", ") : undefined);

/** The length of the line between the airports is the distance: a hop is short, an ocean is long. */
const lineWidth = (nm: number) => Math.round(18 + 120 * Math.sqrt(Math.min(1, Math.max(0, nm) / 6500)));

/** The flight that was opened last: its codes fly to and from its own screen (styles.css). */
let opened: string | null = null;

/**
 * A flight as a line in the logbook: from, to and how far apart they are, with
 * the time in the air; below it when, which flight and which aircraft. Built
 * again only when its own flight changes: give it an `onHover` that stays the
 * same function.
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
  const pilot = showPilot ? f.pilot?.display_name || f.pilot?.username : null;
  const about = [pilot, day(f.started_at), f.flight_number || f.callsign, [f.aircraft_icao, f.registration].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return (
    <Link
      to={`/flights/${f.id}`}
      onMouseEnter={() => onHover?.(f)}
      onMouseLeave={() => onHover?.(null)}
      onClick={(e) => {
        opened = f.id;
        e.currentTarget.dataset.opened = "";
      }}
      data-opened={f.id === opened ? "" : undefined}
      className={`flight-line [contain-intrinsic-size:auto_69px] [content-visibility:auto] ${live ? "is-live" : ""}`}
      title={fmtDayTime(f.started_at)}
    >
      <span className="flex items-center gap-2.5">
        <span className="code flight-from" title={place(f.departure_icao, airports)}>{shortCode(f.departure_icao, airports) ?? "–"}</span>
        <span className={`flight-way ${aborted ? "is-aborted" : ""}`} style={{ width: lineWidth((live || aborted ? f.planned_distance_nm : null) ?? f.distance_nm), "--flown": flightProgress(f) } as React.CSSProperties} title={fmtDist(f.distance_nm)} />
        <span className={`code flight-to ${arrival && reached ? "" : "text-muted"}`} title={place(arrival, airports)}>{shortCode(arrival, airports) ?? "–"}</span>
        <span className="tabular ml-auto shrink-0 text-[14px]">{live ? <PhasePill phase={f.phase} live /> : formatDuration(flightMinutes(f))}</span>
      </span>
      <span className="mt-1.5 flex items-baseline justify-between gap-4 text-[12px] text-muted">
        <span className="min-w-0 truncate">{about}</span>
        <span className="flex shrink-0 items-baseline gap-3">
          {schedule && (
            <span className="inline-flex items-center gap-1.5" title={`${Math.abs(Math.round(schedule.diffMin))} min ${schedule.diffMin < 0 ? "before" : "after"} the scheduled arrival`}>
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: SCHEDULE_COLOR[schedule.kind] }} />
              {schedule.label}
            </span>
          )}
          {aborted ? <span>Not finished</span> : !live && f.landing_rate_fpm !== null && <LandingRate fpm={f.landing_rate_fpm} />}
        </span>
      </span>
    </Link>
  );
});
