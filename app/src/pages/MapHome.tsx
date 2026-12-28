import { ChevronUp } from "../components/icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTrackerSettings } from "./settings/controls";
import { Link, useSearchParams } from "react-router";
import { BannerHero, useFlightBanner } from "../components/AircraftBanner";
import { FlightStatusBar } from "../components/FlightStatusBar";
import { scheduleStatus } from "../lib/schedule";
import { registrationOf } from "../lib/photos";
import { Flag } from "../components/Flag";
import { FlightCard } from "../components/FlightCard";
import { FlightPapers } from "../components/FlightPapers";
import { cityOf, countryOf, shortCode } from "../components/FlightBits";
import { Empty, LandingRate, Spinner, Stat } from "../components/ui";
import { useAuth } from "../lib/auth";
import { formatDuration, formatNumber } from "../lib/format";
import { setTraffic } from "../components/LayerBar";
import { Drum } from "../components/Drum";
import { StartFlightPanel } from "../components/StartFlight";
import { NetworkPanel, TrafficPanel } from "../components/TrafficDetail";
import { useLayers, useNetworkTraffic, type TrafficTarget } from "../lib/networks";
import { AirportsLayer } from "../map/AirportsLayer";
import { AirportFocus, leaveAirport, NetworkLayer, OwnshipLayer, RoutesLayer, TrafficLayer, type RoutePair } from "../map/layers";
import type { FlightWithPilot } from "../lib/types";
import { useAirports, useFlight, useLiveTraffic, usePilotFlights, usePositions } from "../lib/queries";
import { useFlightMedia } from "../lib/media";
import { screenshotTarget, useNewScreenshots } from "../lib/screenshots";
import { MediaGallery } from "../components/MediaGallery";
import { PlanProcedures } from "../components/PlanProcedures";
import { BlockTimes } from "../components/BlockTimes";
import { ScreenshotPicker } from "../components/ScreenshotPicker";
import { hasTracker, tracker, useTrackerStatus, type FlightPlan, type TrackerStatus } from "../lib/tracker";
import { Panel, PanelStack } from "../shell/Panel";
import { fmtAlt, fmtSpeed, fmtVs } from "../lib/units";
import { usePrefs } from "../lib/prefs";

/** Home without a flight in progress: starting a flight first, your recent flights below. */
function HomePanel({ status }: { status: TrackerStatus | null }) {
  const { session } = useAuth();
  const { data: flights, isLoading } = usePilotFlights(session?.user.id);
  const recent = useMemo(() => (flights ?? []).slice(0, 5), [flights]);
  const { data: airports } = useAirports(recent.flatMap((f) => [f.departure_icao, f.arrival_icao ?? f.planned_arrival_icao]));
  const [hover, setHover] = useState<RoutePair | null>(null);
  const onHover = useCallback((f: FlightWithPilot | null) => setHover(f?.departure_icao && f.arrival_icao ? { from: f.departure_icao, to: f.arrival_icao } : null), []);
  const routes = useMemo(
    () => recent.filter((f) => f.departure_icao && f.arrival_icao).map((f) => ({ from: f.departure_icao!, to: f.arrival_icao!, flightId: f.id })),
    [recent],
  );
  const total = flights?.length ?? 0;
  // On the web: your flight in progress (tracked by the desktop app on your PC).
  const flying = !hasTracker ? (flights ?? []).find((f) => f.status === "active") : undefined;

  return (
    <>
      <RoutesLayer routes={routes} airports={airports} highlight={hover} fit={false} />
      {!flying && <StartFlightPanel status={status} />}
      {!hasTracker && (
      <Panel title="Your flights" width="w-[420px]" className="min-h-0">
        <div className="space-y-2">
          {flying && (
            <Link to={`/flights/${flying.id}`} className="tile flex items-center gap-3 px-4 py-3 ring-1 ring-accent/40 hover:bg-panel-3">
              <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden>
                <span className="absolute inset-0 rounded-full bg-accent opacity-60 motion-safe:animate-ping" />
                <span className="relative h-2.5 w-2.5 rounded-full bg-accent" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-body font-medium">You are flying now</span>
                <span className="block truncate text-[12px] text-muted">
                  {[flying.flight_number || flying.callsign, `${flying.departure_icao ?? "····"} to ${flying.planned_arrival_icao ?? "…"}`].filter(Boolean).join(", ")}
                </span>
              </span>
              <span className="shrink-0 text-[12px] text-accent">Follow live</span>
            </Link>
          )}
          {isLoading ? (
            <Spinner />
          ) : recent.length === 0 ? (
            <Empty title="No flights yet">Your flights appear here once you have flown one.</Empty>
          ) : (
            recent.map((f) => (
              <FlightCard key={f.id} flight={f} airports={airports} onHover={onHover} />
            ))
          )}
          {total > recent.length && (
            <Link to="/flights" className="block rounded-xl py-2.5 text-center text-body text-muted hover:bg-panel-2 hover:text-text">
              All {total} flights
            </Link>
          )}
        </div>
      </Panel>
      )}
    </>
  );
}

