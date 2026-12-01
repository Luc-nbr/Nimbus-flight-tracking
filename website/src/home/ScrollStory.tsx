import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { reduced } from "./bits";
import { asset } from "../shared/site";

/**
 * The promo animation as part of the page: a pinned stage that plays four
 * scenes as you scroll through the section (app screen, flight profile,
 * landing, leaderboard). Scroll position is the timeline, so scrolling back
 * plays it backwards. With reduced motion the scenes are simply stacked.
 */

const SCENES = [
  { key: "track", label: "Track" },
  { key: "plan", label: "Plan" },
  { key: "land", label: "Land" },
  { key: "compete", label: "Compete" },
] as const;

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const easeOut = (x: number) => 1 - Math.pow(1 - x, 3);
const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const back = (x: number) => {
  const c1 = 1.5;
  return 1 + (c1 + 1) * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
};
/** Progress of a step inside a scene: 0 before `a`, 1 after `b`. */
const step = (u: number, a: number, b: number, e = easeOut) => e(clamp((u - a) / (b - a)));

/** Scroll progress through the section, 0..1, updated once per frame. */
function useSectionProgress(ref: React.RefObject<HTMLElement | null>, enabled: boolean) {
  const [p, setP] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setP(clamp(-r.top / Math.max(1, r.height - window.innerHeight)));
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
      cancelAnimationFrame(raf);
    };
  }, [ref, enabled]);
  return p;
}

function Copy({ eyebrow, title, children, u }: { eyebrow: string; title: ReactNode; children: ReactNode; u: number }) {
  const rise = (a: number): CSSProperties => {
    const k = step(u, a, a + 0.28);
    return { opacity: k, transform: `translateY(${(1 - k) * 30}px)`, filter: `blur(${(1 - k) * 6}px)` };
  };
  return (
    <div className="max-w-xl">
      <p className="text-[13px] font-semibold uppercase tracking-[0.2em] text-accent" style={rise(0)}>
        {eyebrow}
      </p>
      <h2 className="display mt-4 text-[clamp(30px,4.2vw,58px)] font-semibold leading-[1.06]" style={rise(0.05)}>
        {title}
      </h2>
      <p className="mt-4 text-[clamp(15px,1.4vw,19px)] leading-relaxed text-muted" style={rise(0.12)}>
        {children}
      </p>
    </div>
  );
}

/* --- scene visuals; u runs 0..1 through the scene --- */

function AppScreen({ u }: { u: number }) {
  const k = step(u, 0.05, 0.6);
  const push = step(u, 0.55, 1, easeInOut);
  const chip = step(u, 0.5, 0.7, back);
  return (
    <div className="relative mx-auto w-full [perspective:2000px]" style={{ maxWidth: "min(1100px, calc((100svh - 440px) * 1.5))" }}>
      <div
        className="overflow-hidden rounded-2xl border border-hair-strong bg-[var(--window)] shadow-[0_50px_120px_-30px_var(--shadow),0_0_120px_-30px_rgb(59_130_246/0.45)]"
        style={{ transform: `translateY(${(1 - k) * 140}px) rotateX(${(1 - k) * 32}deg) scale(${0.9 + 0.1 * k + push * 0.04})`, opacity: clamp(k * 1.6), transformOrigin: "50% 0%" }}
      >
        <div className="flex items-center gap-2 border-b border-hair px-4 py-2.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
        </div>
        <img src={asset("shots/flight-live.webp")} alt="Kronos Flight with a live flight from Amsterdam to Madrid" className="only-dark block w-full" width={1440} height={900} />
        <img src={asset("shots/flight-live-light.webp")} alt="Kronos Flight with a live flight from Amsterdam to Madrid, light theme" className="only-light block w-full" width={1440} height={900} />
      </div>
      <div
        className="glass absolute -right-2 top-[18%] hidden items-center gap-2 rounded-full px-4 py-2 text-[14px] sm:flex"
        style={{ opacity: chip, transform: `translateY(${(1 - chip) * 20}px) scale(${0.9 + 0.1 * chip})` }}
      >
        <span className="h-2 w-2 rounded-full bg-good" /> Flight started by itself · 22:47Z
      </div>
    </div>
  );
}

const PROFILE = "M0 430 C 110 430 150 120 290 120 L 700 120 C 840 120 880 430 1000 430";

