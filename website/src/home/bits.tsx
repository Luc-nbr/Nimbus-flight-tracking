import { useEffect, useRef, useState, type CSSProperties } from "react";
import { onceVisible } from "../shared/reveal";

export const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Counts from 0 to `to` once the element is on screen. */
export function CountUp({ to, decimals = 0, prefix = "", suffix = "", duration = 1400, className = "" }: { to: number; decimals?: number; prefix?: string; suffix?: string; duration?: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [v, setV] = useState(reduced() ? to : 0);
  useEffect(
    () =>
      onceVisible(ref.current, () => {
        if (reduced()) return setV(to);
        const t0 = performance.now();
        const tick = (t: number) => {
          const k = Math.min(1, (t - t0) / duration);
          setV(to * (1 - Math.pow(1 - k, 3)));
          if (k < 1) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    [to, duration],
  );
  const text = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return (
    <span ref={ref} className={className}>
      {prefix}
      {to < 0 && v !== 0 ? "−" : ""}
      {text}
      {suffix}
    </span>
  );
}

export function PlaneIcon({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return (
    <svg viewBox="0 0 24 24" className={className} style={style} aria-hidden fill="currentColor">
      <path d="M21.5 11.2 14 9.2 9.6 2.5H7.8l2.4 6.3-5 .1-1.8-2.2H2l1.2 4.3L2 15.3h1.4l1.8-2.2 5 .1-2.4 6.3h1.8l4.4-6.7 7.5-2c.6-.2.6-1.4 0-1.6z" />
    </svg>
  );
}

/** The live-flight card from the app, with the aircraft moving along the route. */
export function LiveCard({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return (
    <div className={`glass w-[290px] rounded-2xl p-4 ${className}`} style={style}>
      <div className="flex items-center justify-between text-[11px] text-muted">
        <span className="flex items-center gap-1.5">
          <span className="relative flex h-2 w-2" aria-hidden>
            <span className="absolute inset-0 rounded-full bg-accent" style={{ animation: "pulse-ring 1.8s ease-out infinite" }} />
            <span className="relative h-2 w-2 rounded-full bg-accent" />
          </span>
          LIVE · MSFS 2024
        </span>
        <span className="figures">FL370</span>
      </div>
      <div className="display mt-1.5 text-[22px] font-semibold text-amber">KL1701</div>
      <div className="text-[12px] text-muted">PH-BXA · Boeing 737-800</div>
      <div className="mt-3 grid grid-cols-[auto_1fr_auto] items-center gap-3">
        <span className="display text-[17px] font-semibold">AMS</span>
        <div className="relative h-[2px] rounded-full bg-hair-strong">
          <div className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: "62%", animation: "trip 18s ease-in-out infinite alternate" }} />
          <PlaneIcon className="absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 text-text" style={{ left: "62%", animation: "trip-plane 18s ease-in-out infinite alternate" }} />
        </div>
        <span className="display text-[17px] font-semibold">MAD</span>
      </div>
      <div className="mt-3 flex h-[22px] items-center justify-between rounded-full px-2.5 text-[11px]" style={{ background: "rgb(74 222 128 / 0.12)", boxShadow: "inset 0 0 0 1px rgb(74 222 128 / 0.22)" }}>
        <span className="flex items-center gap-1.5 font-semibold text-good">
          <span className="h-1.5 w-1.5 rounded-full bg-good" /> On time <span className="font-normal opacity-80">−2 min</span>
        </span>
        <span className="text-text/75">T/D in 24 min</span>
      </div>
    </div>
  );
}

/** Landing rate with a counter and a softness meter. */
export function LandingCard({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return (
    <div className={`glass w-[230px] rounded-2xl p-4 ${className}`} style={style}>
      <div className="flex items-center justify-between text-[11px] text-muted">
        <span>Touchdown · EHAM 18R</span>
      </div>
      <div className="mt-1.5 flex items-baseline gap-1.5">
        <CountUp to={-142} className="figures text-[30px] font-semibold text-good" />
        <span className="figures text-[12px] text-muted">fpm</span>
      </div>
      <div className="text-[12px] text-muted">Smooth · 1.12 G · no bounce</div>
      <div className="relative mt-3 h-1.5 rounded-full" style={{ background: "linear-gradient(90deg,#4ade80,#f5b82e 55%,#ef4444)" }}>
        <span className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-bg bg-text" style={{ left: "22%" }} />
      </div>
    </div>
  );
}

export function FriendCard({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return (
    <div className={`glass flex w-[250px] items-center gap-3 rounded-2xl p-3 ${className}`} style={style}>
      <div className="flex -space-x-2" aria-hidden>
        {[
          ["S", "#38bdf8"],
          ["L", "#a78bfa"],
          ["J", "#f5b82e"],
        ].map(([l, c]) => (
          <span key={l} className="display grid h-8 w-8 place-items-center rounded-full border-2 border-[var(--card)] text-[12px] font-semibold text-bg" style={{ background: c }}>
            {l}
          </span>
        ))}
      </div>
      <div className="min-w-0 text-[12px] leading-tight">
        <div className="font-semibold text-text">Sanne is flying</div>
        <div className="text-muted">LHR → AMS · A320neo</div>
      </div>
    </div>
  );
}
