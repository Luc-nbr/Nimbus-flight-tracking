import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { BASE_MAPS, type BaseMap } from "./map";

/** A pilot on an online network or in the simulator, normalised for the map. */
export interface TrafficTarget {
  id: string;
  source: "vatsim" | "ivao" | "ai";
  callsign: string;
  latitude: number;
  longitude: number;
  altitudeFt: number;
  groundSpeedKt: number;
  headingDeg: number;
  departure: string | null;
  arrival: string | null;
  aircraft: string | null;
  pilotName: string | null;
  /** Everything else the network shares about the flight (all optional). */
  details?: TrafficDetails;
}

export interface TrafficDetails {
  /** VATSIM CID or IVAO VID. */
  memberId?: string;
  /** Full aircraft description, e.g. "B738/M-SDE2E3FGHIRWXY/LB1" or "Boeing 737-800". */
  aircraftFull?: string | null;
  flightRules?: string | null;
  /** Filed cruise level as filed (FL350, 35000, F350). */
  cruise?: string | null;
  cruiseTas?: string | null;
  alternate?: string | null;
  route?: string | null;
  remarks?: string | null;
  squawk?: string | null;
  /** Filed departure time, HHMM UTC. */
  depTime?: string | null;
  /** Filed time en route, HHMM. */
  enroute?: string | null;
  /** Online since (ISO). */
  online?: string | null;
  onGround?: boolean | null;
  /** IVAO's own phase, e.g. "En Route", "Boarding". */
  state?: string | null;
  server?: string | null;
  simulator?: string | null;
}

const VATSIM_URL = "https://data.vatsim.net/v3/vatsim-data.json";
const IVAO_URL = "https://api.ivao.aero/v2/tracker/whazzup";

interface VatsimPilot {
  cid: number;
  name: string;
  callsign: string;
  server?: string;
  latitude: number;
  longitude: number;
  altitude: number;
  groundspeed: number;
  heading: number;
  transponder?: string;
  logon_time?: string;
  flight_plan: {
    flight_rules?: string;
    aircraft?: string;
    aircraft_faa?: string;
    aircraft_short: string;
    departure: string;
    arrival: string;
    alternate?: string;
    cruise_tas?: string;
    altitude?: string;
    deptime?: string;
    enroute_time?: string;
    remarks?: string;
    route?: string;
  } | null;
}

interface IvaoPilot {
  id: number;
  userId?: number;
  callsign: string;
  serverId?: string;
  createdAt?: string;
  lastTrack: { latitude: number; longitude: number; altitude: number; groundSpeed: number; heading: number; onGround?: boolean; state?: string; transponder?: number } | null;
  flightPlan: {
    departureId: string | null;
    arrivalId: string | null;
    alternativeId?: string | null;
    aircraftId: string | null;
    aircraft?: { model?: string; icaoCode?: string } | null;
    flightRules?: string | null;
    level?: string | null;
    speed?: string | null;
    route?: string | null;
    remarks?: string | null;
    departureTime?: number | null;
    eet?: number | null;
  } | null;
  pilotSession?: { simulatorId?: string } | null;
}

const hhmm = (secs: number | null | undefined) => (secs == null ? null : `${String(Math.floor(secs / 3600)).padStart(2, "0")}${String(Math.floor((secs % 3600) / 60)).padStart(2, "0")}`);
const blank = (s: string | null | undefined) => (s && s.trim() && s.trim() !== "0000" ? s.trim() : null);

export function parseVatsim(data: { pilots: VatsimPilot[] }): TrafficTarget[] {
  return data.pilots.map((p) => {
    const fp = p.flight_plan;
    return {
      id: `vatsim-${p.cid}`,
      source: "vatsim",
      callsign: p.callsign,
      latitude: p.latitude,
      longitude: p.longitude,
      altitudeFt: p.altitude,
      groundSpeedKt: p.groundspeed,
      headingDeg: p.heading,
      departure: fp?.departure || null,
      arrival: fp?.arrival || null,
      aircraft: fp?.aircraft_short || null,
      pilotName: p.name,
      details: {
        memberId: String(p.cid),
        aircraftFull: blank(fp?.aircraft_faa) ?? blank(fp?.aircraft),
        flightRules: fp?.flight_rules === "I" ? "IFR" : fp?.flight_rules === "V" ? "VFR" : blank(fp?.flight_rules),
        cruise: blank(fp?.altitude),
        cruiseTas: blank(fp?.cruise_tas),
        alternate: blank(fp?.alternate),
        route: blank(fp?.route),
        remarks: blank(fp?.remarks),
        squawk: blank(p.transponder),
        depTime: blank(fp?.deptime),
        enroute: blank(fp?.enroute_time),
        online: p.logon_time ?? null,
        server: p.server ?? null,
      },
    };
  });
}

