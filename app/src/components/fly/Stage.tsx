import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "../../lib/prefs";
import { registration, usePicture, type Picture } from "./fleet";

/** The aircraft itself, trimmed to its outline so its wheels are on the ground. */
export function Cutout({ p, style }: { p: Picture; style?: React.CSSProperties }) {
  const { left, top, right, bottom } = p.box;
  const [w, h] = [right - left, bottom - top];
  return (
    <span className="relative block overflow-hidden" style={{ aspectRatio: (w / h) * p.ratio, ...style }}>
      <img src={p.url} alt="" draggable={false} className="absolute max-w-none" style={{ width: `${100 / w}%`, left: `${(-100 * left) / w}%`, top: `${(-100 * top) / h}%` }} />
    </span>
  );
}

/** A photo smaller than this would only be a blur over the whole window. */
const LARGE = 1000;
const kindOf = (p: Picture) => (p.cutout ? "aircraft" : p.width >= LARGE ? "photo" : "print");

interface Layer {
  id: number;
  p: Picture;
  /** Liveries of one type are painted over each other; another type taxis in. */
  type: string;
}
/** How an aircraft on the apron moves: a spring for its place, and its nose dips when it brakes. */
interface Body {
  x: number;
  v: number;
  to: number;
  nose: number;
  dip: number;
  gone: boolean;
}

/** One second on the apron is about this fast: an aircraft is heavy, so no bounce in its place, a little in its nose gear. */
const ROLL = (2 * Math.PI) / 1.15;
const GEAR = (2 * Math.PI) / 0.42;

/**
 * The aircraft on the apron, its registration painted on the hangar behind it.
 * Another aircraft taxis in from behind while this one leaves; another livery
 * is painted on from nose to tail. Drag it away for the next or previous one.
 */
