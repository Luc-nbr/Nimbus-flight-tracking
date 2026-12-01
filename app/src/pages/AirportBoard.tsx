import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { Empty, Spinner } from "../components/ui";
import { statusLabel, statusTone, useAirportBoard, type BoardFlight } from "../lib/board";
import { formatDuration, formatTimeUtc, timeAgo } from "../lib/format";
import { carriersByRoutes, useAirportRoutes, type AirportRoute } from "../lib/routes";
import { AIRPORT_RANKS, airportRank, useMyAirportFlights } from "../lib/ranks";
import { useAuth } from "../lib/auth";
import { FlightCard } from "../components/FlightCard";
import { useNetworkTraffic } from "../lib/networks";
import { useAirports, useLiveTraffic, type Airport } from "../lib/queries";
import { AirportFocus, RoutesLayer } from "../map/layers";
import { Panel, PanelStack } from "../shell/Panel";
import { fmtDist } from "../lib/units";

type Tab = "routes" | "departures" | "arrivals" | "online" | "yesterday";
type Section = "mine" | "scheduled" | "online";

function RankCard({ count, code }: { count: number; code: string }) {
  const r = airportRank(count);
  return (
    <div className="tile px-4 py-4">
      <div className="flex items-baseline justify-between gap-3">
        <div>
          <div className="label">Your rank at {code}</div>
          <div className="display mt-0.5 text-h3 text-text">{r.name}</div>
        </div>
        <div className="text-right">
          <div className="code text-h2 text-text">{count}</div>
          <div className="label">{count === 1 ? "flight" : "flights"}</div>
        </div>
      </div>
      <div className="mt-3 flex gap-1" aria-hidden>
        {AIRPORT_RANKS.map((x, i) => (
          <span key={x.name} className={`h-1.5 flex-1 rounded-full ${i < r.level ? "bg-accent" : "bg-panel-3"}`} title={`${x.name}: ${x.min}+ flights`} />
        ))}
      </div>
      <div className="mt-2 text-[12px] text-muted">
        {r.next
          ? `${r.next.needed} more ${r.next.needed === 1 ? "flight" : "flights"} from or to ${code} to become ${r.next.name}.`
          : `The highest rank at ${code}.`}
      </div>
    </div>
  );
}

// Country names in English and Dutch, so a search for "Spain" or "Spanje" finds ES.
const COUNTRY_NAMES = (() => {
  try {
    const en = new Intl.DisplayNames(["en"], { type: "region" });
    const nl = new Intl.DisplayNames(["nl"], { type: "region" });
    return (code: string | null | undefined) => (code ? [en.of(code), nl.of(code)].filter(Boolean).join(" ") : "");
  } catch {
    return () => "";
  }
})();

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

