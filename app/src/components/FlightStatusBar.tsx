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

/** Which phase of the bar a tracker phase belongs to. */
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

const LABEL: Partial<Record<FlightPhase, string>> = {
  taxi_out: "Taxi out",
  taxi_in: "Taxi in",
  landing: "Landing",
  arrived: "Arrived",
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const nm = (v: number) => `${Math.round(v).toLocaleString()} nm`;

export interface PhaseBarProps {
  phase: FlightPhase;
  status: "active" | "completed" | "aborted";
  /** Distance flown so far. */
  flownNm?: number | null;
  /** Planned distance of the whole flight. */
  totalNm?: number | null;
  /** Top of climb and top of descent from the plan, as distance from the origin. */
  tocNm?: number | null;
  todNm?: number | null;
  /** Planned cruise altitude (or the highest altitude flown), to estimate T/C and T/D when the plan has none. */
  cruiseFt?: number | null;
}

/**
 * Where each phase sits on the bar, as [start, end] fractions. With a distance,
 * the ground phases are short at the start, climb runs to the top of climb,
 * cruise to the top of descent and the approach takes the last miles;
 * without one, every phase gets the same width.
 */
function layout(totalNm: number | null, toc: number | null, tod: number | null): [number, number][] {
  if (!totalNm || totalNm <= 0) return PHASES.map((_, i) => [i / PHASES.length, (i + 1) / PHASES.length]);
  const g = 0.03;
  const climbFrom = 3 * g;
  const tocF = clamp(toc != null ? toc / totalNm : clamp(100 / totalNm, 0.15, 0.35), climbFrom + 0.04, 0.8);
  const todF = clamp(tod != null ? tod / totalNm : 1 - clamp(110 / totalNm, 0.2, 0.4), tocF, 0.86);
  const approachF = clamp(1 - g - clamp(25 / totalNm, 0.05, 0.12), todF + 0.02, 0.92);
  return [
    [0, g],
    [g, 2 * g],
    [2 * g, climbFrom],
    [climbFrom, tocF],
    [tocF, todF],
    [todF, approachF],
    [approachF, 1 - g],
    [1 - g, 1],
  ];
}

/**
 * The flight's phases as one soft colour gradient under the line between the
 * two airports: the part already flown bright, the rest faded, the ends fading
 * out, a glowing dot where the aircraft is, and ticks for the expected top of
 * climb (T/C) and top of descent (T/D).
 */
export function PhaseBar({ phase, status, flownNm, totalNm, tocNm, todNm, cruiseFt }: PhaseBarProps) {
  const done = status === "completed";
  const aborted = status === "aborted";
  const step = done ? PHASES.length - 1 : (STEP_OF[phase] ?? 0);
  const total = totalNm && totalNm > 0 ? totalNm : null;

  // T/C and T/D from the plan, otherwise estimated from the cruise altitude
  // (about 2.3 nm per 1000 ft climbing, 3 nm per 1000 ft descending).
  const fl = cruiseFt && cruiseFt > 1000 ? cruiseFt : null;
  let toc = tocNm ?? (total && fl ? (fl / 1000) * 2.3 : null);
  let tod = todNm ?? (total && fl ? total - (fl / 1000) * 3 : null);
  if (total && toc != null && tod != null && toc > tod) toc = tod = (toc / (toc + (total - tod))) * total;
  if (toc != null && total) toc = clamp(toc, 0, total);
  if (tod != null && total) tod = clamp(tod, 0, total);
  const estimated = tocNm == null || todNm == null;

  const segs = layout(total, toc, tod);
  const [a, b] = segs[step];
  const flownF = total && flownNm != null ? flownNm / total : null;
  const airborne = step >= 3 && step <= 6;
  const at = done ? 1 : step === 7 ? (a + b) / 2 : airborne && flownF != null ? clamp(flownF, a, b) : (a + b) / 2;
  const pct = at * 100;

  // One continuous gradient: each phase's colour holds through the middle of
  // its stretch and blends into the next at the boundaries.
  const stops = PHASES.flatMap((p, i) => {
    const [s, e] = segs[i];
    const blend = Math.min(0.025, (e - s) * 0.3);
    return [`${p.color} ${((s + blend) * 100).toFixed(2)}%`, `${p.color} ${((e - blend) * 100).toFixed(2)}%`];
  });
  const gradient = `linear-gradient(to right, ${stops.join(", ")})`;
  const dim = "rgb(0 0 0 / 0.24)";
  const mask = done
    ? "linear-gradient(to right, transparent 0%, #000 4%, #000 96%, transparent 100%)"
    : `linear-gradient(to right, transparent 0%, #000 3%, #000 ${pct.toFixed(2)}%, ${dim} ${Math.min(100, pct + 7).toFixed(2)}%, ${dim} 94%, transparent 100%)`;

  const color = PHASES[step].color;
  const label = done ? "Arrived" : aborted ? `Aborted · ${LABEL[phase] ?? PHASES[step].name}` : (LABEL[phase] ?? PHASES[step].name);
  const flown = flownNm ?? 0;
  const info = (() => {
    if (done) return fl ? `Cruise FL${Math.round(fl / 100)}` : null;
    if (aborted || !total) return null;
    if (step <= 3 && toc != null && flown < toc) return step <= 2 && fl ? `Cruise FL${Math.round(fl / 100)}` : `T/C in ${nm(toc - flown)}`;
    if (step <= 4 && tod != null && flown < tod) return `T/D in ${nm(tod - flown)}`;
    if (step <= 6) return `${nm(Math.max(0, total - flown))} to go`;
    return null;
  })();

  // Ticks sit on the phase boundaries of the bar (the climb is drawn at least a
  // little wide), named with the real distance. Estimates only while flying.
  const ticks =
    total && (!estimated || status === "active")
      ? (
          [
            ["T/C", "Top of climb", toc, segs[3][1]],
            ["T/D", "Top of descent", tod, segs[4][1]],
          ] as const
        ).filter(([, , v]) => v != null && v > 0 && v < total)
      : [];

  return (
    <div className="w-full" role="img" aria-label={`Flight phase: ${label}${info ? `, ${info}` : ""}`}>
      <div className="relative h-[6px]">
        {/* soft glow under the flown part */}
        <div
          className="absolute inset-0 rounded-full opacity-50 blur-[5px]"
          style={{
            background: gradient,
            maskImage: mask,
            WebkitMaskImage: mask,
          }}
          aria-hidden
        />
        <div
          className="absolute inset-0 rounded-full"
          style={{
            background: gradient,
            maskImage: mask,
            WebkitMaskImage: mask,
          }}
          aria-hidden
        />
        {ticks.map(([short, long, v, f]) => (
          <span
            key={short}
            className="absolute -top-[3px] h-[12px] w-px -translate-x-1/2 rounded-full bg-white/55"
            style={{ left: `${f * 100}%` }}
            title={`${estimated ? "Expected " : ""}${long.toLowerCase()} · ${nm(v!)} from departure`}
            aria-hidden
          />
        ))}
        {!done && (
          <span className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ left: `${pct}%` }} aria-hidden>
            {status === "active" && (
              <span
                className="absolute inset-0 rounded-full opacity-60 motion-safe:animate-ping"
                style={{ background: aborted ? "var(--destructive)" : color }}
              />
            )}
            <span
              className="relative block h-[11px] w-[11px] rounded-full border-2 border-panel"
              style={{
                background: aborted ? "var(--destructive)" : color,
                boxShadow: `0 0 10px 2px ${aborted ? "transparent" : color}`,
              }}
            />
          </span>
        )}
      </div>
      {ticks.length > 0 && (
        <div className="relative mt-1 h-3" aria-hidden>
          {ticks.map(([short, , , f]) => {
            const left = f * 100;
            return (
              <span
                key={short}
                className="absolute top-0 whitespace-nowrap text-[9.5px] font-medium leading-3 tracking-wide text-muted"
                style={{
                  left: `${left}%`,
                  transform: `translateX(${left < 8 ? "-10%" : left > 92 ? "-90%" : "-50%"})`,
                }}
              >
                {short}
              </span>
            );
          })}
        </div>
      )}
      <div className={`flex items-baseline justify-between gap-2 text-[11px] ${ticks.length ? "mt-0.5" : "mt-1.5"}`}>
        <span className="flex min-w-0 items-center gap-1.5 font-medium" style={{ color: aborted ? "var(--destructive)" : color }}>
          {label}
        </span>
        {info && <span className="shrink-0 text-muted [font-variant-numeric:tabular-nums]">{info}</span>}
      </div>
    </div>
  );
}
