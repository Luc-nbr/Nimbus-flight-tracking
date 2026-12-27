import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { askConfirm } from "../components/ConfirmDialog";
import { supabase } from "../lib/supabase";
import { FlightCard } from "../components/FlightCard";
import { SearchIcon } from "../components/icons";
import { Loading } from "../components/Loading";
import { LogbookTable, type Order } from "../components/LogbookTable";
import { Empty, inputClass } from "../components/ui";
import { useAuth } from "../lib/auth";
import { useExtended } from "../lib/prefs";
import { useAddressed } from "../lib/useAddressed";
import { flightMinutes } from "../lib/format";
import type { FlightWithPilot } from "../lib/types";
import { useAirports, usePilotFlights } from "../lib/queries";
import { RoutesLayer, type RoutePair } from "../map/layers";
import { Page } from "../shell/Page";
import { fmtDistShort } from "../lib/units";

type SortKey = "newest" | "oldest" | "longest" | "distance" | "landing";

type FilterKey = "all" | "completed" | "aborted" | "short";
/** Filters on the logbook; any filter (or search) can be deleted in one go. */
const FILTERS: Record<FilterKey, { label: string; noun: string; match: (f: FlightWithPilot) => boolean }> = {
  all: { label: "All", noun: "", match: () => true },
  completed: { label: "Completed", noun: "completed", match: (f) => f.status === "completed" },
  aborted: { label: "Aborted", noun: "aborted", match: (f) => f.status === "aborted" },
  short: { label: "Under 10 nm", noun: "short", match: (f) => f.status !== "active" && (f.distance_nm ?? 0) < 10 },
};

const time = (f: FlightWithPilot) => new Date(f.started_at).getTime();
/** Ways to sort the logbook; the list arrives newest first. */
const SORTS: Record<SortKey, { label: string; order?: (a: FlightWithPilot, b: FlightWithPilot) => number }> = {
  newest: { label: "Newest first" },
  oldest: { label: "Oldest first", order: (a, b) => time(a) - time(b) },
  longest: { label: "Longest time", order: (a, b) => (flightMinutes(b) ?? 0) - (flightMinutes(a) ?? 0) },
  distance: { label: "Longest distance", order: (a, b) => (b.distance_nm ?? 0) - (a.distance_nm ?? 0) },
  // Softest touchdown first; flights without a landing at the end.
  landing: {
    label: "Best landing",
    order: (a, b) => Math.abs(a.landing_rate_fpm ?? -1e9) - Math.abs(b.landing_rate_fpm ?? -1e9),
  },
};

/** The same in the table of the extended view, where every column sorts. */
const ORDERS: Record<SortKey, Order> = {
  newest: { by: "date", up: false },
  oldest: { by: "date", up: true },
  longest: { by: "time", up: false },
  distance: { by: "distance", up: false },
  landing: { by: "landing", up: true },
};

/** A choice that reads as text: "All flights", "Newest first". */
function Pick<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)} className="pick">
      {options.map(([v, text]) => (
        <option key={v} value={v}>
          {text}
        </option>
      ))}
    </select>
  );
}

