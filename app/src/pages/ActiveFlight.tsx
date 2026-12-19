import { useState } from "react";
import { Link } from "react-router";
import { StartFlightPanel } from "../components/StartFlight";
import { useAuth } from "../lib/auth";
import { getPrefs } from "../lib/prefs";
import { usePilotFlights } from "../lib/queries";
import { hasTracker, type TrackerStatus } from "../lib/tracker";
import { AirportsLayer } from "../map/AirportsLayer";
import { OwnshipLayer } from "../map/layers";
import { Panel, PanelStack } from "../shell/Panel";
import { CurrentFlightPanel, LogPanel } from "./MapHome";

/** On the web: the flight the desktop app is tracking right now, if any. */
function WebActiveFlight() {
  const { session } = useAuth();
  const { data: flights } = usePilotFlights(session?.user.id);
  const flying = (flights ?? []).find((f) => f.status === "active");
  if (!flying) return <StartFlightPanel status={null} />;
  return (
    <Panel eyebrow="Active flight" title={flying.flight_number || flying.callsign || "You are flying now"} width="w-[440px]">
      <Link to={`/flights/${flying.id}`} className="tile flex items-center gap-3 px-4 py-3 ring-1 ring-accent/40 hover:bg-panel-3">
        <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden>
          <span className="absolute inset-0 rounded-full bg-accent opacity-60 motion-safe:animate-ping" />
          <span className="relative h-2.5 w-2.5 rounded-full bg-accent" />
        </span>
        <span className="min-w-0 flex-1 text-body">
          <span className="code">{flying.departure_icao ?? "····"}</span> → <span className="code">{flying.planned_arrival_icao ?? "…"}</span>
        </span>
        <span className="shrink-0 text-[12px] text-accent">Follow live →</span>
      </Link>
    </Panel>
  );
}

/**
 * The active flight: start one yourself (or let the simulator start it), then
 * follow it live and link your SimBrief plan to it.
 */
export function ActiveFlight({ status }: { status: TrackerStatus | null }) {
  const [follow, setFollow] = useState(() => getPrefs().chaseCam);
  const flying = Boolean(status?.flight);
  return (
    <>
      <AirportsLayer />
      <OwnshipLayer status={status} follow={follow && flying} setFollow={setFollow} />
      <PanelStack>
        {!hasTracker ? (
          <WebActiveFlight />
        ) : flying ? (
          <CurrentFlightPanel status={status!} follow={follow} setFollow={setFollow} />
        ) : (
          <StartFlightPanel status={status} />
        )}
        {hasTracker && (
          <div className="mt-auto max-md:hidden">
            <LogPanel />
          </div>
        )}
      </PanelStack>
    </>
  );
}
