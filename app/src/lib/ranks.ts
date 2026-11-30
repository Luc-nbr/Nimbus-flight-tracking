import { useQuery } from "@tanstack/react-query";
import { LIST_COLUMNS } from "./queries";
import { supabase } from "./supabase";
import type { FlightWithPilot } from "./types";

/** Rank at one airport, by the number of completed flights from or to it. */
export const AIRPORT_RANKS = [
  { min: 1, name: "Newcomer" },
  { min: 3, name: "Visitor" },
  { min: 5, name: "Regular" },
  { min: 10, name: "Frequent Flyer" },
  { min: 20, name: "Local" },
  { min: 35, name: "Veteran" },
  { min: 50, name: "Hub Master" },
  { min: 100, name: "Legend" },
] as const;

export interface AirportRank {
  level: number; // 0 = not flown here yet, 1..8
  name: string;
  next: { name: string; needed: number } | null;
  /** 0..1 towards the next rank. */
  progress: number;
}

export function airportRank(flights: number): AirportRank {
  let i = -1;
  for (let k = 0; k < AIRPORT_RANKS.length; k++) if (flights >= AIRPORT_RANKS[k].min) i = k;
  const cur = i >= 0 ? AIRPORT_RANKS[i] : null;
  const nxt = AIRPORT_RANKS[i + 1] ?? null;
  const from = cur?.min ?? 0;
  return {
    level: i + 1,
    name: cur?.name ?? "Not flown here yet",
    next: nxt ? { name: nxt.name, needed: nxt.min - flights } : null,
    progress: nxt ? (flights - from) / (nxt.min - from) : 1,
  };
}

/** Your flights from or to one airport, newest first. */
export function useMyAirportFlights(userId: string | undefined, icao: string) {
  return useQuery({
    queryKey: ["airport-flights", userId, icao],
    enabled: Boolean(userId && icao),
    queryFn: async () => {
      const code = icao.replace(/[^A-Z0-9]/gi, "");
      const { data, error } = await supabase
        .from("flights")
        .select(LIST_COLUMNS)
        .eq("user_id", userId!)
        .or(`departure_icao.eq.${code},arrival_icao.eq.${code},planned_arrival_icao.eq.${code}`)
        .order("started_at", { ascending: false })
        .limit(500);
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as FlightWithPilot[];
    },
  });
}