/** New screenshots of the live flight, to add all of them or the ones you tap. */
function NewScreenshots({ flightId }: { flightId: string }) {
  const status = useTrackerStatus();
  const { session } = useAuth();
  const target = screenshotTarget(status);
  const found = useNewScreenshots(target?.flightId === flightId ? target : null);
  if (!found.length || !session) return null;
  return (
    <div className="tile space-y-2.5 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-body font-medium">
          {found.length} new {found.length === 1 ? "screenshot" : "screenshots"}
        </span>
        <span className="text-[12px] text-muted">taken during this flight</span>
      </div>
      <ScreenshotPicker found={found} flightId={flightId} userId={session.user.id} />
    </div>
  );
}

/** The flight plan of the flight in progress: link your latest SimBrief plan, or replace it. */
function SimbriefLink({ plan }: { plan: FlightPlan | null }) {
  const { profile } = useAuth();
  const username = profile?.simbrief_username;
  const [state, setState] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });
  if (!hasTracker) return null;
  const run = async () => {
    setState({ busy: true, message: null });
    try {
      const r = await tracker.importSimbrief(username!);
      setState({ busy: false, message: r.plan ? null : "No plan found on SimBrief." });
    } catch (e) {
      setState({ busy: false, message: String(e) });
    }
  };
  const action = username ? (
    <button onClick={() => void run()} disabled={state.busy} className="press part-action">
      {state.busy ? "Linking…" : plan ? "Use latest SimBrief plan" : "Link SimBrief plan"}
    </button>
  ) : (
    <Link to="/settings/connections" className="press part-action">
      Set up SimBrief
    </Link>
  );
  if (!plan) {
    return (
      <section className="part">
        <h3>Flight plan</h3>
        <p className="label mt-1">{state.message ?? "None linked to this flight yet."}</p>
        <div className="mt-3">{action}</div>
      </section>
    );
  }
  const waypoints = (plan.fixes ?? []).filter((x) => x.kind !== "toc" && x.kind !== "tod").length;
  return (
    <section className="part">
      <div className="flex items-baseline justify-between gap-3">
        <h3>Flight plan</h3>
        {plan.cruiseAltitudeFt ? <span className="label tabular">Cruise FL{Math.round(plan.cruiseAltitudeFt / 100)}</span> : null}
      </div>
      <PlanProcedures plan={plan} />
      {plan.route && (
        <details className="part-route">
          <summary>
            Route{waypoints ? `, ${waypoints} waypoints` : ""}
            <ChevronUp width={16} height={16} />
          </summary>
          <p className="selectable">{plan.route}</p>
        </details>
      )}
      <div className="mt-3">{action}</div>
      {state.message && <p className="mt-2 text-[12px] text-bad">{state.message}</p>}
    </section>
  );
}

const HOLD_MS = 1200;

/**
 * End the flight in progress: hold the button (it fills up) so a stray click
 * can't end a long flight. Settings → Preferences can make it a single click.
 */
