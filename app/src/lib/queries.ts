import type { RealtimeChannel } from "@supabase/supabase-js";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { supabase } from "./supabase";
import type { Flight, FlightEvent, FlightWithPilot, PilotStats, Position, Profile } from "./types";

export const PILOT = "pilot:profiles!flights_user_id_fkey(username, display_name, avatar_url)";
/** Columns for flight lists (no heavy planned path). */
export const LIST_COLUMNS =
  "id, user_id, status, is_public, sim, aircraft_title, aircraft_icao, callsign, flight_number, registration, departure_icao, arrival_icao, planned_departure_icao, planned_arrival_icao, planned_distance_nm, scheduled_out_at, scheduled_in_at, started_at, block_off_at, block_on_at, ended_at, paused_seconds, paused_since, takeoff_at, landing_at, distance_nm, max_altitude_ft, landing_rate_fpm, landing_g, bounces, phase, last_update_at, created_at";

export interface Airport {
  ident: string;
  name: string;
  type: string;
  latitude: number;
  longitude: number;
  municipality: string | null;
  iso_country: string | null;
  iata_code: string | null;
}

async function must<T>(p: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(error.message);
  return data as T;
}

/** All flights of one pilot (paged past PostgREST's 1000-row limit). */
export function usePilotFlights(userId: string | undefined) {
  return useQuery({
    queryKey: ["flights", userId],
    enabled: Boolean(userId),
    queryFn: async () => {
      const out: FlightWithPilot[] = [];
      for (let from = 0; ; from += 1000) {
        const rows = await must(
          supabase.from("flights").select(LIST_COLUMNS).eq("user_id", userId!).order("started_at", { ascending: false }).range(from, from + 999),
        );
        out.push(...(rows as unknown as FlightWithPilot[]));
        if ((rows as unknown[]).length < 1000) break;
      }
      return out;
    },
  });
}

export function useFlight(id: string | undefined) {
  return useQuery({
    queryKey: ["flight", id],
    enabled: Boolean(id),
    // In progress: it stays up to date while you watch it.
    refetchInterval: (q) => (q.state.data?.status === "active" ? 6_000 : false),
    queryFn: async () => (await must(supabase.from("flights").select(`*, ${PILOT}`).eq("id", id!).single())) as unknown as FlightWithPilot,
  });
}

/** Every recorded position of a flight, oldest first (paged past the 1000-row limit). `after`: only the newer ones. */
export async function loadPositions(id: string, after?: string): Promise<Position[]> {
  const out: Position[] = [];
  for (let from = 0; ; from += 1000) {
    let ask = supabase
      .from("flight_positions")
      .select("recorded_at, latitude, longitude, altitude_ft, altitude_agl_ft, ground_speed_kt, indicated_airspeed_kt, vertical_speed_fpm, heading_deg, on_ground, phase")
      .eq("flight_id", id);
    if (after) ask = ask.gt("recorded_at", after);
    const rows = await must(ask.order("recorded_at").range(from, from + 999));
    out.push(...(rows as Position[]));
    if ((rows as unknown[]).length < 1000) break;
  }
  return out;
}

export function usePositions(id: string | undefined, live = false) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ["positions", id],
    enabled: Boolean(id),
    refetchInterval: live ? 15_000 : false,
    queryFn: async () => {
      // A flight in progress only grows: hours of it are not fetched again every time.
      const had = live ? qc.getQueryData<Position[]>(["positions", id]) : undefined;
      if (!had?.length) return loadPositions(id!);
      const more = await loadPositions(id!, had[had.length - 1].recorded_at);
      return more.length ? [...had, ...more] : had;
    },
  });
}

export function useEvents(id: string | undefined, live = false) {
  return useQuery({
    queryKey: ["events", id],
    enabled: Boolean(id),
    refetchInterval: live ? 20_000 : false,
    queryFn: async () => (await must(supabase.from("flight_events").select("*").eq("flight_id", id!).order("occurred_at"))) as FlightEvent[],
  });
}