function Profile({ u }: { u: number }) {
  const path = useRef<SVGPathElement>(null);
  const [len, setLen] = useState(1500);
  useEffect(() => {
    if (path.current) setLen(path.current.getTotalLength());
  }, []);
  const d = step(u, 0.05, 0.75, easeInOut);
  const pt = path.current?.getPointAtLength(Math.max(1, len * d)) ?? { x: 0, y: 430 };
  const pt0 = path.current?.getPointAtLength(Math.max(0, len * d - 4)) ?? { x: 0, y: 430 };
  const ang = (Math.atan2(pt.y - pt0.y, pt.x - pt0.x) * 180) / Math.PI;
  const tc = step(u, 0.27, 0.37, back);
  const td = step(u, 0.55, 0.65, back);
  const pill = step(u, 0.68, 0.85, back);
  return (
    <div className="relative">
      <svg viewBox="-20 0 1040 500" className="w-full overflow-visible" aria-hidden>
        <defs>
          <linearGradient id="st-pg" x1="0" x2="1">
            <stop offset="0" stopColor="#38bdf8" />
            <stop offset="0.5" stopColor="#60a5fa" />
            <stop offset="1" stopColor="#2563eb" />
          </linearGradient>
          <linearGradient id="st-pf" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#3b82f6" stopOpacity="0.22" />
            <stop offset="1" stopColor="#3b82f6" stopOpacity="0" />
          </linearGradient>
          <filter id="st-gl">
            <feGaussianBlur stdDeviation="8" />
          </filter>
          <clipPath id="st-reveal">
            <rect x="-20" y="0" width={1040 * d + 20} height="500" />
          </clipPath>
        </defs>
        <line x1="0" y1="430" x2="1000" y2="430" stroke="var(--hair-strong)" strokeWidth="2" />
        <path d={`${PROFILE} L 1000 500 L 0 500 Z`} fill="url(#st-pf)" clipPath="url(#st-reveal)" />
        <path d={PROFILE} fill="none" stroke="#3b82f6" strokeWidth="14" strokeOpacity="0.35" filter="url(#st-gl)" strokeDasharray={len} strokeDashoffset={len * (1 - d)} />
        <path ref={path} d={PROFILE} fill="none" stroke="url(#st-pg)" strokeWidth="5" strokeLinecap="round" strokeDasharray={len} strokeDashoffset={len * (1 - d)} />
        {[
          [290, "T/C · 118 nm", tc],
          [700, "T/D · 668 nm", td],
        ].map(([x, label, k]) => (
          <g key={label as string} opacity={k as number} transform={`translate(0 ${(1 - (k as number)) * 18})`}>
            <line x1={x as number} y1="92" x2={x as number} y2="148" stroke="var(--muted)" strokeWidth="3" />
            <text x={x as number} y="74" textAnchor="middle" fontFamily="JetBrains Mono Variable, monospace" fontSize="26" fill="var(--muted)">
              {label as string}
            </text>
          </g>
        ))}
        {d > 0.01 && d < 0.995 && (
          <g transform={`translate(${pt.x} ${pt.y}) rotate(${ang})`}>
            <circle r="30" fill="#38bdf8" fillOpacity="0.25" filter="url(#st-gl)" />
            <path transform="translate(-20 -20) scale(1.7)" fill="var(--text)" d="M21.5 11.2 14 9.2 9.6 2.5H7.8l2.4 6.3-5 .1-1.8-2.2H2l1.2 4.3L2 15.3h1.4l1.8-2.2 5 .1-2.4 6.3h1.8l4.4-6.7 7.5-2c.6-.2.6-1.4 0-1.6z" />
          </g>
        )}
        <text x="0" y="478" fontFamily="Lexend Exa Variable, sans-serif" fontWeight="600" fontSize="30" fill="var(--text)">
          AMS
        </text>
        <text x="1000" y="478" textAnchor="end" fontFamily="Lexend Exa Variable, sans-serif" fontWeight="600" fontSize="30" fill="var(--text)">
          MAD
        </text>
      </svg>
      <div
        className="mx-auto mt-4 flex h-11 max-w-md items-center justify-between rounded-full px-5 text-[clamp(13px,1.2vw,16px)]"
        style={{ opacity: pill, transform: `translateY(${(1 - pill) * 30}px) scale(${0.92 + 0.08 * pill})`, background: "rgb(74 222 128 / 0.13)", boxShadow: "inset 0 0 0 1.5px rgb(74 222 128 / 0.3)" }}
      >
        <span className="flex items-center gap-2 font-semibold text-good">
          <span className="h-2 w-2 rounded-full bg-good" /> On time <span className="font-normal opacity-80">−2 min</span>
        </span>
        <span className="text-muted">T/D in 24 min</span>
      </div>
    </div>
  );
}

