import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RangeSlider } from "../components/RangeSlider";
import { AtisCard } from "../components/AtisCard";
import { AirportOverview } from "../components/AirportOverview";
import { NO_FILTER, activeFilters, boardDest, boardMatches, routeMatches, scheduleIndex, type ScheduleFilter, type ScheduleIndex } from "../lib/scheduleFilter";
import { Link, useNavigate, useParams } from "react-router";
import { Empty, Spinner } from "../components/ui";
import { statusLabel, statusTone, useAirportBoard, type BoardFlight } from "../lib/board";
import { formatDuration, formatTimeUtc, timeAgo } from "../lib/format";
import { carriersByRoutes, useAirportRoutes, type AirportRoute, type Carrier } from "../lib/routes";
import { openUrl } from "@tauri-apps/plugin-opener";
import { hasTracker } from "../lib/tracker";
import { icaoAirline, lastAircraft, learnAirlineCodes, rememberAircraft, simbriefDispatchUrl, splitFlight } from "../lib/simbriefLink";
import { AIRPORT_RANKS, airportRank, useMyAirportFlights } from "../lib/ranks";
import { useAuth } from "../lib/auth";
import { FlightCard } from "../components/FlightCard";
import { useNetworkTraffic } from "../lib/networks";
import { useAirports, useLiveTraffic, type Airport } from "../lib/queries";
import { AirportFocus, RoutesLayer } from "../map/layers";
import { ActiveRunwaysLayer } from "../map/ActiveRunways";
import { Panel, PanelStack } from "../shell/Panel";
import { fmtDist } from "../lib/units";

type Tab = "routes" | "departures" | "arrivals" | "online" | "yesterday";
type Section = "overview" | "mine" | "scheduled" | "online";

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

/** Bring a row the map selected into view (below the sticky tabs), once it is selected. */
function useScrollIntoView(on: boolean) {
  const ref = useRef<HTMLLIElement>(null);
  // Measured right after the details unfold (same commit): leave a row that is fully in view alone, else put it at the top.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    const box = el.closest(".overflow-y-auto")?.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (!box || r.top < box.top + 48 || r.bottom > box.bottom) el.scrollIntoView({ block: "start" });
  }, [on]);
  return ref;
}

function BoardRow({
  f,
  direction,
  onSelect,
  selected = false,
  details,
}: {
  f: BoardFlight;
  direction: "departures" | "arrivals";
  onSelect?: () => void;
  selected?: boolean;
  /** Unfolded under the row. */
  details?: ReactNode;
}) {
  const delayed = f.revised && f.scheduled && f.revised !== f.scheduled;
  const other = f.other;
  const ref = useScrollIntoView(Boolean(details));
  return (
    <li ref={ref} className="scroll-mt-12 border-b border-line last:border-b-0">
    <div
      onClick={onSelect}
      aria-selected={selected}
      className={`grid grid-cols-[52px_1fr_auto] gap-x-3 px-4 py-2 ${selected ? "bg-accent/10" : onSelect ? "cursor-pointer hover:bg-panel-2" : ""} ${onSelect ? "cursor-pointer" : ""}`}
    >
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
    </div>
    {details}
    </li>
  );
}

