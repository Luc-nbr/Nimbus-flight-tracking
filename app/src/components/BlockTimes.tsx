import { useEffect, useState } from "react";
import { getPrefs } from "../lib/prefs";
import { estimateArrival, formatRemaining, remainingAlongPath } from "../lib/schedule";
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
    : "N/A";

/** Nautical miles between two points. */
function nm(aLat: number, aLon: number, bLat: number, bLon: number) {
  const r = Math.PI / 180;
  const h = Math.sin(((bLat - aLat) * r) / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLon - aLon) * r) / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.sqrt(h));
}

/**
 * Off blocks and on blocks, actual or estimated, against the SimBrief
 * schedule, with the time and distance still to go. The times show in UTC or
 * your own time zone; click the zone to switch.
 */
export function BlockTimes({
  summary: s,
  plan,
  sample: x,
  destination,
}: {
  summary: FlightSummary;
  plan: FlightPlan | null;
  sample: SimSample | null;
  /** The destination airport, for the distance when there is no planned route. */
  destination?: { latitude: number; longitude: number } | null;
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
  // Still to fly: along the planned route, else straight to the destination, else the plan's distance minus what is flown.
  const remainingNm = s.landingAt
    ? 0
    : x && plan?.path?.length
      ? remainingAlongPath(plan.path, x.latitude, x.longitude)
      : x && destination
        ? nm(x.latitude, x.longitude, destination.latitude, destination.longitude)
        : plan?.distanceNm != null
          ? Math.max(0, plan.distanceNm - flown)
          : null;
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
      className="rounded px-1 text-muted underline decoration-dotted underline-offset-2 hover:text-text"
      title={zone === "utc" ? "Show your local time" : "Show UTC"}
    >
      ({zoneName})
    </button>
  );

  return (
    <div className="tile px-4 py-3">
      <div className="grid grid-cols-2 gap-x-3">
        <div>
          <div className="text-[12px] text-muted">Off blocks {zoneButton}</div>
          <div className="tabular mt-0.5 text-h3 text-text">{clock(s.blockOffAt, zone)}</div>
          <div className="tabular text-[12px] text-muted">Scheduled {clock(schedOut, zone)}</div>
        </div>
        <div className="text-right">
          <div className="text-[12px] text-muted">
            On blocks {zoneButton}
          </div>
          <div className="tabular mt-0.5 text-h3 text-text">
            {est?.estimated && <span className="mr-1 text-[12px] text-muted">est.</span>}
            {clock(est?.at, zone)}
          </div>
          <div className="tabular text-[12px] text-muted">Scheduled {clock(schedIn, zone)}</div>
        </div>
      </div>
      {(toGoMin != null || remainingNm != null) && !s.blockOnAt && (
        <div className="mt-2.5 flex items-baseline justify-between gap-3 border-t border-line pt-2.5 text-[12px]">
          <span className="text-muted">To destination</span>
          <span className="tabular text-text">
            {toGoMin != null && <span className="text-lead">{formatRemaining(toGoMin)}</span>}
            {remainingNm != null && remainingNm > 0 && <span className="text-muted"> · {fmtDist(remainingNm)}</span>}
          </span>
        </div>
      )}
    </div>
  );
}
