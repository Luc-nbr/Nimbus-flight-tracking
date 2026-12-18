import { approachLabel } from "../lib/runways";
import type { FlightPlan } from "../lib/tracker";

/**
 * The plan's departure and arrival: airport, runway, SID / STAR and the
 * approach (ILS frequency and course), in the colours the route has on the
 * map (departure green, arrival amber).
 */
export function PlanProcedures({ plan, className = "" }: { plan: FlightPlan; className?: string }) {
  const fixes = plan.fixes ?? [];
  if (!fixes.length && !plan.sid && !plan.star && !plan.originRunway && !plan.destinationRunway) return null;
  const waypoints = fixes.filter((f) => f.kind !== "toc" && f.kind !== "tod").length;
  const ils = plan.landingIlsMhz != null;
  const approach = approachLabel(plan);
  const chip = (text: string, tone: "good" | "warn" | "muted") => (
    <span
      className={`code rounded-sm px-2 py-0.5 ${tone === "good" ? "bg-good/15 text-good" : tone === "warn" ? "bg-warn/15 text-warn" : "bg-panel-3 text-muted"}`}
    >
      {text}
    </span>
  );
  const row = (label: string, code: string, rwy: string | null | undefined, rest: React.ReactNode) => (
    <div className="grid grid-cols-[64px_1fr] items-center gap-2">
      <span className="text-muted">{label}</span>
      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <span className="code text-text">{code}</span>
        {rwy && <span className="code text-text">RWY {rwy}</span>}
        {rest}
      </span>
    </div>
  );
  return (
    <div className={`space-y-1.5 text-[12px] ${className}`}>
      {row("Departure", plan.origin, plan.originRunway, plan.sid && chip(plan.sid, "good"))}
      {row(
        "Arrival",
        plan.destination,
        plan.destinationRunway,
        <>
          {plan.star && chip(plan.star, "warn")}
          {plan.destinationRunway && approach !== "ARRIVAL" && chip(approach, ils ? "warn" : "muted")}
        </>,
      )}
      {waypoints > 0 && <div className="pl-[72px] tabular text-muted">{waypoints} {waypoints === 1 ? "waypoint" : "waypoints"} on the route</div>}
    </div>
  );
}
