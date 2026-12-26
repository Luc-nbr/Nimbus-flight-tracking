import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { BannerHero, useFlightBanner } from "../components/AircraftBanner";
import { FlightStatusBar } from "../components/FlightStatusBar";
import { scheduleStatus } from "../lib/schedule";
import { registrationOf } from "../lib/photos";
import { Flag } from "../components/Flag";
import { FlightCard } from "../components/FlightCard";
import { FlightPapers } from "../components/FlightPapers";
import { RouteProgress, cityOf, countryOf, shortCode } from "../components/FlightBits";
import { Button, Empty, LandingRate, Spinner, Stat } from "../components/ui";
import { useAuth } from "../lib/auth";
import { formatDuration, formatNumber } from "../lib/format";
import { LayerBar } from "../components/LayerBar";
import { StartFlightPanel } from "../components/StartFlight";
import { NetworkPanel, TrafficPanel } from "../components/TrafficDetail";
import { useLayers, useNetworkTraffic, type TrafficTarget } from "../lib/networks";
import { AirportsLayer } from "../map/AirportsLayer";
import { AirportFocus, leaveAirport, NetworkLayer, OwnshipLayer, RoutesLayer, TrafficLayer, type RoutePair } from "../map/layers";
import type { FlightWithPilot } from "../lib/types";
import { useAirports, useFlight, useLiveTraffic, usePilotFlights, usePositions } from "../lib/queries";
import { useFlightMedia } from "../lib/media";
import { addScreenshotsToFlight, markHandled, screenshotKey, screenshotTarget, useNewScreenshots } from "../lib/screenshots";
import { MediaGallery } from "../components/MediaGallery";
import { PlanProcedures } from "../components/PlanProcedures";
import { BlockTimes } from "../components/BlockTimes";
import { useThumbnails } from "../components/ScreenshotPrompt";
import { useQueryClient } from "@tanstack/react-query";
import { hasTracker, tracker, useTrackerLog, useTrackerStatus, type FlightPlan, type TrackerStatus } from "../lib/tracker";
import { Panel, PanelStack } from "../shell/Panel";
import { fmtAlt, fmtClock, fmtDist, fmtSpeed, fmtVs } from "../lib/units";
import { getPrefs, usePrefs } from "../lib/prefs";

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
      <Panel eyebrow="Logbook" title="Your flights" subtitle={total ? `${total} ${total === 1 ? "flight" : "flights"} in your logbook` : undefined} width="w-[440px]" className="min-h-0">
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
                  {[flying.flight_number || flying.callsign, `${flying.departure_icao ?? "····"} → ${flying.planned_arrival_icao ?? "…"}`].filter(Boolean).join(" · ")}
                </span>
              </span>
              <span className="shrink-0 text-[12px] text-accent">Follow live →</span>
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
              All {total} flights →
            </Link>
          )}
        </div>
      </Panel>
    </>
  );
}