function Landing({ u }: { u: number }) {
  const card = step(u, 0.02, 0.25);
  const k = step(u, 0.15, 0.6, back);
  const n = step(u, 0.15, 0.55);
  const tail = step(u, 0.55, 0.7);
  return (
    <div className="mx-auto w-full max-w-[560px] rounded-[28px] border border-hair-strong bg-card p-[clamp(20px,3vw,40px)] text-center shadow-[0_40px_100px_-30px_var(--shadow)]" style={{ opacity: card, transform: `translateY(${(1 - card) * 40}px)` }}>
      <svg viewBox="0 0 200 112" className="mx-auto w-full max-w-[420px]" aria-hidden>
        <defs>
          <linearGradient id="st-gs" x1="0" x2="1">
            <stop offset="0" stopColor="#4ade80" />
            <stop offset="0.55" stopColor="#f5b82e" />
            <stop offset="1" stopColor="#ef4444" />
          </linearGradient>
        </defs>
        <path d="M18 100a82 82 0 0 1 164 0" stroke="var(--gauge-track)" strokeWidth="14" fill="none" strokeLinecap="round" />
        <path d="M18 100a82 82 0 0 1 164 0" stroke="url(#st-gs)" strokeWidth="6" fill="none" strokeLinecap="round" />
        <g style={{ transform: `rotate(${-90 + 38 * k}deg)`, transformOrigin: "100px 100px" }}>
          <path d="M100 100 L100 28" stroke="var(--needle)" strokeWidth="3.2" strokeLinecap="round" />
        </g>
        <circle cx="100" cy="100" r="7" fill="var(--needle)" />
      </svg>
      <div className="mt-1 flex items-baseline justify-center gap-2">
        <span className="figures text-[clamp(44px,6vw,80px)] font-semibold tracking-tight text-good">{n === 0 ? "0" : `−${Math.round(142 * n)}`}</span>
        <span className="figures text-[clamp(14px,1.4vw,20px)] text-muted">fpm</span>
      </div>
      <div className="text-[clamp(14px,1.4vw,19px)] text-muted" style={{ opacity: tail }}>
        Smooth · 1.12 G · no bounce · EHAM 18R
      </div>
    </div>
  );
}

const BOARD = [
  ["Lisa Jansen", "38h 30m", 1, "#a78bfa"],
  ["Sanne de Vries", "33h 05m", 0.86, "#38bdf8"],
  ["You", "23h 40m", 0.61, "#3b82f6"],
  ["Joris Bakker", "17h 20m", 0.45, "#f5b82e"],
] as const;