/** Airport records for a set of ICAO codes, keyed by ident. */
export function useAirports(idents: (string | null | undefined)[]) {
  const list = [...new Set(idents.filter((x): x is string => Boolean(x)))].sort();
  return useQuery({
    queryKey: ["airports", list.join(",")],
    enabled: list.length > 0,
    staleTime: Infinity,
    queryFn: async () => {
      const map = new Map<string, Airport>();
      for (let i = 0; i < list.length; i += 200) {
        const rows = await must(
          supabase.from("airports").select("ident, name, type, latitude, longitude, municipality, iso_country, iata_code").in("ident", list.slice(i, i + 200)),
        );
        for (const a of rows as Airport[]) map.set(a.ident, a);
      }
      return map;
    },
  });
}

export function usePilotStats(userId: string | undefined) {
  return useQuery({
    queryKey: ["stats", userId],
    enabled: Boolean(userId),
    queryFn: async () => (await must(supabase.rpc("pilot_stats", { pilot_id: userId! }).single())) as PilotStats,
  });
}

export function useProfileByName(username: string | undefined) {
  return useQuery({
    queryKey: ["pilot", username],
    enabled: Boolean(username),
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("*").eq("username", username!).maybeSingle();
      return (data as Profile | null) ?? null;
    },
  });
}

export interface LiveFlight
  extends Pick<
    Flight,
    | "id"
    | "user_id"
    | "callsign"
    | "flight_number"
    | "aircraft_icao"
    | "departure_icao"
    | "planned_arrival_icao"
    | "phase"
    | "latitude"
    | "longitude"
    | "altitude_ft"
    | "heading_deg"
    | "ground_speed_kt"
    | "vertical_speed_fpm"
    | "last_update_at"
    | "status"
  > {
  pilot: { username: string; display_name: string | null } | null;
}

const LIVE_COLUMNS =
  "id, user_id, callsign, flight_number, aircraft_icao, departure_icao, planned_arrival_icao, phase, latitude, longitude, altitude_ft, heading_deg, ground_speed_kt, vertical_speed_fpm, last_update_at, status, pilot:profiles!flights_user_id_fkey(username, display_name)";

/*
 * One connection for every screen that shows live traffic: the map and a
 * pilot's panel are open together, and Supabase refuses a second subscription
 * under the same name. Each connection gets a name of its own, since the last
 * one may still be closing when the next screen opens.
 */
let watching = 0;
let opened = 0;
let channel: RealtimeChannel | null = null;

function listenLive(qc: QueryClient) {
  watching++;
  channel ??= supabase
    .channel(`live-traffic-${++opened}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "flights" }, (payload) => {
      qc.setQueryData<LiveFlight[]>(["live"], (old = []) => {
        if (payload.eventType === "DELETE") return old.filter((f) => f.id !== (payload.old as { id: string }).id);
        const row = payload.new as LiveFlight;
        const rest = old.filter((f) => f.id !== row.id);
        if (row.status !== "active" || row.latitude === null) return rest;
        const existing = old.find((f) => f.id === row.id);
        if (!existing) void qc.invalidateQueries({ queryKey: ["live"] }); // fetch pilot name
        return [...rest, { ...row, pilot: existing?.pilot ?? null }];
      });
    })
    .subscribe();
  return () => {
    if (--watching > 0 || !channel) return;
    void supabase.removeChannel(channel);
    channel = null;
  };
}

/** Everyone flying right now, kept current with Supabase Realtime. */
export function useLiveTraffic() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: ["live"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const since = new Date(Date.now() - 5 * 60_000).toISOString();
      const rows = await must(
        supabase.from("flights").select(LIVE_COLUMNS).eq("status", "active").gte("last_update_at", since).not("latitude", "is", null),
      );
      return rows as unknown as LiveFlight[];
    },
  });

  useEffect(() => listenLive(qc), [qc]);

  return query;
}

export function useFollowing(userId: string | undefined) {
  return useQuery({
    queryKey: ["following", userId],
    enabled: Boolean(userId),
    queryFn: async () => ((await must(supabase.from("follows").select("followee_id").eq("follower_id", userId!))) as { followee_id: string }[]).map((r) => r.followee_id),
  });
}

export function useFollowCounts(userId: string | undefined) {
  return useQuery({
    queryKey: ["follow-counts", userId],
    enabled: Boolean(userId),
    queryFn: async () => {
      const [a, b] = await Promise.all([
        supabase.from("follows").select("*", { count: "exact", head: true }).eq("followee_id", userId!),
        supabase.from("follows").select("*", { count: "exact", head: true }).eq("follower_id", userId!),
      ]);
      return { followers: a.count ?? 0, following: b.count ?? 0 };
    },
  });
}
