import { useState } from "react";
import { Link } from "react-router";
import { flightMinutes, formatDuration, pilotName } from "../lib/format";
import { getPrefs, usePrefs } from "../lib/prefs";
import { useAirports, type Airport } from "../lib/queries";
import type { FlightWithPilot } from "../lib/types";
import { cityOf } from "./FlightBits";
import { flightProgress } from "./FlightCard";
import { PhasePill } from "./ui";

/** How long after its last sign of life a flight still counts as flying. */
export const LIVE_MS = 5 * 60_000;
const PAGE = 15;

/** Flying now, or a real flight from one airport to another: no tries of a minute, nothing unfinished. */
export function worthShowing(f: FlightWithPilot, now = Date.now()) {
  if (f.status === "active") return Boolean(f.departure_icao) && now - Date.parse(f.last_update_at) < LIVE_MS;
  return f.status === "completed" && Boolean(f.departure_icao && f.arrival_icao) && f.distance_nm >= 10 && (flightMinutes(f) ?? 0) >= 10;
}

const endOf = (f: FlightWithPilot) => f.ended_at ?? f.started_at;

/** "Today", "Yesterday" or "27 December", in the pilot's time zone. */
function dayOf(iso: string, now = Date.now()) {
  const zone = getPrefs().time === "utc" ? { timeZone: "UTC" } : {};
  const name = (t: number | string) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", ...zone });
  const day = name(iso);
  if (day === name(now)) return "Today";
  if (day === name(now - 86_400_000)) return "Yesterday";
  return day.replace(` ${new Date(now).getFullYear()}`, "");
}

function Line({ flight: f, airports }: { flight: FlightWithPilot; airports?: Map<string, Airport> }) {
  const live = f.status === "active";
  const to = f.arrival_icao ?? f.planned_arrival_icao;
  const city = (icao: string | null) => cityOf(icao, airports) || icao;
  const route = !to ? `From ${city(f.departure_icao)}` : to === f.departure_icao ? `Around ${city(to)}` : `${city(f.departure_icao)} to ${city(to)}`;
  return (
    <Link to={`/flights/${f.id}`} className="feed-line">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[17px] leading-snug">{route}</span>
        <span className="mt-1 block truncate text-[13px] text-muted">{[pilotName(f.pilot), f.aircraft_icao].filter(Boolean).join(", ")}</span>
      </span>
      {live ? (
        <span className="flex shrink-0 flex-col items-end gap-2">
          <PhasePill phase={f.phase} live />
          <span className="flight-way" style={{ width: 96, "--flown": flightProgress(f) } as React.CSSProperties} aria-hidden />
        </span>
      ) : (
        <span className="tabular shrink-0 text-[14px] text-muted">{formatDuration(flightMinutes(f))}</span>
      )}
    </Link>
  );
}

/** The flights of several pilots, to read at a glance: who is flying now, then day by day where they went. */
export function FlightFeed({ flights }: { flights: FlightWithPilot[] }) {
  usePrefs(); // time zone
  const [count, setCount] = useState(PAGE);
  const { data: airports } = useAirports(flights.flatMap((f) => [f.departure_icao, f.arrival_icao ?? f.planned_arrival_icao]));
  const live = flights.filter((f) => f.status === "active");
  const done = flights.filter((f) => f.status !== "active").sort((a, b) => Date.parse(endOf(b)) - Date.parse(endOf(a)));
  const days = new Map<string, FlightWithPilot[]>();
  if (live.length) days.set("Flying now", live);
  for (const f of done.slice(0, count)) {
    const day = dayOf(endOf(f));
    days.set(day, [...(days.get(day) ?? []), f]);
  }
  return (
    <div className="feed">
      {[...days].map(([day, list]) => (
        <section key={day}>
          <h2>{day}</h2>
          {list.map((f) => (
            <Line key={f.id} flight={f} airports={airports} />
          ))}
        </section>
      ))}
      {done.length > count && (
        <button className="feed-more press" onClick={() => setCount(count + PAGE)}>
          Show older flights
        </button>
      )}
    </div>
  );
}