/** New screenshots of the live flight, with previews and one button to add them all. */
function NewScreenshots({ flightId }: { flightId: string }) {
  const status = useTrackerStatus();
  const { session } = useAuth();
  const qc = useQueryClient();
  const target = screenshotTarget(status);
  const found = useNewScreenshots(target?.flightId === flightId ? target : null);
  const thumbs = useThumbnails(found);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!found.length || !session) return null;
  const add = async () => {
    setError(null);
    const r = await addScreenshotsToFlight(found, flightId, session.user.id, (i, n) => setBusy(`Adding ${i} of ${n}…`));
    setBusy(null);
    if (r.error) setError(r.error);
    if (r.added) void qc.invalidateQueries({ queryKey: ["media", flightId] });
  };
  return (
    <div className="tile space-y-2.5 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-body font-medium">
          {found.length} new {found.length === 1 ? "screenshot" : "screenshots"}
        </span>
        <span className="text-[12px] text-muted">taken during this flight</span>
      </div>
      <ul className="flex gap-1.5">
        {found.slice(0, 4).map((x) => (
          <li key={x.path} className="h-12 flex-1 overflow-hidden rounded-md bg-panel-3" title={x.name}>
            {thumbs[x.path] && <img src={thumbs[x.path]} alt={x.name} className="h-full w-full object-cover" />}
          </li>
        ))}
        {found.length > 4 && <li className="grid h-12 w-12 place-items-center rounded-md bg-panel-3 text-[12px] text-muted">+{found.length - 4}</li>}
      </ul>
      {error && <p className="text-[12px] text-bad">{error}</p>}
      <div className="flex items-center justify-end gap-2">
        {busy && <span className="mr-auto text-[12px] text-muted">{busy}</span>}
        <Button variant="ghost" className="!h-8" disabled={Boolean(busy)} onClick={() => markHandled(flightId, found.map(screenshotKey))}>
          Not now
        </Button>
        <Button className="!h-8" disabled={Boolean(busy)} onClick={() => void add()}>
          Add all
        </Button>
      </div>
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
    <button onClick={() => void run()} disabled={state.busy} className="shrink-0 text-accent hover:underline disabled:opacity-50">
      {state.busy ? "Linking…" : plan ? "Use latest SimBrief plan" : "Link SimBrief plan"}
    </button>
  ) : (
    <Link to="/settings/connections" className="shrink-0 text-accent hover:underline">
      Set up SimBrief
    </Link>
  );
  if (!plan) {
    return (
      <div className="tile flex items-center justify-between gap-3 px-3 py-2.5 text-[12px]">
        <span className="min-w-0 text-muted">{state.message ?? "No flight plan linked yet"}</span>
        {action}
      </div>
    );
  }
  return (
    <div className="tile px-3 py-2 text-[12px]">
      <div className="flex items-baseline justify-between gap-2 text-muted">
        <span>
          Flight plan · <span className="code text-text">{plan.origin}</span> → <span className="code text-text">{plan.destination}</span>
          {plan.cruiseAltitudeFt ? <span className="tabular"> · FL{Math.round(plan.cruiseAltitudeFt / 100)}</span> : null}
        </span>
        {action}
      </div>
      {plan.route && <div className="selectable mt-1 line-clamp-2 font-mono">{plan.route}</div>}
      {state.message && <div className="mt-1 text-bad">{state.message}</div>}
    </div>
  );
}

const HOLD_MS = 1200;

/**
 * End the flight in progress: hold the button (it fills up) so a stray click
 * can't end a long flight. Settings → Preferences can make it a single click.
 */
function EndFlightButton({ landed }: { landed: boolean }) {
  const { endWithClick } = usePrefs();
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
  const label = landed ? "End flight" : "End flight (not landed: saved as aborted)";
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
        className="press relative h-9 w-full select-none overflow-hidden rounded-md border border-bad/40 bg-bad/10 text-[12px] font-medium text-bad hover:bg-bad/15"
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
        <div className="font-medium text-warn">Flight kept · last tracked {mins ? `${mins} min ago` : "just now"}</div>
        <p className="mt-0.5 text-muted">
          Kronos Flight was closed during this flight. It carries on by itself as soon as the simulator is back in it, and the time in between counts. Somewhere else, the flight ends where it was.
        </p>
        {waits}
      </div>
    );
  }
  return (
    <div role="status" className="tile border-warn/40 bg-warn/10 px-3 py-2.5 text-[12px]">
      <div className="font-medium text-warn">Flight paused · simulator closed {mins ? `${mins} min ago` : "just now"}</div>
      <p className="mt-0.5 text-muted">
        Start the simulator and load this flight where you left it; tracking carries on by itself. Somewhere else, the flight ends where it was.
      </p>
      {waits}
    </div>
  );
}

