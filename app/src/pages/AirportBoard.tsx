import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { Empty, Spinner } from "../components/ui";
import { statusLabel, statusTone, useAirportBoard, type BoardFlight } from "../lib/board";
import { formatTimeUtc, timeAgo } from "../lib/format";
import { useNetworkTraffic } from "../lib/networks";
import { useAirports, useLiveTraffic } from "../lib/queries";
import { AirportFocus, RoutesLayer } from "../map/layers";
import { Panel, PanelStack } from "../shell/Panel";

type Tab = "departures" | "arrivals" | "online" | "yesterday";

function BoardRow({ f, direction }: { f: BoardFlight; direction: "departures" | "arrivals" }) {
  const delayed = f.revised && f.scheduled && f.revised !== f.scheduled;
  const other = f.other;
  return (
    <li className="grid grid-cols-[52px_1fr_auto] gap-x-3 border-b border-line px-4 py-2 last:border-b-0">
      <div className="tabular text-body">
        {f.scheduled ? (
          <>
            <span className={delayed ? "text-muted line-through" : ""}>{formatTimeUtc(f.scheduled).slice(0, 5)}</span>
            {delayed && <div className="text-warn">{formatTimeUtc(f.revised).slice(0, 5)}</div>}
          </>
        ) : (
          <span>{formatTimeUtc(f.actual).slice(0, 5)}</span>
        )}
      </div>
      <div className="min-w-0">
        <div className="flex items-baseline gap-2">
          <span className="display truncate text-lead">{other?.city || other?.name || other?.icao || "Unknown"}</span>
          <span className="tabular text-micro text-muted">{[other?.icao, other?.iata].filter(Boolean).join("/")}</span>
        </div>
        <div className="tabular truncate text-micro text-muted">
          {[f.number || f.callsign, f.airline, f.aircraft, f.registration].filter(Boolean).join(" · ")}
          {f.isCargo && " · cargo"}
        </div>
      </div>
      <div className="text-right">
        <div className={`label !normal-case !tracking-normal ${statusTone(f.status)}`}>{statusLabel(f.status)}</div>
        <div className="tabular text-micro text-muted">
          {direction === "departures"
            ? [f.terminal && `T${f.terminal}`, f.gate && `Gate ${f.gate}`].filter(Boolean).join(" · ")
            : [f.terminal && `T${f.terminal}`, f.baggageBelt && `Belt ${f.baggageBelt}`, f.gate && `Gate ${f.gate}`].filter(Boolean).join(" · ")}
        </div>
      </div>
    </li>
  );
}

function SourceNote({ name, state, configuredHint }: { name: string; state?: { configured: boolean; ok: boolean; fetchedAt: string | null; error?: string }; configuredHint: string }) {
  if (!state) return null;
  return (
    <div className="flex items-center justify-between gap-2 text-micro">
      <span className="text-muted">{name}</span>
      <span className={state.ok ? "text-muted" : state.configured ? "text-bad" : "text-muted"}>
        {state.ok ? `updated ${timeAgo(state.fetchedAt!)}` : state.configured ? state.error ?? "unavailable" : configuredHint}
      </span>
    </div>
  );
}

