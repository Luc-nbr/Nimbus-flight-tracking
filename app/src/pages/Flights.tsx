import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { askConfirm } from "../components/ConfirmDialog";
import { supabase } from "../lib/supabase";
import { FlightCard } from "../components/FlightCard";
import { SearchIcon, SortIcon } from "../components/icons";
import { Empty, Spinner } from "../components/ui";
import { useAuth } from "../lib/auth";
import { MOON_DISTANCE_NM, flightMinutes } from "../lib/format";
import type { FlightWithPilot } from "../lib/types";
import { useAirports, usePilotFlights } from "../lib/queries";
import { RoutesLayer, type RoutePair } from "../map/layers";
import { Panel, PanelStack } from "../shell/Panel";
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

export function Flights() {
  const { session } = useAuth();
  const { data: flights, isLoading } = usePilotFlights(session?.user.id);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SortKey>("newest");
  const [hover, setHover] = useState<RoutePair | null>(null);
  const [filter, setFilter] = useState<FilterKey>("all");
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

  // Delete every flight in the filter (or search); a flight in progress never.
  const narrowed = filter !== "all" || q.trim() !== "";
  const deletable = narrowed ? visible.filter((f) => f.status !== "active") : [];
  const deleteAll = async () => {
    const n = deletable.length;
    const what = `${n} ${FILTERS[filter].noun ? `${FILTERS[filter].noun} ` : ""}${n === 1 ? "flight" : "flights"}`;
    const ok = await askConfirm({
      title: `Delete ${what}?`,
      message: `${q.trim() ? `Every flight matching "${q.trim()}"${filter !== "all" ? ` in ${FILTERS[filter].label}` : ""}` : `Every flight in ${FILTERS[filter].label}`} is removed from your logbook, with its track, events and screenshots. This cannot be undone.`,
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
    void qc.invalidateQueries({ queryKey: ["flights"] });
  };

  const routes = useMemo(
    () => completed.filter((f) => f.departure_icao && f.arrival_icao).map((f) => ({ from: f.departure_icao!, to: f.arrival_icao!, flightId: f.id })),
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
                You have flown {completed.length} {completed.length === 1 ? "flight" : "flights"} and {fmtDistShort(totalNm)}.
                <br />
                That is {(totalNm / MOON_DISTANCE_NM).toFixed(totalNm / MOON_DISTANCE_NM < 0.1 ? 3 : 1)} trips to the moon.
              </>
            ) : (
              "Your recorded flights appear here."
            )
          }
          className="min-h-0"
        >
          <div className="sticky top-0 z-10 flex gap-2 bg-panel p-3">
            <div className="relative flex-1">
              <SearchIcon width={15} height={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search flights…"
                className="h-10 w-full rounded-sm border border-line bg-panel-2 pl-9 pr-3 text-body placeholder:text-muted/80 focus:border-accent focus:outline-none"
              />
            </div>
            <label className="relative grid h-10 w-10 place-items-center rounded-sm border border-line bg-panel-2 text-muted focus-within:border-accent hover:text-text" title={`Sort: ${SORTS[sort].label}`}>
              <SortIcon width={16} height={16} />
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as SortKey)}
                aria-label="Sort flights"
                className="absolute inset-0 cursor-pointer opacity-0"
              >
                {(Object.keys(SORTS) as SortKey[]).map((k) => (
                  <option key={k} value={k}>
                    {SORTS[k].label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-1 px-3 pb-2" role="tablist" aria-label="Filter flights">
            {(Object.keys(FILTERS) as FilterKey[]).map((k) => (
              <button
                key={k}
                role="tab"
                aria-selected={filter === k}
                onClick={() => setFilter(k)}
                className={`rounded-sm px-2.5 py-1 text-[12px] ${filter === k ? "bg-panel-3 text-text" : "text-muted hover:text-text"}`}
              >
                {FILTERS[k].label}
                {k !== "all" && <span className="tabular ml-1 text-muted">{all.filter(FILTERS[k].match).length}</span>}
              </button>
            ))}
            {deletable.length > 0 && (
              <button
                onClick={() => void deleteAll()}
                disabled={Boolean(deleting?.startsWith("Deleting"))}
                className="ml-auto rounded-sm px-2.5 py-1 text-[12px] text-bad hover:bg-bad/10 disabled:opacity-50"
              >
                Delete {deletable.length} {deletable.length === 1 ? "flight" : "flights"}
              </button>
            )}
          </div>
          {deleting && <p className={`px-4 pb-2 text-[12px] ${deleting.startsWith("Deleting") ? "text-muted" : "text-bad"}`}>{deleting}</p>}
          {isLoading ? (
            <Spinner />
          ) : visible.length === 0 ? (
            <Empty title={q || filter !== "all" ? "No flights match" : "No flights yet"}>
              {!q && filter === "all" && "Start MSFS or X-Plane with Kronos Flight open: your flights show here."}
            </Empty>
          ) : (
            <div className="space-y-2 px-3 pb-3">
              {visible.map((f) => (
                <FlightCard key={f.id} flight={f} airports={airports} onHover={onHover} />
              ))}
            </div>
          )}
        </Panel>
      </PanelStack>
    </>
  );
}
