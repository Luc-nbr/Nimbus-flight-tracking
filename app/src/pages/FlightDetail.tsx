import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { BackIcon } from "../components/icons";
import { Button, Empty, LandingRate, PhasePill, SimBadge, Spinner, Stat, inputClass } from "../components/ui";
import { useAuth } from "../lib/auth";
import {
  PHASE_LABEL,
  flightMinutes,
  formatDuration,
  formatNumber,
  formatStamp,
  formatTimeUtc,
  minutesBetween,
  pilotName,
  punctuality,
  rateLanding,
} from "../lib/format";
import { useAirports, useEvents, useFlight, usePositions } from "../lib/queries";
import { supabase } from "../lib/supabase";
import type { FlightEvent, FlightWithPilot, Position } from "../lib/types";
import { MediaGallery } from "../components/MediaGallery";
import { useFlightMedia } from "../lib/media";
import { MediaLayer, TrackLayer } from "../map/layers";
import { Panel, PanelStack } from "../shell/Panel";

const EVENT_LABEL: Record<string, string> = {
  flight_started: "Flight started",
  block_off: "Off block",
  takeoff: "Takeoff",
  touchdown: "Touchdown",
  bounce: "Bounce",
  go_around: "Go-around",
  block_on: "On block",
  flight_completed: "Flight completed",
  flight_aborted: "Flight aborted",
};

const tPlus = (min: number) => `${Math.floor(min / 60)}:${String(Math.floor(min % 60)).padStart(2, "0")}`;

function ProfileChart({ positions, events, cursor, setCursor, chase, setChase }: { positions: Position[]; events: FlightEvent[]; cursor: number; setCursor: (n: number) => void; chase: boolean; setChase: (v: boolean) => void }) {
  const [playing, setPlaying] = useState(false);
  const start = new Date(positions[0].recorded_at).getTime();
  const data = useMemo(
    () => positions.map((p) => ({ t: (new Date(p.recorded_at).getTime() - start) / 60_000, alt: Math.max(0, p.altitude_ft), gs: p.ground_speed_kt ?? 0 })),
    [positions, start],
  );
  useEffect(() => {
    if (!playing) return;
    const step = Math.max(1, Math.round(positions.length / 600));
    const t = setInterval(() => {
      if (cursor + step >= positions.length - 1) {
        setPlaying(false);
        setCursor(positions.length - 1);
      } else setCursor(cursor + step);
    }, 50);
    return () => clearInterval(t);
  }, [playing, cursor, positions.length, setCursor]);

  const p = positions[cursor];
  const cursorT = (new Date(p.recorded_at).getTime() - start) / 60_000;
  const markers = events.filter((e) => ["takeoff", "touchdown", "go_around", "bounce"].includes(e.type));

  return (
    <div className="pointer-events-auto absolute bottom-4 left-[412px] right-14 z-10 rounded-sm border border-line bg-panel/95 p-3 shadow-2xl backdrop-blur">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          onClick={() => {
            if (cursor >= positions.length - 1) setCursor(0);
            setPlaying((x) => !x);
          }}
        >
          {playing ? "Pause" : "Replay"}
        </Button>
        <input
          type="range"
          min={0}
          max={positions.length - 1}
          value={cursor}
          onChange={(e) => {
            setPlaying(false);
            setCursor(Number(e.target.value));
          }}
          className="min-w-40 flex-1 accent-[#22c55e]"
          aria-label="Replay position"
        />
        <label className="label flex cursor-pointer items-center gap-1.5">
          <input type="checkbox" checked={chase} onChange={(e) => setChase(e.target.checked)} className="accent-[#22c55e]" />
          Chase cam
        </label>
        <div className="tabular flex gap-4 text-micro text-muted">
          <span>T+{tPlus(cursorT)}</span>
          <span className="text-text">{formatNumber(p.altitude_ft)} ft</span>
          <span>{formatNumber(p.ground_speed_kt)} kt</span>
          <span>{formatNumber(p.vertical_speed_fpm)} fpm</span>
          {p.phase && <span>{PHASE_LABEL[p.phase]}</span>}
        </div>
      </div>
      <div className="mt-2 h-40">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 6, right: 4, left: 0, bottom: 0 }} onClick={(s) => s?.activeTooltipIndex != null && setCursor(Number(s.activeTooltipIndex))}>
            <defs>
              <linearGradient id="altFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#22c55e" stopOpacity={0.35} />
                <stop offset="100%" stopColor="#22c55e" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#2a3448" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} tickFormatter={tPlus} stroke="#94a3b8" fontSize={10} />
            <YAxis yAxisId="alt" stroke="#94a3b8" fontSize={10} width={34} tickFormatter={(v: number) => `${Math.round(v / 1000)}k`} />
            <YAxis yAxisId="gs" orientation="right" stroke="#94a3b8" fontSize={10} width={30} />
            <Tooltip
              contentStyle={{ background: "#1b2336", border: "1px solid #2a3448", borderRadius: 2, fontSize: 12 }}
              labelFormatter={(v) => `T+${tPlus(Number(v))}`}
              formatter={(value, name) => [`${formatNumber(Number(value))} ${name === "alt" ? "ft" : "kt"}`, name === "alt" ? "Altitude" : "Ground speed"]}
            />
            <Area yAxisId="alt" dataKey="alt" stroke="#22c55e" fill="url(#altFill)" strokeWidth={2} isAnimationActive={false} />
            <Line yAxisId="gs" dataKey="gs" stroke="#f8fafc" dot={false} strokeWidth={1.3} isAnimationActive={false} />
            {markers.map((e) => (
              <ReferenceLine
                key={e.id}
                yAxisId="alt"
                x={(new Date(e.occurred_at).getTime() - start) / 60_000}
                stroke="#94a3b8"
                strokeDasharray="2 3"
                label={{ value: EVENT_LABEL[e.type], position: "insideTopLeft", fill: "#94a3b8", fontSize: 10 }}
              />
            ))}
            <ReferenceLine yAxisId="alt" x={cursorT} stroke="#f8fafc" />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function OwnerTools({ flight }: { flight: FlightWithPilot }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [notes, setNotes] = useState(flight.notes ?? "");
  const [saving, setSaving] = useState(false);
  const save = async (patch: Partial<FlightWithPilot>) => {
    setSaving(true);
    await supabase.from("flights").update(patch).eq("id", flight.id);
    setSaving(false);
    void qc.invalidateQueries({ queryKey: ["flight", flight.id] });
    void qc.invalidateQueries({ queryKey: ["flights"] });
  };
  const remove = async () => {
    if (!window.confirm("Delete this flight from your logbook? This cannot be undone.")) return;
    await supabase.from("flights").delete().eq("id", flight.id);
    void qc.invalidateQueries({ queryKey: ["flights"] });
    navigate("/flights");
  };
  return (
    <div className="space-y-2 border-t border-line p-4">
      <div className="text-micro font-medium text-muted">Your notes</div>
      <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={2000} className={inputClass} placeholder="Weather, ATC, what went well…" />
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={saving || notes === (flight.notes ?? "")} onClick={() => void save({ notes: notes || null })}>
          Save notes
        </Button>
        <Button variant="secondary" disabled={saving} onClick={() => void save({ is_public: !flight.is_public })}>
          {flight.is_public ? "Make private" : "Make public"}
        </Button>
        <Button variant="danger" onClick={() => void remove()}>
          Delete
        </Button>
      </div>
    </div>
  );
}