export function Flights() {
  const { session } = useAuth();
  const { data: flights, isLoading } = usePilotFlights(session?.user.id);
  const [q, setQ] = useState("");
  const extended = useExtended();
  const [sort, setSort] = useAddressed("sort", Object.keys(SORTS) as SortKey[]);
  const [hover, setHover] = useState<RoutePair | null>(null);
  const [filter, setFilter] = useAddressed("show", Object.keys(FILTERS) as FilterKey[]);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState<string | null>(null);
  const qc = useQueryClient();

  const all = useMemo(() => flights ?? [], [flights]);
  const completed = useMemo(() => all.filter((f) => f.status === "completed"), [all]);
  const totalNm = completed.reduce((s, f) => s + (f.distance_nm ?? 0), 0);
  const onHover = useCallback((f: FlightWithPilot | null) => setHover(f?.departure_icao && f.arrival_icao ? { from: f.departure_icao, to: f.arrival_icao } : null), []);
  const { data: airports } = useAirports(all.flatMap((f) => [f.departure_icao, f.arrival_icao ?? f.planned_arrival_icao]));

  const visible = useMemo(() => {
    const term = q.trim().toLowerCase();
    const list = all.filter(
      (f) =>
        FILTERS[filter].match(f) &&
        (!term ||
          [f.callsign, f.flight_number, f.departure_icao, f.arrival_icao, f.aircraft_icao, f.aircraft_title, f.registration]
            .filter(Boolean)
            .some((v) => v!.toLowerCase().includes(term))),
    );
    return SORTS[sort].order ? [...list].sort(SORTS[sort].order) : list;
  }, [all, q, sort, filter]);

  // By month, as in a logbook; in another order there are no months.
  const months = useMemo<[string, FlightWithPilot[]][]>(() => {
    if (sort !== "newest" && sort !== "oldest") return [["", visible]];
    const by = new Map<string, FlightWithPilot[]>();
    for (const f of visible) {
      const m = new Date(f.started_at).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
      const list = by.get(m);
      if (list) list.push(f);
      else by.set(m, [f]);
    }
    return [...by.entries()];
  }, [visible, sort]);

  // Delete every flight in the filter (or search); a flight in progress never.
  const narrowed = filter !== "all" || q.trim() !== "";
  // Ticked in the table: only those.
  const chosen = extended ? visible.filter((f) => ticked.has(f.id)) : [];
  const deletable = chosen.length ? chosen : narrowed ? visible.filter((f) => f.status !== "active") : [];
  const deleteAll = async () => {
    const n = deletable.length;
    const what = `${n} ${FILTERS[filter].noun ? `${FILTERS[filter].noun} ` : ""}${n === 1 ? "flight" : "flights"}`;
    const ok = await askConfirm({
      title: `Delete ${what}?`,
      message: `${chosen.length ? "What you ticked" : q.trim() ? `Every flight matching "${q.trim()}"${filter !== "all" ? ` in ${FILTERS[filter].label}` : ""}` : `Every flight in ${FILTERS[filter].label}`} is removed from your logbook, with its track, events and screenshots. This cannot be undone.`,
      confirm: `Delete ${what}`,
      danger: true,
    });
    if (!ok) return;
    const ids = deletable.map((f) => f.id);
    const failed: string[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      setDeleting(`Deleting ${Math.min(i + 100, ids.length)} of ${ids.length}…`);
      const { error } = await supabase.from("flights").delete().in("id", ids.slice(i, i + 100));
      if (error) failed.push(error.message);
    }
    setDeleting(failed.length ? `Some flights could not be deleted: ${failed[0]}` : null);
    setTicked(new Set());
    void qc.invalidateQueries({ queryKey: ["flights"] });
  };

  const routes = useMemo(
    () => completed.filter((f) => f.departure_icao && f.arrival_icao).map((f) => ({ from: f.departure_icao!, to: f.arrival_icao!, flightId: f.id })),
    [completed],
  );

  return (
    <>
      {!extended && <RoutesLayer routes={routes} airports={airports} highlight={hover} />}
      <Page
        // The table needs the whole window; the list leaves room for its routes on the map.
        beside={!extended}
        place
        title="Logbook"
        subtitle={completed.length ? `${completed.length} ${completed.length === 1 ? "flight" : "flights"}, ${fmtDistShort(totalNm)}` : "Your recorded flights appear here."}
      >
        <div className="page-bar flex flex-wrap items-center gap-x-5 gap-y-2">
          <label className="relative block min-w-[220px] max-w-[420px] flex-1">
            <SearchIcon width={16} height={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Airport, flight or aircraft" aria-label="Search flights" className={`${inputClass} !pl-10`} />
          </label>
          <div className="flex flex-1 items-center gap-4 whitespace-nowrap text-[14px]">
            <Pick label="Show" value={filter} onChange={setFilter} options={(Object.keys(FILTERS) as FilterKey[]).map((k) => [k, k === "all" ? "All flights" : `${FILTERS[k].label} (${all.filter(FILTERS[k].match).length})`])} />
            {!extended && <Pick label="Sort flights" value={sort} onChange={setSort} options={(Object.keys(SORTS) as SortKey[]).map((k) => [k, SORTS[k].label])} />}
            {deletable.length > 0 && (
              <button onClick={() => void deleteAll()} disabled={Boolean(deleting?.startsWith("Deleting"))} className="ml-auto text-bad hover:underline disabled:opacity-50">
                Delete {deletable.length} {deletable.length === 1 ? "flight" : "flights"}
              </button>
            )}
          </div>
        </div>
        {deleting && <p className={`px-4 pb-2 text-[12px] ${deleting.startsWith("Deleting") ? "text-muted" : "text-bad"}`}>{deleting}</p>}
        {isLoading ? (
          <Loading what="Opening your logbook" />
        ) : visible.length === 0 ? (
          <Empty title={q || filter !== "all" ? "No flights match" : "No flights yet"}>
            {!q && filter === "all" && "Start MSFS or X-Plane with Kronos Flight open: your flights show here."}
          </Empty>
        ) : extended ? (
          <LogbookTable flights={visible} airports={airports} start={ORDERS[sort]} ticked={ticked} onTick={setTicked} />
        ) : (
          months.map(([month, list]) => (
            <section key={month}>
              {month && (
                <h3 className="month">
                  {month} <span>{list.length}</span>
                </h3>
              )}
              {list.map((f) => (
                <FlightCard key={f.id} flight={f} airports={airports} onHover={onHover} />
              ))}
            </section>
          ))
        )}
      </Page>
    </>
  );
}
