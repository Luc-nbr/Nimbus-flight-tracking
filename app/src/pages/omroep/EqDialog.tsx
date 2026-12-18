import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent } from "react";
import { createPortal } from "react-dom";
import { Button } from "../../components/ui";
import { CloseIcon } from "../../components/icons";
import { roomRt60, type Playing } from "../../lib/omroep/engine";
import { PRESETS, type Band, type BandType, type Pass } from "../../lib/omroep/presets";
import { engine, fxChanged, sampleBuffer, useOmroep, notify } from "../../lib/omroep/store";
import { Check, Slider, fmtDb, fmtHz, fmtMs, fmtPct, PlayIcon, StopIcon, smallSelect } from "./controls";
import { COLORS, FREQS, dbOf, drawGrid, drawSpectrum, drawTotal, curvePath, fOf, sizeCanvas, xOf, yOf } from "./eqDraw";
import { PresetBar } from "./PresetBar";

const NODE_LABELS = ["H", "1", "2", "3", "4", "5", "6", "L"];
const NODE_NAMES = ["Low cut", "Band 1", "Band 2", "Band 3", "Band 4", "Band 5", "Band 6", "High cut"];
const TYPE_LABEL: Record<BandType, string> = { peaking: "Bell", lowshelf: "Low shelf", highshelf: "High shelf", notch: "Notch" };
const SLOPES = [12, 24, 36, 48] as const;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const roundHz = (f: number) => (f < 100 ? Math.round(f) : f < 1000 ? Math.round(f / 5) * 5 : Math.round(f / 10) * 10);

