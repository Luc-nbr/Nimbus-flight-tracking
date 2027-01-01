export type FlightStatus = "active" | "completed" | "aborted";
export type FlightPhase =
  | "preflight"
  | "taxi_out"
  | "takeoff"
  | "climb"
  | "cruise"
  | "descent"
  | "approach"
  | "landing"
  | "taxi_in"
  | "arrived";

export interface Profile {
  id: string;
  username: string;
  display_name: string | null;
  bio: string | null;
  avatar_url: string | null;
  home_airport: string | null;
  simbrief_username: string | null;
  vatsim_cid?: string | null;
  ivao_vid?: string | null;
  /** New account from Google / Discord: the pilot still confirms their pilot name. */
  needs_setup?: boolean;
  /** Other pilots see the flights; null: not answered yet, so they do not. */
  share_flights?: boolean | null;
  is_public: boolean;
  created_at: string;
}

export interface Flight {
  id: string;
  user_id: string;
  status: FlightStatus;
  is_public: boolean;
  sim: "msfs" | "xplane" | "replay" | "other";
  aircraft_title: string | null;
  aircraft_icao: string | null;
  callsign: string | null;
  flight_number: string | null;
  registration: string | null;
  departure_icao: string | null;
  arrival_icao: string | null;
  planned_departure_icao: string | null;
  planned_arrival_icao: string | null;
  planned_route: string | null;
  planned_distance_nm: number | null;
  planned_path: [number, number][] | null;
  planned_cruise_ft?: number | null;
  planned_toc_nm?: number | null;
  planned_tod_nm?: number | null;
  scheduled_out_at: string | null;
  scheduled_in_at: string | null;
  started_at: string;
  block_off_at: string | null;
  takeoff_at: string | null;
  landing_at: string | null;
  block_on_at: string | null;
  ended_at: string | null;
  /** The simulator was paused this long since leaving the gate; not part of the flight time. */
  paused_seconds?: number;
  /** The part of it in the air. */
  paused_air_seconds?: number;
  /** Paused right now, since when. */
  paused_since?: string | null;
  distance_nm: number;
  max_altitude_ft: number;
  fuel_used_kg: number | null;
  landing_rate_fpm: number | null;
  landing_g: number | null;
  landing_pitch_deg: number | null;
  landing_bank_deg: number | null;
  landing_speed_kt: number | null;
  bounces: number;
  phase: FlightPhase;
  latitude: number | null;
  longitude: number | null;
  altitude_ft: number | null;
  heading_deg: number | null;
  ground_speed_kt: number | null;
  vertical_speed_fpm: number | null;
  last_update_at: string;
  notes: string | null;
  /** A screenshot of this flight shown as its banner. */
  banner_media_id?: string | null;
  created_at: string;
}

export type FlightWithPilot = Flight & {
  pilot: Pick<Profile, "username" | "display_name" | "avatar_url"> | null;
};

export interface Position {
  recorded_at: string;
  latitude: number;
  longitude: number;
  altitude_ft: number;
  altitude_agl_ft: number | null;
  ground_speed_kt: number | null;
  indicated_airspeed_kt: number | null;
  vertical_speed_fpm: number | null;
  heading_deg: number | null;
  on_ground: boolean;
  phase: FlightPhase | null;
}

export interface FlightEvent {
  id: number;
  occurred_at: string;
  type: string;
  data: Record<string, unknown>;
  latitude: number | null;
  longitude: number | null;
}

export interface PilotStats {
  flights: number;
  flight_minutes: number;
  distance_nm: number;
  avg_landing_rate_fpm: number | null;
  best_landing_rate_fpm: number | null;
  airports_visited: number;
  aircraft_types: number;
  longest_flight_nm: number;
}