export function AirportBoard() {
  const { icao = "" } = useParams();
  const code = icao.toUpperCase();
  const [tab, setTab] = useState<Tab>("departures");
  const { data: board, isLoading, error } = useAirportBoard(code);
  const vatsim = useNetworkTraffic("vatsim", tab === "online");
  const live = useLiveTraffic();
  const list = tab === "yesterday" ? [...(board?.yesterday.departures ?? []), ...(board?.yesterday.arrivals ?? [])] : tab === "online" ? [] : board?.[tab] ?? [];
  const { data: airports } = useAirports([code, ...list.map((f) => f.other?.icao)]);
  const airport = airports?.get(code);

  const routes = useMemo(
    () => list.filter((f) => f.other?.icao).map((f) => (tab === "arrivals" ? { from: f.other!.icao!, to: code } : { from: code, to: f.other!.icao! })),
    [list, code, tab],
  );

  const online = useMemo(() => {
    const v = (vatsim.data ?? []).filter((p) => p.departure === code || p.arrival === code);
    const n = (live.data ?? []).filter((f) => f.departure_icao === code || f.planned_arrival_icao === code);
    return { v, n };
  }, [vatsim.data, live.data, code]);

  const tabs: [Tab, string][] = [
    ["departures", `Departures${board ? ` ${board.departures.length}` : ""}`],
    ["arrivals", `Arrivals${board ? ` ${board.arrivals.length}` : ""}`],
    ["online", "Online"],
    ["yesterday", "Yesterday"],
  ];

  return (
    <>
      <AirportFocus airport={airport} />
      {tab !== "online" && <RoutesLayer key={`${code}-${tab}`} routes={routes} airports={airports} fit={false} />}
      <PanelStack>
        <Panel
          eyebrow={`Airport · ${[code, airport?.iata_code].filter(Boolean).join(" / ")}`}
          title={airport?.name ?? code}
          subtitle={[airport?.municipality, airport?.iso_country].filter(Boolean).join(", ")}
          width="w-[440px]"
          className="min-h-0"
        >
          <div className="sticky top-0 z-10 flex border-b border-line bg-panel/95" role="tablist">
            {tabs.map(([t, label]) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={`label flex-1 cursor-pointer whitespace-nowrap border-b-2 px-2 py-2.5 ${tab === t ? "border-accent !text-text" : "border-transparent hover:!text-text"}`}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "online" ? (
            <ul>
              {online.n.map((f) => (
                <li key={f.id} className="border-b border-line px-4 py-2">
                  <Link to={`/flights/${f.id}`} className="flex justify-between text-body hover:text-accent">
                    <span className="display">{f.callsign || f.flight_number || f.pilot?.username}</span>
                    <span className="tabular text-micro text-muted">Nimbus · {f.departure_icao} › {f.planned_arrival_icao ?? "…"}</span>
                  </Link>
                </li>
              ))}
              {online.v.map((p) => (
                <li key={p.id} className="flex justify-between border-b border-line px-4 py-2 text-body">
                  <span className="display">{p.callsign}</span>
                  <span className="tabular text-micro text-muted">
                    VATSIM · {p.departure} › {p.arrival} · {p.aircraft ?? "?"}
                  </span>
                </li>
              ))}
              {!online.n.length && !online.v.length && <Empty title="Nobody online here">No Nimbus or VATSIM flights to or from {code} right now.</Empty>}
            </ul>
          ) : isLoading ? (
            <Spinner />
          ) : error ? (
            <Empty title="Board unavailable">{(error as Error).message}</Empty>
          ) : list.length === 0 ? (
            <Empty title="No flights listed">
              {board && !board.sources.aerodatabox.configured && !board.sources.airlabs?.configured && tab !== "yesterday"
                ? "Live schedules need an AirLabs or AeroDataBox key on the server (see README)."
                : tab === "yesterday"
                  ? "No flights recorded here yesterday."
                  : "Nothing scheduled in the coming hours."}
            </Empty>
          ) : (
            <ul>
              {list.map((f, i) => (
                <BoardRow key={`${f.callsign ?? f.number}-${f.scheduled ?? f.actual}-${i}`} f={f} direction={tab === "arrivals" ? "arrivals" : "departures"} />
              ))}
            </ul>
          )}

          <div className="space-y-1 border-t border-line p-4">
            {(board?.sources.aerodatabox.configured || !board?.sources.airlabs?.configured) && (
              <SourceNote name="Live schedule · AeroDataBox" state={board?.sources.aerodatabox} configuredHint="not configured" />
            )}
            <SourceNote name="Live schedule · AirLabs" state={board?.sources.airlabs} configuredHint="not configured" />
            <SourceNote name="Flown yesterday · OpenSky" state={board?.sources.opensky} configuredHint="not configured" />
            <p className="pt-1 text-micro text-muted">Times in UTC. Real-world data; your sim may differ.</p>
          </div>
        </Panel>
      </PanelStack>
    </>
  );
}