function EndFlightButton({ landed }: { landed: boolean }) {
  const { endWithClick } = usePrefs();
  const [settings] = useTrackerSettings();
  const [error, setError] = useState<string | null>(null);
  const [holding, setHolding] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);
  if (!hasTracker) return null;
  const end = async () => {
    setHolding(false);
    try {
      await tracker.endFlight();
    } catch (e) {
      setError(String(e));
    }
  };
  const start = () => {
    if (endWithClick) return;
    setHolding(true);
    timer.current = window.setTimeout(() => void end(), HOLD_MS);
  };
  const cancel = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  const label = landed ? "End flight" : settings?.deleteUnfinished ? "End flight (not landed: deleted)" : "End flight (not landed: saved as aborted)";
  return (
    <div className="space-y-1">
      <button
        onClick={endWithClick ? () => void end() : undefined}
        onPointerDown={start}
        onPointerUp={cancel}
        onPointerLeave={cancel}
        onKeyDown={(e) => {
          if ((e.key === " " || e.key === "Enter") && !e.repeat && !endWithClick) {
            e.preventDefault();
            start();
          }
        }}
        onKeyUp={cancel}
        aria-label={endWithClick ? label : `Hold to ${label.toLowerCase()}`}
        className="press relative h-12 w-full select-none overflow-hidden rounded-full border border-bad/40 bg-bad/10 text-[14px] font-medium text-bad hover:bg-bad/15"
      >
        <span
          aria-hidden
          className="absolute inset-y-0 left-0 bg-bad/30"
          style={{ width: holding ? "100%" : "0%", transition: holding ? `width ${HOLD_MS}ms linear` : "width 150ms ease-out" }}
        />
        <span className="relative">{endWithClick ? label : holding ? "Keep holding…" : `Hold to ${label.toLowerCase()}`}</span>
      </button>
      {error && <div className="text-[12px] text-bad">{error}</div>}
    </div>
  );
}

/** The simulator (or Kronos Flight itself) went away mid-flight: the flight waits. */
function PausedNotice({ since, until, restored }: { since: number; until?: number | null; restored?: boolean }) {
  const mins = Math.max(0, Math.round((Date.now() - since) / 60_000));
  const left = until ? Math.max(0, Math.ceil((until - Date.now()) / 60_000)) : null;
  const waits = left !== null && <p className="mt-1 font-medium text-text">{left ? `Waits ${left} more min, then the flight ends.` : "The flight is about to end."}</p>;
  if (restored) {
    return (
      <div role="status" className="tile border-warn/40 bg-warn/10 px-3 py-2.5 text-[12px]">
        <div className="font-medium text-warn">Flight kept, last tracked {mins ? `${mins} min ago` : "just now"}</div>
        <p className="mt-0.5 text-muted">
          Kronos Flight was closed during this flight. It carries on by itself as soon as the simulator is back in it, and the time in between counts. Somewhere else, the flight ends where it was.
        </p>
        {waits}
      </div>
    );
  }
  return (
    <div role="status" className="tile border-warn/40 bg-warn/10 px-3 py-2.5 text-[12px]">
      <div className="font-medium text-warn">Flight paused, simulator closed {mins ? `${mins} min ago` : "just now"}</div>
      <p className="mt-0.5 text-muted">
        Start the simulator and load this flight where you left it; tracking carries on by itself. Somewhere else, the flight ends where it was.
      </p>
      {waits}
    </div>
  );
}

