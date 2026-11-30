import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Button, LandingRate, PhasePill, Stat } from "../components/ui";
import { formatDuration, formatNumber, pilotName } from "../lib/format";
import { LayerBar } from "../components/LayerBar";
import { useLayers, useNetworkTraffic, type TrafficTarget } from "../lib/networks";
import { AirportsLayer } from "../map/AirportsLayer";
import { AirportFocus, NetworkLayer, OwnshipLayer, TrafficLayer } from "../map/layers";
import { useAirports, useLiveTraffic } from "../lib/queries";
import { hasTracker, tracker, useTrackerLog, type TrackerStatus } from "../lib/tracker";
import { Panel, PanelStack } from "../shell/Panel";

function StartFlightPanel({ status }: { status: TrackerStatus | null }) {
  const navigate = useNavigate();
  const [speed, setSpeed] = useState(20);
  const last = status?.lastFlight?.summary;
  return (
    <Panel eyebrow="Flight deck" title="Start a new flight">
      <div className="space-y-3 p-4 text-center">
        {status?.sim ? (
          <p className="text-body">
            Connected to <span className="font-medium text-good">{status.simDescription}</span>.
            <br />
            <span className="text-muted">Your flight starts automatically when you start the engines or begin to taxi.</span>
          </p>
        ) : (
          <p className="text-body">
            Start your simulator to automatically start a flight
            <span className="mt-1 block text-micro text-muted">MSFS 2020 / 2024 and X-Plane 11 / 12 are detected automatically.</span>
          </p>
        )}
        {!hasTracker && (
          <p className="rounded-sm bg-warn/10 px-3 py-2 text-micro text-warn">
            You are viewing Nimbus in a browser. Install the desktop app to track flights.
          </p>
        )}
        <div className="text-micro text-muted">OR</div>
        <Button className="w-full" onClick={() => navigate("/plan")}>
          Plan a flight
        </Button>
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" disabled={!hasTracker || Boolean(status?.flight)} onClick={() => void tracker.startDemo(speed)}>
            Fly the demo flight
          </Button>
          <select
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
            className="rounded-sm border border-line bg-panel-2 px-2 text-micro"
            title="Demo speed"
          >
            {[1, 10, 20, 50].map((s) => (
              <option key={s} value={s}>
                {s}x
              </option>
            ))}
          </select>
        </div>
        {last && status?.lastFlight && (
          <Link to={`/flights/${status.lastFlight.id}`} className="block rounded-sm bg-panel-2 px-3 py-2 text-left text-micro hover:bg-panel-3">
            <div className="text-muted">Last flight</div>
            <div className="mt-0.5 flex justify-between">
              <span>
                {status.lastFlight.departure ?? "????"} → {status.lastFlight.arrival ?? "????"} · {formatNumber(last.distanceNm)} nm
              </span>
              <LandingRate fpm={last.landingRateFpm} />
            </div>
          </Link>
        )}
      </div>
    </Panel>
  );
}

function CurrentFlightPanel({ status, follow, setFollow }: { status: TrackerStatus; follow: boolean; setFollow: (v: boolean) => void }) {
  const f = status.flight!;
  const s = f.summary;
  const x = f.sample;
  const elapsed = s ? (Date.now() - (s.blockOffAt ?? s.startedAt)) / 60_000 : null;
  const plan = f.plan;
  return (
    <Panel
      eyebrow={<>Live · {status.simDescription}</>}
      title={plan?.callsign || status.aircraft?.callsign || "Current flight"}
      subtitle={
        <>
          {f.departure ?? "????"} → {plan?.destination ?? "…"} · {status.aircraft?.title ?? "Unknown aircraft"}
        </>
      }
    >
      <div className="space-y-3 p-4">
        <div className="flex items-center justify-between">
          {s && <PhasePill phase={s.phase} live />}
          <span className="text-micro text-muted">{status.simDescription}</span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <Stat label="Altitude" value={`${formatNumber(x?.altitudeFt)} ft`} />
          <Stat label="Ground speed" value={`${formatNumber(x?.groundSpeedKt)} kt`} />
          <Stat label="V/S" value={`${formatNumber(x?.verticalSpeedFpm)}`} />
          <Stat label="Heading" value={`${formatNumber(x?.headingDeg)}°`} />
          <Stat label="Distance" value={`${formatNumber(s?.distanceNm)} nm`} />
          <Stat label="Time" value={formatDuration(elapsed)} />
        </div>
        {s?.landingRateFpm !== null && s?.landingRateFpm !== undefined && (
          <div className="flex items-center justify-between rounded-sm bg-panel-2 px-3 py-2 text-body">
            <span className="text-muted">Touchdown</span>
            <span>
              <LandingRate fpm={s.landingRateFpm} withLabel /> · {s.landingG} G
            </span>
          </div>
        )}
        {plan && (
          <div className="rounded-sm bg-panel-2 px-3 py-2 text-micro">
            <div className="text-muted">Flight plan (SimBrief)</div>
            <div className="selectable mt-1 line-clamp-2 font-mono text-micro">{plan.route}</div>
          </div>
        )}
        <div className="flex items-center justify-between text-micro text-muted">
          <span>{status.pendingUploads > 2 ? `${status.pendingUploads} updates waiting to upload` : "Live on the map"}</span>
          <button onClick={() => setFollow(!follow)} aria-pressed={follow} className={`label cursor-pointer ${follow ? "!text-accent" : "hover:!text-text"}`}>
            {follow ? "Following" : "Chase cam"}
          </button>
          {status.demoRunning && (
            <button onClick={() => void tracker.stopDemo()} className="text-bad hover:underline">
              Stop demo
            </button>
          )}
        </div>
      </div>
    </Panel>
  );
}

function TrafficPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const { data } = useLiveTraffic();
  const f = data?.find((x) => x.id === id);
  if (!f) return null;
  return (
    <Panel eyebrow="Traffic · Nimbus" title={f.callsign || f.flight_number || pilotName(f.pilot)} subtitle={`${f.departure_icao ?? "????"} → ${f.planned_arrival_icao ?? "…"}`} onClose={onClose}>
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
          <Stat label="Altitude" value={`${formatNumber(f.altitude_ft)} ft`} />
          <Stat label="GS" value={`${formatNumber(f.ground_speed_kt)} kt`} />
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
          <Stat label="Altitude" value={`${formatNumber(t.altitudeFt)} ft`} />
          <Stat label="GS" value={`${formatNumber(t.groundSpeedKt)} kt`} />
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
    <div className="pointer-events-auto w-[380px] rounded-sm border border-line bg-panel/90 px-3 py-2 text-micro text-muted backdrop-blur">
      {lines.map((l) => (
        <div key={`${l.time}-${l.message}`} className="truncate">
          <span className="tabular mr-2 opacity-60">{new Date(l.time).toISOString().slice(11, 16)}Z</span>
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
  const [follow, setFollow] = useState(false);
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
          { key: "nimbus", code: "NMB", name: "Nimbus pilots", color: "var(--t-nimbus)", count, updatedAt: live.dataUpdatedAt || null },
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
        {status?.flight ? <CurrentFlightPanel status={status} follow={follow} setFollow={setFollow} /> : <StartFlightPanel status={status} />}
        {selected && selected !== ownId && <TrafficPanel id={selected} onClose={() => setSelected(null)} />}
        {selectedNet && <NetworkPanel t={selectedNet} onClose={() => setSelectedNet(null)} />}
        <div className="mt-auto space-y-2">
          <LogPanel />
          <div
            className="pointer-events-auto inline-flex items-center gap-2 rounded-sm border border-edge/60 bg-panel/85 px-3 py-1 text-micro backdrop-blur-md"
            role="status"
            aria-live="polite"
          >
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />
            {count} Nimbus {count === 1 ? "pilot" : "pilots"} flying now
            {focusIdent && (
              <button onClick={() => setParams({})} className="ml-2 cursor-pointer text-muted hover:text-text">
                clear {focusIdent}
              </button>
            )}
          </div>
        </div>
      </PanelStack>
      {status?.sample && !status.flight && (
        <div className="pointer-events-none absolute bottom-4 right-16 z-10 rounded-sm border border-edge/60 bg-panel/85 px-3 py-2 text-micro backdrop-blur-md">
          <div className="text-muted">{status.aircraft?.title ?? "Aircraft"}</div>
          <div className="tabular">
            {formatNumber(status.sample.altitudeFt)} ft · {formatNumber(status.sample.groundSpeedKt)} kt · {status.sample.onGround ? "on ground" : "airborne"}
          </div>
        </div>
      )}
    </>
  );
}