export function Stage({ image, tail, title, type, onStep }: { image: string | null; tail: string; title: string; type: string; /** Next (1) or previous (-1) livery; false when there is none. */ onStep: (by: 1 | -1) => boolean }) {
  const p = usePicture(image);
  const [layers, setLayers] = useState<Layer[]>([]);
  const stage = useRef<HTMLDivElement>(null);
  const els = useRef(new Map<number, HTMLDivElement>());
  const bodies = useRef(new Map<number, Body>());
  const world = useRef({ frame: 0, last: 0, look: 0, lookTo: 0, drag: null as null | { x: number; at: number; moved: boolean; id: number; trail: [number, number][] }, sent: 0 as 0 | 1 | -1, next: 1 });
  const painting = useRef<(() => void) | null>(null);
  const step = useRef(onStep);
  step.current = onStep;
  const now = useRef(layers);
  now.current = layers;

  const run = useRef(() => {});
  run.current = () => {
    const w = world.current;
    if (w.frame) return;
    w.last = performance.now();
    const tick = (time: number) => {
      const dt = Math.max(0, Math.min(0.032, (time - w.last) / 1000));
      w.last = time;
      let busy = false;
      // Two steps for every frame: stiff springs stay calm.
      for (const [id, b] of bodies.current) {
        const el = els.current.get(id);
        // Not on screen yet: it leaves as soon as it is, and is not forgotten.
        if (!el) {
          busy = true;
          continue;
        }
        const held = w.drag?.moved && w.drag.id === id;
        for (let i = 0; i < 2; i++) {
          const h = dt / 2;
          const a = held ? 0 : ROLL * ROLL * (b.to - b.x) - 2 * ROLL * b.v;
          if (!held) (b.v += a * h), (b.x += b.v * h);
          const g = -GEAR * GEAR * b.nose - 2 * 0.32 * GEAR * b.dip - Math.max(-9000, Math.min(9000, a)) * 0.016;
          b.dip += g * h;
          b.nose += b.dip * h;
        }
        el.style.transform = `translate3d(calc(-50% + ${b.x.toFixed(2)}px), 0, 0)`;
        el.style.setProperty("--nose", `${Math.max(-0.7, Math.min(0.7, b.nose)).toFixed(3)}deg`);
        if (b.gone && Math.abs(b.to - b.x) < 120) {
          bodies.current.delete(id);
          setLayers((l) => l.filter((x) => x.id !== id));
        } else if (held || Math.abs(b.to - b.x) > 0.3 || Math.abs(b.v) > 2 || Math.abs(b.nose) > 0.004 || Math.abs(b.dip) > 0.05) busy = true;
      }
      w.look += (w.lookTo - w.look) * Math.min(1, dt * 5);
      stage.current?.style.setProperty("--look", w.look.toFixed(4));
      if (Math.abs(w.lookTo - w.look) > 0.002) busy = true;
      w.frame = busy ? requestAnimationFrame(tick) : 0;
    };
    w.frame = requestAnimationFrame(tick);
  };
  useEffect(
    () => () => {
      cancelAnimationFrame(world.current.frame);
      world.current.frame = 0;
    },
    [],
  );

  // A new picture is there: the one before stays until then.
  useEffect(() => {
    if (p === undefined) return;
    const w = world.current;
    const before = now.current.at(-1);
    if (!p) {
      for (const b of bodies.current.values()) ((b.gone = true), (b.to = 2400));
      if (before && !before.p.cutout) setLayers([]);
      return run.current();
    }
    if (before?.p === p) return;
    const id = w.next++;
    const width = stage.current?.clientWidth ?? 1500;
    const still = prefersReducedMotion();
    const old = before && bodies.current.get(before.id);
    const repaint = !still && !w.sent && old && !old.gone && before.type === type && p.cutout && Math.abs(before.p.box.right - before.p.box.left - (p.box.right - p.box.left)) < 0.04;
    if (p.cutout) {
      // Forward, unless it was pushed back by hand.
      const way = w.sent || (p.right ? 1 : -1);
      if (repaint) bodies.current.set(id, { ...old });
      else bodies.current.set(id, { x: still ? 0 : -way * width * 0.92, v: 0, to: 0, nose: 0, dip: 0, gone: false });
      if (!repaint) for (const [key, b] of bodies.current) if (key !== id) ((b.gone = true), (b.to = way * width * 1.1), (b.x = still ? b.to : b.x));
    } else for (const b of bodies.current.values()) ((b.gone = true), (b.to = (w.sent || 1) * width * 1.1));
    w.sent = 0;
    setLayers((l) => [...l.filter((x) => (x.p.cutout ? bodies.current.has(x.id) : true)).slice(-3), { id, p, type }]);
    if (repaint) {
      // Both are on screen, each cut off where the paint has got to.
      painting.current = () => {
        const [a, b] = [els.current.get(before.id), els.current.get(id)];
        if (b) b.style.opacity = "0";
        for (const el of [a, b]) el?.getAnimations().forEach((x) => x.finish());
        const from = (side: string) => (side === "new") === p.right;
        const cut = (side: string, k: number) => (from(side) ? `inset(-20% -5% -60% ${k}%)` : `inset(-20% ${k}% -60% -5%)`);
        const timing = { duration: 780, easing: "cubic-bezier(0.55, 0, 0.2, 1)", fill: "both" } as const;
        const start = () => {
          if (b) b.style.opacity = "";
          const paint = b?.animate({ clipPath: [cut("new", 105), cut("new", -5)] }, timing);
          a?.animate({ clipPath: [cut("old", -5), cut("old", 105)] }, timing);
          if (paint) paint.finished.then(() => done(paint), () => {});
          else done();
        };
        const done = (paint?: Animation) => {
          bodies.current.delete(before.id);
          setLayers((l) => l.filter((x) => x.id !== before.id));
          paint?.cancel();
        };
        // Large pictures take a moment to unpack.
        (b?.querySelector("img")?.decode() ?? Promise.resolve()).then(start, start);
      };
    }
    run.current();
    // Photos fade over each other; the ones below are gone once they are covered.
    const t = setTimeout(() => setLayers((l) => l.filter((x) => x.id === id || x.id > id || x.p.cutout)), 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `type` belongs to this picture
  }, [p]);

  // In its place before the first frame.
  useLayoutEffect(() => {
    painting.current?.();
    painting.current = null;
    for (const [id, b] of bodies.current) {
      const el = els.current.get(id);
      if (el) el.style.transform = `translate3d(calc(-50% + ${b.x}px), 0, 0)`;
    }
  }, [layers]);

  const down = (e: React.PointerEvent) => {
    const last = layers.at(-1);
    const b = last && bodies.current.get(last.id);
    if (e.button !== 0 || !last || !b || b.gone || prefersReducedMotion()) return;
    world.current.drag = { x: e.clientX, at: b.x, moved: false, id: last.id, trail: [[e.clientX, performance.now()]] };
  };
  const move = (e: React.PointerEvent) => {
    const w = world.current;
    if (prefersReducedMotion()) return;
    w.lookTo = (e.clientX / window.innerWidth) * 2 - 1;
    const d = w.drag;
    const b = d && bodies.current.get(d.id);
    if (d && b) {
      const dx = e.clientX - d.x;
      if (!d.moved && Math.abs(dx) > 8) {
        d.moved = true;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }
      if (d.moved) {
        const t = performance.now();
        d.trail = [...d.trail.filter(([, at]) => t - at < 90), [e.clientX, t]];
        b.x = d.at + dx;
      }
    }
    run.current();
  };
  const up = () => {
    const w = world.current;
    const d = w.drag;
    w.drag = null;
    const b = d?.moved && bodies.current.get(d.id);
    if (!d || !b) return;
    const [[x0, t0], [x1, t1]] = [d.trail[0]!, d.trail.at(-1)!];
    // Held still before letting go: no speed of its own.
    b.v = t1 > t0 && performance.now() - t1 < 60 ? ((x1 - x0) / (t1 - t0)) * 1000 : 0;
    // Where it would roll to by itself.
    const lands = b.x + b.v * 0.35;
    const way = lands > 0 ? 1 : -1;
    if (Math.abs(lands) > window.innerWidth * 0.22 && step.current(way)) {
      w.sent = way;
      b.to = way * window.innerWidth * 1.1;
    }
    run.current();
  };

  const mark = registration(tail) || title;
  return (
    <div ref={stage} className="fly-stage" role="img" aria-label={title} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <div className="fly-mark" style={{ "--letters": Math.max(5, Math.min(mark.length, 22)) } as React.CSSProperties} aria-hidden>
        {[...mark].map((c, i) => (
          <span key={`${i}${c}`} style={{ "--i": i } as React.CSSProperties}>{c === " " ? "\u00a0" : c}</span>
        ))}
      </div>
      <div className="fly-ground" aria-hidden />
      {layers.map((l, i) => {
        const kind = kindOf(l.p);
        const { box } = l.p;
        if (kind === "aircraft")
          return (
            <div key={l.id} ref={(el) => void (el ? els.current.set(l.id, el) : els.current.delete(l.id))} className="fly-aircraft" style={{ "--ratio": ((box.right - box.left) / (box.bottom - box.top)) * l.p.ratio, "--gear": l.p.right ? "44%" : "56%" } as React.CSSProperties}>
              <div>
                <Cutout p={l.p} />
              </div>
            </div>
          );
        // A small photo hangs on the wall instead.
        return <img key={l.id} src={l.p.url} alt="" draggable={false} className={`fly-${kind} ${i < layers.length - 1 && layers.at(-1)!.p.cutout ? "is-leaving" : ""}`} style={kind === "print" ? { width: l.p.width * 1.4 } : undefined} />;
      })}
    </div>
  );
}