export function CurrentFlightPanel({ status }: { status: TrackerStatus }) {
  const f = status.flight!;
  const s = f.summary;
  const x = f.sample;
  const elapsed = s ? (Date.now() - (s.blockOffAt ?? s.startedAt)) / 60_000 : null;
  const plan = f.plan;
  const dest = f.arrival ?? plan?.destination ?? null;
  const { data: airports } = useAirports([f.departure, dest]);
  const progress = plan?.distanceNm && s ? Math.min(0.97, s.distanceNm / plan.distanceNm) : 0.5;
  const schedule = s
    ? scheduleStatus({
        schedOut: plan?.schedOut ? plan.schedOut * 1000 : null,
        schedIn: plan?.schedIn ? plan.schedIn * 1000 : null,
        blockOff: s.blockOffAt,
        takeoff: s.takeoffAt,
        landing: s.landingAt,
        blockOn: s.blockOnAt,
        live: true,
        remainingNm: plan?.distanceNm != null ? Math.max(0, plan.distanceNm - s.distanceNm) : null,
        groundSpeedKt: x?.groundSpeedKt,
      })
    : null;
  const { session } = useAuth();
  const [tab, setTab] = useState<"flight" | "screenshots">("flight");
  const [openMedia, setOpenMedia] = useState<string | null>(null);
  const { data: row } = useFlight(f.id);
  const { data: media = [] } = useFlightMedia(f.id);
  const { data: positions = [] } = usePositions(tab === "screenshots" ? f.id : undefined, true);
  const target = screenshotTarget(status);
  const pending = useNewScreenshots(target?.flightId === f.id ? target : null).length;
  const registration = registrationOf(plan?.registration, status.aircraft?.callsign);
  const banner = useFlightBanner({ registration, aircraft: status.aircraft?.title, screenshot: media.find((m) => m.id === row?.banner_media_id) });
  return (
    <Panel
      eyebrow={f.pausedAt ? <>Paused, waiting for the simulator</> : ["Live", status.simDescription].filter(Boolean).join(", ")}
      title={plan?.flightNumber || plan?.callsign || status.aircraft?.callsign || "Current flight"}
      titleClassName="text-highlight"
      subtitle={[registration, status.aircraft?.title ?? "Unknown aircraft"].filter(Boolean).join(", ")}
      hero={
        banner ? (
          <BannerHero
            banner={banner}
            onOpen={() => {
              setTab("screenshots");
              setOpenMedia(row?.banner_media_id ?? null);
            }}
          />
        ) : undefined
      }
    >
      <div className="space-y-4">
        <div className="flex" role="tablist" aria-label="Live flight">
          {(
            [
              ["flight", "Flight"],
              ["screenshots", `Screenshots${media.length ? ` ${media.length}` : ""}${pending ? `, ${pending} new` : ""}`],
            ] as const
          ).map(([t, label]) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className="flex-1"
            >
              {label}
            </button>
          ))}
        </div>
        {tab === "screenshots" ? (
          <div className="space-y-3">
            <NewScreenshots flightId={f.id} />
            {session && (
              <MediaGallery
                flightId={f.id}
                userId={session.user.id}
                isOwner
                positions={positions}
                openId={openMedia}
                onOpen={setOpenMedia}
                bannerId={row?.banner_media_id ?? null}
                title={false}
              />
            )}
            <p className="px-1 text-[12px] text-muted">Screenshots you take while this flight is active are found automatically. Pick one as the banner from the viewer.</p>
          </div>
        ) : (
        <>
        {f.pausedAt && <PausedNotice since={f.pausedAt} until={status.sim ? null : f.waitsUntil} restored={f.restored} />}
        <div className="pt-1">
          <div className="flex items-baseline justify-between gap-3">
            <span className="code text-[40px]">{shortCode(f.departure, airports) ?? "····"}</span>
            <span className={`code text-[40px] ${dest ? "" : "text-muted"}`}>{shortCode(dest, airports) ?? "····"}</span>
          </div>
          <div className="mt-1.5 flex justify-between gap-3 text-[12px] text-muted">
            <span className="flex min-w-0 items-center gap-1.5">
              <Flag code={countryOf(f.departure, airports)} />
              <span className="truncate">{cityOf(f.departure, airports) || f.departure}</span>
            </span>
            <span className="flex min-w-0 items-center justify-end gap-1.5">
              <span className="truncate">{cityOf(dest, airports) || dest || "No destination yet"}</span>
              <Flag code={countryOf(dest, airports)} />
            </span>
          </div>
          {s && (
            <div className="mt-3">
              <FlightStatusBar
                phase={s.phase}
                status="active"
                schedule={schedule}
                progress={progress}
                flownNm={s.distanceNm}
                totalNm={plan?.distanceNm}
                tocNm={plan?.tocNm}
                todNm={plan?.todNm}
                cruiseFt={plan?.cruiseAltitudeFt}
                groundSpeedKt={x?.groundSpeedKt}
              />
            </div>
          )}
        </div>
        {s && <BlockTimes summary={s} plan={plan} sample={x} destination={dest ? airports?.get(dest) : null} elapsedMin={elapsed} />}
        {!f.pausedAt && (s?.untrackedMs ?? 0) >= 60_000 && (
          <p className="px-1 text-[12px] text-muted">Includes {formatDuration(s!.untrackedMs! / 60_000)} that was not tracked.</p>
        )}
        <section className="part">
          <h3>Your aircraft now</h3>
          <div className="gauges">
            <Stat big label="Altitude" value={<Drum value={fmtAlt(x?.altitudeFt)} />} />
            <Stat big label="Ground speed" value={<Drum value={fmtSpeed(x?.groundSpeedKt)} />} />
            <Stat label="Climb" value={fmtVs(x?.verticalSpeedFpm)} />
            <Stat label="Heading" value={`${formatNumber(x?.headingDeg)}°`} />
          </div>
        </section>
        {s?.landingRateFpm !== null && s?.landingRateFpm !== undefined && (
          <div className="part flex items-center justify-between text-body">
            <h3>Touchdown</h3>
            <span>
              <LandingRate fpm={s.landingRateFpm} withLabel />, {s.landingG} G
            </span>
          </div>
        )}
        <SimbriefLink plan={plan} />
        {plan && <FlightPapers phase={s?.phase} compact />}
        {status.pendingUploads > 2 && <p className="px-1 text-[12px] text-muted">{status.pendingUploads} updates waiting to upload</p>}
        <EndFlightButton landed={Boolean(s?.landingAt)} />
        </>
        )}
      </div>
    </Panel>
  );
}

