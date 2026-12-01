import { useMemo, useState } from "react";
import { FlightCard } from "../components/FlightCard";
import { SearchIcon, SortIcon } from "../components/icons";
import { Empty, Spinner } from "../components/ui";
import { useAuth } from "../lib/auth";
import { MOON_DISTANCE_NM, formatNumber } from "../lib/format";
import { useAirports, usePilotFlights } from "../lib/queries";
import { RoutesLayer, type RoutePair } from "../map/layers";
import { Panel, PanelStack } from "../shell/Panel";

function shortNm(nm: number) {
  return nm >= 1000 ? `${(nm / 1000).toFixed(1)}k` : formatNumber(nm);
}

export function Flights() {
  const { session } = useAuth();
  const { data: flights, isLoading } = usePilotFlights(session?.user.id);
  const [q, setQ] = useState("");
  const [newestFirst, setNewestFirst] = useState(true);
  const [hover, setHover] = useState<RoutePair | null>(null);

  const all = useMemo(() => flights ?? [], [flights]);
  const completed = all.filter((f) => f.status === "completed");
  const totalNm = completed.reduce((s, f) => s + (f.distance_nm ?? 0), 0);
  const { data: airports } = useAirports(all.flatMap((f) => [f.departure_icao, f.arrival_icao ?? f.planned_arrival_icao]));

  const visible = useMemo(() => {
    const term = q.trim().toLowerCase();
    const list = term
      ? all.filter((f) =>
          [f.callsign, f.flight_number, f.departure_icao, f.arrival_icao, f.aircraft_icao, f.aircraft_title, f.registration]
            .filter(Boolean)
            .some((v) => v!.toLowerCase().includes(term)),
        )
      : all;
    return newestFirst ? list : [...list].reverse();
  }, [all, q, newestFirst]);

  const routes = useMemo(
    () => completed.filter((f) => f.departure_icao && f.arrival_icao).map((f) => ({ from: f.departure_icao!, to: f.arrival_icao! })),
    [completed],
  );

  return (
    <>
      <RoutesLayer routes={routes} airports={airports} highlight={hover} />
      <PanelStack>
        <Panel
          eyebrow="Logbook"
          title="Your flights"
          subtitle={
            completed.length ? (
              <>
                You have flown {completed.length} {completed.length === 1 ? "flight" : "flights"} and {shortNm(totalNm)} nm.
                <br />
                That is {(totalNm / MOON_DISTANCE_NM).toFixed(totalNm / MOON_DISTANCE_NM < 0.1 ? 3 : 1)} trips to the moon.
              </>
            ) : (
              "Your recorded flights appear here."
            )
          }
          className="min-h-0"
        >
          <div className="sticky top-0 z-10 flex gap-2 bg-panel/95 p-3 backdrop-blur">
            <div className="relative flex-1">
              <SearchIcon width={15} height={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search flights…"
                className="h-10 w-full rounded-sm border border-line bg-panel-2 pl-9 pr-3 text-body placeholder:text-muted/80 focus:border-accent focus:outline-none"
              />
            </div>
            <button
              onClick={() => setNewestFirst((x) => !x)}
              title={newestFirst ? "Newest first" : "Oldest first"}
              className="grid h-10 w-10 place-items-center rounded-sm border border-line bg-panel-2 text-muted hover:text-text"
            >
              <SortIcon width={16} height={16} />
            </button>
          </div>
          {isLoading ? (
            <Spinner />
          ) : visible.length === 0 ? (
            <Empty title={q ? "No flights match your search" : "No flights yet"}>
              {!q && "Start MSFS or X-Plane with Kronos Flight open, or fly the demo flight from the map screen."}
            </Empty>
          ) : (
            <div className="space-y-2 px-3 pb-3">
              {visible.map((f) => (
                <FlightCard
                  key={f.id}
                  flight={f}
                  airports={airports}
                  onHover={(h) => setHover(h && f.departure_icao && f.arrival_icao ? { from: f.departure_icao, to: f.arrival_icao } : null)}
                />
              ))}
            </div>
          )}
        </Panel>
      </PanelStack>
    </>
  );
}
