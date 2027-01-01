import type { RealtimeChannel } from "@supabase/supabase-js";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { toMs } from "./schedule";
import { supabase } from "./supabase";
import { hasTracker, showFlight, tracker, useTrackerStatus, type FlightPlan, type SimSample } from "./tracker";
import type { Flight } from "./types";

/**
 * On the web: the flight you are in, as the desktop app on your PC reports it
 * (a row in the database, about every 3 seconds). It is handed on as if there
 * were a tracker here, once a second and with the aircraft moving in between,
 * so the map, the title bar and the camera work as in the desktop app.
 */

/** No news for this long: the page says so. */
const QUIET_MS = 20_000;
/** And for this long: the simulator, the PC or its connection is away. */
const AWAY_MS = 90_000;
/** Ask again when nothing came by itself. */
const ASK_FLYING_MS = 12_000;
const ASK_IDLE_MS = 45_000;
/** How far the aircraft moves on at its own speed when the next report is late. */
const BEYOND_MS = 10_000;

export type Contact = "live" | "quiet" | "away";

interface Where {
  lat: number;
  lon: number;
  alt: number;
  heading: number;
  speed: number;
  climb: number;
}

const turn = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;

let user: string | null = null;
let simbrief: string | null = null;
let row: Flight | null = null;
/** Whether the first answer is in: until then nobody knows if you are flying. */
let known = false;
/** When the last report was made, on the clock of this device. */
let seen = 0;
/** This clock minus the one of the database. */
let skew: number | null = null;
let asked = 0;
/** Counts the questions: an answer to an old one does not count. */
let question = 0;

/** The aircraft glides from where it was shown to where it was reported. */
let from: Where | null = null;
let to: Where | null = null;
let at = 0;
let gap = 3000;

/** From the last recorded position: how high the ground is there. */
let ground: { flight: string; ft: number; ias: number | null } | null = null;
let groundAt = 0;
/** The waypoints and runways of the plan, which are not in the flight itself. */
let details: { flight: string; plan: FlightPlan | null } | null = null;

const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());

function shown(now: number): Where | null {
  if (!from || !to) return to;
  const [a, b] = [from, to];
  const moving = b.speed > 3 && !row?.paused_since;
  const t = Math.min((now - at) / gap, moving ? 1 + BEYOND_MS / gap : 1);
  const mix = (x: number, y: number, k = t) => x + (y - x) * k;
  const still = Math.min(t, 1);
  return {
    lat: mix(a.lat, b.lat),
    lon: turn(a.lon + turn(b.lon - a.lon) * t),
    alt: mix(a.alt, b.alt, still),
    heading: (a.heading + turn(b.heading - a.heading) * still + 360) % 360,
    speed: mix(a.speed, b.speed, still),
    climb: mix(a.climb, b.climb, still),
  };
}

function plan(f: Flight): FlightPlan | null {
  const destination = f.planned_arrival_icao;
  const origin = f.planned_departure_icao ?? f.departure_icao;
  if (!destination || !origin) return null;
  const more = details?.flight === f.id ? details.plan : null;
  const seconds = (iso: string | null) => (iso ? Date.parse(iso) / 1000 : null);
  return {
    // Of the plan on SimBrief only what the flight does not have itself.
    ...(more && more.origin === origin && more.destination === destination && more.route === f.planned_route ? more : null),
    origin,
    destination,
    callsign: f.callsign,
    flightNumber: f.flight_number,
    aircraftIcao: f.aircraft_icao,
    registration: f.registration,
    route: f.planned_route,
    distanceNm: f.planned_distance_nm,
    schedOut: seconds(f.scheduled_out_at),
    schedIn: seconds(f.scheduled_in_at),
    path: f.planned_path ?? [],
    cruiseAltitudeFt: f.planned_cruise_ft ?? null,
    tocNm: f.planned_toc_nm ?? null,
    todNm: f.planned_tod_nm ?? null,
  };
}

const ON_GROUND = new Set(["preflight", "taxi_out", "taxi_in", "arrived"]);

