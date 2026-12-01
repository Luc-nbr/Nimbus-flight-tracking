import { useEffect, useRef, useState, type ReactNode } from "react";
import { Heading } from "../shared/Layout";
import { onceVisible } from "../shared/reveal";
import { CountUp, reduced } from "./bits";

function Card({ title, children, visual, className = "", delay = 0 }: { title: string; children: ReactNode; visual: ReactNode; className?: string; delay?: number }) {
  return (
    <article
      className={`reveal group relative flex flex-col overflow-hidden rounded-3xl border border-line bg-gradient-to-b from-card-2 to-card p-6 transition-colors hover:border-white/15 sm:p-7 ${className}`}
      style={{ ["--delay" as string]: `${delay}ms` }}
    >
      <div className="relative min-h-[170px] flex-1">{visual}</div>
      <h3 className="display mt-6 text-[19px] font-semibold">{title}</h3>
      <p className="mt-2 text-[15px] leading-relaxed text-muted">{children}</p>
    </article>
  );
}

const PHASES = [
  ["Preflight", "#9a9aa0"],
  ["Taxi", "#f5b82e"],
  ["Takeoff", "#ff7a45"],
  ["Climb", "#4ade80"],
  ["Cruise", "#38bdf8"],
  ["Descent", "#a78bfa"],
  ["Approach", "#f472b6"],
  ["Landed", "#2dd4bf"],
] as const;