function RouteRow({ r, dest }: { r: AirportRoute; dest: Airport | undefined }) {
  const code = r.dest_icao ?? r.dest_iata;
  const title = dest?.municipality || dest?.name || r.dest_iata;
  const body = (
    <>
      <div className="min-w-0">
        <div className="flex items-baseline gap-2">
          <span className="display truncate text-lead">{title}</span>
          <span className="tabular text-micro text-muted">{[r.dest_icao, r.dest_iata].filter(Boolean).join("/")}</span>
        </div>
        <div className="truncate text-micro text-muted">{r.carriers.map((c) => c.name || c.iata).join(" · ")}</div>
      </div>
      <div className="text-right">
        <div className="tabular text-body">{formatDuration(r.minutes)}</div>
        <div className="tabular text-micro text-muted">{r.km != null ? `${fmtDist(r.km / 1.852)}` : ""}</div>
      </div>
    </>
  );
  return (
    <li className="border-b border-line last:border-b-0">
      {r.dest_icao ? (
        <Link to={`/airports/${code}`} className="grid grid-cols-[1fr_auto] gap-x-3 px-4 py-2 hover:bg-panel-2" title={dest?.name ?? undefined}>
          {body}
        </Link>
      ) : (
        <div className="grid grid-cols-[1fr_auto] gap-x-3 px-4 py-2">{body}</div>
      )}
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
  const { session } = useAuth();
  const [section, setSection] = useState<Section>("mine");
  const [sub, setSub] = useState<Exclude<Tab, "online">>("routes");
  const tab: Tab | "mine" = section === "scheduled" ? sub : section;
  const mine = useMyAirportFlights(session?.user.id, code);
  const myFlights = useMemo(() => mine.data ?? [], [mine.data]);
  const myCount = myFlights.filter((f) => f.status === "completed" && (f.departure_icao === code || f.arrival_icao === code)).length;
  const [query, setQuery] = useState("");
  const [airline, setAirline] = useState("");
  const { data: board, isLoading, error } = useAirportBoard(code);
  const routesQuery = useAirportRoutes(code);
  const allRoutes = useMemo(() => routesQuery.data ?? [], [routesQuery.data]);
  const carriers = useMemo(() => carriersByRoutes(allRoutes), [allRoutes]);
  const vatsim = useNetworkTraffic("vatsim", tab === "online");
  const live = useLiveTraffic();
  const list =
    tab === "yesterday"
      ? [...(board?.yesterday.departures ?? []), ...(board?.yesterday.arrivals ?? [])]
      : tab === "online" || tab === "routes" || tab === "mine"
        ? []
        : board?.[tab] ?? [];
  const { data: airports } = useAirports([
    code,
    ...list.map((f) => f.other?.icao),
    ...(tab === "routes" ? allRoutes.map((r) => r.dest_icao) : []),
    ...(tab === "mine" ? myFlights.flatMap((f) => [f.departure_icao, f.arrival_icao ?? f.planned_arrival_icao]) : []),
  ]);
  const airport = airports?.get(code);

  const shownRoutes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allRoutes.filter((r) => {
      if (airline && !r.carriers.some((c) => (c.iata || c.name) === airline)) return false;
      if (!q) return true;
      const a = r.dest_icao ? airports?.get(r.dest_icao) : undefined;
      return [r.dest_iata, r.dest_icao, a?.name, a?.municipality, a?.iso_country, COUNTRY_NAMES(a?.iso_country), ...r.carriers.map((c) => c.name)]
        .filter(Boolean)
        .some((v) => v!.toLowerCase().includes(q));
    });
  }, [allRoutes, airline, query, airports]);

  const routes = useMemo(
    () =>
      tab === "routes"
        ? shownRoutes.filter((r) => r.dest_icao).map((r) => ({ from: code, to: r.dest_icao! }))
        : tab === "mine"
          ? myFlights.filter((f) => f.departure_icao && f.arrival_icao).map((f) => ({ from: f.departure_icao!, to: f.arrival_icao! }))
          : list.filter((f) => f.other?.icao).map((f) => (tab === "arrivals" ? { from: f.other!.icao!, to: code } : { from: code, to: f.other!.icao! })),
    [list, code, tab, shownRoutes, myFlights],
  );

  const online = useMemo(() => {
    const v = (vatsim.data ?? []).filter((p) => p.departure === code || p.arrival === code);
    const n = (live.data ?? []).filter((f) => f.departure_icao === code || f.planned_arrival_icao === code);
    return { v, n };
  }, [vatsim.data, live.data, code]);

  const sections: [Section, string][] = [
    ["mine", `My flights${mine.data ? ` ${myFlights.length}` : ""}`],
    ["scheduled", "Scheduled flights"],
    ["online", "Online"],
  ];
  const subs: [Exclude<Tab, "online">, string][] = [
    ["routes", `Routes${routesQuery.data ? ` ${allRoutes.length}` : ""}`],
    ["departures", `Departures${board ? ` ${board.departures.length}` : ""}`],
    ["arrivals", `Arrivals${board ? ` ${board.arrivals.length}` : ""}`],
    ...(board?.sources.opensky.configured ? ([["yesterday", "Yesterday"]] as [Exclude<Tab, "online">, string][]) : []),
  ];

  return (
    <>
      <AirportFocus airport={airport} />
      {tab === "mine"
        ? (airports?.size ?? 0) > 1 && <RoutesLayer key={`${code}-mine`} routes={routes} airports={airports} fit={false} />
        : tab === "routes"
        ? // Wait for the destinations' positions, then zoom out to the whole network (again per airline).
          allRoutes.length > 0 &&
          (airports?.size ?? 0) > 1 && <RoutesLayer key={`${code}-routes-${airline}`} routes={routes} airports={airports} fit />
        : tab !== "online" && <RoutesLayer key={`${code}-${tab}`} routes={routes} airports={airports} fit={false} />}
      <PanelStack>
        <Panel
          eyebrow={`Airport · ${[code, airport?.iata_code].filter(Boolean).join(" / ")}`}
          title={airport?.name ?? code}
          subtitle={[airport?.municipality, airport?.iso_country].filter(Boolean).join(", ")}
          width="w-[440px]"
          className="min-h-0"
        >
          <div className="sticky top-0 z-10 flex border-b border-line bg-panel/95" role="tablist">
            {sections.map(([t, label]) => (
              <button
                key={t}
                role="tab"
                aria-selected={section === t}
                onClick={() => setSection(t)}
                className={`flex-1 cursor-pointer whitespace-nowrap border-b-2 px-2 py-2.5 text-body ${section === t ? "border-accent text-text" : "border-transparent text-muted hover:text-text"}`}
              >
                {label}
              </button>
            ))}
          </div>
          {section === "scheduled" && (
            <div className="flex gap-1 px-1 pt-3" role="tablist" aria-label="Schedule view">
              {subs.map(([t, label]) => (
                <button
                  key={t}
                  role="tab"
                  aria-selected={sub === t}
                  onClick={() => setSub(t)}
                  className={`rounded-full px-3 py-1 text-[12px] ${sub === t ? "bg-panel-3 text-text" : "text-muted hover:text-text"}`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {tab === "mine" ? (
            <div className="space-y-2 pt-3">
              <RankCard count={myCount} code={airport?.iata_code || code} />
              {mine.isLoading ? (
                <Spinner />
              ) : myFlights.length === 0 ? (
                <Empty title="No flights here yet">Your first flight from or to {code} makes you a Newcomer here.</Empty>
              ) : (
                myFlights.map((f) => <FlightCard key={f.id} flight={f} airports={airports} />)
              )}
            </div>
          ) : tab === "routes" ? (
            routesQuery.isLoading ? (
              <Spinner />
            ) : routesQuery.error ? (
              <Empty title="Routes unavailable">{(routesQuery.error as Error).message}</Empty>
            ) : allRoutes.length === 0 ? (
              <Empty title="No scheduled routes">No passenger airline routes are listed for {code}.</Empty>
            ) : (
              <>
                <div className="flex gap-2 border-b border-line px-4 py-2">
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Destination, country or airline…"
                    className="h-8 min-w-0 flex-1 rounded-sm border border-line bg-panel-2 px-3 text-body focus:border-accent focus:outline-none"
                  />
                  <select
                    value={airline}
                    onChange={(e) => setAirline(e.target.value)}
                    className="h-8 max-w-[150px] rounded-sm border border-line bg-panel-2 px-2 text-micro"
                    title="Airline"
                  >
                    <option value="">All airlines</option>
                    {carriers.map((c) => (
                      <option key={c.iata || c.name} value={c.iata || c.name}>
                        {c.name || c.iata} ({c.routes})
                      </option>
                    ))}
                  </select>
                </div>
                {shownRoutes.length === 0 ? (
                  <Empty title="No matching routes">Try another destination or airline.</Empty>
                ) : (
                  <ul>
                    {shownRoutes.map((r) => (
                      <RouteRow key={r.dest_iata} r={r} dest={r.dest_icao ? airports?.get(r.dest_icao) : undefined} />
                    ))}
                  </ul>
                )}
              </>
            )
          ) : tab === "online" ? (
            <ul>
              {online.n.map((f) => (
                <li key={f.id} className="border-b border-line px-4 py-2">
                  <Link to={`/flights/${f.id}`} className="flex justify-between text-body hover:text-accent">
                    <span className="display">{f.callsign || f.flight_number || f.pilot?.username}</span>
                    <span className="tabular text-micro text-muted">Kronos Flight · {f.departure_icao} › {f.planned_arrival_icao ?? "…"}</span>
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
              {!online.n.length && !online.v.length && <Empty title="Nobody online here">No Kronos Flight or VATSIM flights to or from {code} right now.</Empty>}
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

          {section === "scheduled" && <div className="space-y-1 border-t border-line p-4">
            {tab === "routes" ? (
              <p className="text-micro text-muted">
                Scheduled passenger routes with flight times, refreshed weekly
                {allRoutes[0] ? ` (last ${timeAgo(allRoutes[0].updated_at)})` : ""}. Source: airline-route-data. Real-world data; your sim may differ.
              </p>
            ) : (
              <>
                {(board?.sources.aerodatabox.configured || !board?.sources.airlabs?.configured) && (
                  <SourceNote name="Live schedule · AeroDataBox" state={board?.sources.aerodatabox} configuredHint="not configured" />
                )}
                <SourceNote name="Live schedule · AirLabs" state={board?.sources.airlabs} configuredHint="not configured" />
                {board?.sources.opensky.configured && (
                  <SourceNote name="Flown yesterday · OpenSky" state={board?.sources.opensky} configuredHint="not configured" />
                )}
                <p className="pt-1 text-micro text-muted">Times in UTC. Real-world data; your sim may differ.</p>
              </>
            )}
          </div>}
        </Panel>
      </PanelStack>
    </>
  );
}
