import { useQueryClient } from "@tanstack/react-query";
import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { flightProgress } from "../components/FlightCard";
import { AirlineMark, RouteProgress, airlineCode, cityOf, shortCode } from "../components/FlightBits";
import { BackIcon, FollowIcon, PlaneSolid, ShareIcon, UserIcon } from "../components/icons";
import { Button, Empty, LandingRate, PhasePill, SimBadge, Spinner, inputClass } from "../components/ui";
import { useAuth } from "../lib/auth";
import {
  PHASE_LABEL,
  flightMinutes,
  formatDuration,
  formatNumber,
  formatStamp,
  formatTimeUtc,
  minutesBetween,
  SIM_LABEL,
  pilotName,
  punctuality,
  rateLanding,
} from "../lib/format";
import { palette } from "../lib/palette";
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
    <div className="pointer-events-auto absolute bottom-4 left-[412px] right-14 z-10 rounded-2xl border border-white/[0.06] bg-panel/95 p-3 shadow-[0_16px_48px_rgb(0_0_0/0.55)] backdrop-blur-md">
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
          className="min-w-40 flex-1 accent-[#ff6b3d]"
          aria-label="Replay position"
        />
        <label className="label flex cursor-pointer items-center gap-1.5">
          <input type="checkbox" checked={chase} onChange={(e) => setChase(e.target.checked)} className="accent-[#ff6b3d]" />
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
                <stop offset="0%" stopColor={palette.accent} stopOpacity={0.35} />
                <stop offset="100%" stopColor={palette.accent} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke={palette.divider} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} tickFormatter={tPlus} stroke={palette.muted} fontSize={10} />
            <YAxis yAxisId="alt" stroke={palette.muted} fontSize={10} width={34} tickFormatter={(v: number) => `${Math.round(v / 1000)}k`} />
            <YAxis yAxisId="gs" orientation="right" stroke={palette.muted} fontSize={10} width={30} />
            <Tooltip
              contentStyle={{ background: palette.tile, border: `1px solid ${palette.divider}`, borderRadius: 10, fontSize: 12 }}
              labelFormatter={(v) => `T+${tPlus(Number(v))}`}
              formatter={(value, name) => [`${formatNumber(Number(value))} ${name === "alt" ? "ft" : "kt"}`, name === "alt" ? "Altitude" : "Ground speed"]}
            />
            <Area yAxisId="alt" dataKey="alt" stroke={palette.accent} fill="url(#altFill)" strokeWidth={2} isAnimationActive={false} />
            <Line yAxisId="gs" dataKey="gs" stroke={palette.text} dot={false} strokeWidth={1.3} isAnimationActive={false} />
            {markers.map((e) => (
              <ReferenceLine
                key={e.id}
                yAxisId="alt"
                x={(new Date(e.occurred_at).getTime() - start) / 60_000}
                stroke={palette.muted}
                strokeDasharray="2 3"
                label={{ value: EVENT_LABEL[e.type], position: "insideTopLeft", fill: palette.muted, fontSize: 10 }}
              />
            ))}
            <ReferenceLine yAxisId="alt" x={cursorT} stroke={palette.text} />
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
    <div className="tile space-y-2 p-3">
      <div className="text-body text-text">Your notes</div>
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
  const [copied, setCopied] = useState(false);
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
  const arrIdent = f.arrival_icao ?? (live ? f.planned_arrival_icao : null);
  const number = f.flight_number || f.callsign || `${f.departure_icao ?? "????"} → ${arrIdent ?? "????"}`;
  const p = punctuality(f);
  const r = rateLanding(f.landing_rate_fpm);
  const timeline = events.filter((e) => EVENT_LABEL[e.type]);
  const mine = session?.user.id === f.user_id;
  const remainingNm = f.planned_distance_nm != null ? Math.max(0, f.planned_distance_nm - f.distance_nm) : null;
  const remainingMin = live && remainingNm != null && f.ground_speed_kt ? (remainingNm / f.ground_speed_kt) * 60 : null;
  const arrivalTime = f.block_on_at ?? f.ended_at;
  const share = async () => {
    const text = [
      `${number} ${f.departure_icao ?? "????"} → ${arrIdent ?? "????"}`,
      [f.aircraft_icao, f.registration].filter(Boolean).join(" "),
      `${formatNumber(f.distance_nm)} nm, ${formatDuration(flightMinutes(f))}`,
      f.landing_rate_fpm != null ? `landing ${f.landing_rate_fpm} fpm` : live ? PHASE_LABEL[f.phase] : null,
      `Nimbus · ${SIM_LABEL[f.sim] ?? f.sim}`,
    ]
      .filter(Boolean)
      .join(" · ");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy this flight:", text);
    }
  };

  const cell = "tile px-3 py-2.5";
  const row = (label: string, value: React.ReactNode) => (
    <div className={`${cell} flex items-baseline justify-between gap-2`}>
      <span className="label">{label}</span>
      <span className="tabular truncate text-body text-text">{value}</span>
    </div>
  );

  return (
    <>
      <TrackLayer positions={positions} planned={f.planned_path} cursor={cursor} chase={chase} />
      <MediaLayer media={media} onOpen={setOpenMedia} />
      <PanelStack>
        <Panel
          title={
            <span className="flex items-center gap-2.5">
              <AirlineMark code={airlineCode(f.callsign, f.flight_number)} size={26} />
              <span className="truncate">{number}</span>
            </span>
          }
          titleClassName="text-highlight"
          subtitle={
            <span className="flex flex-wrap items-center gap-x-2">
              <span className="text-text">{f.aircraft_title || f.aircraft_icao || "Unknown aircraft"}</span>
              <span>·</span>
              {live ? <PhasePill phase={f.phase} live /> : f.status === "aborted" ? <span className="text-bad">Aborted</span> : <span>{formatStamp(f.started_at)} UTC</span>}
            </span>
          }
          actions={
            <Link to={mine ? "/flights" : "/"} className="flex h-8 w-8 items-center justify-center rounded-full bg-panel-3 text-muted hover:text-text" title="Back">
              <BackIcon width={16} height={16} />
            </Link>
          }
          className="min-h-0"
        >
          <div className="space-y-1 pt-1">
            {/* Route */}
            <div className="relative grid grid-cols-2 gap-1">
              {[
                { code: shortCode(f.departure_icao, airports), icao: f.departure_icao, city: cityOf(f.departure_icao, airports), time: f.block_off_at ?? f.started_at },
                { code: shortCode(arrIdent, airports), icao: arrIdent, city: cityOf(arrIdent, airports), time: arrivalTime },
              ].map((x, i) => (
                <div key={i} className="tile px-3 py-4 text-center">
                  <div className={`display text-h2 leading-none ${x.code ? "text-text" : "text-muted"}`}>{x.code ?? "····"}</div>
                  <div className="mt-2 truncate text-body text-text">{x.city || x.icao || (i ? "Unknown" : "")}</div>
                  <div className="tabular mt-1 text-micro text-muted">
                    {x.icao && x.code !== x.icao ? `${x.icao} · ` : ""}
                    {x.time ? `${formatTimeUtc(x.time)}` : live && i ? "en route" : "--:--"}
                  </div>
                </div>
              ))}
              <span className="absolute left-1/2 top-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-bg text-highlight ring-4 ring-panel">
                <PlaneSolid width={17} height={17} />
              </span>
            </div>

            {/* Progress */}
            <div className="tile px-3 py-3">
              <RouteProgress progress={flightProgress(f)} tone={f.status === "aborted" ? "bad" : "accent"} />
              <div className="tabular mt-2 flex justify-between gap-2 text-micro text-muted">
                <span>
                  {formatNumber(f.distance_nm)} nm · {formatDuration(flightMinutes(f))}
                </span>
                {live && remainingNm != null ? (
                  <span>
                    {formatNumber(remainingNm)} nm{remainingMin != null ? ` · ${formatDuration(remainingMin)}` : ""}
                  </span>
                ) : (
                  p && <span className={p.tone === "good" ? "text-good" : p.tone === "bad" ? "text-bad" : "text-text"}>{p.label}</span>
                )}
              </div>
            </div>

            {/* Times */}
            <div className="grid grid-cols-2 gap-1">
              {row("Scheduled", formatTimeUtc(f.scheduled_out_at).slice(0, 5) || "--:--")}
              {row("Off block", f.block_off_at ? formatTimeUtc(f.block_off_at).slice(0, 5) : "--:--")}
              {row("Scheduled", formatTimeUtc(f.scheduled_in_at).slice(0, 5) || "--:--")}
              {row(
                f.block_on_at || f.ended_at ? "On block" : "Estimated",
                arrivalTime ? formatTimeUtc(arrivalTime).slice(0, 5) : remainingMin != null ? formatTimeUtc(new Date(Date.now() + remainingMin * 60_000).toISOString()).slice(0, 5) : "--:--",
              )}
            </div>

            {/* Flight information */}
            <div className={`${cell} text-body text-text`}>Flight information</div>
            <div className="grid grid-cols-2 gap-1">
              <div className={`${cell} truncate text-body`}>{f.aircraft_icao || "Aircraft"}</div>
              <div className={`${cell} flex items-center justify-between gap-2`}>
                <span className="tabular truncate text-body">{f.registration || "No reg."}</span>
                <SimBadge sim={f.sim} />
              </div>
              {live ? (
                <>
                  {row("Speed", `${formatNumber(f.ground_speed_kt)} kt`)}
                  {row("Altitude", `${formatNumber(f.altitude_ft)} ft`)}
                </>
              ) : (
                <>
                  {row("Air time", formatDuration(minutesBetween(f.takeoff_at, f.landing_at)))}
                  {row("Max alt", `${formatNumber(f.max_altitude_ft)} ft`)}
                </>
              )}
              {row("Block", formatDuration(flightMinutes(f)))}
              {row("Fuel", f.fuel_used_kg !== null ? `${formatNumber(f.fuel_used_kg)} kg` : "-")}
            </div>

            {f.status === "completed" && f.landing_rate_fpm !== null && (
              <>
                <div className={`${cell} flex items-center justify-between text-body`}>
                  <span>Landing</span>
                  <span className="text-text">{r.label}</span>
                </div>
                <div className="grid grid-cols-3 gap-1 text-center">
                  {[
                    ["Rate", <LandingRate key="r" fpm={f.landing_rate_fpm} />],
                    ["G-force", `${f.landing_g ?? "-"} G`],
                    ["Speed", `${formatNumber(f.landing_speed_kt)} kt`],
                    ["Pitch", `${f.landing_pitch_deg ?? "-"}°`],
                    ["Bank", `${f.landing_bank_deg ?? "-"}°`],
                    ["Bounces", f.bounces],
                  ].map(([label, value]) => (
                    <div key={label as string} className={cell}>
                      <div className="label">{label}</div>
                      <div className="tabular mt-1 text-body">{value}</div>
                    </div>
                  ))}
                </div>
              </>
            )}

            {f.planned_route && (
              <div className={`${cell} text-micro`}>
                <div className="text-muted">
                  Filed route {f.planned_departure_icao} → {f.planned_arrival_icao} · {formatNumber(f.planned_distance_nm)} nm
                </div>
                <div className="selectable mt-1 font-mono text-micro leading-relaxed text-text">{f.planned_route}</div>
              </div>
            )}

            {timeline.length > 0 && (
              <ol className={`${cell} space-y-1.5 text-micro`}>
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

            {/* Actions */}
            <div className="grid grid-cols-3 gap-1">
              <button
                onClick={() => setChase((c) => !c)}
                disabled={positions.length < 2}
                aria-pressed={chase}
                className={`${cell} flex flex-col items-center gap-1.5 text-body hover:bg-panel-3 disabled:opacity-40 ${chase ? "!bg-accent/15 text-accent" : "text-text"}`}
              >
                <FollowIcon width={19} height={19} />
                Follow
              </button>
              <button onClick={() => void share()} className={`${cell} flex flex-col items-center gap-1.5 text-body text-text hover:bg-panel-3`}>
                <ShareIcon width={19} height={19} />
                {copied ? "Copied" : "Share"}
              </button>
              {f.pilot ? (
                <Link to={`/pilots/${f.pilot.username}`} className={`${cell} flex flex-col items-center gap-1.5 text-body text-text hover:bg-panel-3`} title={pilotName(f.pilot)}>
                  <UserIcon width={19} height={19} />
                  Pilot
                </Link>
              ) : (
                <span className={`${cell} flex flex-col items-center gap-1.5 text-body text-muted`}>
                  <UserIcon width={19} height={19} />
                  Pilot
                </span>
              )}
            </div>

            <MediaGallery flightId={f.id} userId={f.user_id} isOwner={mine} positions={positions} openId={openMedia} onOpen={setOpenMedia} />
            {mine && <OwnerTools flight={f} />}
          </div>
        </Panel>
      </PanelStack>
      {positions.length > 1 && cursor !== null && <ProfileChart positions={positions} events={events} cursor={cursor} setCursor={setCursor} chase={chase} setChase={setChase} />}
    </>
  );
}
