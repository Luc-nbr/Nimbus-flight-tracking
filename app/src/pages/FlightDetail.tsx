import { useQueryClient } from "@tanstack/react-query";
import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { flightProgress } from "../components/FlightCard";
import { BannerHero, useFlightBanner } from "../components/AircraftBanner";
import { FlightStatusBar } from "../components/FlightStatusBar";
import { COMPANION_URL } from "../lib/supabase";
import { scheduleStatus, toMs } from "../lib/schedule";
import { registrationOf } from "../lib/photos";
import { Flag } from "../components/Flag";
import { AirlineMark, RouteProgress, airlineCode, cityOf, countryOf, shortCode } from "../components/FlightBits";
import { BackIcon, FollowIcon, ShareIcon, UserIcon } from "../components/icons";
import { Button, Empty, LandingRate, Spinner, inputClass } from "../components/ui";
import { askConfirm, showText } from "../components/ConfirmDialog";
import { useAuth } from "../lib/auth";
import {
  PHASE_LABEL,
  flightMinutes,
  formatDuration,
  formatNumber,
  formatTimeUtc,
  minutesBetween,
  SIM_LABEL,
  pilotName,
  rateLanding,
} from "../lib/format";
import { useAccent } from "../lib/accent";
import { palette } from "../lib/palette";
import { useAirports, useEvents, useFlight, usePositions } from "../lib/queries";
import { supabase } from "../lib/supabase";
import type { FlightEvent, FlightWithPilot, Position } from "../lib/types";
import { MediaGallery } from "../components/MediaGallery";
import { useFlightMedia } from "../lib/media";
import { MediaLayer, TrackLayer } from "../map/layers";
import { Panel, PanelStack } from "../shell/Panel";
import { altValue, fmtAlt, fmtDist, fmtSpeed, fmtVs, fmtWeight, speedValue } from "../lib/units";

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

type FlightTab = "overview" | "landing" | "route" | "photos" | "notes";

const tPlus = (min: number) => `${Math.floor(min / 60)}:${String(Math.floor(min % 60)).padStart(2, "0")}`;

/** Replay speeds: times real time. */
const REPLAY_SPEEDS = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024];

const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