function RouteRow({
  r,
  dest,
  aircraft,
  selected,
  onSelect,
  details,
}: {
  r: AirportRoute;
  dest: Airport | undefined;
  aircraft: [string, number][];
  selected: boolean;
  onSelect: () => void;
  details?: ReactNode;
}) {
  const title = dest?.municipality || dest?.name || r.dest_iata;
  const ref = useScrollIntoView(selected);
  return (
    <li ref={ref} className="scroll-mt-12 border-b border-line last:border-b-0">
      <button
        onClick={onSelect}
        aria-pressed={selected}
        className={`grid w-full grid-cols-[1fr_auto] gap-x-3 px-4 py-2 text-left ${selected ? "bg-accent/10" : "hover:bg-panel-2"}`}
        title={dest?.name ?? undefined}
      >
        <div className="min-w-0">
          <div className="flex items-baseline gap-2">
            <span className="display truncate text-lead">{title}</span>
            <span className="tabular text-micro text-muted">{[r.dest_icao, r.dest_iata].filter(Boolean).join("/")}</span>
          </div>
          <div className="truncate text-micro text-muted">{r.carriers.map((c) => c.name || c.iata).join(" · ")}</div>
          {aircraft.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {aircraft.slice(0, 4).map(([t]) => (
                <span key={t} className="pill !text-[10px]">
                  {t}
                </span>
              ))}
              {aircraft.length > 4 && <span className="text-micro text-muted">+{aircraft.length - 4}</span>}
            </div>
          )}
        </div>
        <div className="text-right">
          <div className="tabular text-body">{formatDuration(r.minutes)}</div>
          <div className="tabular text-micro text-muted">{r.km != null ? `${fmtDist(r.km / 1.852)}` : ""}</div>
        </div>
      </button>
      {details}
    </li>
  );
}

/** Aircraft type, distance and flight time. */
function FilterBox({ filter, onChange, idx, showAircraftHint }: { filter: ScheduleFilter; onChange: (f: ScheduleFilter) => void; idx: ScheduleIndex; showAircraftHint: boolean }) {
  const maxNm = Math.max(100, Math.ceil(idx.maxNm / 100) * 100);
  const maxMin = Math.max(60, Math.ceil(idx.maxMinutes / 30) * 30);
  return (
    <div className="body-enter space-y-4 border-b border-line px-4 py-3">
      <div>
        <div className="label mb-1.5">Aircraft type</div>
        {idx.types.length ? (
          <select value={filter.aircraft} onChange={(e) => onChange({ ...filter, aircraft: e.target.value })} className="h-8 w-full rounded-sm border border-line bg-panel-2 px-2 text-body">
            <option value="">All aircraft</option>
            {idx.types.map(([t, n]) => (
              <option key={t} value={t}>
                {t} ({n})
              </option>
            ))}
          </select>
        ) : (
          <p className="text-micro text-muted">{showAircraftHint ? "Aircraft types come from the live departures and arrivals, which are not available for this airport right now." : "No aircraft types listed."}</p>
        )}
      </div>
      <RangeSlider
        label="Distance"
        min={0}
        max={maxNm}
        step={Math.max(10, Math.round(maxNm / 100 / 10) * 10)}
        value={filter.distance ?? [0, maxNm]}
        onChange={([lo, hi]) => onChange({ ...filter, distance: lo <= 0 && hi >= maxNm ? null : [lo, hi] })}
        format={(v) => fmtDist(v)}
      />
      <RangeSlider
        label="Flight time"
        min={0}
        max={maxMin}
        step={15}
        value={filter.minutes ?? [0, maxMin]}
        onChange={([lo, hi]) => onChange({ ...filter, minutes: lo <= 0 && hi >= maxMin ? null : [lo, hi] })}
        format={(v) => formatDuration(v)}
      />
      {activeFilters(filter) > 0 && (
        <button onClick={() => onChange(NO_FILTER)} className="text-[12px] text-accent hover:underline">
          Clear filters
        </button>
      )}
    </div>
  );
}

const openLink = (url: string) => (hasTracker ? void openUrl(url) : void window.open(url, "_blank"));
const ms = (iso: string | null) => (iso ? Date.parse(iso) : null);

/**
 * Plan this route on SimBrief: a real flight from the live board (its own
 * airline, number, callsign and time), or an airline flying the route with a
 * number of your choice. The aircraft type is remembered.
 */