export function CurrentFlightPanel({ status, follow, setFollow }: { status: TrackerStatus; follow: boolean; setFollow: (v: boolean) => void }) {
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
      eyebrow={f.pausedAt ? <>Paused · waiting for the simulator</> : <>Live · {status.simDescription}</>}
      title={plan?.flightNumber || plan?.callsign || status.aircraft?.callsign || "Current flight"}
      titleClassName="text-highlight"
      subtitle={[registration, status.aircraft?.title ?? "Unknown aircraft"].filter(Boolean).join(" · ")}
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
      <div className="space-y-2">
        <div className="flex gap-1 rounded-xl bg-panel-2 p-1" role="tablist" aria-label="Live flight">
          {(
            [
              ["flight", "Flight"],
              ["screenshots", `Screenshots${media.length ? ` ${media.length}` : ""}${pending ? ` · ${pending} new` : ""}`],
            ] as const
          ).map(([t, label]) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={`flex-1 rounded-lg px-2 py-1.5 text-[12px] ${tab === t ? "bg-panel-3 text-text" : "text-muted hover:text-text"}`}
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
        <div className="tile px-4 py-4">
          <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5">
            <span className="code text-h2">{shortCode(f.departure, airports) ?? "····"}</span>
            <RouteProgress progress={progress} />
            <span className={`code text-h2 ${dest ? "" : "text-muted"}`}>{shortCode(dest, airports) ?? "····"}</span>
            {s && (
              <div className="col-span-3 mt-2">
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
          <div className="mt-2 flex justify-between gap-3 text-[12px] text-muted">
            <span className="flex min-w-0 items-center gap-1.5">
              <Flag code={countryOf(f.departure, airports)} />
              <span className="truncate">{cityOf(f.departure, airports) || f.departure}</span>
            </span>
            <span className="flex min-w-0 items-center justify-end gap-1.5">
              <span className="truncate">{cityOf(dest, airports) || dest || "No destination yet"}</span>
              <Flag code={countryOf(dest, airports)} />
            </span>
          </div>
        </div>
        {s && <BlockTimes summary={s} plan={plan} sample={x} destination={dest ? airports?.get(dest) : null} />}
        {plan && (
          <div className="tile px-3 py-2.5">
            <PlanProcedures plan={plan} />
          </div>
        )}
        <div className="grid grid-cols-3 gap-2">
          <Stat label="Altitude" value={`${fmtAlt(x?.altitudeFt)}`} />
          <Stat label="Ground speed" value={`${fmtSpeed(x?.groundSpeedKt)}`} />
          <Stat label="V/S" value={fmtVs(x?.verticalSpeedFpm)} />
          <Stat label="Heading" value={`${formatNumber(x?.headingDeg)}°`} />
          <Stat label="Distance" value={`${fmtDist(s?.distanceNm)}`} />
          <Stat label="Time" value={formatDuration(elapsed)} />
        </div>
        {!f.pausedAt && (s?.untrackedMs ?? 0) >= 60_000 && (
          <p className="px-1 text-[12px] text-muted">Includes {formatDuration(s!.untrackedMs! / 60_000)} that was not tracked.</p>
        )}
        {s?.landingRateFpm !== null && s?.landingRateFpm !== undefined && (
          <div className="tile flex items-center justify-between px-3 py-2 text-body">
            <span className="text-muted">Touchdown</span>
            <span>
              <LandingRate fpm={s.landingRateFpm} withLabel /> · {s.landingG} G
            </span>
          </div>
        )}
        <SimbriefLink plan={plan} />
        {plan && <FlightPapers phase={s?.phase} compact />}
        <div className="flex items-center justify-between gap-3 px-1 text-[12px] text-muted">
          <span>{status.pendingUploads > 2 ? `${status.pendingUploads} updates waiting to upload` : f.pausedAt ? "Paused" : "Live on the map"}</span>
          <button onClick={() => setFollow(!follow)} aria-pressed={follow} className={`cursor-pointer ${follow ? "text-accent" : "hover:text-text"}`}>
            {follow ? "Following" : "Chase cam"}
          </button>
        </div>
        <EndFlightButton landed={Boolean(s?.landingAt)} />
        </>
        )}
      </div>
    </Panel>
  );
}

export function LogPanel() {
  const lines = useTrackerLog(6);
  if (!lines.length) return null;
  return (
    <div className="pointer-events-auto w-[384px] rounded-xl border border-edge bg-panel px-3 py-2 text-[12px] text-muted">
      {lines.map((l) => (
        <div key={`${l.time}-${l.message}`} className="truncate">
          <span className="tabular mr-2 opacity-60">{fmtClock(l.time)}</span>
          {l.message}
        </div>
      ))}
    </div>
  );
}

export function MapHome({ status }: { status: TrackerStatus | null }) {
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedNet, setSelectedNet] = useState<TrafficTarget | null>(null);
  const [follow, setFollow] = useState(() => getPrefs().chaseCam);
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
      <OwnshipLayer status={status} follow={follow && Boolean(status?.flight)} setFollow={setFollow} />
      <AirportFocus airport={focusIdent ? airportMap?.get(focusIdent) : null} onClose={clearFocus} />
      <LayerBar
        items={[
          { key: "nimbus", code: "KRF", name: "Kronos Flight pilots", color: "var(--t-nimbus)", count, updatedAt: live.dataUpdatedAt || null },
          { key: "vatsim", code: "VAT", name: "VATSIM", color: "var(--t-vatsim)", count: vatsim.data?.length, updatedAt: vatsim.dataUpdatedAt || null, error: vatsim.error ? "feed unavailable" : null },
          { key: "ivao", code: "IVA", name: "IVAO", color: "var(--t-ivao)", count: ivao.data?.length, updatedAt: ivao.dataUpdatedAt || null, error: ivao.error ? "feed unavailable" : null },
          {
            key: "ai",
            code: "AI",
            name: si ? "SayIntentions AI" : "Sim AI traffic",
            color: "var(--t-ai)",
            count: aiTargets.length,
            updatedAt: status?.aiTrafficAt ?? null,
            note: !status?.sim ? "start your simulator" : si ? `SayIntentions · ${si.trafficDensity ?? "traffic"}${si.trafficEnabled === false ? " (off)" : ""}` : undefined,
          },
        ]}
      />
      <PanelStack>
        {status?.flight ? <CurrentFlightPanel status={status} follow={follow} setFollow={setFollow} /> : <HomePanel status={status} />}
        {selected && selected !== ownId && <TrafficPanel id={selected} onClose={() => setSelected(null)} />}
        {liveNet && <NetworkPanel key={liveNet.id} t={liveNet} onClose={() => setSelectedNet(null)} />}
        <div className="mt-auto space-y-2 max-md:hidden">
          <LogPanel />
          <div
            className="pointer-events-auto inline-flex items-center gap-2 rounded-sm border border-edge bg-panel px-3 py-1 text-[12px]"
            role="status"
            aria-live="polite"
          >
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />
            {count} Kronos Flight {count === 1 ? "pilot" : "pilots"} flying now
            {focusIdent && (
              <button onClick={clearFocus} className="ml-2 cursor-pointer text-muted hover:text-text">
                clear {focusIdent}
              </button>
            )}
          </div>
        </div>
      </PanelStack>
      {status?.sample && !status.flight && (
        <div className="pointer-events-none absolute bottom-4 right-16 z-10 max-md:hidden rounded-xl border border-edge bg-panel px-3 py-2 text-[12px]">
          <div className="text-muted">{status.aircraft?.title ?? "Aircraft"}</div>
          <div className="tabular">
            {fmtAlt(status.sample.altitudeFt)} · {fmtSpeed(status.sample.groundSpeedKt)} · {status.sample.onGround ? "on ground" : "airborne"}
          </div>
        </div>
      )}
    </>
  );
}
