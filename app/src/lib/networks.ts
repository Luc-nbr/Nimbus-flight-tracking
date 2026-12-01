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
}

const VATSIM_URL = "https://data.vatsim.net/v3/vatsim-data.json";
const IVAO_URL = "https://api.ivao.aero/v2/tracker/whazzup";

interface VatsimPilot {
  cid: number;
  name: string;
  callsign: string;
  latitude: number;
  longitude: number;
  altitude: number;
  groundspeed: number;
  heading: number;
  flight_plan: { departure: string; arrival: string; aircraft_short: string } | null;
}

interface IvaoPilot {
  id: number;
  callsign: string;
  lastTrack: { latitude: number; longitude: number; altitude: number; groundSpeed: number; heading: number } | null;
  flightPlan: { departureId: string | null; arrivalId: string | null; aircraftId: string | null } | null;
}

export function parseVatsim(data: { pilots: VatsimPilot[] }): TrafficTarget[] {
  return data.pilots.map((p) => ({
    id: `vatsim-${p.cid}`,
    source: "vatsim",
    callsign: p.callsign,
    latitude: p.latitude,
    longitude: p.longitude,
    altitudeFt: p.altitude,
    groundSpeedKt: p.groundspeed,
    headingDeg: p.heading,
    departure: p.flight_plan?.departure || null,
    arrival: p.flight_plan?.arrival || null,
    aircraft: p.flight_plan?.aircraft_short || null,
    pilotName: p.name,
  }));
}

export function parseIvao(data: { clients: { pilots: IvaoPilot[] } }): TrafficTarget[] {
  return data.clients.pilots
    .filter((p) => p.lastTrack)
    .map((p) => ({
      id: `ivao-${p.id}`,
      source: "ivao",
      callsign: p.callsign,
      latitude: p.lastTrack!.latitude,
      longitude: p.lastTrack!.longitude,
      altitudeFt: p.lastTrack!.altitude,
      groundSpeedKt: p.lastTrack!.groundSpeed,
      headingDeg: p.lastTrack!.heading,
      departure: p.flightPlan?.departureId ?? null,
      arrival: p.flightPlan?.arrivalId ?? null,
      aircraft: p.flightPlan?.aircraftId ?? null,
      pilotName: null,
    }));
}

/** VATSIM or IVAO traffic, refreshed every 15 s (the feeds' own update rate) while enabled. */
export function useNetworkTraffic(source: "vatsim" | "ivao", enabled: boolean) {
  return useQuery({
    queryKey: ["network", source],
    enabled,
    refetchInterval: enabled ? 15_000 : false,
    staleTime: 10_000,
    queryFn: async () => {
      const res = await fetch(source === "vatsim" ? VATSIM_URL : IVAO_URL);
      if (!res.ok) throw new Error(`${source.toUpperCase()} feed: HTTP ${res.status}`);
      const json = await res.json();
      return source === "vatsim" ? parseVatsim(json) : parseIvao(json);
    },
  });
}

/** Map layer switches, remembered on this computer. */
export interface LayerSettings {
  nimbus: boolean;
  vatsim: boolean;
  ivao: boolean;
  ai: boolean;
  terrain3d: boolean;
  basemap: BaseMap;
}

const KEY = "nimbus.layers";
const DEFAULTS: LayerSettings = { nimbus: true, vatsim: false, ivao: false, ai: true, terrain3d: false, basemap: "satellite" };

function load(): LayerSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<LayerSettings> & { satellite?: boolean };
    const merged = { ...DEFAULTS, ...stored };
    // Earlier versions only had a satellite on/off switch.
    if (!stored.basemap && stored.satellite === false) merged.basemap = "dark";
    if (!BASE_MAPS.some((b) => b.id === merged.basemap)) merged.basemap = DEFAULTS.basemap;
    delete (merged as { satellite?: boolean }).satellite;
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