export function MapHome({ status }: { status: TrackerStatus | null }) {
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedNet, setSelectedNet] = useState<TrafficTarget | null>(null);
  const layers = useLayers();
  const live = useLiveTraffic();
  const vatsim = useNetworkTraffic("vatsim", layers.vatsim);
  const ivao = useNetworkTraffic("ivao", layers.ivao);
  const focusIdent = params.get("airport");
  const { data: airportMap } = useAirports([focusIdent]);
  const clearFocus = () => {
    leaveAirport();
    setParams({});
  };
  const ownId = status?.flight?.id;
  const hide = useMemo(() => (ownId ? [ownId] : []), [ownId]);
  const count = live.data?.length ?? 0;
  const aiTargets = useMemo<TrafficTarget[]>(
    () =>
      (status?.aiTraffic ?? []).map((a) => ({
        id: a.id,
        source: "ai",
        callsign: a.callsign || a.model || "AI",
        latitude: a.latitude,
        longitude: a.longitude,
        altitudeFt: a.altitudeFt,
        groundSpeedKt: a.groundSpeedKt,
        headingDeg: a.headingDeg,
        departure: null,
        arrival: null,
        aircraft: a.model,
        pilotName: null,
      })),
    [status?.aiTraffic],
  );
  const si = status?.sayIntentions;
  const select = (t: TrafficTarget) => {
    setSelected(null);
    setSelectedNet(t);
  };
  // The open panel follows the feed: the latest data for the selected aircraft.
  const liveNet = useMemo(() => {
    if (!selectedNet) return null;
    const pool = selectedNet.source === "vatsim" ? vatsim.data : selectedNet.source === "ivao" ? ivao.data : aiTargets;
    return pool?.find((t) => t.id === selectedNet.id) ?? selectedNet;
  }, [selectedNet, vatsim.data, ivao.data, aiTargets]);

  // How much of it there is: in the menu of the map (LayerBar).
  const feeds = [live.dataUpdatedAt, vatsim.dataUpdatedAt, ivao.dataUpdatedAt, vatsim.error, ivao.error, status?.aiTrafficAt, aiTargets.length, count, status?.sim, si?.trafficDensity];
  useEffect(() => {
    setTraffic([
      { key: "nimbus", count, updatedAt: live.dataUpdatedAt || null },
      { key: "vatsim", count: vatsim.data?.length, updatedAt: vatsim.dataUpdatedAt || null, error: vatsim.error ? "Not available now" : null },
      { key: "ivao", count: ivao.data?.length, updatedAt: ivao.dataUpdatedAt || null, error: ivao.error ? "Not available now" : null },
      {
        key: "ai",
        count: aiTargets.length,
        updatedAt: status?.aiTrafficAt ?? null,
        note: !status?.sim ? "When your simulator runs" : si ? `SayIntentions, ${si.trafficDensity ?? "traffic"}${si.trafficEnabled === false ? " (off)" : ""}` : undefined,
      },
    ]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, feeds);
  useEffect(() => () => setTraffic([]), []);

  return (
    <>
      {layers.vatsim && vatsim.data && <NetworkLayer id="net-vatsim" targets={vatsim.data} selectedId={selectedNet?.id} onSelect={select} />}
      {layers.ivao && ivao.data && <NetworkLayer id="net-ivao" targets={ivao.data} selectedId={selectedNet?.id} onSelect={select} />}
      {layers.ai && aiTargets.length > 0 && <NetworkLayer id="net-ai" targets={aiTargets} selectedId={selectedNet?.id} onSelect={select} />}
      {layers.nimbus && (
        <TrafficLayer
          flights={live.data ?? []}
          selectedId={selected}
          hideIds={hide}
          onSelect={(id) => {
            setSelectedNet(null);
            setSelected(id);
          }}
        />
      )}
      <AirportsLayer />
      <OwnshipLayer status={status} flyAlong />
      <AirportFocus airport={focusIdent ? airportMap?.get(focusIdent) : null} onClose={clearFocus} />
      <PanelStack>
        {status?.flight ? <CurrentFlightPanel status={status} /> : <HomePanel status={status} />}
        {selected && selected !== ownId && <TrafficPanel id={selected} onClose={() => setSelected(null)} />}
        {liveNet && <NetworkPanel key={liveNet.id} t={liveNet} onClose={() => setSelectedNet(null)} />}
      </PanelStack>
    </>
  );
}
