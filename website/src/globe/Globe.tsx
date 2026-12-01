import { useEffect, useRef } from "react";
import LAND from "./land-dots.json";

/** Airports the hero routes connect, [lon, lat]. */
const AP: Record<string, [number, number]> = {
  EHAM: [4.76, 52.31],
  KJFK: [-73.78, 40.64],
  EGLL: [-0.46, 51.47],
  OMDB: [55.36, 25.25],
  KLAX: [-118.41, 33.94],
  RJTT: [139.78, 35.55],
  WSSS: [103.99, 1.36],
  YSSY: [151.18, -33.95],
  LEMD: [-3.57, 40.47],
  FAOR: [28.24, -26.13],
  SBGR: [-46.47, -23.43],
  EDDF: [8.57, 50.03],
  KSFO: [-122.38, 37.62],
  CYYZ: [-79.63, 43.68],
  VHHH: [113.92, 22.31],
  LFPG: [2.55, 49.01],
};
const ROUTES: [string, string][] = [
  ["EHAM", "KJFK"],
  ["EGLL", "OMDB"],
  ["KLAX", "RJTT"],
  ["OMDB", "WSSS"],
  ["WSSS", "YSSY"],
  ["EHAM", "LEMD"],
  ["EDDF", "FAOR"],
  ["LFPG", "SBGR"],
  ["KSFO", "CYYZ"],
  ["VHHH", "EDDF"],
  ["CYYZ", "EGLL"],
];

type V3 = [number, number, number];
const RAD = Math.PI / 180;
const toV = ([lon, lat]: [number, number]): V3 => [Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD), Math.cos(lat * RAD) * Math.cos(lon * RAD)];

/** Points along the great circle from a to b, lifted off the surface in the middle. */
function arc(a: [number, number], b: [number, number], n = 72): { p: V3; alt: number }[] {
  const va = toV(a);
  const vb = toV(b);
  const dot = Math.min(1, Math.max(-1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]));
  const w = Math.acos(dot);
  const s = Math.sin(w) || 1;
  const lift = 0.06 + 0.22 * (w / Math.PI);
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    const k1 = Math.sin((1 - t) * w) / s;
    const k2 = Math.sin(t * w) / s;
    return { p: [va[0] * k1 + vb[0] * k2, va[1] * k1 + vb[1] * k2, va[2] * k1 + vb[2] * k2] as V3, alt: lift * Math.sin(Math.PI * t) };
  });
}

const DOTS = (LAND as [number, number][]).map(toV);
const ARCS = ROUTES.map(([a, b], i) => ({ pts: arc(AP[a], AP[b]), offset: (i * 0.37) % 1, speed: 0.055 + (i % 4) * 0.012 }));
const PORTS = Array.from(new Set(ROUTES.flat())).map((c) => toV(AP[c]));

/**
 * A slowly turning dotted globe with flights arcing between airports: drawn on
 * a canvas, draggable, paused when off screen, still for reduced motion.
 */