function Board({ u }: { u: number }) {
  const card = step(u, 0.02, 0.25);
  return (
    <div className="mx-auto w-full max-w-[560px] rounded-[28px] border border-hair-strong bg-card p-[clamp(20px,3vw,40px)] shadow-[0_40px_100px_-30px_var(--shadow)]" style={{ opacity: card, transform: `translateY(${(1 - card) * 40}px)` }}>
      <div className="flex items-baseline justify-between text-[clamp(13px,1.2vw,16px)] text-muted">
        <span>
          <b className="font-semibold text-text">Dutch Heavies</b> · this week
        </span>
        <span>Hours</span>
      </div>
      <ol className="mt-6 space-y-5">
        {BOARD.map(([name, v, w, color], i) => {
          const row = step(u, 0.12 + i * 0.06, 0.3 + i * 0.06);
          const bar = step(u, 0.22 + i * 0.07, 0.6 + i * 0.07, easeInOut);
          return (
            <li key={name} className="grid grid-cols-[22px_minmax(0,9rem)_1fr_auto] items-center gap-3 text-[clamp(13px,1.3vw,17px)]" style={{ opacity: row, transform: `translateY(${(1 - row) * 14}px)` }}>
              <span className="figures text-muted">{i + 1}</span>
              <span className={`truncate ${name === "You" ? "font-semibold" : "text-text/85"}`}>{name}</span>
              <span className="h-2.5 overflow-hidden rounded-full bg-fill-strong">
                <span className="block h-full rounded-full" style={{ width: `${w * 100 * bar}%`, background: color }} />
              </span>
              <span className="figures text-right text-muted">{v}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const COPY = [
  { eyebrow: "Automatic tracking", title: <>Start your sim. <span className="text-sheen">It logs itself.</span></>, body: "Kronos Flight notices pushback, takeoff and touchdown by itself. No buttons, no forms: just fly." },
  { eyebrow: "SimBrief", title: <>Your plan, <span className="text-sheen">on the line.</span></>, body: "Import your SimBrief plan: route, top of climb and descent, and whether you are early or late." },
  { eyebrow: "Landing analysis", title: <>Every landing, <span className="text-sheen">measured.</span></>, body: "Touchdown rate, G-force and bounces, measured in the simulator on every landing." },
  { eyebrow: "Friends and teams", title: <>Fly together, <span className="text-sheen">compare everything.</span></>, body: "Leaderboards for hours, distance and the smoothest landing. VATSIM and IVAO traffic on the live map." },
];

function Visual({ i, u }: { i: number; u: number }) {
  return i === 0 ? <AppScreen u={u} /> : i === 1 ? <Profile u={u} /> : i === 2 ? <Landing u={u} /> : <Board u={u} />;
}

export function ScrollStory() {
  const ref = useRef<HTMLElement>(null);
  const [still] = useState(() => reduced());
  const p = useSectionProgress(ref, !still);
  const t = p * SCENES.length; // 0..4
  const active = Math.min(SCENES.length - 1, Math.floor(t));

  // Reduced motion: the four scenes, finished, one below the other.
  if (still) {
    return (
      <section id="tour" className="mx-auto max-w-7xl space-y-24 px-4 py-24 sm:px-6">
        {COPY.map((c, i) => (
          <div key={c.eyebrow} className={`grid items-center gap-10 ${i === 0 ? "" : "lg:grid-cols-[0.85fr_1.15fr]"}`}>
            <Copy eyebrow={c.eyebrow} title={c.title} u={1}>
              {c.body}
            </Copy>
            <Visual i={i} u={1} />
          </div>
        ))}
      </section>
    );
  }

  const jump = (i: number) => {
    const el = ref.current!;
    const top = el.getBoundingClientRect().top + window.scrollY;
    window.scrollTo({ top: top + ((i + 0.62) / SCENES.length) * (el.offsetHeight - window.innerHeight), behavior: "smooth" });
  };

  return (
    <section id="tour" ref={ref} className="relative" style={{ height: `${SCENES.length * 130 + 100}vh` }} aria-label="Tour of Kronos Flight">
      <div className="sticky top-0 flex h-[100svh] flex-col overflow-hidden">
        <div className="pointer-events-none absolute left-1/2 top-1/2 -z-10 h-[70vh] w-[90vw] -translate-x-1/2 -translate-y-1/2 rounded-full opacity-50 blur-3xl" style={{ background: "radial-gradient(ellipse, rgb(59 130 246 / 0.22), transparent 65%)" }} aria-hidden />
        <div className="relative mx-auto w-full max-w-7xl flex-1 px-4 pt-20 sm:px-6">
          {COPY.map((c, i) => {
            // Each scene owns one unit of t; it fades in just before and out just after.
            const u = clamp(t - i);
            const o = Math.min(clamp((t - i + 0.12) / 0.12), i === SCENES.length - 1 ? 1 : clamp((i + 1 + 0.02 - t) / 0.12));
            if (o <= 0) return null;
            const first = i === 0;
            return (
              <div
                key={c.eyebrow}
                className={`absolute inset-x-4 bottom-20 top-20 flex sm:inset-x-6 ${first ? "flex-col items-center gap-[clamp(16px,3vh,36px)] text-center" : "flex-col justify-center gap-8 lg:grid lg:grid-cols-[0.85fr_1.15fr] lg:items-center lg:gap-14"}`}
                style={{ opacity: o }}
                aria-hidden={o < 0.5}
              >
                <div className={first ? "mx-auto" : ""}>
                  <Copy eyebrow={c.eyebrow} title={c.title} u={u}>
                    {c.body}
                  </Copy>
                </div>
                <div className={`w-full ${first ? "min-h-0 flex-1" : ""}`}>
                  <Visual i={i} u={u} />
                </div>
              </div>
            );
          })}
        </div>
        {/* steps */}
        <nav className="relative mx-auto mb-6 flex gap-2 rounded-full border border-hair bg-[var(--glass-from)] p-1 backdrop-blur" aria-label="Tour steps">
          {SCENES.map((s, i) => (
            <button
              key={s.key}
              onClick={() => jump(i)}
              className={`relative overflow-hidden rounded-full px-3.5 py-1.5 text-[13px] transition-colors sm:px-4 ${i === active ? "text-text" : "text-muted hover:text-text"}`}
              aria-current={i === active ? "step" : undefined}
            >
              {i === active && <span className="absolute inset-0 -z-10 rounded-full bg-fill-strong" />}
              <span className="absolute inset-x-2 bottom-0.5 h-[2px] origin-left rounded-full bg-accent" style={{ transform: `scaleX(${clamp(t - i)})` }} aria-hidden />
              {s.label}
            </button>
          ))}
        </nav>
      </div>
    </section>
  );
}
