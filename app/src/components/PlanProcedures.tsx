import { approachLabel } from "../lib/runways";
import type { FlightPlan } from "../lib/tracker";

/**
 * Where the plan starts and ends, side by side: the airport, the runway, the
 * SID or STAR and the approach, each under the colour of that part of the
 * route on the map (departure green, arrival amber).
 */
export function PlanProcedures({ plan, className = "" }: { plan: FlightPlan; className?: string }) {
  if (!plan.fixes?.length && !plan.sid && !plan.star && !plan.originRunway && !plan.destinationRunway) return null;
  const ils = plan.landingIlsMhz;
  const approach = approachLabel(plan);
  const end = (name: string, color: string, airport: string, facts: [string, string | null | undefined][]) => (
    <div style={{ "--end": color } as React.CSSProperties}>
      <div className="label">{name}</div>
      <strong>{airport}</strong>
      <dl>
        {facts.map(
          ([label, value]) =>
            value && (
              <div key={label}>
                <dt>{label}</dt>
                <dd title={value}>{value}</dd>
              </div>
            ),
        )}
      </dl>
    </div>
  );
  return (
    <div className={className}>
      <div className="ends">
        {end("Departure", "var(--good)", plan.origin, [
          ["Runway", plan.originRunway],
          ["SID", plan.sid],
        ])}
        {end("Arrival", "var(--caution)", plan.destination, [
          ["Runway", plan.destinationRunway],
          ["STAR", plan.star],
          ["ILS", ils != null ? ils.toFixed(2) : null],
          ["Course", ils != null && plan.landingIlsCourse != null ? `${String(Math.round(plan.landingIlsCourse)).padStart(3, "0")}°` : null],
          ["Approach", ils == null && plan.destinationRunway && approach !== "ARRIVAL" ? approach : null],
        ])}
      </div>
    </div>
  );
}
