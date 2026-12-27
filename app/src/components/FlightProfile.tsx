import { useId } from "react";
import { PlaneSolid } from "./icons";

const H = 46;
/** From the side: the top of the cruise and the ground, in the drawing's own units (100 wide). */
const TOP = 9;
const GROUND = H - 3;

/** An S from (x0, y0) to (x1, y1), level at both ends, as an aircraft climbs and descends. */
const slope = (x0: number, y0: number, x1: number, y1: number) => `C${x0 + (x1 - x0) * 0.35} ${y0} ${x0 + (x1 - x0) * 0.5} ${y1} ${x1} ${y1}`;

/** Where on that S you are, and how steep it is there. */
function on(t: number, x0: number, y0: number, x1: number, y1: number) {
  // Find the parameter for this x: the curve only goes forward.
  let [lo, hi] = [0, 1];
  const bez = (u: number, a: number, b: number, c: number, d: number) => (1 - u) ** 3 * a + 3 * (1 - u) ** 2 * u * b + 3 * (1 - u) * u * u * c + u ** 3 * d;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (bez(mid, 0, 0.35, 0.5, 1) < (t - x0) / (x1 - x0)) lo = mid;
    else hi = mid;
  }
  return bez(lo, y0, y0, y1, y1);
}

/**
 * The flight from the side: climb, cruise and descent, with the part that is
 * flown filled in and the aircraft on it. The top of climb and descent come
 * from the plan when there is one.
 */
export function FlightProfile({ progress, toc, tod, color, live }: { /** 0 to 1. */ progress: number; toc: number | null; tod: number | null; color: string; live: boolean }) {
  const id = useId();
  const a = Math.min(45, Math.max(6, (toc ?? 0.16) * 100));
  const b = Math.max(a + 4, Math.min(94, (tod ?? 0.8) * 100));
  const line = `M0 ${GROUND}${slope(0, GROUND, a, TOP)}L${b} ${TOP}${slope(b, TOP, 100, GROUND)}`;
  const x = Math.min(1, Math.max(0, progress)) * 100;
  const height = (at: number) => (at < a ? on(at, 0, GROUND, a, TOP) : at > b ? on(at, b, TOP, 100, GROUND) : TOP);
  const y = height(x);
  const tilt = Math.max(-16, Math.min(16, (height(Math.min(100, x + 1.5)) - height(Math.max(0, x - 1.5))) * 2.2));
  return (
    <div className="flight-profile" style={{ height: H }} aria-hidden>
      <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none">
        <defs>
          <clipPath id={id}>
            <rect x="0" y="0" width={x} height={H} />
          </clipPath>
        </defs>
        <path d={`${line}V${H}H0Z`} fill="var(--track)" />
        <g clipPath={`url(#${id})`}>
          <path d={`${line}V${H}H0Z`} fill={color} opacity="0.32" />
          <path d={line} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
        </g>
      </svg>
      <span className={live ? "is-live" : ""} style={{ left: `${Math.min(98, Math.max(2, x))}%`, top: y }}>
        <PlaneSolid width={20} height={20} style={{ rotate: `${tilt}deg` }} />
      </span>
    </div>
  );
}
