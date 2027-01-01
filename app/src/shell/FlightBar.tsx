import { useEffect, useState } from "react";
import { clock } from "../components/BlockTimes";
import { PlaneSolid } from "../components/icons";
import { PHASE_LABEL } from "../lib/format";
import { usePrefs } from "../lib/prefs";
import { useAirports } from "../lib/queries";
import { SCHEDULE_COLOR, flightTimes, formatDiff, formatRemaining } from "../lib/schedule";
import type { CurrentFlight, TrackerStatus } from "../lib/tracker";
import { fmtAlt, fmtDist, fmtSpeed } from "../lib/units";

/** The menu of the title bar that holds the flight you are in. */
export const FLIGHT = "Your flight";

const destinationOf = (f: CurrentFlight) => f.arrival ?? f.plan?.destination ?? null;

/** The flight in the middle of the title bar: where from and to, and when. Press it for the rest. */
export function FlightPlate({ flight: f, open }: { flight: CurrentFlight; open: React.ButtonHTMLAttributes<HTMLButtonElement> }) {
  // On the ground nothing else keeps the expected time moving.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const { time: zone } = usePrefs();
  const dest = destinationOf(f);
  const { data: airports } = useAirports([f.departure, dest]);
  const { out, left, arrival, arrived, share } = flightTimes(f, dest ? airports?.get(dest) : null);
  const end = (code: string | null, at: number | null, about: string) => (
    <span className="flight-end" title={at ? `${about} ${clock(at, zone)}${zone === "utc" ? " UTC" : ""}` : undefined}>
      <span className="code">{code ?? "····"}</span>
      {at && <span className="flight-at">{clock(at, zone)}</span>}
    </span>
  );
  return (
    <button {...open} className="flight-plate press" aria-label={`Your flight, ${f.departure ?? "unknown"} to ${dest ?? "unknown"}${f.pausedAt || f.summary?.pauseStartedAt ? ", paused" : ""}`}>
      {end(f.departure, out, left ? "Left at" : "Planned to leave at")}
      <span className="bar-way" data-paused={f.pausedAt || f.summary?.pauseStartedAt ? "" : undefined} style={{ "--flown": share } as React.CSSProperties}>
        <PlaneSolid width={18} height={18} />
      </span>
      {end(dest, arrival, arrived ? "Arrived at" : "Expected at")}
    </button>
  );
}

/** A small strip under the plate: what the plate does not say. The whole flight is in its panel on the map. */
export function FlightStrip({ status }: { status: TrackerStatus }) {
  const f = status.flight!;
  const [s, x] = [f.summary, f.sample];
  const dest = destinationOf(f);
  const { data: airports } = useAirports([f.departure, dest]);
  const { schedule, arrival, arrived, remainingNm } = flightTimes(f, dest ? airports?.get(dest) : null);
  const facts: [string, string | null][] = [
    ["To go", remainingNm ? fmtDist(remainingNm) : null],
    ["Arrives in", arrival && !arrived ? formatRemaining((arrival - Date.now()) / 60_000) : null],
    ["Altitude", x && fmtAlt(x.altitudeFt)],
    ["Speed", x && fmtSpeed(x.groundSpeedKt)],
  ];
  return (
    <div className="bar-menu-in flight-strip">
      <p>
        <span>{[f.plan?.flightNumber || f.plan?.callsign || status.aircraft?.callsign, f.pausedAt || s?.pauseStartedAt ? "Paused" : s && PHASE_LABEL[s.phase]].filter(Boolean).join(", ")}</span>
        {schedule && (
          <span style={{ color: SCHEDULE_COLOR[schedule.kind] }}>
            {schedule.label} {formatDiff(schedule.diffMin)}
          </span>
        )}
      </p>
      <dl>
        {facts.map(
          ([label, value]) =>
            value && (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ),
        )}
      </dl>
    </div>
  );
}
