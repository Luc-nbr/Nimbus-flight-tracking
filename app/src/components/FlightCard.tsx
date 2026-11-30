import { Link } from "react-router";
import { flightMinutes, formatHhMm, formatStamp, punctuality } from "../lib/format";
import type { Airport } from "../lib/queries";
import type { FlightWithPilot } from "../lib/types";
import { LandingRate, PhasePill, SimBadge } from "./ui";

const code = (icao: string | null, airports?: Map<string, Airport>, unknown = "····") => {
  if (!icao) return unknown;
  const iata = airports?.get(icao)?.iata_code;
  return iata ? `${icao}/${iata}` : icao;
};

const PUNCT = { good: "text-good", ok: "text-text", bad: "text-bad" };

/**
 * A flight as an ATC flight strip: status band on the left, callsign large,
 * routing and times in mono, annotations on the bottom row.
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
  const title = [f.callsign, f.flight_number].filter((x, i, a) => x && a.indexOf(x) === i).join("/") || f.aircraft_icao || "Flight";
  const p = punctuality(f);
  const arrival = f.arrival_icao ?? (live ? f.planned_arrival_icao : null);
  const band = live ? "bg-accent" : f.status === "aborted" ? "bg-bad/70" : "bg-text/25";
  return (
    <Link
      to={`/flights/${f.id}`}
      onMouseEnter={() => onHover?.(true)}
      onMouseLeave={() => onHover?.(false)}
      className="group relative block rounded-sm border border-line bg-panel-2 py-2.5 pl-4 pr-3 hover:border-accent/60"
    >
      <span className={`absolute bottom-0 left-0 top-0 w-1 ${band}`} />
      <div className="flex items-baseline justify-between gap-3">
        <span className="display truncate text-h3 uppercase leading-none tracking-wide group-hover:text-accent">{title}</span>
        <span className="tabular shrink-0 text-micro text-muted">{formatStamp(f.started_at)}</span>
      </div>
      {showPilot && f.pilot && <div className="label mt-1 !normal-case !tracking-normal">{f.pilot.display_name || f.pilot.username}</div>}
      <div className="mt-2 flex items-center justify-between gap-3 border-t border-line pt-2">
        <span className="tabular truncate text-body">
          {code(f.departure_icao, airports)} <span className="text-accent">›</span> {code(arrival, airports, live ? "…" : "····")}
        </span>
        <span className="shrink-0 text-body">
          {live ? <PhasePill phase={f.phase} live /> : f.status === "aborted" ? <span className="label !text-bad">Aborted</span> : <LandingRate fpm={f.landing_rate_fpm} />}
        </span>
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-2 text-micro text-muted">
        <span className="tabular flex min-w-0 items-center gap-2 truncate">
          <span>BLK {formatHhMm(flightMinutes(f))}</span>
          {p && <span className={PUNCT[p.tone]}>{p.label.toUpperCase()}</span>}
          <span className="truncate">{[f.aircraft_icao || f.aircraft_title, f.registration].filter(Boolean).join(" · ")}</span>
        </span>
        <SimBadge sim={f.sim} />
      </div>
    </Link>
  );
}