export function Globe({ className = "" }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0;
    let dpr = 1;
    let yaw = -10 * RAD; // start over Europe and the Atlantic
    const pitch = 18 * RAD;
    let spin = 0.055; // rad/s
    let dragging = false;
    let lastX = 0;
    let visible = true;
    let raf = 0;
    let prev = performance.now();
    let clock = 0;

    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = canvas.clientWidth;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(w * dpr);
    };
    resize();
    const ro = new ResizeObserver(() => {
      resize();
      if (reduce) draw();
    });
    ro.observe(canvas);

    // Rotate a unit vector by yaw (around y) and pitch (around x).
    const rot = ([x, y, z]: V3): V3 => {
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const x1 = x * cy + z * sy;
      const z1 = -x * sy + z * cy;
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);
      return [x1, y * cp - z1 * sp, y * sp + z1 * cp];
    };

    function draw() {
      const size = w * dpr;
      const c = size / 2;
      const R = size * 0.4;
      ctx.clearRect(0, 0, size, size);

      // Atmosphere and the dark body of the globe
      const glow = ctx.createRadialGradient(c, c, R * 0.92, c, c, R * 1.32);
      // Light theme: a pale globe with dark land dots and deeper blue routes.
      const light = document.documentElement.dataset.theme === "light";
      const C = light
        ? { body0: "#f4f7fb", body1: "#dfe6f0", edge: "rgba(15,23,42,0.10)", dot: "#1e293b", dotA: 0.1, dotB: 0.55, route: "rgba(37,99,235,0.28)", trail: "37,99,235", head: "rgba(37,99,235,0.85)", core: "rgba(255,255,255,1)", port: "178,106,0" }
        : { body0: "#1b1b20", body1: "#0d0d10", edge: "rgba(255,255,255,0.07)", dot: "#d9dbe2", dotA: 0.18, dotB: 0.72, route: "rgba(59,130,246,0.16)", trail: "125,185,255", head: "rgba(125,185,255,0.8)", core: "rgba(255,255,255,0.95)", port: "245,184,46" };
      glow.addColorStop(0, "rgba(59,130,246,0.20)");
      glow.addColorStop(0.35, "rgba(59,130,246,0.07)");
      glow.addColorStop(1, "rgba(59,130,246,0)");
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(c, c, R * 1.32, 0, Math.PI * 2);
      ctx.fill();
      const body = ctx.createRadialGradient(c - R * 0.35, c - R * 0.45, R * 0.1, c, c, R);
      body.addColorStop(0, C.body0);
      body.addColorStop(1, C.body1);
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.arc(c, c, R, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = C.edge;
      ctx.lineWidth = 1 * dpr;
      ctx.stroke();

      // Land dots, brighter towards the viewer
      const ds = Math.max(1.7, 1.3 * dpr);
      for (const v of DOTS) {
        const [x, y, z] = rot(v);
        if (z <= 0.02) continue;
        ctx.globalAlpha = C.dotA + C.dotB * z;
        ctx.fillStyle = C.dot;
        ctx.fillRect(c + x * R - ds / 2, c - y * R - ds / 2, ds, ds);
      }
      ctx.globalAlpha = 1;

      const proj = (p: V3, alt: number) => {
        const [x, y, z] = rot(p);
        const k = 1 + alt;
        const sx = x * k;
        const sy = y * k;
        // Hidden behind the globe?
        const hidden = z < 0 && sx * sx + sy * sy < 1;
        return { x: c + sx * R, y: c - sy * R, hidden, z };
      };

      // Airports
      for (const v of PORTS) {
        const q = proj(v, 0);
        if (q.hidden || q.z < 0.05) continue;
        const pulse = (((clock * 0.6 + v[0] * 3) % 1) + 1) % 1;
        ctx.strokeStyle = `rgba(${C.port},${0.5 * (1 - pulse)})`;
        ctx.lineWidth = 1.2 * dpr;
        ctx.beginPath();
        ctx.arc(q.x, q.y, (2 + pulse * 7) * dpr, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = `rgb(${C.port})`;
        ctx.beginPath();
        ctx.arc(q.x, q.y, 1.8 * dpr, 0, Math.PI * 2);
        ctx.fill();
      }

      // Routes: a faint arc, and a bright comet (the aircraft) travelling along it
      for (const a of ARCS) {
        const pts = a.pts.map((s) => proj(s.p, s.alt));
        ctx.lineWidth = 1 * dpr;
        ctx.strokeStyle = C.route;
        ctx.beginPath();
        let pen = false;
        for (const q of pts) {
          if (q.hidden) {
            pen = false;
            continue;
          }
          if (pen) ctx.lineTo(q.x, q.y);
          else ctx.moveTo(q.x, q.y);
          pen = true;
        }
        ctx.stroke();

        const cycle = reduce ? 0.6 : (clock * a.speed + a.offset) % 1.35; // > 1: a pause between flights
        if (cycle > 1) continue;
        const head = Math.floor(cycle * (pts.length - 1));
        const tail = Math.max(0, head - 16);
        for (let i = tail; i < head; i++) {
          const p0 = pts[i];
          const p1 = pts[i + 1];
          if (p0.hidden || p1.hidden) continue;
          const f = (i - tail) / Math.max(1, head - tail);
          ctx.strokeStyle = `rgba(${C.trail},${0.08 + 0.85 * f})`;
          ctx.lineWidth = (0.8 + 1.6 * f) * dpr;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
        const h = pts[head];
        if (!h.hidden) {
          const g = ctx.createRadialGradient(h.x, h.y, 0, h.x, h.y, 9 * dpr);
          g.addColorStop(0, C.core);
          g.addColorStop(0.25, C.head);
          g.addColorStop(1, "rgba(59,130,246,0)");
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(h.x, h.y, 9 * dpr, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Rim light
      const rim = ctx.createRadialGradient(c, c, R * 0.8, c, c, R);
      rim.addColorStop(0, "rgba(0,0,0,0)");
      rim.addColorStop(1, "rgba(59,130,246,0.10)");
      ctx.fillStyle = rim;
      ctx.beginPath();
      ctx.arc(c, c, R, 0, Math.PI * 2);
      ctx.fill();
    }

    const frame = (now: number) => {
      const dt = Math.max(0, Math.min(0.05, (now - prev) / 1000)); // rAF time can be slightly before prev
      prev = now;
      clock += dt;
      if (!dragging) {
        spin += (0.055 - spin) * 0.02; // ease back to the idle spin after a drag
        yaw += spin * dt;
      }
      draw();
      raf = visible ? requestAnimationFrame(frame) : 0;
    };

    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible && !raf && !reduce) {
        prev = performance.now();
        raf = requestAnimationFrame(frame);
      }
    });
    io.observe(canvas);

    const down = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      canvas.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      lastX = e.clientX;
      yaw += (dx / w) * 3;
      spin = (dx / w) * 60;
      if (reduce) draw();
    };
    const up = () => (dragging = false);
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);

    if (reduce) draw();
    else raf = requestAnimationFrame(frame);
    // Theme switch: redraw at once (matters when the globe stands still).
    const themeWatch = new MutationObserver(() => draw());
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      cancelAnimationFrame(raf);
      themeWatch.disconnect();
      ro.disconnect();
      io.disconnect();
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
    };
  }, []);

  return <canvas ref={ref} className={`aspect-square w-full cursor-grab touch-pan-y active:cursor-grabbing ${className}`} aria-label="A globe with flights between airports" role="img" />;
}