/** The phases lighting up one after another, like a flight in progress. */
function PhaseRail() {
  const ref = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(reduced() ? PHASES.length - 1 : -1);
  useEffect(
    () =>
      onceVisible(ref.current, () => {
        if (reduced()) return;
        let i = 0;
        setStep(0);
        const t = setInterval(() => {
          i = (i + 1) % (PHASES.length + 3);
          setStep(Math.min(i, PHASES.length - 1) + (i >= PHASES.length + 2 ? -99 : 0));
        }, 900);
        return () => clearInterval(t);
      }),
    [],
  );
  const pct = step < 0 ? 0 : (step / (PHASES.length - 1)) * 100;
  return (
    <div ref={ref} className="flex h-full flex-col justify-center">
      <div className="relative mx-2 h-[3px] rounded-full bg-white/10">
        <div className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-700 ease-out" style={{ width: `${pct}%`, background: "linear-gradient(90deg,#f5b82e,#4ade80,#38bdf8,#a78bfa,#2dd4bf)" }} />
      </div>
      <ol className="mt-5 grid grid-cols-4 gap-2 sm:grid-cols-8">
        {PHASES.map(([name, color], i) => {
          const on = i <= step;
          const now = i === step;
          return (
            <li
              key={name}
              className="rounded-xl border px-2 py-2.5 text-center text-[11px] font-semibold transition-all duration-500"
              style={{
                borderColor: on ? `${color}55` : "rgb(255 255 255 / 0.06)",
                background: on ? `${color}1a` : "rgb(255 255 255 / 0.02)",
                color: on ? color : "#6b6b72",
                boxShadow: now ? `0 0 24px -4px ${color}` : "none",
                transform: now ? "translateY(-3px)" : "none",
              }}
            >
              {name}
            </li>
          );
        })}
      </ol>
      <div className="mt-5 flex flex-wrap gap-x-6 gap-y-1 text-[12px] text-muted">
        <span>
          Off block <span className="figures text-text">22:47Z</span>
        </span>
        <span>
          Takeoff <span className="figures text-text">22:58Z</span>
        </span>
        <span>
          Landing <span className="figures text-text">01:02Z</span>
        </span>
        <span>
          On block <span className="figures text-text">01:09Z</span>
        </span>
      </div>
    </div>
  );
}

/** A gauge whose needle swings to the landing rate. */
function Gauge() {
  const ref = useRef<SVGSVGElement>(null);
  const [on, setOn] = useState(reduced());
  useEffect(() => onceVisible(ref.current, () => setOn(true)), []);
  const angle = on ? -52 : -90; // -142 fpm: well inside the green
  return (
    <div className="flex h-full flex-col items-center justify-center">
      <svg ref={ref} viewBox="0 0 200 112" className="w-full max-w-[230px]" aria-hidden>
        <defs>
          <linearGradient id="g-scale" x1="0" x2="1">
            <stop offset="0" stopColor="#4ade80" />
            <stop offset="0.55" stopColor="#f5b82e" />
            <stop offset="1" stopColor="#ef4444" />
          </linearGradient>
        </defs>
        <path d="M18 100a82 82 0 0 1 164 0" stroke="rgb(255 255 255 / 0.07)" strokeWidth="14" fill="none" strokeLinecap="round" />
        <path d="M18 100a82 82 0 0 1 164 0" stroke="url(#g-scale)" strokeWidth="6" fill="none" strokeLinecap="round" opacity="0.9" />
        <g style={{ transform: `rotate(${angle}deg)`, transformOrigin: "100px 100px", transition: "transform 1.6s cubic-bezier(.25,1.4,.5,1)" }}>
          <path d="M100 100 L100 30" stroke="#f4f4f5" strokeWidth="3" strokeLinecap="round" />
        </g>
        <circle cx="100" cy="100" r="7" fill="#f4f4f5" />
      </svg>
      <div className="-mt-1 flex items-baseline gap-1.5">
        <CountUp to={-142} className="figures text-[28px] font-semibold text-good" />
        <span className="figures text-[12px] text-muted">fpm · Smooth</span>
      </div>
    </div>
  );
}

/** The SimBrief route typing itself out. */
function RouteTyping() {
  const route = "EHAM ANDIK1S ANDIK UL980 REMBA UN872 LATEK UN857 GAI UN10 MAR RESMI1E LEMD";
  const ref = useRef<HTMLDivElement>(null);
  const [n, setN] = useState(reduced() ? route.length : 0);
  useEffect(
    () =>
      onceVisible(ref.current, () => {
        if (reduced()) return;
        let i = 0;
        const t = setInterval(() => {
          i += 1;
          setN(i);
          if (i >= route.length) clearInterval(t);
        }, 32);
      }),
    [],
  );
  const done = n >= route.length;
  return (
    <div ref={ref} className="flex h-full flex-col justify-center gap-3">
      <div className="flex items-center gap-2 text-[12px] text-muted">
        <span className="rounded-md bg-white/[0.06] px-2 py-1 font-semibold text-text">SimBrief</span> Latest plan imported
      </div>
      <div className="figures min-h-[72px] rounded-xl border border-line bg-black/30 p-3 text-[12.5px] leading-relaxed text-text/90">
        {route.slice(0, n)}
        <span className="ml-0.5 inline-block h-[1em] w-[7px] translate-y-[2px] bg-accent" style={{ animation: "caret 1s steps(1) infinite" }} />
      </div>
      <div className={`flex flex-wrap gap-2 text-[12px] transition-opacity duration-700 ${done ? "opacity-100" : "opacity-0"}`}>
        {["FL370", "T/C 118 nm", "T/D 668 nm", "Sched. 01:10Z"].map((t) => (
          <span key={t} className="figures rounded-full border border-line px-2.5 py-1 text-muted">
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}

/** A small stack of screenshots that fans out on hover. */
function ShotStack() {
  const skies = [
    "linear-gradient(160deg,#ff9a5a 0%,#ff6b3d 35%,#3b2a4d 75%,#141420 100%)",
    "linear-gradient(170deg,#7cc4ff 0%,#3a7bd5 45%,#1a2a44 100%)",
    "linear-gradient(165deg,#2b2d55 0%,#5b4b8a 40%,#f5b82e 85%,#ff7a45 100%)",
  ];
  return (
    <div className="flex h-full items-center justify-center">
      <div className="relative h-[130px] w-[190px]">
        {skies.map((bg, i) => (
          <div
            key={i}
            className="absolute inset-0 overflow-hidden rounded-xl border border-white/15 shadow-[0_18px_40px_-16px_rgb(0_0_0/0.8)] transition-transform duration-500 ease-out"
            style={{
              background: bg,
              transform: `rotate(${(i - 1) * 7}deg) translate(${(i - 1) * 10}px, ${Math.abs(i - 1) * 6}px)`,
              zIndex: i === 1 ? 2 : 1,
            }}
          >
            <svg viewBox="0 0 190 130" className="absolute inset-0 h-full w-full opacity-60" aria-hidden>
              <path d="M0 104 Q 60 88 110 98 T 190 92 V130 H0Z" fill="rgb(0 0 0 / 0.45)" />
              <path d="M40 60 l50 -6 l8 -10 l4 0 l-3 10 l26 -3 l6 -6 l3 0 l-2 7 l-2 1 l2 1 l-26 1 l3 9 l-4 0 l-9 -9 l-54 0z" fill="rgb(255 255 255 / 0.85)" />
            </svg>
          </div>
        ))}
        <span className="absolute -right-3 -top-3 z-10 rounded-full bg-accent px-2.5 py-1 text-[11px] font-semibold text-on-accent shadow-lg">3 new</span>
      </div>
    </div>
  );
}

/** A team leaderboard with bars growing in. */
function Leaderboard() {
  const ref = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(reduced());
  useEffect(() => onceVisible(ref.current, () => setOn(true)), []);
  const rows = [
    ["Lisa Jansen", "38h 30m", 100, "#a78bfa"],
    ["Sanne de Vries", "33h 05m", 86, "#38bdf8"],
    ["You", "23h 40m", 61, "#ff6b3d"],
    ["Joris Bakker", "17h 20m", 45, "#f5b82e"],
  ] as const;
  return (
    <div ref={ref} className="flex h-full flex-col justify-center">
      <div className="mb-3 flex items-center justify-between text-[12px] text-muted">
        <span>
          <span className="font-semibold text-text">Dutch Heavies</span> · team leaderboard
        </span>
        <span className="flex gap-1">
          {["Hours", "Distance", "Landing"].map((t, i) => (
            <span key={t} className={`rounded-full px-2.5 py-1 ${i === 0 ? "bg-white/[0.08] text-text" : ""}`}>
              {t}
            </span>
          ))}
        </span>
      </div>
      <ol className="space-y-2">
        {rows.map(([name, v, pct, color], i) => (
          <li key={name} className="grid grid-cols-[18px_120px_1fr_70px] items-center gap-3 text-[13px]">
            <span className="figures text-muted">{i + 1}</span>
            <span className={`truncate ${name === "You" ? "font-semibold text-text" : "text-text/85"}`}>{name}</span>
            <span className="h-2 overflow-hidden rounded-full bg-white/[0.06]">
              <span
                className="block h-full origin-left rounded-full transition-transform duration-[1400ms] ease-out"
                style={{ width: `${pct}%`, background: color, transform: on ? "scaleX(1)" : "scaleX(0)", transitionDelay: `${i * 120}ms` }}
              />
            </span>
            <span className="figures text-right text-muted">{v}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Traffic from the networks drifting over a dark map. */
function TrafficMap() {
  const paths = [
    ["M-10 120 C 60 80, 140 90, 300 30", "#f4f4f5", "14s", "0s"],
    ["M-10 40 C 90 60, 180 140, 300 150", "#38bdf8", "18s", "-6s"],
    ["M40 175 C 90 110, 200 80, 300 95", "#a78bfa", "16s", "-3s"],
    ["M300 60 C 200 70, 120 150, -10 160", "#38bdf8", "20s", "-11s"],
    ["M150 -10 C 140 60, 170 120, 210 190", "#f4f4f5", "15s", "-8s"],
  ];
  return (
    <div className="relative h-full overflow-hidden rounded-2xl border border-line bg-[#0e0f12]">
      <svg viewBox="0 0 290 180" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 h-full w-full" aria-hidden>
        <defs>
          <pattern id="dots" width="9" height="9" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="0.9" fill="rgb(255 255 255 / 0.09)" />
          </pattern>
        </defs>
        <rect width="290" height="180" fill="url(#dots)" />
        <path d="M20 40 Q 70 20 120 45 T 210 50 Q 250 70 280 60 L 290 120 Q 230 140 180 120 T 90 140 Q 40 150 10 120Z" fill="rgb(255 255 255 / 0.03)" />
        {paths.map(([d], i) => (
          <path key={i} d={d} stroke="rgb(255 255 255 / 0.05)" strokeDasharray="2 4" fill="none" />
        ))}
      </svg>
      {paths.map(([d, c, dur, delay], i) => (
        <span
          key={i}
          className="absolute left-0 top-0 h-2 w-2 rounded-full"
          style={{
            background: c,
            boxShadow: `0 0 12px 2px ${c}`,
            offsetPath: `path("${d}")`,
            animation: `drift ${dur} linear ${delay} infinite`,
          }}
          aria-hidden
        />
      ))}
      <div className="absolute bottom-3 left-3 flex gap-3 rounded-full bg-black/50 px-3 py-1.5 text-[11px] text-muted backdrop-blur">
        <span className="flex items-center gap-1.5">
          <i className="h-1.5 w-1.5 rounded-full bg-text" /> Kronos Flight
        </span>
        <span className="flex items-center gap-1.5">
          <i className="h-1.5 w-1.5 rounded-full bg-sky" /> VATSIM
        </span>
        <span className="flex items-center gap-1.5">
          <i className="h-1.5 w-1.5 rounded-full" style={{ background: "#a78bfa" }} /> IVAO
        </span>
      </div>
    </div>
  );
}

function StatsVisual() {
  const stat = (label: string, node: ReactNode) => (
    <div className="rounded-xl border border-line bg-white/[0.02] p-3">
      <div className="text-[11px] text-muted">{label}</div>
      <div className="mt-1 text-[18px] font-semibold">{node}</div>
    </div>
  );
  return (
    <div className="grid h-full grid-cols-2 content-center gap-2">
      {stat("Distance", <CountUp to={4401} suffix=" nm" className="figures" />)}
      {stat("Block time", <span className="figures">23h 40m</span>)}
      {stat("Best landing", <CountUp to={-96} suffix=" fpm" className="figures text-good" />)}
      {stat("Around the world", <CountUp to={0.2} decimals={2} suffix="×" className="figures" />)}
    </div>
  );
}

export function Features() {
  return (
    <section id="features" className="relative mx-auto max-w-7xl px-4 py-24 sm:px-6 sm:py-32">
      <Heading eyebrow="Features" title={<>Everything about your flight. Nothing to set up.</>}>
        Start your simulator and fly. Kronos Flight notices pushback, takeoff and touchdown by itself and keeps a logbook you will actually want to look back on.
      </Heading>

      <div className="mt-14 grid gap-4 md:grid-cols-3">
        <Card className="md:col-span-2" title="Automatic tracking" visual={<PhaseRail />}>
          Every phase from preflight to on block is detected from the simulator, with block times, distance and fuel. No buttons to press, no forms.
        </Card>
        <Card title="Landing analysis" visual={<Gauge />} delay={80}>
          Your touchdown rate, G-force, pitch and bounces, measured in the sim on every landing.
        </Card>
        <Card title="SimBrief import" visual={<RouteTyping />}>
          Import your plan in one click: route, schedule and the expected top of climb and descent. Early, on time or late is worked out for you.
        </Card>
        <Card title="Screenshots, found for you" visual={<ShotStack />} delay={80}>
          Screenshots you take while flying are picked up and pinned on the map where you took them. Pick one as the banner of your flight.
        </Card>
        <Card title="Live traffic" visual={<TrafficMap />} delay={160}>
          See other Kronos Flight pilots, VATSIM and IVAO traffic and your sim's AI aircraft on one map.
        </Card>
        <Card className="md:col-span-2" title="Friends, teams and leaderboards" visual={<Leaderboard />}>
          Add friends, start a team and compare hours, distance, flights and the smoothest landings, all time or this week.
        </Card>
        <Card title="Statistics" visual={<StatsVisual />} delay={80}>
          Your hours, distance, airports and aircraft, and how many times you have flown around the world.
        </Card>
      </div>
    </section>
  );
}
