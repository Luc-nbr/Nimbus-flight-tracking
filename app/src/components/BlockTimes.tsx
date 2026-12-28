import { useEffect, useState } from "react";
import { formatDuration } from "../lib/format";
import { getPrefs } from "../lib/prefs";
import { estimateArrival, formatRemaining, stillToFly } from "../lib/schedule";
import type { FlightPlan, FlightSummary, SimSample } from "../lib/tracker";
import { fmtDist } from "../lib/units";

export type Zone = "utc" | "local";

/** This device's time zone as a short name: "CET", "GMT+1". */
export function localZoneName() {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "Local";
  } catch {
    return "Local";
  }
}

export const clock = (ms: number | null | undefined, zone: Zone) =>
  ms
    ? new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...(zone === "utc" ? { timeZone: "UTC" } : {}) })
    : "–";

/**
 * The times under the two airports: off blocks and on blocks, actual or
 * estimated, against the SimBrief schedule. Under them how far the flight is.
 * The times show in UTC or your own time zone; click the zone to switch.
 */
export function BlockTimes({
  summary: s,
  plan,
  sample: x,
  destination,
  elapsedMin,
}: {
  summary: FlightSummary;
  plan: FlightPlan | null;
  sample: SimSample | null;
  /** The destination airport, for the distance when there is no planned route. */
  destination?: { latitude: number; longitude: number } | null;
  elapsedMin?: number | null;
}) {
  const [zone, setZone] = useState<Zone>(() => getPrefs().time);
  // On the ground nothing else re-renders this: keep the estimate moving.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  const now = Date.now();
  const flown = s.distanceNm;
  const remainingNm = stillToFly(s, plan, x, destination);
  const schedOut = plan?.schedOut ? plan.schedOut * 1000 : null;
  const schedIn = plan?.schedIn ? plan.schedIn * 1000 : null;
  const est = estimateArrival({
    schedOut,
    schedIn,
    blockOff: s.blockOffAt,
    takeoff: s.takeoffAt,
    landing: s.landingAt,
    blockOn: s.blockOnAt,
    live: true,
    remainingNm,
    groundSpeedKt: x?.groundSpeedKt,
    now,
  });
  const toGoMin = est && !s.blockOnAt ? (est.at - now) / 60_000 : null;
  const zoneName = zone === "utc" ? "UTC" : localZoneName();
  const zoneButton = (
    <button
      onClick={() => setZone((z) => (z === "utc" ? "local" : "utc"))}
      className="press trip-zone"
      title={zone === "utc" ? "Show your local time" : "Show UTC"}
    >
      {zoneName}
    </button>
  );

  const time = (label: string, at: number | null | undefined, sched: number | null, more?: string | null) => (
    <div>
      <div className="label">{label}</div>
      <div className="trip-time">{clock(at, zone)}</div>
      {sched && <div className="label tabular">Planned {clock(sched, zone)}</div>}
      {more && <div className="label tabular">{more}</div>}
    </div>
  );
  const toGo = !s.blockOnAt && remainingNm ? remainingNm : null;
  return (
    <div>
      <div className="trip-times">
        {time("Off blocks", s.blockOffAt, schedOut)}
        {zoneButton}
        {time(est?.estimated ? "On blocks, expected" : "On blocks", est?.at, schedIn, toGoMin != null ? `In ${formatRemaining(toGoMin)}` : null)}
      </div>
      <dl className="trip-far">
        <div>
          <dt>Flown</dt>
          <dd>{fmtDist(flown)}</dd>
        </div>
        <div>
          <dt>To go</dt>
          <dd>{toGo ? fmtDist(toGo) : "–"}</dd>
        </div>
        <div>
          <dt>Time so far</dt>
          <dd>{formatDuration(elapsedMin)}</dd>
        </div>
      </dl>
    </div>
  );
}
