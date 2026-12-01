import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { BannerHero, useFlightBanner } from "../components/AircraftBanner";
import { FlightStatusBar } from "../components/FlightStatusBar";
import { scheduleStatus } from "../lib/schedule";
import { registrationOf } from "../lib/photos";
import { Flag } from "../components/Flag";
import { FlightCard } from "../components/FlightCard";
import { RouteProgress, cityOf, countryOf, shortCode } from "../components/FlightBits";
import { Button, Empty, LandingRate, PhasePill, Spinner, Stat } from "../components/ui";
import { useAuth } from "../lib/auth";
import { DOWNLOAD_URL } from "../lib/supabase";
import { formatDuration, formatNumber, pilotName } from "../lib/format";
import { LayerBar } from "../components/LayerBar";
import { useLayers, useNetworkTraffic, type TrafficTarget } from "../lib/networks";
import { AirportsLayer } from "../map/AirportsLayer";
import { AirportFocus, NetworkLayer, OwnshipLayer, RoutesLayer, TrafficLayer, type RoutePair } from "../map/layers";
import { useAirports, useFlight, useLiveTraffic, usePilotFlights, usePositions } from "../lib/queries";
import { useFlightMedia } from "../lib/media";
import { addScreenshotsToFlight, markHandled, screenshotKey, screenshotTarget, useNewScreenshots } from "../lib/screenshots";
import { MediaGallery } from "../components/MediaGallery";
import { useThumbnails } from "../components/ScreenshotPrompt";
import { useQueryClient } from "@tanstack/react-query";
import { hasTracker, tracker, useTrackerLog, useTrackerStatus, type TrackerStatus } from "../lib/tracker";
import { Panel, PanelStack } from "../shell/Panel";
import { fmtAlt, fmtClock, fmtDist, fmtSpeed, fmtVs } from "../lib/units";
import { getPrefs } from "../lib/prefs";

/** Home without a flight in progress: your own flights first, starting a flight below. */
function HomePanel({ status }: { status: TrackerStatus | null }) {
  const navigate = useNavigate();
  const { session } = useAuth();
  const [speed, setSpeed] = useState(20);
  const { data: flights, isLoading } = usePilotFlights(session?.user.id);
  const recent = useMemo(() => (flights ?? []).slice(0, 8), [flights]);
  const { data: airports } = useAirports(recent.flatMap((f) => [f.departure_icao, f.arrival_icao ?? f.planned_arrival_icao]));
  const [hover, setHover] = useState<RoutePair | null>(null);
  const routes = useMemo(
    () => recent.filter((f) => f.departure_icao && f.arrival_icao).map((f) => ({ from: f.departure_icao!, to: f.arrival_icao! })),
    [recent],
  );
  const total = flights?.length ?? 0;
  // On the web: your flight in progress (tracked by the desktop app on your PC).
  const flying = !hasTracker ? (flights ?? []).find((f) => f.status === "active") : undefined;

  return (
    <>
      <RoutesLayer routes={routes} airports={airports} highlight={hover} fit={false} />
      <Panel eyebrow="Home" title="Your flights" subtitle={total ? `${total} ${total === 1 ? "flight" : "flights"} in your logbook` : undefined} className="min-h-0">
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
            <Empty title="No flights yet">Start MSFS or X-Plane with Kronos Flight open, or fly the demo flight below.</Empty>
          ) : (
            recent.map((f) => (
              <FlightCard
                key={f.id}
                flight={f}
                airports={airports}
                onHover={(h) => setHover(h && f.departure_icao && f.arrival_icao ? { from: f.departure_icao, to: f.arrival_icao } : null)}
              />
            ))
          )}
          {total > recent.length && (
            <Link to="/flights" className="block rounded-xl py-2.5 text-center text-body text-muted hover:bg-panel-2 hover:text-text">
              All {total} flights →
            </Link>
          )}

          <div className="tile mt-2 space-y-3 p-4">
            <div className="text-body">
              {status?.sim ? (
                <>
                  Connected to <span className="font-medium text-good">{status.simDescription}</span>
                  <span className="mt-0.5 block text-[12px] text-muted">Your flight starts by itself when you start the engines or taxi.</span>
                </>
              ) : (
                <>
                  Start a new flight
                  <span className="mt-0.5 block text-[12px] text-muted">
                    {hasTracker ? "Start MSFS 2020 / 2024 or X-Plane 11 / 12; Kronos Flight picks it up automatically." : "Install the desktop app to track flights from your simulator."}
                  </span>
                </>
              )}
            </div>
            {!hasTracker ? (
              <div className="flex gap-2">
                <a href={DOWNLOAD_URL} className="display inline-flex h-9 flex-1 items-center justify-center rounded-md bg-accent px-4 text-[13px] text-accent-ink hover:bg-accent-strong">
                  Download the desktop app
                </a>
                <Button variant="secondary" onClick={() => navigate("/plan")}>
                  Plan a flight
                </Button>
              </div>
            ) : (
            <div className="flex gap-2">
              <Button className="flex-1" onClick={() => navigate("/plan")}>
                Plan a flight
              </Button>
              <Button variant="secondary" disabled={!hasTracker || Boolean(status?.flight)} onClick={() => void tracker.startDemo(speed)}>
                Demo
              </Button>
              <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))} className="rounded-md bg-panel-3 px-2 text-[12px]" title="Demo speed" disabled={!hasTracker}>
                {[1, 10, 20, 50].map((x) => (
                  <option key={x} value={x}>
                    {x}x
                  </option>
                ))}
              </select>
            </div>
            )}
          </div>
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