export function FlightDetail() {
  const { id } = useParams();
  const { session } = useAuth();
  const { data: flight, isLoading, error } = useFlight(id);
  const live = flight?.status === "active";
  const { data: positions = [] } = usePositions(id, live);
  const { data: events = [] } = useEvents(id);
  const { data: airports } = useAirports([flight?.departure_icao, flight?.arrival_icao, flight?.planned_arrival_icao]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [chase, setChase] = useState(false);
  const [openMedia, setOpenMedia] = useState<string | null>(null);
  const { data: media = [] } = useFlightMedia(id);
  useEffect(() => setCursor(positions.length ? positions.length - 1 : null), [positions.length]);

  if (isLoading) {
    return (
      <PanelStack>
        <Panel title="Flight">
          <Spinner />
        </Panel>
      </PanelStack>
    );
  }
  if (error || !flight) {
    return (
      <PanelStack>
        <Panel title="Flight not found">
          <Empty title="This flight does not exist or is private." />
        </Panel>
      </PanelStack>
    );
  }

  const f = flight;
  const dep = f.departure_icao ? airports?.get(f.departure_icao) : undefined;
  const arrIdent = f.arrival_icao ?? (live ? f.planned_arrival_icao : null);
  const arr = arrIdent ? airports?.get(arrIdent) : undefined;
  const title = [f.callsign, f.flight_number].filter((x, i, a) => x && a.indexOf(x) === i).join("/") || `${f.departure_icao ?? "????"} → ${arrIdent ?? "????"}`;
  const p = punctuality(f);
  const r = rateLanding(f.landing_rate_fpm);
  const timeline = events.filter((e) => EVENT_LABEL[e.type]);
  const mine = session?.user.id === f.user_id;

  return (
    <>
      <TrackLayer positions={positions} planned={f.planned_path} cursor={cursor} chase={chase} />
      <MediaLayer media={media} onOpen={setOpenMedia} />
      <PanelStack>
        <Panel
          eyebrow={live ? "Flight · live" : f.status === "aborted" ? "Flight · aborted" : "Flight · completed"}
          title={title}
          subtitle={
            <>
              {formatStamp(f.started_at)} UTC ·{" "}
              {f.pilot ? (
                <Link to={`/pilots/${f.pilot.username}`} className="text-accent hover:underline">
                  {pilotName(f.pilot)}
                </Link>
              ) : (
                "Unknown pilot"
              )}
            </>
          }
          actions={
            <Link to={mine ? "/flights" : "/"} className="p-1 text-muted hover:text-text" title="Back">
              <BackIcon width={18} height={18} />
            </Link>
          }
          className="min-h-0"
        >
          <div className="space-y-4 p-4">
            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-center">
              <div>
                <div className="display text-h2">{f.departure_icao ?? "????"}</div>
                <div className="truncate text-micro text-muted">{dep?.municipality ?? dep?.name ?? ""}</div>
                <div className="tabular text-micro">{formatTimeUtc(f.block_off_at ?? f.started_at)}</div>
              </div>
              <div className="text-micro text-muted">
                {formatNumber(f.distance_nm)} nm
                <div className="my-1 h-px w-16 bg-line" />
                {formatDuration(flightMinutes(f))}
              </div>
              <div>
                <div className="display text-h2">{arrIdent ?? "????"}</div>
                <div className="truncate text-micro text-muted">{arr?.municipality ?? arr?.name ?? ""}</div>
                <div className="tabular text-micro">{live ? <PhasePill phase={f.phase} live /> : formatTimeUtc(f.block_on_at ?? f.ended_at)}</div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-micro text-muted">
              <span>{[f.aircraft_icao, f.registration, f.aircraft_title].filter(Boolean).join(" · ") || "Unknown aircraft"}</span>
              <span className="flex items-center gap-2">
                {p && <span className={p.tone === "good" ? "text-good" : p.tone === "bad" ? "text-bad" : "text-accent"}>{p.label}</span>}
                <SimBadge sim={f.sim} />
              </span>
            </div>

            {f.status === "completed" && f.landing_rate_fpm !== null && (
              <div className="rounded-sm bg-panel-2 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-micro uppercase tracking-wide text-muted">Landing</span>
                  <span className="text-body font-semibold">{r.label}</span>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                  <div>
                    <div className="text-micro text-muted">Rate</div>
                    <LandingRate fpm={f.landing_rate_fpm} />
                  </div>
                  <div>
                    <div className="text-micro text-muted">G-force</div>
                    <div className="tabular text-body">{f.landing_g ?? "-"} G</div>
                  </div>
                  <div>
                    <div className="text-micro text-muted">Speed</div>
                    <div className="tabular text-body">{formatNumber(f.landing_speed_kt)} kt</div>
                  </div>
                  <div>
                    <div className="text-micro text-muted">Pitch</div>
                    <div className="tabular text-body">{f.landing_pitch_deg ?? "-"}°</div>
                  </div>
                  <div>
                    <div className="text-micro text-muted">Bank</div>
                    <div className="tabular text-body">{f.landing_bank_deg ?? "-"}°</div>
                  </div>
                  <div>
                    <div className="text-micro text-muted">Bounces</div>
                    <div className="tabular text-body">{f.bounces}</div>
                  </div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <Stat label="Block time" value={formatDuration(flightMinutes(f))} />
              <Stat label="Air time" value={formatDuration(minutesBetween(f.takeoff_at, f.landing_at))} />
              <Stat label="Max altitude" value={`${formatNumber(f.max_altitude_ft)} ft`} />
              <Stat label="Fuel used" value={f.fuel_used_kg !== null ? `${formatNumber(f.fuel_used_kg)} kg` : "-"} />
            </div>

            {f.planned_route && (
              <div className="rounded-sm bg-panel-2 p-3 text-micro">
                <div className="text-muted">
                  Filed route {f.planned_departure_icao} → {f.planned_arrival_icao} · {formatNumber(f.planned_distance_nm)} nm
                </div>
                <div className="selectable mt-1 font-mono text-micro leading-relaxed">{f.planned_route}</div>
              </div>
            )}

            {timeline.length > 0 && (
              <ol className="space-y-1.5 text-micro">
                {timeline.map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                      {EVENT_LABEL[e.type]}
                      {e.type === "touchdown" && <LandingRate fpm={e.data.verticalSpeedFpm as number} />}
                    </span>
                    <span className="tabular text-muted">{formatTimeUtc(e.occurred_at)}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
          <MediaGallery flightId={f.id} userId={f.user_id} isOwner={mine} positions={positions} openId={openMedia} onOpen={setOpenMedia} />
          {mine && <OwnerTools flight={f} />}
        </Panel>
      </PanelStack>
      {positions.length > 1 && cursor !== null && <ProfileChart positions={positions} events={events} cursor={cursor} setCursor={setCursor} chase={chase} setChase={setChase} />}
    </>
  );
}
