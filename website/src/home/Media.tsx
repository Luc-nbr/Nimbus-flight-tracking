import { useEffect, useRef, useState } from "react";
import { Heading } from "../shared/Layout";
import { reduced } from "./bits";

/**
 * The promo spot: plays muted when it scrolls into view and pauses when it
 * leaves (not by itself with reduced motion), with the browser's controls.
 */
export function SpotVideo() {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v || reduced() || !("IntersectionObserver" in window)) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) void v.play().catch(() => {});
        else v.pause();
      },
      { threshold: 0.45 },
    );
    io.observe(v);
    return () => io.disconnect();
  }, []);

  return (
    <section id="video" className="relative mx-auto max-w-6xl px-4 pb-8 pt-20 sm:px-6 sm:pt-24">
      <Heading eyebrow="See it fly" title="Kronos Flight in 26 seconds." center />
      <div className="reveal relative mt-12" style={{ ["--delay" as string]: "120ms" }}>
        <div className="pointer-events-none absolute -inset-10 -z-10 rounded-[48px] opacity-70 blur-3xl" style={{ background: "radial-gradient(ellipse at center, rgb(59 130 246 / 0.32), transparent 70%)" }} aria-hidden />
        <div className="overflow-hidden rounded-[28px] border border-white/10 bg-black shadow-[0_50px_120px_-30px_rgb(0_0_0/0.9)]">
          <video
            ref={ref}
            className="block aspect-video w-full"
            poster="/media/spot-poster.webp"
            muted
            loop
            playsInline
            controls
            preload="metadata"
            aria-label="Promo video: Kronos Flight logs your flight, shows the route with top of climb and descent, measures your landing and compares you with friends."
          >
            <source src="/media/kronos-flight-spot.webm" type="video/webm" />
            <source src="/media/kronos-flight-spot.mp4" type="video/mp4" />
          </video>
        </div>
      </div>
    </section>
  );
}

/**
 * The same flight in the dark and the light theme: drag (or use the arrow
 * keys) to compare. Sweeps once by itself when it scrolls into view.
 */
export function ThemeCompare() {
  const [pos, setPos] = useState(50);
  const box = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const touched = useRef(false);

  useEffect(() => {
    const el = box.current;
    if (!el || reduced() || !("IntersectionObserver" in window)) return;
    let raf = 0;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting || touched.current) return;
        io.disconnect();
        const t0 = performance.now();
        const tick = (now: number) => {
          if (touched.current) return;
          const k = Math.min(1, (now - t0) / 2600);
          // 50 → 78 → 22 → 50, eased
          setPos(50 + 28 * Math.sin(k * Math.PI * 2) * (1 - k * 0.2));
          if (k < 1) raf = requestAnimationFrame(tick);
          else setPos(50);
        };
        raf = requestAnimationFrame(tick);
      },
      { threshold: 0.5 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, []);

  const move = (clientX: number) => {
    const r = box.current!.getBoundingClientRect();
    setPos(Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100)));
  };

  return (
    <section id="themes" className="mx-auto max-w-6xl px-4 py-24 sm:px-6 sm:py-32">
      <Heading eyebrow="Dark or light" title={<>Your cockpit, your colours.</>} center>
        Choose a dark or light theme, or let Kronos Flight follow your computer. Pick any accent colour on the colour wheel, and the map style that suits you.
      </Heading>
      <div
        ref={box}
        className="reveal relative mt-12 aspect-[16/10] w-full cursor-ew-resize touch-pan-y select-none overflow-hidden rounded-[28px] border border-white/10 shadow-[0_50px_120px_-30px_rgb(0_0_0/0.9)]"
        onPointerDown={(e) => {
          dragging.current = touched.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          move(e.clientX);
        }}
        onPointerMove={(e) => dragging.current && move(e.clientX)}
        onPointerUp={() => (dragging.current = false)}
        onPointerCancel={() => (dragging.current = false)}
      >
        <img src="/shots/theme-dark.webp" alt="Kronos Flight in the dark theme" className="absolute inset-0 h-full w-full object-cover" draggable={false} loading="lazy" />
        <img
          src="/shots/theme-light.webp"
          alt="Kronos Flight in the light theme"
          className="absolute inset-0 h-full w-full object-cover"
          style={{ clipPath: `inset(0 0 0 ${pos}%)` }}
          draggable={false}
          loading="lazy"
        />
        <div className="pointer-events-none absolute inset-y-0 w-[2px] -translate-x-1/2 bg-white shadow-[0_0_20px_rgb(59_130_246/0.9)]" style={{ left: `${pos}%` }} aria-hidden>
          <span className="absolute left-1/2 top-1/2 grid h-12 w-12 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white text-[#0b1220] shadow-[0_10px_30px_rgb(0_0_0/0.5)]">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m9 6-6 6 6 6M15 6l6 6-6 6" />
            </svg>
          </span>
        </div>
        <span className="pointer-events-none absolute left-4 top-4 rounded-full bg-black/60 px-3 py-1 text-[13px] text-white backdrop-blur">Dark</span>
        <span className="pointer-events-none absolute right-4 top-4 rounded-full bg-white/85 px-3 py-1 text-[13px] text-[#0b1220] backdrop-blur">Light</span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(pos)}
          onChange={(e) => {
            touched.current = true;
            setPos(Number(e.target.value));
          }}
          className="sr-only"
          aria-label="Compare the dark and light theme"
        />
      </div>
      <ul className="reveal mt-8 flex flex-wrap justify-center gap-x-8 gap-y-2 text-[15px] text-muted">
        {["Dark, light or system", "Any accent colour", "Satellite, dark, light or terrain map", "Reduced motion"].map((t) => (
          <li key={t} className="flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden />
            {t}
          </li>
        ))}
      </ul>
    </section>
  );
}