/** The PA tuner: an EQ graph with draggable nodes, the amplifier, speakers, room and noise, and a looping preview. */
export function EqDialog({ onClose }: { onClose: () => void }) {
  const { config } = useOmroep();
  const [sel, setSel] = useState(3);
  const [sample, setSample] = useState("__chime");
  const [playing, setPlaying] = useState(false);
  const [bypass, setBypass] = useState(false);
  const loop = useRef<Playing | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const grBar = useRef<HTMLDivElement>(null);
  const grText = useRef<HTMLSpanElement>(null);
  const drag = useRef<{ node: number; id: number } | null>(null);

  const fx = config?.fx;

  // Stop the preview and A/B when the dialog closes.
  useEffect(
    () => () => {
      loop.current?.stop();
      engine().setBypass(false);
    },
    [],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Draw every frame: the live spectrum moves, and the curve follows every change.
  useEffect(() => {
    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const cv = canvas.current;
      const f = engine().fx;
      if (!cv) return;
      const { w, h, ctx } = sizeCanvas(cv);
      if (!w || !h) return;
      const pa = engine();
      ctx.clearRect(0, 0, w, h);
      drawGrid(ctx, w, h, true);
      drawSpectrum(ctx, pa, w, h);
      const curve = pa.response(f.eq, FREQS);
      // The selected element's own curve, in its colour.
      const part = sel === 0 ? curve.parts.hpf : sel === 7 ? curve.parts.lpf : curve.parts.bands[sel - 1];
      curvePath(ctx, part, w, h);
      ctx.strokeStyle = COLORS[sel];
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      drawTotal(ctx, curve, w, h);
      nodes(f.eq.hpf, f.eq.bands, f.eq.lpf, w, h).forEach((n, i) => {
        ctx.beginPath();
        ctx.arc(n.x, n.y, i === sel ? 10 : 8, 0, Math.PI * 2);
        ctx.fillStyle = n.on ? COLORS[i] : "rgba(120,120,128,.5)";
        ctx.globalAlpha = n.on ? 1 : 0.6;
        ctx.fill();
        if (i === sel) {
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        ctx.fillStyle = "#0b0b0c";
        ctx.font = '600 10px "Poppins", system-ui, sans-serif';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(NODE_LABELS[i], n.x, n.y + 0.5);
        ctx.textAlign = "start";
      });
      // Compressor gain reduction.
      const gr = Math.max(0, -pa.reduction);
      if (grBar.current) grBar.current.style.width = `${Math.min(100, (gr / 20) * 100)}%`;
      if (grText.current) grText.current.textContent = `${gr.toFixed(1)} dB`;
    };
    frame();
    return () => cancelAnimationFrame(raf);
  }, [sel]);

  if (!config || !fx) return null;
  const eq = fx.eq;
  const change = () => fxChanged();

  const hit = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const list = nodes(eq.hpf, eq.bands, eq.lpf, r.width, r.height);
    let best = -1;
    let dist = 16;
    list.forEach((n, i) => {
      const d = Math.hypot(n.x - x, n.y - y);
      if (d < dist) {
        dist = d;
        best = i;
      }
    });
    return { best, x, y, w: r.width, h: r.height };
  };

  const moveNode = (i: number, x: number, y: number, w: number, h: number) => {
    const freq = roundHz(clamp(fOf(x, w), 20, 20000));
    if (i === 0) eq.hpf.freq = clamp(freq, 20, 2000);
    else if (i === 7) eq.lpf.freq = clamp(freq, 1000, 20000);
    else {
      const b = eq.bands[i - 1];
      b.freq = freq;
      if (b.type !== "notch") b.gain = Math.round(clamp(dbOf(y, h), -24, 24) * 10) / 10;
    }
    change();
  };

  const onDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const { best } = hit(e);
    if (best < 0) return;
    setSel(best);
    drag.current = { node: best, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    const { x, y, w, h, best } = hit(e);
    e.currentTarget.style.cursor = d ? "grabbing" : best >= 0 ? "grab" : "default";
    if (d && d.id === e.pointerId) moveNode(d.node, x, y, w, h);
  };
  const onUp = () => {
    drag.current = null;
  };
  const onDouble = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const list = nodes(eq.hpf, eq.bands, eq.lpf, r.width, r.height);
    const i = list.findIndex((n) => Math.hypot(n.x - (e.clientX - r.left), n.y - (e.clientY - r.top)) < 16);
    if (i < 0) return;
    const el = i === 0 ? eq.hpf : i === 7 ? eq.lpf : eq.bands[i - 1];
    el.on = !el.on;
    change();
  };
  const onWheel = (e: ReactWheelEvent<HTMLCanvasElement>) => {
    const up = e.deltaY < 0;
    if (sel === 0 || sel === 7) {
      const p = sel === 0 ? eq.hpf : eq.lpf;
      const at = SLOPES.indexOf(p.slope);
      p.slope = SLOPES[clamp(at + (up ? 1 : -1), 0, SLOPES.length - 1)];
    } else {
      const b = eq.bands[sel - 1];
      b.q = Math.round(clamp(b.q * (up ? 1.12 : 1 / 1.12), 0.1, 18) * 100) / 100;
    }
    change();
  };

  const togglePreview = async () => {
    if (loop.current) {
      loop.current.stop();
      loop.current = null;
      setPlaying(false);
      return;
    }
    try {
      const buf = await sampleBuffer(sample);
      const p = engine().preview(buf);
      loop.current = p;
      setPlaying(true);
      void p.then(() => {
        if (loop.current === p) {
          loop.current = null;
          setPlaying(false);
        }
      });
    } catch (e) {
      notify(`Cannot play the preview: ${e instanceof Error ? e.message : String(e)}`, true);
    }
  };
  const changeSample = (v: string) => {
    setSample(v);
    if (loop.current) {
      loop.current.stop();
      loop.current = null;
      setPlaying(false);
    }
  };

  const selName = NODE_NAMES[sel];
  const selEl = sel === 0 ? eq.hpf : sel === 7 ? eq.lpf : eq.bands[sel - 1];
  const readout =
    sel === 0 || sel === 7
      ? `${fmtHz((selEl as Pass).freq)} · ${(selEl as Pass).slope} dB/oct`
      : `${TYPE_LABEL[(selEl as Band).type]} · ${fmtHz((selEl as Band).freq)} · ${(selEl as Band).type === "notch" ? "" : `${fmtDb((selEl as Band).gain)} · `}Q ${(selEl as Band).q.toFixed(2)}`;

  return createPortal(
    <div className="fade-enter fixed inset-0 z-50 grid place-items-center bg-bg/80 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Tune the PA" onClick={onClose}>
      <div className="pop-enter flex max-h-full w-full max-w-[1080px] flex-col overflow-hidden rounded-2xl border border-line bg-panel" onClick={(e) => e.stopPropagation()}>
        <header className="flex flex-wrap items-center gap-3 border-b border-hair px-5 py-3">
          <div className="mr-auto">
            <div className="label">Cabin PA</div>
            <h2 className="display text-[20px] leading-tight">Tune the PA</h2>
          </div>
          <PresetBar />
          <button onClick={onClose} className="icon-pop flex h-8 w-8 items-center justify-center rounded-full bg-panel-2 text-muted hover:bg-panel-3 hover:text-text" aria-label="Close">
            <CloseIcon width={14} height={14} />
          </button>
        </header>

        <div className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {/* Preview */}
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={() => void togglePreview()} className={`press inline-flex h-9 items-center gap-2 rounded-full px-4 text-[12.5px] font-medium ${playing ? "bg-bad/15 text-bad" : "bg-solid text-solid-ink"}`}>
              {playing ? <StopIcon size={13} /> : <PlayIcon size={13} />}
              {playing ? "Stop preview" : "Preview loop"}
            </button>
            <select value={sample} onChange={(e) => changeSample(e.target.value)} className={smallSelect} aria-label="Preview sound">
              <option value="__chime">The chime</option>
              {config.sounds.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <button
              onClick={() => {
                const next = !bypass;
                setBypass(next);
                engine().setBypass(next);
              }}
              className={`press h-9 rounded-full px-4 text-[12.5px] font-medium ${bypass ? "bg-warn/20 text-warn" : "bg-panel-3 text-text"}`}
              aria-pressed={bypass}
              title="Compare with the sound without the PA effect"
            >
              {bypass ? "B · without PA" : "A · with PA"}
            </button>
            <span className="ml-auto text-[11.5px] text-muted">Drag a point · scroll for width or slope · double-click to switch it off</span>
          </div>

          {/* Graph */}
          <div className="overflow-hidden rounded-xl bg-[#0d1017] ring-1 ring-inset ring-white/5">
            <div className="flex items-center gap-2 px-3 pt-2 text-[11.5px] text-white/70">
              <span className="h-2 w-2 rounded-full" style={{ background: COLORS[sel] }} />
              <span className="font-medium text-white/90">{selName}</span>
              <span className="tabular">{readout}</span>
              {!selEl.on && <span className="text-white/45">(off)</span>}
            </div>
            <canvas
              ref={canvas}
              className="block h-[300px] w-full touch-none select-none"
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              onDoubleClick={onDouble}
              onWheel={onWheel}
            />
          </div>

          {/* Bands */}
          <div className="grid grid-cols-8 gap-2 max-lg:grid-cols-4">
            {NODE_LABELS.map((_, i) => (
              <BandColumn key={i} index={i} selected={i === sel} onSelect={() => setSel(i)} />
            ))}
          </div>

          {/* Amplifier, speakers, room, noise */}
          <div className="grid gap-3 md:grid-cols-3">
            <Section title="Amplifier" hint="Drive is how hard the old amplifier is pushed; the compressor evens out the voice.">
              <Slider label="Drive" value={fx.drive} min={0} max={1} format={fmtPct} onChange={(v) => ((fx.drive = v), change())} />
              <Slider label="Threshold" value={fx.comp.threshold} min={-50} max={0} step={0.5} format={(v) => `${v.toFixed(1)} dB`} onChange={(v) => ((fx.comp.threshold = v), change())} />
              <Slider label="Ratio" value={fx.comp.ratio} min={1} max={20} step={0.5} format={(v) => `${v.toFixed(1)} : 1`} onChange={(v) => ((fx.comp.ratio = v), change())} />
              <Slider label="Attack" value={fx.comp.attack} min={0.5} max={100} log round={(v) => Math.round(v * 10) / 10} format={fmtMs} onChange={(v) => ((fx.comp.attack = v), change())} />
              <Slider label="Release" value={fx.comp.release} min={20} max={1000} log round={Math.round} format={fmtMs} onChange={(v) => ((fx.comp.release = v), change())} />
              <Slider label="Output" value={fx.output} min={-12} max={12} step={0.5} format={fmtDb} onChange={(v) => ((fx.output = v), change())} />
              <div className="space-y-1 pt-1">
                <div className="flex justify-between text-[11.5px] text-muted">
                  <span>Gain reduction</span>
                  <span ref={grText} className="tabular">
                    0.0 dB
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-panel-3">
                  <div ref={grBar} className="h-full w-0 rounded-full bg-warn transition-[width] duration-75" />
                </div>
              </div>
            </Section>
            <Section title="Speakers and cabin" hint="Several ceiling speakers at different distances, and the short, damped echo of the cabin.">
              <Slider label="Other speakers" value={fx.speakers} min={0} max={1} format={fmtPct} onChange={(v) => ((fx.speakers = v), change())} />
              <Slider label="Speaker spacing" value={fx.spread} min={0.3} max={3} step={0.05} format={(v) => `× ${v.toFixed(2)}`} onChange={(v) => ((fx.spread = v), change())} />
              <Slider label="Speaker tone" value={fx.speakerTone} min={1000} max={8000} log round={roundHz} format={fmtHz} onChange={(v) => ((fx.speakerTone = v), change())} />
              <Slider label="Cabin echo" value={fx.reverb} min={0} max={1} format={fmtPct} onChange={(v) => ((fx.reverb = v), change())} />
              <Slider
                label="Cabin size"
                value={fx.roomSize}
                min={0}
                max={1}
                step={0.05}
                format={(v) => `${v < 0.25 ? "Regional" : v < 0.5 ? "Narrowbody" : "Widebody"} · ${roomRt60(v).toFixed(2)} s`}
                onChange={(v) => ((fx.roomSize = v), change())}
              />
              <Slider label="Echo damping" value={fx.roomDamping} min={1500} max={12000} log round={roundHz} format={fmtHz} onChange={(v) => ((fx.roomDamping = v), change())} />
            </Section>
            <Section title="System noise" hint="Only while the PA is keyed. The simulator makes the cabin noise itself.">
              <Slider label="Hiss" value={fx.hiss} min={0} max={1} format={fmtPct} onChange={(v) => ((fx.hiss = v), change())} />
              <Slider label="Hiss tone" value={fx.hissTone} min={800} max={8000} log round={roundHz} format={fmtHz} onChange={(v) => ((fx.hissTone = v), change())} />
              <Slider label="400 Hz hum" value={fx.hum} min={0} max={1} format={fmtPct} onChange={(v) => ((fx.hum = v), change())} />
              <Slider label="Key click" value={fx.click} min={0} max={1} format={fmtPct} onChange={(v) => ((fx.click = v), change())} />
              <Slider label="Louder with engines running" value={fx.engineBoost} min={0} max={12} step={0.5} format={(v) => `+${v.toFixed(1)} dB`} onChange={(v) => ((fx.engineBoost = v), change())} />
            </Section>
          </div>
        </div>
        <footer className="flex items-center justify-between gap-3 border-t border-hair px-5 py-3">
          <span className="text-[11.5px] text-muted">{PRESETS[fx.preset] ? `Based on research into ${PRESETS[fx.preset].types}.` : "Your own preset."} Changes are saved as you go.</span>
          <Button variant="secondary" onClick={onClose}>
            Done
          </Button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

function nodes(hpf: Pass, bands: Band[], lpf: Pass, w: number, h: number) {
  return [
    { x: xOf(hpf.freq, w), y: yOf(0, h), on: hpf.on },
    ...bands.map((b) => ({ x: xOf(b.freq, w), y: yOf(b.type === "notch" || !b.on ? 0 : b.gain, h), on: b.on })),
    { x: xOf(lpf.freq, w), y: yOf(0, h), on: lpf.on },
  ];
}

function Section({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="tile space-y-2.5 p-4">
      <div>
        <h3 className="caps">{title}</h3>
        <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">{hint}</p>
      </div>
      {children}
    </section>
  );
}

function BandColumn({ index, selected, onSelect }: { index: number; selected: boolean; onSelect: () => void }) {
  const { config } = useOmroep();
  if (!config) return null;
  const eq = config.fx.eq;
  const change = () => fxChanged();
  const pass = index === 0 ? eq.hpf : index === 7 ? eq.lpf : null;
  const band = pass ? null : eq.bands[index - 1];
  const el = pass ?? band!;
  return (
    <div
      onPointerDown={onSelect}
      className="tile space-y-2 p-2.5 transition-shadow"
      style={selected ? { boxShadow: `inset 0 0 0 1px ${COLORS[index]}` } : undefined}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-text">
          <span className="h-2 w-2 rounded-full" style={{ background: COLORS[index] }} />
          {NODE_NAMES[index]}
        </span>
        <Check checked={el.on} onChange={(v) => ((el.on = v), change())}>
          <span className="sr-only">On</span>
        </Check>
      </div>
      {pass ? (
        <select value={pass.slope} onChange={(e) => ((pass.slope = Number(e.target.value) as Pass["slope"]), change())} className={`${smallSelect} w-full`} aria-label={`${NODE_NAMES[index]} slope`}>
          {SLOPES.map((s) => (
            <option key={s} value={s}>
              {s} dB/oct
            </option>
          ))}
        </select>
      ) : (
        <select value={band!.type} onChange={(e) => ((band!.type = e.target.value as BandType), change())} className={`${smallSelect} w-full`} aria-label={`${NODE_NAMES[index]} type`}>
          {(Object.keys(TYPE_LABEL) as BandType[]).map((t) => (
            <option key={t} value={t}>
              {TYPE_LABEL[t]}
            </option>
          ))}
        </select>
      )}
      <Slider
        compact
        dim={!el.on}
        label="Freq"
        value={el.freq}
        min={index === 7 ? 1000 : 20}
        max={index === 0 ? 2000 : 20000}
        log
        round={roundHz}
        format={fmtHz}
        onChange={(v) => ((el.freq = v), change())}
      />
      {band && (
        <>
          <Slider compact dim={!band.on || band.type === "notch"} label="Gain" value={band.gain} min={-24} max={24} step={0.1} format={fmtDb} onChange={(v) => ((band.gain = v), change())} />
          <Slider compact dim={!band.on} label="Q" value={band.q} min={0.1} max={18} log round={(v) => Math.round(v * 100) / 100} format={(v) => v.toFixed(2)} onChange={(v) => ((band.q = v), change())} />
        </>
      )}
    </div>
  );
}
