import { useState } from "react";
import { getPrefs } from "../lib/prefs";
import { formatDuration } from "../lib/format";
import type { Airport } from "../lib/queries";
import type { FlightPlan } from "../lib/tracker";
import { fmtDist } from "../lib/units";
import { clock, localZoneName, type Zone } from "./BlockTimes";
import { Flag } from "./Flag";
import { PlanProcedures } from "./PlanProcedures";

/**
 * A planned flight that has not started yet: callsign, route, scheduled block
 * times and procedures, with a notice above it that the flight is not active.
 * The route itself is drawn on the map by PlanRouteLayer.
 */
export function PlannedFlight({
  plan,
  airports,
  notice,
}: {
  plan: FlightPlan;
  airports: Map<string, Airport> | undefined;
  /** Shown above the plan, e.g. <NotActiveNotice />. */
  notice?: React.ReactNode;
}) {
  const [zone, setZone] = useState<Zone>(() => getPrefs().time);
  const from = airports?.get(plan.origin);
  const to = airports?.get(plan.destination);
  const out = plan.schedOut ? plan.schedOut * 1000 : null;
  const inn = plan.schedIn ? plan.schedIn * 1000 : null;
  const blockMin = out && inn && inn > out ? (inn - out) / 60_000 : null;
  const day = (ms: number | null) =>
    ms
      ? new Date(ms).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", ...(zone === "utc" ? { timeZone: "UTC" } : {}) })
      : "";
  const zoneButton = (
    <button
      onClick={() => setZone((z) => (z === "utc" ? "local" : "utc"))}
      className="rounded px-1 text-muted underline decoration-dotted underline-offset-2 hover:text-text"
      title={zone === "utc" ? "Show your local time" : "Show UTC"}
    >
      ({zone === "utc" ? "UTC" : localZoneName()})
    </button>
  );

  return (
    <div className="space-y-2 text-left">
      {notice}

      {/* Callsign, flight number and aircraft */}
      <div className="tile flex items-center gap-3 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="label">Callsign</div>
          <div className="code truncate text-[22px] text-highlight">{plan.callsign ?? plan.flightNumber ?? "-"}</div>
        </div>
        <div className="flex flex-wrap justify-end gap-1.5">
          {plan.flightNumber && plan.flightNumber !== plan.callsign && <span className="pill">{plan.flightNumber}</span>}
          {plan.aircraftIcao && <span className="pill">{plan.aircraftIcao}</span>}
          {plan.registration && <span className="pill">{plan.registration}</span>}
        </div>
      </div>

      {/* Route and scheduled block times */}
      <div className="tile px-3 py-3">
        <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              {from?.iso_country && <Flag code={from.iso_country} />}
              <span className="code text-h2">{plan.origin}</span>
            </div>
            <div className="truncate text-[12px] text-muted">{from?.municipality || from?.name || ""}</div>
          </div>
          <div className="pt-2 text-center text-[12px] text-muted">
            <div className="tabular">{fmtDist(plan.distanceNm)}</div>
            {plan.cruiseAltitudeFt ? <div className="tabular">FL{Math.round(plan.cruiseAltitudeFt / 100)}</div> : null}
          </div>
          <div className="min-w-0 text-right">
            <div className="flex items-center justify-end gap-1.5">
              <span className="code text-h2">{plan.destination}</span>
              {to?.iso_country && <Flag code={to.iso_country} />}
            </div>
            <div className="truncate text-[12px] text-muted">{to?.municipality || to?.name || ""}</div>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-[1fr_auto_1fr] items-end gap-3 border-t border-line pt-3">
          <div>
            <div className="text-[12px] text-muted">Off blocks {zoneButton}</div>
            <div className="tabular mt-0.5 text-h3 text-text">{clock(out, zone)}</div>
            <div className="tabular text-[11px] text-muted">{day(out)}</div>
          </div>
          <div className="pb-1 text-center">
            <div className="text-[11px] text-muted">Block</div>
            <div className="tabular text-body text-text">{formatDuration(blockMin)}</div>
          </div>
          <div className="text-right">
            <div className="text-[12px] text-muted">On blocks</div>
            <div className="tabular mt-0.5 text-h3 text-text">{clock(inn, zone)}</div>
            <div className="tabular text-[11px] text-muted">{day(inn)}</div>
          </div>
        </div>
      </div>

      <PlanProcedures plan={plan} className="tile px-3 py-2.5" />

      {plan.route && (
        <div className="tile px-3 py-2.5">
          <div className="text-[12px] text-muted">Route</div>
          <div className="selectable mt-1 line-clamp-3 font-mono text-[11.5px] leading-relaxed text-text" title={plan.route}>
            {plan.route}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * "Not active yet": the plan is ready, but the flight only starts once the
 * simulator is running (and the engines start or the aircraft taxis).
 */
export function NotActiveNotice({ origin, connected }: { origin: string; connected: boolean }) {
  return (
    <div role="status" className="flex items-start gap-2.5 rounded-md border border-warn/40 bg-warn/10 px-3 py-2.5">
      <span className="relative mt-1 flex h-2.5 w-2.5 shrink-0" aria-hidden>
        <span className="absolute inset-0 rounded-full bg-warn opacity-60 motion-safe:animate-ping" />
        <span className="relative h-2.5 w-2.5 rounded-full bg-warn" />
      </span>
      <div className="min-w-0 text-[12px] leading-snug">
        <div className="text-body font-medium text-warn">Not active yet</div>
        <div className="text-text">
          {connected ? (
            <>Start the engines or taxi at <span className="code">{origin}</span> and the flight starts by itself.</>
          ) : (
            <>Start your simulator and load your aircraft at <span className="code">{origin}</span>. The flight starts by itself.</>
          )}
        </div>
      </div>
    </div>
  );
}