function ProfileChart({ positions, events, cursor, setCursor, chase, setChase }: { positions: Position[]; events: FlightEvent[]; cursor: number; setCursor: (n: number) => void; chase: boolean; setChase: (v: boolean) => void }) {
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(128);
  const accent = useAccent();
  const times = useMemo(() => positions.map((p) => new Date(p.recorded_at).getTime()), [positions]);
  const start = times[0];
  const data = useMemo(
    () => positions.map((p, i) => ({ t: (times[i] - start) / 60_000, alt: Math.max(0, p.altitude_ft), gs: p.ground_speed_kt ?? 0 })),
    [positions, times, start],
  );
  // Play in flight time × speed, so 1× is the flight as it happened.
  const cursorRef = React.useRef(cursor);
  cursorRef.current = cursor;
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    let t = times[cursorRef.current];
    const tick = (now: number) => {
      t += (now - last) * speed;
      last = now;
      let i = cursorRef.current;
      while (i < times.length - 1 && times[i + 1] <= t) i++;
      if (i >= times.length - 1) {
        setCursor(times.length - 1);
        setPlaying(false);
        return;
      }
      if (i !== cursorRef.current) {
        cursorRef.current = i;
        setCursor(i);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, times, setCursor]);

  const p = positions[cursor];
  const cursorT = (times[cursor] - start) / 60_000;
  const markers = events.filter((e) => ["takeoff", "touchdown", "go_around", "bounce"].includes(e.type));

  return (
    <div className="pointer-events-auto absolute bottom-4 left-[412px] right-14 z-10 max-md:hidden rounded-2xl border border-edge bg-panel p-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          onClick={() => {
            if (cursor >= positions.length - 1) setCursor(0);
            setPlaying((x) => !x);
          }}
        >
          {playing ? "Pause" : "Replay"}
        </Button>
        <select
          value={speed}
          onChange={(e) => setSpeed(Number(e.target.value))}
          aria-label="Replay speed"
          className={`${inputClass} h-8 w-[76px] px-2 tabular`}
        >
          {REPLAY_SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
        <span className="tabular text-micro text-muted">
          {clock(times[cursor] - start)} / {clock(times[times.length - 1] - start)}
        </span>
        <input
          type="range"
          min={0}
          max={positions.length - 1}
          value={cursor}
          onChange={(e) => {
            setPlaying(false);
            setCursor(Number(e.target.value));
          }}
          className="min-w-40 flex-1 accent-[var(--accent)]"
          aria-label="Replay position"
        />
        <label className="label flex cursor-pointer items-center gap-1.5">
          <input type="checkbox" checked={chase} onChange={(e) => setChase(e.target.checked)} className="accent-[var(--accent)]" />
          Chase cam
        </label>
        <div className="tabular flex gap-4 text-micro text-muted">
          <span>T+{tPlus(cursorT)}</span>
          <span className="text-text">{fmtAlt(p.altitude_ft)}</span>
          <span>{fmtSpeed(p.ground_speed_kt)}</span>
          <span>{fmtVs(p.vertical_speed_fpm)}</span>
          {p.phase && <span>{PHASE_LABEL[p.phase]}</span>}
        </div>
      </div>
      <div className="mt-2 h-40">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 6, right: 4, left: 0, bottom: 0 }} onClick={(s) => s?.activeTooltipIndex != null && setCursor(Number(s.activeTooltipIndex))}>
            <defs>
              <linearGradient id="altFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={accent} stopOpacity={0.35} />
                <stop offset="100%" stopColor={accent} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke={palette.divider} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} tickFormatter={tPlus} stroke={palette.muted} fontSize={10} />
            <YAxis yAxisId="alt" stroke={palette.muted} fontSize={10} width={34} tickFormatter={(v: number) => `${Math.round(altValue(v) / 1000)}k`} />
            <YAxis yAxisId="gs" orientation="right" stroke={palette.muted} fontSize={10} width={30} tickFormatter={(v: number) => String(Math.round(speedValue(v)))} />
            <Tooltip
              contentStyle={{ background: palette.tile, border: `1px solid ${palette.divider}`, borderRadius: 10, fontSize: 12 }}
              labelFormatter={(v) => `T+${tPlus(Number(v))}`}
              formatter={(value, name) => [`${formatNumber(Number(value))} ${name === "alt" ? "ft" : "kt"}`, name === "alt" ? "Altitude" : "Ground speed"]}
            />
            <Area yAxisId="alt" dataKey="alt" stroke={accent} fill="url(#altFill)" strokeWidth={2} isAnimationActive={false} />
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
    const ok = await askConfirm({ title: "Delete this flight?", message: "It is removed from your logbook. This cannot be undone.", confirm: "Delete flight", danger: true });
    if (!ok) return;
    await supabase.from("flights").delete().eq("id", flight.id);
    void qc.invalidateQueries({ queryKey: ["flights"] });
    navigate("/flights");
  };
  return (
    <div className="space-y-2">
      <div className="px-1 text-body font-medium">Your notes</div>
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
  const [tabPick, setTabPick] = useState<FlightTab>("overview");
  const { data: media = [] } = useFlightMedia(id);
  // A photo opened from the map shows on the Photos tab; another flight starts on Overview.
  useEffect(() => {
    if (openMedia) setTabPick("photos");
  }, [openMedia]);
  useEffect(() => setTabPick("overview"), [id]);
  const registration = registrationOf(flight?.registration, flight?.callsign);
  const banner = useFlightBanner({
    registration,
    aircraft: flight?.aircraft_title || flight?.aircraft_icao,
    screenshot: media.find((m) => m.id === flight?.banner_media_id),
    pilot: flight?.pilot ? pilotName(flight.pilot) : null,
  });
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
  const r = rateLanding(f.landing_rate_fpm);
  const timeline = events.filter((e) => EVENT_LABEL[e.type]);
  const mine = session?.user.id === f.user_id;
  const remainingNm = f.planned_distance_nm != null ? Math.max(0, f.planned_distance_nm - f.distance_nm) : null;
  const remainingMin = live && remainingNm != null && f.ground_speed_kt ? (remainingNm / f.ground_speed_kt) * 60 : null;
  const schedule =
    f.status === "aborted"
      ? null
      : scheduleStatus({
          schedOut: toMs(f.scheduled_out_at),
          schedIn: toMs(f.scheduled_in_at),
          blockOff: toMs(f.block_off_at),
          takeoff: toMs(f.takeoff_at),
          landing: toMs(f.landing_at),
          blockOn: toMs(f.block_on_at),
          ended: toMs(f.ended_at),
          live,
          remainingNm,
          groundSpeedKt: f.ground_speed_kt,
        });
  const arrivalTime = f.block_on_at ?? f.ended_at;
  const share = async () => {
    const text = [
      `${number} ${f.departure_icao ?? "????"} → ${arrIdent ?? "????"}`,
      [f.aircraft_icao, f.registration].filter(Boolean).join(" "),
      `${fmtDist(f.distance_nm)}, ${formatDuration(flightMinutes(f))}`,
      f.landing_rate_fpm != null ? `landing ${fmtVs(f.landing_rate_fpm)}` : live ? PHASE_LABEL[f.phase] : null,
      `Kronos Flight · ${SIM_LABEL[f.sim] ?? f.sim}`,
    ]
      .filter(Boolean)
      .join(" · ");
    // Public flights get a link to the web companion.
    const shared = f.is_public ? `${text}\n${COMPANION_URL}#/flights/${f.id}` : text;
    try {
      await navigator.clipboard.writeText(shared);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      void showText("Copy this flight", shared, "Press Ctrl+C to copy.");
    }
  };

  const hasLanding = f.status === "completed" && f.landing_rate_fpm !== null;
  const tabs = (
    [
      ["overview", "Overview"],
      hasLanding && ["landing", "Landing"],
      ["route", "Route"],
      ["photos", media.length ? `Photos ${media.length}` : "Photos"],
      mine && ["notes", "Notes"],
    ] as const
  ).filter(Boolean) as [FlightTab, string][];
  const tab: FlightTab = tabs.some(([t]) => t === tabPick) ? tabPick : "overview";
  const setTab = setTabPick;

  const hhmm = (iso: string | null | undefined) => (iso ? formatTimeUtc(iso).slice(0, 5) : "--:--");
  const eta = remainingMin != null ? new Date(Date.now() + remainingMin * 60_000).toISOString() : null;
  /** A label/value line inside a grouped tile, with a hairline between lines. */
  const line = (label: string, value: React.ReactNode, figures = true) => (
    <div className="flex items-baseline justify-between gap-3 py-2 [&+&]:border-t [&+&]:border-hair">
      <span className="text-muted">{label}</span>
      <span className={`truncate text-text ${figures ? "tabular" : ""}`}>{value}</span>
    </div>
  );

  return (
    <>
      <TrackLayer positions={positions} planned={f.planned_path} cursor={cursor} chase={chase} own={mine} />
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
          hero={banner ? <BannerHero banner={banner} onOpen={() => setOpenMedia(f.banner_media_id ?? null)} /> : undefined}
          subtitle={[registration, f.aircraft_icao || f.aircraft_title, f.pilot ? pilotName(f.pilot) : null].filter(Boolean).join(" · ")}
          actions={
            <Link to={mine ? "/flights" : "/"} className="flex h-7 w-7 items-center justify-center rounded-full text-muted hover:bg-panel-3 hover:text-text" title="Back">
              <BackIcon width={16} height={16} />
            </Link>
          }
          className="min-h-0"
        >
          <div className="space-y-4">
            {/* Route: both airports, the line between them, flown and remaining */}
            <div className="tile px-4 py-4">
              <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5">
                <span className={`code text-h2 ${f.departure_icao ? "text-text" : "text-muted"}`}>{shortCode(f.departure_icao, airports) ?? "····"}</span>
                <RouteProgress progress={flightProgress(f)} tone={f.status === "aborted" ? "bad" : "accent"} />
                <span className={`code text-h2 ${arrIdent ? "text-text" : "text-muted"}`}>{shortCode(arrIdent, airports) ?? "····"}</span>
                <div className="col-span-3 mt-2">
                <FlightStatusBar
                  phase={f.phase}
                  status={f.status}
                  schedule={schedule}
                  progress={flightProgress(f)}
                  flownNm={f.distance_nm}
                  totalNm={f.planned_distance_nm ?? (f.status === "completed" ? f.distance_nm : null)}
                  tocNm={f.planned_toc_nm}
                  todNm={f.planned_tod_nm}
                  cruiseFt={f.planned_cruise_ft ?? (f.status === "active" ? null : f.max_altitude_ft)}
                  groundSpeedKt={f.ground_speed_kt}
                />
                </div>
              </div>
              <div className="mt-2 flex justify-between gap-3 text-[12px] text-muted">
                <span className="flex min-w-0 items-center gap-1.5">
                  <Flag code={countryOf(f.departure_icao, airports)} />
                  <span className="truncate">{cityOf(f.departure_icao, airports) || f.departure_icao}</span>
                </span>
                <span className="flex min-w-0 items-center justify-end gap-1.5">
                  <span className="truncate">{cityOf(arrIdent, airports) || arrIdent}</span>
                  <Flag code={countryOf(arrIdent, airports)} />
                </span>
              </div>
              <div className="tabular mt-3 flex justify-between gap-3 border-t border-hair pt-3 text-[12px] text-muted">
                <span>
                  {fmtDist(f.distance_nm)} · {formatDuration(flightMinutes(f))}
                </span>
                {live && remainingNm != null ? (
                  <span>
                    {fmtDist(remainingNm)}{remainingMin != null ? ` · ${formatDuration(remainingMin)}` : ""} to go
                  </span>
                ) : null}
              </div>
            </div>

            {/* Actions */}
            <div className="tile grid grid-cols-3 divide-x divide-hair text-body">
              <button
                onClick={() => setChase((c) => !c)}
                disabled={positions.length < 2}
                aria-pressed={chase}
                className={`flex items-center justify-center gap-2 py-2.5 hover:text-text disabled:opacity-40 ${chase ? "text-accent" : "text-muted"}`}
              >
                <FollowIcon width={17} height={17} />
                Follow
              </button>
              <button onClick={() => void share()} className="flex items-center justify-center gap-2 py-2.5 text-muted hover:text-text">
                <ShareIcon width={17} height={17} />
                {copied ? "Copied" : "Share"}
              </button>
              {f.pilot ? (
                <Link to={`/pilots/${f.pilot.username}`} className="flex items-center justify-center gap-2 py-2.5 text-muted hover:text-text" title={pilotName(f.pilot)}>
                  <UserIcon width={17} height={17} />
                  Pilot
                </Link>
              ) : (
                <span className="flex items-center justify-center gap-2 py-2.5 text-muted/50">
                  <UserIcon width={17} height={17} />
                  Pilot
                </span>
              )}
            </div>

            <div className="flex gap-1 overflow-x-auto rounded-xl bg-panel-2 p-1 [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="Flight">
              {tabs.map(([t, label]) => (
                <button
                  key={t}
                  role="tab"
                  aria-selected={tab === t}
                  onClick={() => setTab(t)}
                  className={`flex-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[12px] ${tab === t ? "bg-panel-3 text-text" : "text-muted hover:text-text"}`}
                >
                  {label}
                </button>
              ))}
            </div>

            {tab === "overview" && (
            <>
            {/* Times */}
            <div className="grid grid-cols-2 gap-2">
              <div className="tile px-4 py-1.5 text-body">
                <div className="label pb-0.5 pt-2">Departure</div>
                {line("Scheduled", hhmm(f.scheduled_out_at))}
                {line("Off block", hhmm(f.block_off_at))}
              </div>
              <div className="tile px-4 py-1.5 text-body">
                <div className="label pb-0.5 pt-2">Arrival</div>
                {line("Scheduled", hhmm(f.scheduled_in_at))}
                {arrivalTime ? line("On block", hhmm(arrivalTime)) : line("Estimated", hhmm(eta))}
              </div>
            </div>

            {/* Details */}
            <div>
              <div className="mb-2 px-1 text-body font-medium">Details</div>
              <div className="tile px-4 py-1 text-body">
                {line("Aircraft", f.aircraft_title || f.aircraft_icao || "Unknown", false)}
                {f.registration && line("Registration", f.registration)}
                {line("Simulator", SIM_LABEL[f.sim] ?? f.sim, false)}
                {live ? (
                  <>
                    {line("Ground speed", `${fmtSpeed(f.ground_speed_kt)}`)}
                    {line("Altitude", `${fmtAlt(f.altitude_ft)}`)}
                  </>
                ) : (
                  <>
                    {line("Air time", formatDuration(minutesBetween(f.takeoff_at, f.landing_at)))}
                    {line("Max altitude", `${fmtAlt(f.max_altitude_ft)}`)}
                  </>
                )}
                {f.fuel_used_kg !== null && line("Fuel used", `${fmtWeight(f.fuel_used_kg)}`)}
              </div>
            </div>
            </>
            )}

            {tab === "landing" && hasLanding && (
              <div>
                <div className="mb-2 flex items-baseline justify-between px-1 text-body">
                  <span className="font-medium">Landing</span>
                  <span className="text-muted">{r.label}</span>
                </div>
                <div className="tile grid grid-cols-3 gap-y-3 px-4 py-3.5">
                  {[
                    ["Rate", <LandingRate key="r" fpm={f.landing_rate_fpm} />],
                    ["G-force", `${f.landing_g ?? "-"} G`],
                    ["Speed", `${fmtSpeed(f.landing_speed_kt)}`],
                    ["Pitch", `${f.landing_pitch_deg ?? "-"}°`],
                    ["Bank", `${f.landing_bank_deg ?? "-"}°`],
                    ["Bounces", f.bounces],
                  ].map(([label, value]) => (
                    <div key={label as string}>
                      <div className="label">{label}</div>
                      <div className="tabular mt-0.5 text-body">{value}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {tab === "route" && !f.planned_route && timeline.length === 0 && <Empty title="No filed route or events for this flight." />}

            {tab === "route" && f.planned_route && (
              <div>
                <div className="mb-2 flex items-baseline justify-between px-1 text-body">
                  <span className="font-medium">Filed route</span>
                  <span className="tabular text-[12px] text-muted">{fmtDist(f.planned_distance_nm)}</span>
                </div>
                <div className="tile selectable px-4 py-3 font-mono text-[12px] leading-relaxed text-text">{f.planned_route}</div>
              </div>
            )}

            {tab === "route" && timeline.length > 0 && (
              <div>
                <div className="mb-2 px-1 text-body font-medium">Timeline</div>
                <ol className="tile px-4 py-1 text-body">
                  {timeline.map((e) => (
                    <li key={e.id} className="flex items-center justify-between gap-2 py-2 [&+&]:border-t [&+&]:border-hair">
                      <span className="flex items-center gap-2.5">
                        <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                        {EVENT_LABEL[e.type]}
                        {e.type === "touchdown" && <LandingRate fpm={e.data.verticalSpeedFpm as number} />}
                        {e.data?.estimated === true && (
                          <span className="text-[12px] text-muted" title="Not tracked at that moment: worked out from the position before and after">
                            estimated
                          </span>
                        )}
                      </span>
                      <span className="tabular text-muted">{formatTimeUtc(e.occurred_at)}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {/* Kept mounted so a photo opened from the map still shows. */}
            <div hidden={tab !== "photos"}>
              <MediaGallery flightId={f.id} userId={f.user_id} isOwner={mine} positions={positions} openId={openMedia} onOpen={setOpenMedia} bannerId={f.banner_media_id ?? null} />
            </div>
            {tab === "notes" && mine && <OwnerTools flight={f} />}
          </div>
        </Panel>
      </PanelStack>
      {positions.length > 1 && cursor !== null && <ProfileChart positions={positions} events={events} cursor={cursor} setCursor={setCursor} chase={chase} setChase={setChase} />}
    </>
  );
}