function SimbriefPlanner({
  orig,
  dest,
  minutes,
  carriers,
  flights,
  single,
  inbound = false,
}: {
  orig: string;
  dest: string;
  minutes: number | null;
  carriers: Carrier[];
  /** Real flights on this route, from the live board. */
  flights: BoardFlight[];
  /** Under a board row: only that flight. */
  single: boolean;
  /** Arrivals: the board has the arrival time; the departure is a flight time earlier. */
  inbound?: boolean;
}) {
  const [aircraft, setAircraft] = useState(lastAircraft);
  const own = carriers.filter((c) => c.iata);
  const [carrier, setCarrier] = useState(own[0]?.iata ?? "");
  const [number, setNumber] = useState("");
  const real = flights
    .map((f) => ({ f, ...splitFlight(f.callsign, f.number) }))
    .filter((x) => x.airline && x.number)
    .slice(0, single ? 1 : 4);
  const plan = (p: { airline: string | null; number: string | null; departure?: number | null }) => {
    const type = aircraft.trim().toUpperCase();
    rememberAircraft(type);
    openLink(
      simbriefDispatchUrl({
        orig,
        dest,
        airline: p.airline,
        number: p.number,
        callsign: p.airline && p.number ? `${p.airline}${p.number}` : null,
        aircraft: type || null,
        departure: p.departure,
        minutes,
      }),
    );
  };
  const airline = icaoAirline(carrier) ?? (carrier.length === 3 ? carrier : null);
  return (
    <div className="tile mt-3 space-y-2.5 px-3 py-3">
      <div className="flex items-center justify-between gap-2">
        <span className="label">Plan on SimBrief</span>
        <label className="flex items-center gap-1.5 text-[12px] text-muted">
          Aircraft
          <input
            value={aircraft}
            onChange={(e) => setAircraft(e.target.value.toUpperCase())}
            placeholder="A320"
            maxLength={4}
            className="code h-7 w-16 rounded-sm border border-line bg-panel-2 px-2 text-[12px] text-text focus:border-accent focus:outline-none"
          />
        </label>
      </div>
      {real.length > 0 && (
        <ul className="space-y-1">
          {real.map(({ f, airline: a, number: n }, i) => {
            const board = ms(f.revised ?? f.scheduled);
            const at = board && inbound ? (minutes ? board - minutes * 60_000 : null) : board;
            return (
              <li key={`${f.callsign ?? f.number}-${i}`} className="flex items-center justify-between gap-2 text-body">
                <span className="min-w-0 truncate">
                  <span className="code">{f.number ?? `${a}${n}`}</span>
                  <span className="text-muted">
                    {" "}
                    · {a}
                    {n}
                    {at ? ` · ${formatTimeUtc(new Date(at).toISOString()).slice(0, 5)}Z` : ""}
                  </span>
                </span>
                <button onClick={() => plan({ airline: a, number: n, departure: at })} className="shrink-0 text-[12px] text-accent hover:underline">
                  Plan ↗
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {!single && own.length > 0 && (
        <div className="flex items-center gap-2">
          <select
            value={carrier}
            onChange={(e) => setCarrier(e.target.value)}
            className="h-8 min-w-0 flex-1 rounded-sm border border-line bg-panel-2 px-2 text-[12px]"
            aria-label="Airline"
          >
            {own.map((c) => (
              <option key={c.iata} value={c.iata}>
                {c.name || c.iata} ({icaoAirline(c.iata) ?? c.iata})
              </option>
            ))}
          </select>
          <input
            value={number}
            onChange={(e) => setNumber(e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 5))}
            placeholder="Flight no."
            aria-label="Flight number"
            className="code h-8 w-24 rounded-sm border border-line bg-panel-2 px-2 text-[12px] focus:border-accent focus:outline-none"
          />
          <button
            onClick={() => plan({ airline, number: number || null })}
            className="press h-8 shrink-0 rounded-md bg-accent px-3 text-[12px] text-accent-ink hover:bg-accent-strong"
          >
            Plan ↗
          </button>
        </div>
      )}
      {!single && (
        <p className="text-micro text-muted">
          {real.length ? "Real flights from the live board, or pick an airline and number." : "Pick an airline and a flight number; SimBrief fills in the rest."}
          {carrier && !airline && ` No ICAO code known for ${carrier}: SimBrief gets the route and number only.`}
        </p>
      )}
    </div>
  );
}

/**
 * One route from this airport, unfolded under its row: distance, time,
 * airlines, the aircraft seen on it and its next flights.
 */
function RouteDetails({
  code,
  dest,
  destCode,
  route,
  idx,
  board,
  showFlights = true,
  flight,
  direction = "departures",
}: {
  code: string;
  dest: Airport | undefined;
  destCode: string;
  route: AirportRoute | undefined;
  idx: ScheduleIndex;
  board: { departures: BoardFlight[]; arrivals: BoardFlight[] } | undefined;
  /** The next departures and arrivals on this route (not under a board row, which is one already). */
  showFlights?: boolean;
  /** Under a board row: that flight, planned as it flies. */
  flight?: BoardFlight;
  direction?: "departures" | "arrivals";
}) {
  const icao = dest?.ident ?? route?.dest_icao ?? null;
  const iata = dest?.iata_code ?? route?.dest_iata ?? null;
  const same = (f: BoardFlight) => (icao && f.other?.icao === icao) || (iata && f.other?.iata === iata);
  const deps = showFlights ? (board?.departures ?? []).filter(same) : [];
  const arrs = showFlights ? (board?.arrivals ?? []).filter(same) : [];
  const aircraft = idx.aircraftFor(icao, iata);
  const nm = idx.nm(icao, iata);
  const minutes = idx.minutes(icao, iata);
  // An arrival flies from the other airport to this one.
  const inbound = direction === "arrivals";
  const planner = icao ? (
    <SimbriefPlanner
      orig={inbound ? icao : code}
      dest={inbound ? code : icao}
      minutes={minutes}
      carriers={route?.carriers ?? []}
      flights={flight ? [flight] : (board?.departures ?? []).filter(same)}
      single={Boolean(flight)}
      inbound={inbound}
    />
  ) : null;
  return (
    <div className="body-enter border-t border-hair bg-panel-2/40 px-3 pb-3 pt-2.5">
      <div className="mb-2 flex items-baseline justify-between gap-2 px-1">
        <span className="label">
          Route · {inbound ? `${icao ?? iata ?? destCode} → ${code}` : `${code} → ${icao ?? iata ?? destCode}`}
        </span>
        {icao && (
          <Link to={`/airports/${icao}`} className="shrink-0 text-[12px] text-accent hover:underline">
            {dest?.name ? `${dest.name.length > 28 ? `${dest.name.slice(0, 27)}…` : dest.name} →` : "Airport →"}
          </Link>
        )}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {[
          ["Distance", nm != null ? fmtDist(nm) : "-"],
          ["Flight time", formatDuration(minutes)],
          ["Airlines", String(route?.carriers.length ?? new Set([...deps, ...arrs].map((f) => f.airline).filter(Boolean)).size)],
        ].map(([k, v]) => (
          <div key={k} className="tile px-3 py-2.5">
            <div className="label">{k}</div>
            <div className="tabular mt-0.5 text-body text-text">{v}</div>
          </div>
        ))}
      </div>
      {planner}
      {route && route.carriers.length > 0 && (
        <div className="mt-3">
          <div className="label mb-1.5 px-1">Airlines</div>
          <div className="flex flex-wrap gap-1.5 px-1">
            {route.carriers.map((c) => (
              <span key={c.iata || c.name} className="rounded-sm bg-panel-3 px-2.5 py-0.5 text-[12px] text-text">
                {c.name || c.iata}
              </span>
            ))}
          </div>
        </div>
      )}
      <div className="mt-3">
        <div className="label mb-1.5 px-1">Aircraft on this route</div>
        {aircraft.length ? (
          <div className="flex flex-wrap gap-1.5 px-1">
            {aircraft.map(([t, n]) => (
              <span key={t} className="rounded-sm bg-panel-3 px-2.5 py-0.5 text-[12px] text-text">
                {t} <span className="tabular text-muted">×{n}</span>
              </span>
            ))}
          </div>
        ) : (
          <p className="px-1 text-micro text-muted">None seen in the live departures and arrivals of the coming hours.</p>
        )}
      </div>
      {(deps.length > 0 || arrs.length > 0) && (
        <div className="mt-3 space-y-3">
          {deps.length > 0 && (
            <div>
              <div className="label mb-1 px-1">Next departures to {icao ?? iata}</div>
              <ul className="tile">
                {deps.map((f, i) => (
                  <BoardRow key={`d-${f.number}-${i}`} f={f} direction="departures" />
                ))}
              </ul>
            </div>
          )}
          {arrs.length > 0 && (
            <div>
              <div className="label mb-1 px-1">Next arrivals from {icao ?? iata}</div>
              <ul className="tile">
                {arrs.map((f, i) => (
                  <BoardRow key={`a-${f.number}-${i}`} f={f} direction="arrivals" />
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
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
  const navigate = useNavigate();
  const { session } = useAuth();
  const [section, setSection] = useState<Section>("overview");
  const [sub, setSub] = useState<Exclude<Tab, "online">>("routes");
  // The overview shows your own flights' routes on the map, like My flights.
  const tab: Tab | "mine" = section === "scheduled" ? sub : section === "overview" ? "mine" : section;
  const mine = useMyAirportFlights(session?.user.id, code);
  const myFlights = useMemo(() => mine.data ?? [], [mine.data]);
  const myCount = myFlights.filter((f) => f.status === "completed" && (f.departure_icao === code || f.arrival_icao === code)).length;
  const [query, setQuery] = useState("");
  const [airline, setAirline] = useState("");
  const [filter, setFilter] = useState<ScheduleFilter>(NO_FILTER);
  const [filtersOpen, setFiltersOpen] = useState(false);
  /** The route open in the detail panel: the other airport's ICAO (or IATA). */
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => {
    setSelected(null);
    setFilter(NO_FILTER);
  }, [code]);
  const { data: board, isLoading, error } = useAirportBoard(code);
  const routesQuery = useAirportRoutes(code);
  const allRoutes = useMemo(() => routesQuery.data ?? [], [routesQuery.data]);
  const carriers = useMemo(() => carriersByRoutes(allRoutes), [allRoutes]);
  const vatsim = useNetworkTraffic("vatsim", tab === "online");
  const live = useLiveTraffic();
  const rawList = useMemo(
    () =>
      tab === "yesterday"
        ? [...(board?.yesterday.departures ?? []), ...(board?.yesterday.arrivals ?? [])]
        : tab === "online" || tab === "routes" || tab === "mine"
          ? []
          : board?.[tab] ?? [],
    [board, tab],
  );
  const boardAll = useMemo(
    () => (board ? [...board.departures, ...board.arrivals, ...board.yesterday.departures, ...board.yesterday.arrivals] : []),
    [board],
  );
  const { data: airports } = useAirports([
    code,
    selected,
    ...(section === "scheduled" ? boardAll.map((f) => f.other?.icao) : []),
    ...(tab === "routes" ? allRoutes.map((r) => r.dest_icao) : []),
    ...(tab === "mine" ? myFlights.flatMap((f) => [f.departure_icao, f.arrival_icao ?? f.planned_arrival_icao]) : []),
  ]);
  const airport = airports?.get(code);
  const idx = useMemo(() => {
    // Airline codes seen on the board (VY8611 flown as VLG8611), for SimBrief.
    learnAirlineCodes(boardAll);
    return scheduleIndex(code, allRoutes, boardAll, airports);
  }, [code, allRoutes, boardAll, airports]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rawList.filter((f) => {
      if (!boardMatches(f, filter, idx)) return false;
      if (!q) return true;
      return [f.other?.icao, f.other?.iata, f.other?.city, f.other?.name, f.number, f.callsign, f.airline, f.aircraft].filter(Boolean).some((v) => v!.toLowerCase().includes(q));
    });
  }, [rawList, filter, idx, query]);

  const shownRoutes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allRoutes.filter((r) => {
      if (airline && !r.carriers.some((c) => (c.iata || c.name) === airline)) return false;
      if (!routeMatches(r, filter, idx)) return false;
      if (!q) return true;
      const a = r.dest_icao ? airports?.get(r.dest_icao) : undefined;
      return [r.dest_iata, r.dest_icao, a?.name, a?.municipality, a?.iso_country, COUNTRY_NAMES(a?.iso_country), ...r.carriers.map((c) => c.name)]
        .filter(Boolean)
        .some((v) => v!.toLowerCase().includes(q));
    });
  }, [allRoutes, airline, query, airports, filter, idx]);

  const routes = useMemo(
    () =>
      tab === "routes"
        ? shownRoutes.filter((r) => r.dest_icao).map((r) => ({ from: code, to: r.dest_icao! }))
        : tab === "mine"
          ? myFlights.filter((f) => f.departure_icao && f.arrival_icao).map((f) => ({ from: f.departure_icao!, to: f.arrival_icao!, flightId: f.id }))
          : list.filter((f) => f.other?.icao).map((f) => (tab === "arrivals" ? { from: f.other!.icao!, to: code } : { from: code, to: f.other!.icao! })),
    [list, code, tab, shownRoutes, myFlights],
  );

  const online = useMemo(() => {
    const v = (vatsim.data ?? []).filter((p) => p.departure === code || p.arrival === code);
    const n = (live.data ?? []).filter((f) => f.departure_icao === code || f.planned_arrival_icao === code);
    return { v, n };
  }, [vatsim.data, live.data, code]);

  const sections: [Section, string][] = [
    ["overview", "Overview"],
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

  // A line on the map selects its route in the list (scrolled into view, details unfolded);
  // a row toggles it, and the map highlights the line.
  const selectRoute = (r: { from: string; to: string }) => setSelected(r.from === code ? r.to : r.from);
  const toggle = (dest: string | null) => setSelected((s) => (s === dest ? null : dest));
  const highlight = section === "scheduled" && selected ? { from: code, to: selected } : null;
  const detailsFor = (dest: string, flight?: BoardFlight) => (
    <RouteDetails
      code={code}
      destCode={dest}
      dest={airports?.get(dest)}
      route={idx.route.get(dest)}
      idx={idx}
      board={board}
      showFlights={!flight}
      flight={flight}
      direction={tab === "arrivals" ? "arrivals" : "departures"}
    />
  );
  // On the departures/arrivals board: the details unfold under the first flight to the selected airport.
  const firstSelected = selected ? list.findIndex((f) => boardDest(f) === selected) : -1;
  const nFilters = activeFilters(filter);
  const filterBar = (extra?: React.ReactNode) => (
    <>
      <div className="flex gap-2 border-b border-line px-4 py-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={tab === "routes" ? "Destination, country or airline…" : "Flight, airport, airline or aircraft…"}
          className="h-8 min-w-0 flex-1 rounded-sm border border-line bg-panel-2 px-3 text-body focus:border-accent focus:outline-none"
        />
        {extra}
        <button
          onClick={() => setFiltersOpen((o) => !o)}
          aria-expanded={filtersOpen}
          className={`press flex h-8 shrink-0 items-center gap-1.5 rounded-sm border px-2.5 text-micro ${nFilters ? "border-accent text-accent" : "border-line bg-panel-2 text-muted hover:text-text"}`}
        >
          Filters
          {nFilters > 0 && <span className="grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[10px] text-accent-ink">{nFilters}</span>}
        </button>
      </div>
      {filtersOpen && <FilterBox filter={filter} onChange={setFilter} idx={idx} showAircraftHint={!boardAll.length} />}
    </>
  );

  return (
    <>
      <AirportFocus airport={airport} />
      <ActiveRunwaysLayer />
      {tab === "mine"
        ? (airports?.size ?? 0) > 1 && <RoutesLayer key={`${code}-mine`} routes={routes} airports={airports} fit={false} />
        : tab === "routes"
        ? // Wait for the destinations' positions, then zoom out to the whole network (again per airline).
          allRoutes.length > 0 &&
          (airports?.size ?? 0) > 1 && <RoutesLayer key={`${code}-routes-${airline}`} routes={routes} airports={airports} fit highlight={highlight} onRouteClick={selectRoute} />
        : tab !== "online" && <RoutesLayer key={`${code}-${tab}`} routes={routes} airports={airports} fit={false} highlight={highlight} onRouteClick={selectRoute} />}
      <PanelStack>
        <Panel
          eyebrow={`Airport · ${[code, airport?.iata_code].filter(Boolean).join(" / ")}`}
          title={airport?.name ?? code}
          subtitle={[airport?.municipality, airport?.iso_country].filter(Boolean).join(", ")}
          width="w-[440px]"
          className="min-h-0"
          // Back to the map with every airport.
          onClose={() => navigate("/")}
        >
          <AtisCard icao={code} />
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
                  className={`rounded-sm px-3 py-1 text-[12px] ${sub === t ? "bg-panel-3 text-text" : "text-muted hover:text-text"}`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {section === "overview" ? (
            <AirportOverview code={code} airport={airport} myCount={myCount} me={session?.user.id} rank={<RankCard count={myCount} code={airport?.iata_code || code} />} />
          ) : tab === "mine" ? (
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
                {filterBar(
                  <select
                    value={airline}
                    onChange={(e) => setAirline(e.target.value)}
                    className="h-8 max-w-[130px] rounded-sm border border-line bg-panel-2 px-2 text-micro"
                    title="Airline"
                  >
                    <option value="">All airlines</option>
                    {carriers.map((c) => (
                      <option key={c.iata || c.name} value={c.iata || c.name}>
                        {c.name || c.iata} ({c.routes})
                      </option>
                    ))}
                  </select>,
                )}
                {shownRoutes.length === 0 ? (
                  <Empty title="No matching routes">Try another destination, airline or filter.</Empty>
                ) : (
                  <>
                    {(nFilters > 0 || query || airline) && (
                      <p className="px-4 pt-2 text-micro text-muted">
                        {shownRoutes.length} of {allRoutes.length} routes
                      </p>
                    )}
                    <ul>
                      {shownRoutes.map((r) => {
                        const dest = r.dest_icao ?? r.dest_iata;
                        const on = selected === dest;
                        return (
                          <RouteRow
                            key={r.dest_iata}
                            r={r}
                            dest={r.dest_icao ? airports?.get(r.dest_icao) : undefined}
                            aircraft={idx.aircraftFor(r.dest_icao, r.dest_iata)}
                            selected={on}
                            onSelect={() => toggle(dest)}
                            details={on ? detailsFor(dest) : undefined}
                          />
                        );
                      })}
                    </ul>
                  </>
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
          ) : rawList.length === 0 ? (
            <Empty title="No flights listed">
              {board && !board.sources.aerodatabox.configured && !board.sources.airlabs?.configured && tab !== "yesterday"
                ? "Live schedules need an AirLabs or AeroDataBox key on the server (see README)."
                : tab === "yesterday"
                  ? "No flights recorded here yesterday."
                  : "Nothing scheduled in the coming hours."}
            </Empty>
          ) : (
            <>
              {filterBar()}
              {list.length === 0 ? (
                <Empty title="No matching flights">Try another search or filter.</Empty>
              ) : (
                <ul>
                  {list.map((f, i) => {
                    const dest = boardDest(f);
                    return (
                      <BoardRow
                        key={`${f.callsign ?? f.number}-${f.scheduled ?? f.actual}-${i}`}
                        f={f}
                        direction={tab === "arrivals" ? "arrivals" : "departures"}
                        onSelect={dest ? () => toggle(dest) : undefined}
                        selected={Boolean(dest) && dest === selected}
                        details={i === firstSelected && dest ? detailsFor(dest, f) : undefined}
                      />
                    );
                  })}
                </ul>
              )}
            </>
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
