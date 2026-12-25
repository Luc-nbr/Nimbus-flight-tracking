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
  /** "timetable": not live, but usual at this hour from earlier days. */
  source: "aerodatabox" | "airlabs" | "opensky" | "timetable";
}

export interface SourceState {
  configured: boolean;
  /** Not used for this airport. */
  idle?: boolean;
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

/**
 * The number on the ticket. The live source lists KLM Cityhopper under its own
 * code (WA1659), but those flights are sold and flown as KLM: KL1659, KLM1659.
 */
const asSold = (f: BoardFlight): BoardFlight => ({
  ...f,
  number: f.number?.replace(/^WA(?=\s?\d)/i, "KL") ?? null,
  callsign: f.callsign?.replace(/^KLC(?=\d)/i, "KLM") ?? null,
});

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
      const b = data!;
      return {
        ...b,
        departures: b.departures.map(asSold),
        arrivals: b.arrivals.map(asSold),
        yesterday: { departures: b.yesterday.departures.map(asSold), arrivals: b.yesterday.arrivals.map(asSold) },
      };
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
  Usual: "text-muted",
};

export function statusTone(status: string | null): string {
  return (status && STATUS_TONE[status]) || "text-text";
}

export function statusLabel(status: string | null): string {
  if (!status || status === "Unknown") return "Scheduled";
  if (status === "Usual") return "Usual time";
  return status.replace(/([a-z])([A-Z])/g, "$1 $2");
}