export function parseIvao(data: { clients: { pilots: IvaoPilot[] } }): TrafficTarget[] {
  return data.clients.pilots
    .filter((p) => p.lastTrack)
    .map((p) => {
      const fp = p.flightPlan;
      const t = p.lastTrack!;
      return {
        id: `ivao-${p.id}`,
        source: "ivao",
        callsign: p.callsign,
        latitude: t.latitude,
        longitude: t.longitude,
        altitudeFt: t.altitude,
        groundSpeedKt: t.groundSpeed,
        headingDeg: t.heading,
        departure: fp?.departureId ?? null,
        arrival: fp?.arrivalId ?? null,
        aircraft: fp?.aircraftId ?? null,
        pilotName: null,
        details: {
          memberId: p.userId != null ? String(p.userId) : undefined,
          aircraftFull: fp?.aircraft?.model ?? null,
          flightRules: fp?.flightRules === "I" ? "IFR" : fp?.flightRules === "V" ? "VFR" : blank(fp?.flightRules),
          cruise: blank(fp?.level),
          cruiseTas: blank(fp?.speed),
          alternate: blank(fp?.alternativeId),
          route: blank(fp?.route),
          remarks: blank(fp?.remarks),
          squawk: t.transponder != null ? String(t.transponder).padStart(4, "0") : null,
          depTime: hhmm(fp?.departureTime),
          enroute: hhmm(fp?.eet),
          online: p.createdAt ?? null,
          onGround: t.onGround ?? null,
          state: t.state ?? null,
          server: p.serverId ?? null,
          simulator: p.pilotSession?.simulatorId ?? null,
        },
      };
    });
}

/**
 * The raw VATSIM or IVAO feed. One fetch serves every reader (traffic on the
 * map, ATIS and controllers at airports), each picking its part with `select`.
 */
export function useNetworkFeed<T>(source: "vatsim" | "ivao", enabled: boolean, select: (json: never) => T, refetchMs = 15_000) {
  return useQuery({
    queryKey: ["network-feed", source],
    enabled,
    refetchInterval: enabled ? refetchMs : false,
    staleTime: 10_000,
    queryFn: async () => {
      const res = await fetch(source === "vatsim" ? VATSIM_URL : IVAO_URL);
      if (!res.ok) throw new Error(`${source.toUpperCase()} feed: HTTP ${res.status}`);
      return (await res.json()) as unknown;
    },
    select: select as (json: unknown) => T,
  });
}

/** VATSIM or IVAO traffic, refreshed every 15 s (the feeds' own update rate) while enabled. */
export function useNetworkTraffic(source: "vatsim" | "ivao", enabled: boolean) {
  return useNetworkFeed(source, enabled, source === "vatsim" ? parseVatsim : parseIvao);
}

/** Map layer switches, remembered on this computer. */
export interface LayerSettings {
  nimbus: boolean;
  vatsim: boolean;
  ivao: boolean;
  ai: boolean;
  /** The 3D view: the globe, with terrain and the flight path at altitude. Off: the flat 2D chart. */
  terrain3d: boolean;
  basemap: BaseMap;
  /** Night side shaded, with the terminator and the sun (map/DayNight). */
  dayNight: boolean;
}

const KEY = "nimbus.layers";
const RESTYLE_KEY = "kronos.restyle.map";
const DEFAULTS: LayerSettings = { nimbus: true, vatsim: false, ivao: false, ai: true, terrain3d: false, basemap: "satellite", dayNight: true };

function load(): LayerSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<LayerSettings> & { satellite?: boolean };
    const merged = { ...DEFAULTS, ...stored };
    // Earlier versions only had a satellite on/off switch.
    if (!stored.basemap && stored.satellite === false) merged.basemap = "dark";
    if (!BASE_MAPS.some((b) => b.id === merged.basemap)) merged.basemap = DEFAULTS.basemap;
    delete (merged as { satellite?: boolean }).satellite;
    // The separate globe switch is gone: the 3D view is the globe now.
    delete (merged as { globe?: boolean }).globe;
    // The light-first restyle (December 2026): once, swap the dark chart for the light one.
    if (localStorage.getItem(RESTYLE_KEY) !== "1") {
      localStorage.setItem(RESTYLE_KEY, "1");
      if (merged.basemap === "dark") {
        merged.basemap = "light";
        localStorage.setItem(KEY, JSON.stringify(merged));
      }
    }
    return merged;
  } catch {
    return DEFAULTS;
  }
}

let layers = load();
const subs = new Set<() => void>();

export function setLayer<K extends keyof LayerSettings>(key: K, value: LayerSettings[K]) {
  layers = { ...layers, [key]: value };
  try {
    localStorage.setItem(KEY, JSON.stringify(layers));
  } catch {
    /* storage unavailable: keep in memory */
  }
  subs.forEach((f) => f());
}

/** The layer switches in use now. */
export const getLayers = () => layers;

export function useLayers(): LayerSettings {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => layers,
  );
}

/** "updated 12 s ago" / stale after 60 s, per the design system's live-data rule. */
export function ageLabel(at: number | null | undefined, now = Date.now()): { text: string; stale: boolean } {
  if (!at) return { text: "no data", stale: true };
  const s = Math.max(0, Math.round((now - at) / 1000));
  return { text: s < 5 ? "just updated" : s < 120 ? `updated ${s} s ago` : `updated ${Math.round(s / 60)} min ago`, stale: s > 60 };
}
