import { useEffect, useMemo, useRef } from "react";
import type { Ground, Stand } from "../../lib/addons";
import { prefersReducedMotion } from "../../lib/prefs";
import { standSize } from "../../lib/stands";

/** Where the flight starts, by the simulator's name for it. */
export interface Place {
  runway: boolean;
  name: string;
}

// The colours of the apron scene (styles.css, .fly): a canvas cannot read them cheaply on every frame.
const C = { field: "#35425a", apron: "#3e4c67", terminal: "#8291ab", road: "#445370", taxi: "#5d6e8c", lead: "#7285a5", runway: "#1c2434", white: "#f4f6fa", stand: "#c3cee2", name: "#a9b7cf", chosen: "#d9f064", ink: "#161616" };

interface End {
  name: string;
  x: number;
  y: number;
  heading: number;
}
const rad = (deg: number) => (deg * Math.PI) / 180;

/** The two ends of every runway, where an aircraft lines up. */
export const runwayEnds = (g: Ground): End[] =>
  g.runways.flatMap((r) => {
    const [dx, dy] = [(Math.sin(rad(r.heading)) * r.length) / 2, (Math.cos(rad(r.heading)) * r.length) / 2];
    return [
      { name: r.names[0], x: r.x - dx, y: r.y - dy, heading: r.heading },
      { name: r.names[1], x: r.x + dx, y: r.y + dy, heading: (r.heading + 180) % 360 },
    ];
  });

/** An aircraft from above, nose up, one unit long and wide. */
const PLANE = typeof Path2D === "undefined" ? null : new Path2D("M0-.5C.035-.5.055-.44.055-.38V-.16L.5.12V.2L.055.07V.31L.19.41V.47L0 .42-.19.47V.41L-.055.31V.07L-.5.2V.12L-.055-.16V-.38C-.055-.44-.035-.5 0-.5Z");

interface View {
  /** The place in the middle, in metres, and pixels per metre. */
  x: number;
  y: number;
  s: number;
}