/** No plan on the flight in progress: pull the latest SimBrief plan onto it. */
function SimbriefImport() {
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
  return (
    <div className="tile flex items-center justify-between gap-3 px-3 py-2 text-[12px]">
      <span className="min-w-0 text-muted">{state.message ?? "No flight plan yet"}</span>
      {username ? (
        <button onClick={() => void run()} disabled={state.busy} className="shrink-0 text-accent hover:underline disabled:opacity-50">
          {state.busy ? "Importing…" : "Import from SimBrief"}
        </button>
      ) : (
        <Link to="/settings/connections" className="shrink-0 text-accent hover:underline">
          Set up SimBrief
        </Link>
      )}
    </div>
  );
}

function CurrentFlightPanel({ status, follow, setFollow }: { status: TrackerStatus; follow: boolean; setFollow: (v: boolean) => void }) {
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
      eyebrow={<>Live · {status.simDescription}</>}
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
        <div className="grid grid-cols-3 gap-2">
          <Stat label="Altitude" value={`${fmtAlt(x?.altitudeFt)}`} />
          <Stat label="Ground speed" value={`${fmtSpeed(x?.groundSpeedKt)}`} />
          <Stat label="V/S" value={fmtVs(x?.verticalSpeedFpm)} />
          <Stat label="Heading" value={`${formatNumber(x?.headingDeg)}°`} />
          <Stat label="Distance" value={`${fmtDist(s?.distanceNm)}`} />
          <Stat label="Time" value={formatDuration(elapsed)} />
        </div>
        {s?.landingRateFpm !== null && s?.landingRateFpm !== undefined && (
          <div className="tile flex items-center justify-between px-3 py-2 text-body">
            <span className="text-muted">Touchdown</span>
            <span>
              <LandingRate fpm={s.landingRateFpm} withLabel /> · {s.landingG} G
            </span>
          </div>
        )}
        {!plan ? (
          <SimbriefImport />
        ) : plan.route ? (
          <div className="tile px-3 py-2 text-[12px]">
            <div className="flex items-baseline justify-between gap-2 text-muted">
              <span>Flight plan (SimBrief)</span>
              {plan.cruiseAltitudeFt ? <span className="tabular">FL{Math.round(plan.cruiseAltitudeFt / 100)}</span> : null}
            </div>
            <div className="selectable mt-1 line-clamp-2 font-mono">{plan.route}</div>
          </div>
        ) : null}
        <div className="flex items-center justify-between px-1 text-[12px] text-muted">
          <span>{status.pendingUploads > 2 ? `${status.pendingUploads} updates waiting to upload` : "Live on the map"}</span>
          <button onClick={() => setFollow(!follow)} aria-pressed={follow} className={`cursor-pointer ${follow ? "text-accent" : "hover:text-text"}`}>
            {follow ? "Following" : "Chase cam"}
          </button>
          {status.demoRunning && (
            <button onClick={() => void tracker.stopDemo()} className="text-bad hover:underline">
              Stop demo
            </button>
          )}
        </div>
        </>
        )}
      </div>
    </Panel>
  );
}

function TrafficPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const { data } = useLiveTraffic();
  const f = data?.find((x) => x.id === id);
  if (!f) return null;
  return (
    <Panel eyebrow="Traffic · Kronos Flight" title={f.callsign || f.flight_number || pilotName(f.pilot)} subtitle={`${f.departure_icao ?? "????"} → ${f.planned_arrival_icao ?? "…"}`} onClose={onClose}>
      <div className="space-y-3 p-4">
        <div className="flex items-center justify-between text-body">
          {f.pilot ? (
            <Link to={`/pilots/${f.pilot.username}`} className="text-accent hover:underline">
              {pilotName(f.pilot)}
            </Link>
          ) : (
            <span />
          )}
          <PhasePill phase={f.phase} live />
        </div>
        <div className="grid grid-cols-3 gap-2">
          <Stat label="Altitude" value={`${fmtAlt(f.altitude_ft)}`} />
          <Stat label="GS" value={`${fmtSpeed(f.ground_speed_kt)}`} />
          <Stat label="Aircraft" value={f.aircraft_icao ?? "?"} />
        </div>
        <Link to={`/flights/${f.id}`} className="block text-center text-body text-accent hover:underline">
          Open flight →
        </Link>
      </div>
    </Panel>
  );
}

const SOURCE_NAME: Record<TrafficTarget["source"], string> = { vatsim: "VATSIM", ivao: "IVAO", ai: "Sim AI traffic" };

function NetworkPanel({ t, onClose }: { t: TrafficTarget; onClose: () => void }) {
  return (
    <Panel eyebrow={`Traffic · ${SOURCE_NAME[t.source]}`} title={t.callsign} subtitle={`${t.departure ?? "····"} › ${t.arrival ?? "····"}`} onClose={onClose}>
      <div className="space-y-3 p-4">
        {t.pilotName && <div className="text-body text-muted">{t.pilotName}</div>}
        <div className="grid grid-cols-3 gap-2">
          <Stat label="Altitude" value={`${fmtAlt(t.altitudeFt)}`} />
          <Stat label="GS" value={`${fmtSpeed(t.groundSpeedKt)}`} />
          <Stat label="Type" value={t.aircraft ?? "?"} />
        </div>
      </div>
    </Panel>
  );
}

function LogPanel() {
  const lines = useTrackerLog(6);
  if (!lines.length) return null;
  return (
    <div className="pointer-events-auto w-[384px] rounded-xl border border-white/[0.06] bg-panel/90 px-3 py-2 text-[12px] text-muted backdrop-blur">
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
      <OwnshipLayer status={status} follow={follow && Boolean(status?.flight)} />
      <AirportFocus airport={focusIdent ? airportMap?.get(focusIdent) : null} />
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
        {selectedNet && <NetworkPanel t={selectedNet} onClose={() => setSelectedNet(null)} />}
        <div className="mt-auto space-y-2 max-md:hidden">
          <LogPanel />
          <div
            className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-white/[0.06] bg-panel/90 px-3 py-1 text-[12px] backdrop-blur-md"
            role="status"
            aria-live="polite"
          >
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />
            {count} Kronos Flight {count === 1 ? "pilot" : "pilots"} flying now
            {focusIdent && (
              <button onClick={() => setParams({})} className="ml-2 cursor-pointer text-muted hover:text-text">
                clear {focusIdent}
              </button>
            )}
          </div>
        </div>
      </PanelStack>
      {status?.sample && !status.flight && (
        <div className="pointer-events-none absolute bottom-4 right-16 z-10 max-md:hidden rounded-xl border border-white/[0.06] bg-panel/90 px-3 py-2 text-[12px] backdrop-blur-md">
          <div className="text-muted">{status.aircraft?.title ?? "Aircraft"}</div>
          <div className="tabular">
            {fmtAlt(status.sample.altitudeFt)} · {fmtSpeed(status.sample.groundSpeedKt)} · {status.sample.onGround ? "on ground" : "airborne"}
          </div>
        </div>
      )}
    </>
  );
}
