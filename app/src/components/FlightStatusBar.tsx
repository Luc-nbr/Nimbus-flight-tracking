import type { FlightPhase } from "../lib/types";

/** The phases of a flight, each with its own colour. */
export const PHASES = [
  { name: "Preflight", color: "#9a9aa0" },
  { name: "Taxi", color: "#f5b82e" },
  { name: "Takeoff", color: "#ff7a45" },
  { name: "Climb", color: "#4ade80" },
  { name: "Cruise", color: "#38bdf8" },
  { name: "Descent", color: "#a78bfa" },
  { name: "Approach", color: "#f472b6" },
  { name: "Landed", color: "#2dd4bf" },
] as const;

/** Which segment a tracker phase belongs to. */
const STEP_OF: Record<FlightPhase, number> = {
  preflight: 0,
  taxi_out: 1,
  takeoff: 2,
  climb: 3,
  cruise: 4,
  descent: 5,
  approach: 6,
  landing: 7,
  taxi_in: 7,
  arrived: 7,
};

const LABEL: Partial<Record<FlightPhase, string>> = { taxi_out: "Taxi out", taxi_in: "Taxi in", landing: "Landing", arrived: "Arrived" };

/**
 * The flight's phase as a row of coloured segments, one colour per phase:
 * phases behind it in full colour, the current one glowing, the ones ahead
 * dimmed. Meant to sit under the line between the two airports.
 */
export function PhaseBar({ phase, status }: { phase: FlightPhase; status: "active" | "completed" | "aborted" }) {
  const done = status === "completed";
  const aborted = status === "aborted";
  const current = done ? PHASES.length - 1 : (STEP_OF[phase] ?? 0);
  const label = done ? "Arrived" : aborted ? `Aborted · ${LABEL[phase] ?? PHASES[current].name}` : (LABEL[phase] ?? PHASES[current].name);
  const labelColor = aborted ? "var(--destructive)" : PHASES[current].color;
  // Centre of the current segment, for the label.
  const at = ((current + 0.5) / PHASES.length) * 100;

  return (
    <div className="w-full" role="img" aria-label={`Flight phase: ${label}`}>
      <div className="flex h-[5px] gap-[3px]" aria-hidden>
        {PHASES.map((p, i) => {
          const past = i < current || done;
          const now = i === current && !done;
          return (
            <span
              key={p.name}
              title={p.name}
              className={`flex-1 rounded-full ${now && status === "active" ? "animate-pulse" : ""}`}
              style={{
                background: p.color,
                opacity: past || now ? 1 : 0.18,
                boxShadow: now ? `0 0 8px 1px ${p.color}` : undefined,
              }}
            />
          );
        })}
      </div>
      <div className="relative mt-1.5 h-3.5">
        <span
          className="absolute top-0 whitespace-nowrap text-[11px] font-medium"
          style={{
            color: labelColor,
            left: `${at}%`,
            transform: `translateX(${at < 15 ? "-15%" : at > 85 ? "-85%" : "-50%"})`,
          }}
        >
          {label}
        </span>
      </div>
    </div>
  );
}