/** The airport as the simulator has it. Click a stand or the start of a runway; drag and scroll to look around. */
export function GroundPlan({ ground, stands, sized, only, value, point, look, onChange, onPoint, left }: { ground: Ground; stands: Stand[]; /** How large they are is known. */ sized: boolean; /** The stands of this size stand out. */ only: string | null; value: Place | null; /** What the pointer is on, here or in the table. */ point: Place | null; /** Stands to bring into view. */ look: string[] | null; onChange: (p: Place | null) => void; onPoint: (p: Place | null) => void; /** Pixels on the left that are covered. */ left: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ value, point, only, sized, onChange, onPoint });
  live.current = { value, point, only, sized, onChange, onPoint };
  const redraw = useRef(() => {});
  const goTo = useRef((_: Place | null) => {});
  const lookAt = useRef((_: string[]) => {});
  const ends = useMemo(() => runwayEnds(ground), [ground]);

  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext("2d")!;
    // Built once, in metres: thousands of taxiway parts in a few strokes.
    const byWidth = new Map<number, Path2D>();
    for (const [x1, y1, x2, y2, w] of ground.taxiways) {
      const width = Math.max(4, Math.round(w / 4) * 4);
      const p = byWidth.get(width) ?? new Path2D();
      byWidth.set(width, p);
      p.moveTo(x1, y1);
      p.lineTo(x2, y2);
    }
    const lines = new Path2D();
    for (const [x1, y1, x2, y2] of ground.taxiways) (lines.moveTo(x1, y1), lines.lineTo(x2, y2));
    const roads = new Path2D();
    for (const [x1, y1, x2, y2] of ground.roads) (roads.moveTo(x1, y1), roads.lineTo(x2, y2));

    const shapes = (list: [number, number][][] | undefined) => {
      const p = new Path2D();
      for (const edge of list ?? []) {
        edge.forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y)));
        p.closePath();
      }
      return p;
    };
    const [aprons, terminals] = [shapes(ground.aprons), shapes(ground.terminals)];

    let [w, h] = [0, 0];
    const xs = [...stands.map((s) => s.x), ...ends.map((e) => e.x)];
    const ys = [...stands.map((s) => s.y), ...ends.map((e) => e.y)];
    const [x0, x1, y0, y1] = xs.length ? [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] : [-500, 500, -500, 500];
    const whole = (): View => {
      const s = Math.min((w - left - 90) / Math.max(400, x1 - x0), (h - 130) / Math.max(400, y1 - y0));
      return { x: (x0 + x1) / 2 - left / 2 / s, y: (y0 + y1) / 2, s };
    };
    const around = (names: string[]): View => {
      const at = stands.filter((s) => names.includes(s.name));
      if (!at.length) return whole();
      const [ax, bx, ay, by] = [Math.min(...at.map((s) => s.x)), Math.max(...at.map((s) => s.x)), Math.min(...at.map((s) => s.y)), Math.max(...at.map((s) => s.y))];
      const s = Math.min(1.3, Math.max(whole().s, Math.min((w - left - 160) / (bx - ax + 120), (h - 160) / (by - ay + 120))));
      return { x: (ax + bx) / 2 - left / 2 / s, y: (ay + by) / 2, s };
    };
    const place = (p: Place | null): { x: number; y: number; heading: number; radiusM?: number } | undefined => (p ? (p.runway ? ends.find((e) => e.name === p.name) : stands.find((s) => s.name === p.name)) : undefined);
    const close = (p: Place | null): View => {
      const at = place(p);
      if (!at) return whole();
      const s = Math.max(p!.runway ? 0.35 : 1.1, whole().s);
      return { x: at.x - left / 2 / s, y: at.y, s };
    };
    let view: View | null = null;
    /** The runways are laid out when the plan opens, and the aircraft rolls onto its place: 0 to 1. */
    let laid = prefersReducedMotion() ? 1 : 0;
    let parked = 1;
    let own: Place | null = null;
    const hoverTo = (p: Place | null) => {
      if (p?.name === own?.name && p?.runway === own?.runway) return;
      own = p;
      live.current.onPoint(p);
    };
    let frame = 0;
    const px = (x: number, y: number): [number, number] => [(x - view!.x) * view!.s + w / 2, h / 2 - (y - view!.y) * view!.s];

    const plane = (x: number, y: number, heading: number, size: number, color: string) => {
      ctx.save();
      ctx.translate(...px(x, y));
      ctx.rotate(rad(heading));
      ctx.scale(size, size);
      ctx.fillStyle = color;
      if (PLANE) ctx.fill(PLANE);
      ctx.restore();
    };
    const label = (text: string, x: number, y: number, font: string, color: string) => {
      ctx.font = font;
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
    };

    const draw = () => {
      frame = 0;
      if (!view || !w) return;
      const dpr = window.devicePixelRatio || 1;
      const { x, y, s } = view;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = C.field;
      ctx.fillRect(0, 0, w, h);
      // In metres, north up.
      ctx.setTransform(dpr * s, 0, 0, -dpr * s, dpr * (w / 2 - x * s), dpr * (h / 2 + y * s));
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.fillStyle = C.apron;
      ctx.fill(aprons, "evenodd");
      ctx.strokeStyle = C.road;
      ctx.lineWidth = Math.max(6, 0.7 / s);
      ctx.stroke(roads);
      ctx.strokeStyle = C.taxi;
      for (const [width, p] of byWidth) {
        ctx.lineWidth = Math.max(width, 1.2 / s);
        ctx.stroke(p);
      }
      if (s > 0.25) {
        ctx.strokeStyle = C.lead;
        ctx.lineWidth = Math.max(0.6, 1 / s);
        ctx.stroke(lines);
      }
      ctx.fillStyle = C.terminal;
      ctx.fill(terminals);
      ctx.lineCap = "butt";
      for (const r of ground.runways) {
        ctx.save();
        ctx.translate(r.x, r.y);
        ctx.rotate(-rad(r.heading));
        const width = Math.max(r.width, 5 / s);
        ctx.fillStyle = C.runway;
        const from = -r.length / 2;
        ctx.beginPath();
        ctx.rect(-width, from, 2 * width, r.length * laid);
        ctx.clip();
        ctx.fillRect(-width / 2, from, width, r.length);
        ctx.strokeStyle = C.white;
        ctx.lineWidth = Math.max(0.9, 1 / s);
        ctx.setLineDash([36, 24]);
        ctx.beginPath();
        ctx.moveTo(0, -r.length / 2 + 120);
        ctx.lineTo(0, r.length / 2 - 120);
        ctx.stroke();
        ctx.setLineDash([]);
        if (s > 0.12) {
          // The threshold: the bars a pilot lines up on.
          ctx.lineWidth = r.width / 18;
          for (const end of [-1, 1])
            for (let i = 0; i < 8; i++) {
              const at = ((i + 0.5) / 8 - 0.5) * r.width * 0.86;
              ctx.beginPath();
              ctx.moveTo(at, end * (r.length / 2 - 8));
              ctx.lineTo(at, end * (r.length / 2 - 38));
              ctx.stroke();
            }
        }
        ctx.restore();
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const { value, point: hover, only, sized } = live.current;
      const is = (p: Place | null, runway: boolean, name: string) => p?.runway === runway && p.name === name;
      const inside = (a: number, b: number, m: number) => a > -m && b > -m && a < w + m && b < h + m;
      if (s > 0.16)
        for (const [name, nx, ny] of ground.names) {
          const [a, b] = px(nx, ny);
          if (inside(a, b, 20)) label(name, a, b, "500 11px Poppins, sans-serif", C.name);
        }
      for (const st of stands) {
        const [a, b] = px(st.x, st.y);
        const r = st.radiusM * s;
        if (!inside(a, b, r + 40) || is(value, false, st.name)) continue;
        const over = is(hover, false, st.name);
        const faint = only && !over && standSize(st)?.name !== only ? 0.2 : 1;
        if (r > 9) {
          ctx.beginPath();
          ctx.arc(a, b, r, 0, 7);
          ctx.strokeStyle = over ? C.white : C.stand;
          ctx.globalAlpha = over ? 1 : 0.55 * faint;
          ctx.lineWidth = over ? 2 : 1;
          ctx.stroke();
          ctx.globalAlpha = faint;
          if (over) plane(st.x, st.y, st.heading, r * 1.6, "rgb(244 246 250 / 0.25)");
          if (r > 15) label(st.name, a, b, `500 ${Math.min(14, 9 + r / 12)}px Poppins, sans-serif`, over ? C.white : C.stand);
          ctx.globalAlpha = 1;
        } else {
          ctx.globalAlpha = faint;
          ctx.beginPath();
          // As large as there is room for, and the gates stand out.
          ctx.arc(a, b, over ? 9 : Math.max(3.4, Math.min(7, 32 * s)), 0, 7);
          ctx.fillStyle = over ? C.chosen : st.kind === "gate" ? C.white : C.stand;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }
      ctx.globalAlpha = Math.max(0, laid * 3 - 2);
      for (const e of ends) {
        // The number stands before the threshold, as it is read on approach.
        const [a, b] = px(e.x - Math.sin(rad(e.heading)) * (22 / s), e.y - Math.cos(rad(e.heading)) * (22 / s));
        const chosen = is(value, true, e.name);
        if (chosen) continue;
        label(e.name, a, b, "600 14px Poppins, sans-serif", is(hover, true, e.name) ? C.chosen : C.white);
      }
      ctx.globalAlpha = 1;
      const at = place(value);
      if (value && at) {
        const [a, b] = px(at.x, at.y);
        const r = Math.max(15, (at.radiusM ?? 30) * s);
        ctx.beginPath();
        ctx.arc(a, b, r, 0, 7);
        ctx.fillStyle = C.chosen;
        ctx.fill();
        if (parked < 1) {
          ctx.beginPath();
          ctx.arc(a, b, r * (1 + parked * 1.6), 0, 7);
          ctx.strokeStyle = C.chosen;
          ctx.lineWidth = 3 * (1 - parked);
          ctx.stroke();
        }
        // Along its own heading, from the taxiway onto the stand.
        const back = ((1 - parked) ** 3 * 5 * r) / s;
        plane(at.x - Math.sin(rad(at.heading)) * back, at.y - Math.cos(rad(at.heading)) * back, at.heading, r * 1.62, back * s > r * 0.8 ? C.chosen : C.ink);
      }
      // Its name and what it is for, while the pointer is on it.
      const h0 = place(hover);
      const under = hover && !hover.runway ? stands.find((x) => x.name === hover.name) : undefined;
      const size = sized && under ? standSize(under) : undefined;
      if (hover && h0?.radiusM && (size || h0.radiusM * s <= 15)) {
        const text = size ? `${hover.name}, ${size.name}` : hover.name;
        const [a, b] = px(h0.x, h0.y);
        ctx.font = "500 13px Poppins, sans-serif";
        const tw = ctx.measureText(text).width + 18;
        ctx.fillStyle = C.white;
        ctx.beginPath();
        ctx.roundRect(a - tw / 2, b - 38, tw, 26, 6);
        ctx.fill();
        label(text, a, b - 24.5, "500 13px Poppins, sans-serif", C.ink);
      }
    };
    const ask = () => {
      frame ||= requestAnimationFrame(draw);
    };
    redraw.current = ask;

    let glide = 0;
    const move = (to: View, ms = 700) => {
      cancelAnimationFrame(glide);
      if (!view || prefersReducedMotion()) {
        view = to;
        return ask();
      }
      const from = view;
      const t0 = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - t0) / ms);
        const e = 1 - (1 - t) ** 4;
        const s = from.s * (to.s / from.s) ** e;
        // The place itself moves with the zoom, so it stays in sight.
        const k = Math.abs(to.s - from.s) < 1e-6 ? e : (1 / from.s - 1 / s) / (1 / from.s - 1 / to.s);
        view = { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, s };
        ask();
        if (t < 1) glide = requestAnimationFrame(step);
      };
      glide = requestAnimationFrame(step);
    };
    let play = 0;
    const animate = (ms: number, set: (t: number) => void) => {
      cancelAnimationFrame(play);
      if (prefersReducedMotion()) return (set(1), ask());
      const t0 = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - t0) / ms);
        set(t);
        ask();
        if (t < 1) play = requestAnimationFrame(step);
      };
      play = requestAnimationFrame(step);
    };
    goTo.current = (p) => {
      laid = 1;
      if (place(p)) (parked = 0), animate(1100, (t) => (parked = t));
      move(close(p));
    };
    lookAt.current = (names) => move(around(names));

    const sized = new ResizeObserver(() => {
      const dpr = window.devicePixelRatio || 1;
      const first = !w;
      [w, h] = [el.clientWidth, el.clientHeight];
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
      if (first) {
        view = close(live.current.value);
        // Up from the apron until the whole airport is in sight, while its runways are laid out.
        if (!prefersReducedMotion()) {
          const to = view;
          view = { ...to, s: to.s * 3.4, x: to.x + left / 2 / to.s - left / 2 / (to.s * 3.4) };
          move(to, 1500);
          animate(1300, (t) => (laid = 1 - (1 - t) ** 3));
        }
      }
      draw();
    });
    sized.observe(el);
    void document.fonts?.ready.then(ask);

    const find = (a: number, b: number): Place | null => {
      let best: Place | null = null;
      let near = Infinity;
      for (const e of ends) {
        const [x, y] = px(e.x - Math.sin(rad(e.heading)) * (14 / view!.s), e.y - Math.cos(rad(e.heading)) * (14 / view!.s));
        const d = Math.hypot(a - x, b - y);
        if (d < 24 && d < near) [best, near] = [{ runway: true, name: e.name }, d];
      }
      for (const st of stands) {
        const [x, y] = px(st.x, st.y);
        const d = Math.hypot(a - x, b - y);
        if (d < Math.max(16, st.radiusM * view!.s) && d < near) [best, near] = [{ runway: false, name: st.name }, d];
      }
      return best;
    };
    let drag: { x: number; y: number; view: View; moved: boolean } | null = null;
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || !view) return;
      cancelAnimationFrame(glide);
      el.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, view, moved: false };
    };
    const pointer = (e: PointerEvent) => {
      if (!view) return;
      if (drag) {
        const [dx, dy] = [e.clientX - drag.x, e.clientY - drag.y];
        drag.moved ||= Math.hypot(dx, dy) > 4;
        if (drag.moved) view = { ...drag.view, x: drag.view.x - dx / view.s, y: drag.view.y + dy / view.s };
      } else {
        hoverTo(find(e.offsetX, e.offsetY));
      }
      el.style.cursor = drag?.moved ? "grabbing" : own ? "pointer" : "grab";
      ask();
    };
    const up = (e: PointerEvent) => {
      if (drag && !drag.moved && view) {
        const p = find(e.offsetX, e.offsetY);
        if (p) live.current.onChange(p);
      }
      drag = null;
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!view) return;
      cancelAnimationFrame(glide);
      const s = Math.min(6, Math.max(whole().s * 0.6, view.s * Math.exp(-e.deltaY * 0.0016)));
      const [a, b] = [e.offsetX - w / 2, h / 2 - e.offsetY];
      view = { s, x: view.x + a / view.s - a / s, y: view.y + b / view.s - b / s };
      hoverTo(null);
      ask();
    };
    const leave = () => {
      hoverTo(null);
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", pointer);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointerleave", leave);
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      sized.disconnect();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(glide);
      cancelAnimationFrame(play);
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", pointer);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointerleave", leave);
      el.removeEventListener("wheel", wheel);
    };
  }, [ground, stands, ends, left]);

  // Chosen in the list or on the plan: go and look at it. Not when the plan opens with one.
  const was = useRef(value);
  useEffect(() => {
    if (was.current === value) return redraw.current();
    was.current = value;
    goTo.current(value);
  }, [value]);
  useEffect(() => redraw.current(), [point, only, sized]);
  useEffect(() => {
    if (look) lookAt.current(look);
  }, [look]);

  return <canvas ref={canvas} className="fly-plan" aria-hidden />;
}
