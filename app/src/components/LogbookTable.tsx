import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { flightMinutes, formatDuration } from "../lib/format";
import type { Airport } from "../lib/queries";
import type { FlightWithPilot } from "../lib/types";
import { fmtDist, fmtDayTime } from "../lib/units";
import { shortCode } from "./FlightBits";
import { LandingRate, PhasePill } from "./ui";

type Column = "date" | "flight" | "from" | "to" | "aircraft" | "distance" | "time" | "landing" | "g";
export interface Order {
  by: Column;
  up: boolean;
}

const COLUMNS: [Column, string, (f: FlightWithPilot) => string | number | null | undefined][] = [
  ["date", "Date", (f) => f.started_at],
  ["flight", "Flight", (f) => f.flight_number || f.callsign],
  ["from", "From", (f) => f.departure_icao],
  ["to", "To", (f) => f.arrival_icao ?? f.planned_arrival_icao],
  ["aircraft", "Aircraft", (f) => f.aircraft_icao || f.aircraft_title],
  ["distance", "Distance", (f) => f.distance_nm],
  ["time", "Time", (f) => flightMinutes(f)],
  // Softest first.
  ["landing", "Landing", (f) => (f.landing_rate_fpm === null ? null : Math.abs(f.landing_rate_fpm))],
  ["g", "G", (f) => f.landing_g],
];

/**
 * The logbook as a table (extended view): every column sorts, and the flights
 * you tick can be deleted together. What you tick is kept by the screen.
 */
export function LogbookTable({
  flights,
  airports,
  start,
  ticked,
  onTick,
}: {
  flights: FlightWithPilot[];
  airports?: Map<string, Airport>;
  start: Order;
  ticked: Set<string>;
  onTick: (ticked: Set<string>) => void;
}) {
  const [order, setOrder] = useState(start);
  useEffect(() => setOrder({ by: start.by, up: start.up }), [start.by, start.up]);
  const rows = useMemo(() => {
    const value = COLUMNS.find(([c]) => c === order.by)![2];
    return [...flights].sort((a, b) => {
      const [x, y] = [value(a), value(b)];
      // Without a value: at the end, in both directions.
      if (x == null || x === "" || y == null || y === "") return Number(x == null || x === "") - Number(y == null || y === "");
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * (order.up ? 1 : -1);
    });
  }, [flights, order]);
  const can = rows.filter((f) => f.status !== "active");
  const all = can.length > 0 && can.every((f) => ticked.has(f.id));
  const tick = (id: string, on: boolean) => {
    const next = new Set(ticked);
    if (on) next.add(id);
    else next.delete(id);
    onTick(next);
  };
  const place = (icao: string | null | undefined) => (
    <span title={icao ?? undefined}>
      {icao ? (airports?.get(icao)?.municipality ?? "") : ""} <span className={airports?.get(icao ?? "")?.municipality ? "text-muted" : ""}>{shortCode(icao ?? null, airports) ?? "–"}</span>
    </span>
  );
  return (
    <div className="log" role="table" aria-label="Your flights">
      <div className="log-row is-head" role="row">
        <span role="columnheader">
          <input type="checkbox" checked={all} onChange={(e) => onTick(new Set(e.target.checked ? can.map((f) => f.id) : []))} aria-label="Tick every flight" />
        </span>
        {COLUMNS.map(([c, label]) => (
          <span key={c} role="columnheader" aria-sort={order.by === c ? (order.up ? "ascending" : "descending") : "none"}>
            {/* Numbers and dates start with the most, except a landing: that starts with the softest. */}
            <button onClick={() => setOrder((o) => ({ by: c, up: o.by === c ? !o.up : !["date", "distance", "time", "g"].includes(c) }))}>
              {label} {order.by === c && (order.up ? "↑" : "↓")}
            </button>
          </span>
        ))}
      </div>
      {rows.map((f) => (
        <div key={f.id} role="row" className="log-row" aria-selected={ticked.has(f.id)}>
          <span role="cell">{f.status !== "active" && <input type="checkbox" checked={ticked.has(f.id)} onChange={(e) => tick(f.id, e.target.checked)} aria-label={`Tick ${f.flight_number || f.callsign || "flight"} of ${fmtDayTime(f.started_at)}`} />}</span>
          <span role="cell" className="tabular text-muted">{fmtDayTime(f.started_at)}</span>
          <span role="cell">
            <Link to={`/flights/${f.id}`} className="font-medium hover:underline">
              {f.flight_number || f.callsign || "Flight"}
            </Link>
          </span>
          <span role="cell">{place(f.departure_icao)}</span>
          <span role="cell" className={f.arrival_icao ? "" : "text-muted"}>{place(f.arrival_icao ?? f.planned_arrival_icao)}</span>
          <span role="cell">{[f.aircraft_icao || f.aircraft_title, f.registration].filter(Boolean).join(" ")}</span>
          <span role="cell" className="tabular">{fmtDist(f.distance_nm)}</span>
          <span role="cell" className="tabular">{f.status === "active" ? <PhasePill phase={f.phase} live /> : formatDuration(flightMinutes(f))}</span>
          <span role="cell">{f.status === "aborted" ? <span className="text-muted">Not finished</span> : f.landing_rate_fpm !== null && <LandingRate fpm={f.landing_rate_fpm} />}</span>
          <span role="cell" className="tabular">{f.landing_g ?? ""}</span>
        </div>
      ))}
    </div>
  );
}