function sample(f: Flight, w: Where, now: number): SimSample {
  const onGround = ON_GROUND.has(f.phase);
  return {
    time: now,
    latitude: w.lat,
    longitude: w.lon,
    altitudeFt: w.alt,
    altitudeAglFt: onGround ? 0 : Math.max(0, w.alt - (ground?.flight === f.id ? ground.ft : 0)),
    groundSpeedKt: w.speed,
    indicatedAirspeedKt: ground?.flight === f.id ? (ground.ias ?? 0) : 0,
    verticalSpeedFpm: w.climb,
    headingDeg: w.heading,
    onGround,
    parkingBrake: false,
    enginesRunning: true,
    fuelKg: null,
  };
}

export const contactAt = (now: number): Contact => (now - seen > AWAY_MS ? "away" : now - seen > QUIET_MS ? "quiet" : "live");

function show() {
  if (!row) return showFlight(null);
  const f = row;
  const now = Date.now();
  const w = shown(now);
  const x = w && sample(f, w, now);
  showFlight({
    sim: null,
    simDescription: null,
    aircraft: { title: f.aircraft_title ?? f.aircraft_icao ?? "", icao: f.aircraft_icao, callsign: f.callsign },
    sample: x,
    flight: {
      id: f.id,
      summary: {
        status: f.status,
        phase: f.phase,
        startedAt: Date.parse(f.started_at),
        blockOffAt: toMs(f.block_off_at),
        takeoffAt: toMs(f.takeoff_at),
        landingAt: toMs(f.landing_at),
        blockOnAt: toMs(f.block_on_at),
        endedAt: toMs(f.ended_at),
        distanceNm: f.distance_nm,
        maxAltitudeFt: f.max_altitude_ft,
        fuelUsedKg: f.fuel_used_kg,
        landingRateFpm: f.landing_rate_fpm,
        landingG: f.landing_g,
        bounces: f.bounces,
        pausedMs: (f.paused_seconds ?? 0) * 1000,
        pauseStartedAt: toMs(f.paused_since),
      },
      sample: x,
      departure: f.departure_icao,
      arrival: f.arrival_icao,
      plan: plan(f),
      pausedAt: contactAt(now) === "away" ? seen : null,
    },
    lastFlight: null,
    pendingUploads: 0,
    signedIn: true,
    demoRunning: f.sim === "replay",
    armedPlan: null,
    aiTraffic: [],
    aiTrafficAt: null,
    sayIntentions: null,
  });
}

/** News about the flight. `pushed`: it came by itself, so it is only just made. */
function take(next: Flight | null, pushed = false) {
  known = true;
  if (!next || next.status !== "active") {
    row = null;
    from = to = null;
    show();
    return tell();
  }
  const same = row?.id === next.id;
  if (same && row!.last_update_at === next.last_update_at && !pushed) return tell();
  const now = Date.now();
  const stamp = Date.parse(next.last_update_at);
  const off = now - stamp;
  // Never made in the future; and what is pushed was made a moment ago.
  if (off < 0 || pushed) skew = Math.min(skew ?? Infinity, off);
  if (!same) from = to = null;
  row = next;
  if (next.latitude !== null && next.longitude !== null) {
    const there: Where = {
      lat: next.latitude,
      lon: next.longitude,
      alt: next.altitude_ft ?? 0,
      heading: next.heading_deg ?? 0,
      speed: next.ground_speed_kt ?? 0,
      climb: next.vertical_speed_fpm ?? 0,
    };
    const was = shown(now);
    // The first report, or moved to another place: there at once.
    const near = was && Math.hypot(there.lat - was.lat, turn(there.lon - was.lon) * Math.cos((there.lat * Math.PI) / 180)) < 0.6;
    from = near ? was : there;
    to = there;
    gap = Math.max(1000, Math.min(25_000, now - at));
    at = now;
  }
  seen = Math.min(now, stamp + (skew ?? 0));
  show();
  tell();
  if (!same) void lookUp(next);
}

