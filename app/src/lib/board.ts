import { useQuery } from "@tanstack/react-query";
import { supabase } from "./supabase";

export interface BoardAirport {
  icao: string | null;
  iata: string | null;
  name: string | null;
  city: string | null;
}

export interface BoardFlight {
  number: string | null;
  callsign: string | null;
  airline: string | null;
  other: BoardAirport | null;
  scheduled: string | null;
  revised: string | null;
  actual: string | null;
  terminal: string | null;
  gate: string | null;
  checkIn: string | null;
  baggageBelt: string | null;
  aircraft: string | null;
  registration: string | null;
  status: string | null;
  isCargo: boolean;
  source: "aerodatabox" | "airlabs" | "opensky";
}

export interface SourceState {
  configured: boolean;
  ok: boolean;
  fetchedAt: string | null;
  error?: string;
}

export interface AirportBoard {
  icao: string;
  departures: BoardFlight[];
  arrivals: BoardFlight[];
  yesterday: { departures: BoardFlight[]; arrivals: BoardFlight[] };
  sources: { aerodatabox: SourceState; airlabs: SourceState; opensky: SourceState };
}

/** Real-world departures and arrivals via the airport-board edge function (cached server-side). */
export function useAirportBoard(icao: string | undefined) {
  return useQuery({
    queryKey: ["board", icao],
    enabled: Boolean(icao),
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke<AirportBoard>("airport-board", { body: { icao } });
      if (error) throw new Error(error.message);
      return data!;
    },
  });
}

const STATUS_TONE: Record<string, string> = {
  Boarding: "text-accent",
  GateClosed: "text-warn",
  Departed: "text-muted",
  EnRoute: "text-muted",
  Approaching: "text-accent",
  Arrived: "text-muted",
  Delayed: "text-warn",
  Canceled: "text-bad",
  CanceledUncertain: "text-bad",
  Diverted: "text-bad",
  CheckIn: "text-text",
  Expected: "text-text",
};

export function statusTone(status: string | null): string {
  return (status && STATUS_TONE[status]) || "text-text";
}

export function statusLabel(status: string | null): string {
  if (!status || status === "Unknown") return "Scheduled";
  return status.replace(/([a-z])([A-Z])/g, "$1 $2");
}
