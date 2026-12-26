// Every moment the cabin phase engine (omroep-core) can trigger; the ids match the Rust side.

export type PhaseGroup = "Ground" | "Flight" | "Arrival";

export interface PhaseDef {
  id: string;
  name: string;
  /** What sets it off. */
  trigger: string;
  group: PhaseGroup;
}

export const PHASES: PhaseDef[] = [
  { id: "boarding", name: "Boarding / welcome", trigger: "On connecting: on the ground, engines off", group: "Ground" },
  { id: "doors_closed", name: "Doors closed", trigger: "The main door (exit 1) closes", group: "Ground" },
  { id: "pushback", name: "Pushback", trigger: "Pushback starts (tug, or rolling back with the engines off)", group: "Ground" },
  { id: "engine_start", name: "Engine start", trigger: "The first engine runs", group: "Ground" },
  { id: "taxi_out", name: "Taxi out / safety demo", trigger: "Taxiing faster than 6 kt", group: "Ground" },
  { id: "before_takeoff", name: "Cabin crew, seats for take-off", trigger: "Strobe lights on while taxiing (lining up)", group: "Ground" },
  { id: "takeoff", name: "Take-off roll", trigger: "Ground speed above 40 kt", group: "Ground" },
  { id: "climb_10000", name: "Passing 10,000 ft (climb)", trigger: "Climbing through 10,000 ft", group: "Flight" },
  { id: "seatbelt_off", name: "Seatbelt sign off", trigger: "Seatbelt sign switched off in the air", group: "Flight" },
  { id: "cruise", name: "Cruise", trigger: "Level for 45 s above 2,500 ft AGL", group: "Flight" },
  { id: "top_of_descent", name: "Top of descent", trigger: "Descending faster than 700 ft/min for 15 s", group: "Flight" },
  { id: "seatbelt_on", name: "Seatbelt sign on", trigger: "Seatbelt sign switched on in the air", group: "Flight" },
  { id: "descent_10000", name: "Passing 10,000 ft (descent)", trigger: "Descending through 10,000 ft", group: "Flight" },
  { id: "approach", name: "Approach / cabin secure", trigger: "Gear down below 5,000 ft AGL (or below 2,500 ft)", group: "Flight" },
  { id: "landing", name: "Touchdown", trigger: "The wheels touch the runway", group: "Arrival" },
  { id: "taxi_in", name: "Welcome / taxi to the gate", trigger: "Below 30 kt after landing", group: "Arrival" },
  { id: "arrival", name: "At the gate", trigger: "All engines off after landing", group: "Arrival" },
];

/** Moments boarding music can end at; it also ends at every later one on the ground. */
export const MUSIC_ENDS = ["doors_closed", "pushback", "engine_start", "taxi_out"] as const;
export type MusicEnd = (typeof MUSIC_ENDS)[number];
/** Boarding music that ends at `end` has to stop at this moment. */
export function endsMusic(phase: string, end: MusicEnd): boolean {
  const at = (id: string) => PHASES.findIndex((p) => p.id === id);
  return at(phase) >= at(end) && at(phase) <= at("takeoff");
}

export const PHASE_GROUPS: PhaseGroup[] = ["Ground", "Flight", "Arrival"];

/** Cabin phase keys as the Rust side sends them, for the status line. */
export const CABIN_PHASE_LABEL: Record<string, string> = {
  unknown: "Waiting for the simulator",
  gate: "At the gate",
  pushback: "Pushback",
  engines: "Engines running",
  taxi_out: "Taxiing out",
  takeoff: "Take-off",
  climb: "Climb",
  cruise: "Cruise",
  descent: "Descent",
  approach: "Approach",
  rollout: "Rollout",
  taxi_in: "Taxiing in",
  arrived: "Arrived",
};

export type PlayMode = "random" | "sequence" | "all";

export type TimeSlot = "morning" | "afternoon" | "evening";

/** The parts of the day, from an hour up to the next one's. Evening runs through the night. */
export const TIME_SLOTS: { id: TimeSlot; label: string; from: number; hours: string }[] = [
  { id: "morning", label: "Morning", from: 5, hours: "05–12" },
  { id: "afternoon", label: "Afternoon", from: 12, hours: "12–18" },
  { id: "evening", label: "Evening", from: 18, hours: "18–05" },
];

/** The part of the day at a time in seconds after midnight. */
export function slotAt(seconds: number): TimeSlot {
  const h = (seconds / 3600) % 24;
  return h >= 5 && h < 12 ? "morning" : h >= 12 && h < 18 ? "afternoon" : "evening";
}

export interface PhaseConfig {
  enabled: boolean;
  /** Seconds to wait after the trigger. */
  delay: number;
  chime: boolean;
  mode: PlayMode;
  sounds: string[];
  seq: number;
  last?: string;
  /** A sound per part of the day; used instead of `sounds` once all three are filled in. */
  times?: Partial<Record<TimeSlot, string>>;
}

/** All three parts of the day have a sound: the local time picks one. */
export const byTime = (pc: PhaseConfig) => TIME_SLOTS.every((t) => pc.times?.[t.id]);
/** This announcement has something to play. */
export const phaseReady = (pc: PhaseConfig | undefined) => Boolean(pc && (pc.sounds.length || byTime(pc)));
/** Every sound the announcement can use. */
export const phaseSounds = (pc: PhaseConfig): string[] => [...pc.sounds, ...Object.values(pc.times ?? {}).filter((x): x is string => Boolean(x))];

export function defaultPhaseConfig(id: string): PhaseConfig {
  return {
    enabled: true,
    delay: ({ taxi_in: 5, arrival: 3, cruise: 10, landing: 0 } as Record<string, number>)[id] ?? 0,
    chime: true,
    mode: "random",
    sounds: [],
    seq: 0,
  };
}