/** Waypoints, procedures and runways, when this flight flies the latest plan on SimBrief. */
async function lookUp(f: Flight) {
  if (!simbrief || !f.planned_arrival_icao || details?.flight === f.id) return;
  details = { flight: f.id, plan: null };
  try {
    const p = await tracker.fetchSimbrief(simbrief);
    if (details?.flight === f.id) details = { flight: f.id, plan: p };
    show();
  } catch {
    /* the route itself is in the flight */
  }
}

async function ask() {
  const id = user;
  if (!id) return;
  asked = Date.now();
  const mine = ++question;
  const { data, error } = await supabase.from("flights").select("*").eq("user_id", id).eq("status", "active").order("last_update_at", { ascending: false }).limit(1);
  // Offline: what is known stays, and the page says how old it is.
  if (error || user !== id || mine !== question) return;
  take((data?.[0] as Flight | undefined) ?? null);
}

async function askGround() {
  const f = row;
  if (!f) return;
  groundAt = Date.now();
  const { data } = await supabase
    .from("flight_positions")
    .select("altitude_ft, altitude_agl_ft, indicated_airspeed_kt")
    .eq("flight_id", f.id)
    .order("recorded_at", { ascending: false })
    .limit(1);
  const p = data?.[0];
  if (p && p.altitude_agl_ft !== null) ground = { flight: f.id, ft: p.altitude_ft - p.altitude_agl_ft, ias: p.indicated_airspeed_kt };
}

let opened = 0;

function start(id: string) {
  user = id;
  known = false;
  let channel: RealtimeChannel | null = supabase
    // A name of its own: the last one may still be closing.
    .channel(`own-flight-${++opened}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "flights", filter: `user_id=eq.${id}` }, (e) => {
      if (user !== id) return;
      if (e.eventType === "DELETE") {
        if (row && (e.old as { id?: string }).id === row.id) void ask();
        return;
      }
      const next = e.new as Flight;
      if (row && next.id === row.id) {
        question++; // an answer still on its way is older than this
        // Large columns that did not change are left out.
        const kept = { planned_path: next.planned_path ?? row.planned_path, planned_route: next.planned_route ?? row.planned_route };
        take({ ...row, ...next, ...kept }, true);
        if (next.status !== "active") void ask();
      } else if (next.status === "active") void ask();
    })
    .subscribe();
  void ask();
  let was: Contact = "live";
  const beat = setInterval(() => {
    if (document.hidden) return;
    const now = Date.now();
    if (now - Math.max(asked, row ? at : 0) > (row ? ASK_FLYING_MS : ASK_IDLE_MS)) void ask();
    if (!row) return;
    if (now - groundAt > 15_000) void askGround();
    // Without contact nothing moves: shown once more, as it was left.
    const contact = contactAt(now);
    if (contact !== "away" || was !== "away") show();
    was = contact;
  }, 1000);
  // Back to this tab, or out of the pocket: at once where the flight is now.
  const back = () => void (!document.hidden && ask());
  document.addEventListener("visibilitychange", back);
  window.addEventListener("online", back);
  return () => {
    clearInterval(beat);
    document.removeEventListener("visibilitychange", back);
    window.removeEventListener("online", back);
    if (channel) void supabase.removeChannel(channel);
    channel = null;
    user = null;
    row = null;
    from = to = null;
    known = false;
    show();
  };
}

/** Follow your flight for as long as you are signed in (web only). Once, in the shell. */
export function useLiveFlight(userId: string | undefined, simbriefUsername: string | null | undefined) {
  const qc = useQueryClient();
  useEffect(() => {
    simbrief = simbriefUsername ?? null;
    if (row) void lookUp(row);
  }, [simbriefUsername]);
  useEffect(() => (hasTracker || !userId ? undefined : start(userId)), [userId]);
  // A flight that begins or ends changes the logbook.
  const flight = useTrackerStatus()?.flight?.id ?? null;
  useEffect(() => {
    if (!hasTracker) void qc.invalidateQueries({ queryKey: ["flights"] });
  }, [qc, flight]);
}

const watch = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};
/** Whether it is known by now if you are flying. */
export const useLiveKnown = () => useSyncExternalStore(watch, () => known);
/** When the last report was made, on this device's clock. */
export const lastSeen = () => seen;
