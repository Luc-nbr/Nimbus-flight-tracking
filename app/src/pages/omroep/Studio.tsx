import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../components/ui";
import { PHASES } from "../../lib/omroep/phases";
import { engine, getBuffer, keepSound, lastTake, notify, playThroughPa, stopAll, type OmroepConfig } from "../../lib/omroep/store";
import * as S from "../../lib/omroep/studio";
import { MicIcon, PlayIcon, StopIcon, smallSelect } from "./controls";

// The clipboard stays while the page is open, so a piece can go from one sound to another.
let clipboard: S.Clip | null = null;

const fmtTime = (s: number) => {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(2).padStart(5, "0")}`;
};
const RULER = 20;
const HEIGHT = 190;

type Sel = { a: number; b: number } | null;

function Tool({ onClick, disabled, title, children, danger = false }: { onClick: () => void; disabled?: boolean; title: string; children: ReactNode; danger?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`press h-8 rounded-lg px-2.5 text-[12px] disabled:opacity-35 ${danger ? "text-bad hover:bg-bad/10" : "text-text hover:bg-panel-3"}`}
    >
      {children}
    </button>
  );
}

/**
 * The recording studio: record a cabin announcement, then cut, copy, paste,
 * fade, trim and level it like in a DAW, and keep it in the library.
 */
export function Studio({ c }: { c: OmroepConfig }) {
  const [clip, setClip] = useState<S.Clip | null>(null);
  const [past, setPast] = useState<S.Clip[]>([]);
  const [future, setFuture] = useState<S.Clip[]>([]);
  const [sel, setSel] = useState<Sel>(null);
  const [cursor, setCursor] = useState(0);
  const [pps, setPps] = useState(120); // pixels per second
  const [view, setView] = useState(0); // seconds at the left edge
  const [width, setWidth] = useState(800);
  const [head, setHead] = useState<number | null>(null); // playhead, in samples
  const [rec, setRec] = useState<{ startedAt: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [name, setName] = useState("");
  const [phase, setPhase] = useState("");
  const [source, setSource] = useState("");
  const [dirty, setDirty] = useState(false);
  const [hasClip, setHasClip] = useState(Boolean(clipboard));
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const playing = useRef<{ stop: () => void; raf: number } | null>(null);
  const recorder = useRef<{ rec: MediaRecorder; stream: MediaStream; chunks: Blob[] } | null>(null);
  const drag = useRef<{ from: number; moved: boolean } | null>(null);

  const rate = clip?.sampleRate ?? 48000;
  const total = clip ? S.clipLength(clip) : 0;
  const seconds = total / rate;
  const toX = (sample: number) => (sample / rate - view) * pps;
  const toSample = (x: number) => Math.max(0, Math.min(total, Math.round((view + x / pps) * rate)));
  const selection = sel && Math.abs(sel.b - sel.a) > 0 ? { a: Math.min(sel.a, sel.b), b: Math.max(sel.a, sel.b) } : null;

  // ------------------------------------------------------------- edits with undo
  const apply = useCallback(
    (next: S.Clip, newSel: Sel = null, newCursor?: number) => {
      if (clip) setPast((p) => [...p.slice(-49), clip]);
      setFuture([]);
      setClip(next);
      setSel(newSel);
      if (newCursor !== undefined) setCursor(Math.min(newCursor, S.clipLength(next)));
      else setCursor((x) => Math.min(x, S.clipLength(next)));
      setDirty(true);
    },
    [clip],
  );
  const undo = () => {
    const prev = past[past.length - 1];
    if (!prev || !clip) return;
    setPast(past.slice(0, -1));
    setFuture((f) => [clip, ...f]);
    setClip(prev);
    setSel(null);
    setCursor((x) => Math.min(x, S.clipLength(prev)));
  };
  const redo = () => {
    const next = future[0];
    if (!next || !clip) return;
    setFuture(future.slice(1));
    setPast((p) => [...p, clip]);
    setClip(next);
    setSel(null);
  };

  const fit = useCallback((c2: S.Clip | null) => {
    const secs = c2 ? S.clipSeconds(c2) : 0;
    setView(0);
    setPps(secs > 0 ? Math.max(5, Math.min(2000, (box.current?.clientWidth ?? 800) / secs)) : 120);
  }, []);

  const load = (next: S.Clip, label: string) => {
    stop();
    setClip(next);
    setPast([]);
    setFuture([]);
    setSel(null);
    setCursor(0);
    setDirty(false);
    setName(label);
    fit(next);
  };

  const open = async (value: string) => {
    setSource(value);
    if (!value) return;
    try {
      if (value === "__take") {
        const t = lastTake();
        if (t) load(S.fromBuffer(t), "Recording");
      } else if (value === "__empty") load(S.empty(engine().ctx.sampleRate), "");
      else {
        const s = c.sounds.find((x) => x.id === value);
        load(S.fromBuffer(await getBuffer(value)), s ? `${s.name} (edit)` : "");
      }
    } catch (e) {
      notify(`This sound cannot be opened: ${e instanceof Error ? e.message : String(e)}`, true);
    }
  };

  const openFile = async (f: File) => {
    try {
      const buf = await engine().ctx.decodeAudioData(await f.arrayBuffer());
      load(S.fromBuffer(buf), f.name.replace(/\.[^.]+$/, ""));
      setSource("");
    } catch {
      notify(`${f.name}: this audio file cannot be read.`, true);
    }
  };

  // The last recording opens by itself the first time.
  useEffect(() => {
    if (!clip && lastTake()) void open("__take");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ------------------------------------------------------------- playback
  const stop = () => {
    if (playing.current) {
      playing.current.stop();
      cancelAnimationFrame(playing.current.raf);
      playing.current = null;
    }
    setHead(null);
  };
  useEffect(() => () => stop(), []);

  const play = () => {
    if (!clip || !total) return;
    if (playing.current) return stop();
    stopAll();
    const from = selection ? selection.a : cursor >= total ? 0 : cursor;
    const to = selection ? selection.b : total;
    const pa = engine();
    pa.resume();
    const piece = S.toBuffer(pa.ctx, S.slice(clip, from, to));
    const p = pa.playBuffer(piece, { dry: true });
    const t0 = pa.ctx.currentTime;
    const tick = () => {
      const at = from + Math.round((pa.ctx.currentTime - t0) * rate);
      setHead(Math.min(at, to));
      if (playing.current) playing.current.raf = requestAnimationFrame(tick);
    };
    playing.current = { stop: () => p.stop(), raf: requestAnimationFrame(tick) };
    void p.then(() => {
      if (playing.current) {
        cancelAnimationFrame(playing.current.raf);
        playing.current = null;
      }
      setHead(null);
    });
  };

  const playPa = () => {
    if (!clip || !total) return;
    stop();
    const part = selection ? S.slice(clip, selection.a, selection.b) : clip;
    void playThroughPa(S.toBuffer(engine().ctx, part), true);
  };

  // ------------------------------------------------------------- recording at the cursor
  const startRec = async () => {
    stop();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: false, channelCount: 1 } });
    } catch (e) {
      notify(`No access to the microphone: ${e instanceof Error ? e.message : String(e)}`, true);
      return;
    }
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((m) => MediaRecorder.isTypeSupported(m));
    const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.current = { rec: r, stream, chunks };
    r.start(100);
    setRec({ startedAt: Date.now() });
  };
  const stopRec = async () => {
    const cur = recorder.current;
    if (!cur) return;
    recorder.current = null;
    await new Promise<void>((res) => {
      cur.rec.onstop = () => res();
      cur.rec.stop();
    });
    cur.stream.getTracks().forEach((t) => t.stop());
    setRec(null);
    try {
      const buf = await engine().ctx.decodeAudioData(await new Blob(cur.chunks, { type: cur.rec.mimeType }).arrayBuffer());
      const piece = S.fromBuffer(buf);
      if (!clip || !total) {
        load(piece, name || "Recording");
        setDirty(true);
        return;
      }
      // In place of the selection, or at the cursor.
      const at = selection ? selection.a : cursor;
      const placed = S.conform(piece, clip);
      apply(S.insert(clip, at, placed, selection?.b), { a: at, b: at + S.clipLength(placed) }, at + S.clipLength(placed));
    } catch {
      notify("The recording could not be processed.", true);
    }
  };
  useEffect(() => {
    if (!rec) return;
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, [rec]);
  useEffect(
    () => () => {
      recorder.current?.rec.stop();
      recorder.current?.stream.getTracks().forEach((t) => t.stop());
    },
    [],
  );

  // ------------------------------------------------------------- edit commands
  const range = selection ?? (clip ? { a: 0, b: total } : null);
  const cmd = {
    cut: () => {
      if (!clip || !selection) return;
      clipboard = S.slice(clip, selection.a, selection.b);
      setHasClip(true);
      apply(S.remove(clip, selection.a, selection.b), null, selection.a);
    },
    copy: () => {
      if (!clip || !selection) return;
      clipboard = S.slice(clip, selection.a, selection.b);
      setHasClip(true);
      notify(`Copied ${S.clipSeconds(clipboard).toFixed(2)} s.`);
    },
    paste: () => {
      if (!clipboard) return;
      const base = clip ?? S.empty(clipboard.sampleRate, clipboard.channels.length);
      const piece = S.conform(clipboard, base.channels.length ? base : clipboard);
      const at = selection ? selection.a : Math.min(cursor, S.clipLength(base));
      apply(S.insert(base, at, piece, selection?.b), { a: at, b: at + S.clipLength(piece) }, at + S.clipLength(piece));
    },
    del: () => clip && selection && apply(S.remove(clip, selection.a, selection.b), null, selection.a),
    crop: () => clip && selection && apply(S.slice(clip, selection.a, selection.b), null, 0),
    silence: () => clip && selection && apply(S.silence(clip, selection.a, selection.b), selection),
    gap: () => clip && apply(S.insert(clip, cursor, S.silent(clip, 0.5)), { a: cursor, b: cursor + Math.round(0.5 * rate) }),
    fadeIn: () => clip && range && apply(S.fadeIn(clip, range.a, selection ? range.b : Math.min(total, Math.round(0.3 * rate))), selection),
    fadeOut: () => clip && range && apply(S.fadeOut(clip, selection ? range.a : Math.max(0, total - Math.round(0.5 * rate)), range.b), selection),
    normalize: () => clip && range && apply(S.normalize(clip, range.a, range.b), selection),
    louder: () => clip && range && apply(S.gain(clip, range.a, range.b, 3), selection),
    softer: () => clip && range && apply(S.gain(clip, range.a, range.b, -3), selection),
    trim: () => clip && apply(S.trimSilence(clip), null, 0),
    all: () => clip && setSel({ a: 0, b: total }),
  };

  // Keys: Space play, Ctrl+X/C/V/Z/Y/A, Delete, Home/End, Esc.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable]")) return;
      const k = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      if (k === " ") play();
      else if (mod && k === "z" && !e.shiftKey) undo();
      else if (mod && (k === "y" || (k === "z" && e.shiftKey))) redo();
      else if (mod && k === "x") cmd.cut();
      else if (mod && k === "c") cmd.copy();
      else if (mod && k === "v") cmd.paste();
      else if (mod && k === "a") cmd.all();
      else if (k === "delete" || k === "backspace") cmd.del();
      else if (k === "home") (setCursor(0), setSel(null), setView(0));
      else if (k === "end") (setCursor(total), setSel(null));
      else if (k === "escape") (stop(), setSel(null));
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  });

  // ------------------------------------------------------------- drawing
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const cv = canvas.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(width * dpr);
    cv.height = Math.round(HEIGHT * dpr);
    const g = cv.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, HEIGHT);
    const css = getComputedStyle(document.documentElement);
    const fg = css.getPropertyValue("--foreground").trim() || "#f5f5f5";
    const muted = css.getPropertyValue("--muted-foreground").trim() || "#a6a6ab";
    const line = css.getPropertyValue("--divider").trim() || "#2f2e32";
    const accent = css.getPropertyValue("--accent").trim() || "#d9f064";
    const accentText = css.getPropertyValue("--accent-text").trim() || accent;

    // Ruler: a mark per step that keeps labels apart.
    const steps = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60];
    const step = steps.find((s) => s * pps >= 70) ?? 60;
    g.font = "10px ui-monospace, monospace";
    g.textBaseline = "top";
    for (let t = Math.floor(view / step) * step; (t - view) * pps < width; t += step) {
      const x = Math.round((t - view) * pps) + 0.5;
      if (x < 0) continue;
      g.strokeStyle = line;
      g.beginPath();
      g.moveTo(x, RULER - 6);
      g.lineTo(x, HEIGHT);
      g.stroke();
      g.fillStyle = muted;
      g.fillText(step < 1 ? t.toFixed(step < 0.1 ? 2 : 1) : fmtTime(t).replace(/\.00$/, ""), x + 3, 3);
    }
    const mid = RULER + (HEIGHT - RULER) / 2;
    const amp = (HEIGHT - RULER) / 2 - 6;
    g.strokeStyle = line;
    g.beginPath();
    g.moveTo(0, mid + 0.5);
    g.lineTo(width, mid + 0.5);
    g.stroke();

    if (clip && total) {
      // Selection behind the waveform.
      if (selection) {
        const x0 = Math.max(0, toX(selection.a));
        const x1 = Math.min(width, toX(selection.b));
        g.fillStyle = accent;
        g.globalAlpha = 0.22;
        g.fillRect(x0, RULER, Math.max(1, x1 - x0), HEIGHT - RULER);
        g.globalAlpha = 1;
      }
      const from = Math.max(0, view * rate);
      const end = Math.min(total, (view + width / pps) * rate);
      const cols = Math.max(1, Math.floor(toX(end) - toX(from)));
      const pk = S.peaks(clip, from, end, cols);
      const x0 = toX(from);
      g.fillStyle = fg;
      for (let x = 0; x < cols; x++) {
        const lo = pk[x * 2];
        const hi = pk[x * 2 + 1];
        const inSel = selection && from + ((x + 0.5) / cols) * (end - from) >= selection.a && from + ((x + 0.5) / cols) * (end - from) <= selection.b;
        g.fillStyle = inSel ? accentText : fg;
        const y0 = mid - hi * amp;
        const y1 = mid - lo * amp;
        g.fillRect(x0 + x, y0, 1, Math.max(1, y1 - y0));
      }
      // Clipping: red marks at the top.
      g.fillStyle = "#ef4444";
      for (let x = 0; x < cols; x++) if (Math.max(-pk[x * 2], pk[x * 2 + 1]) >= 0.999) g.fillRect(x0 + x, RULER, 1, 3);
    }
    // Cursor and playhead.
    const cx = Math.round(toX(cursor)) + 0.5;
    if (cx >= 0 && cx <= width) {
      g.strokeStyle = accentText;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(cx, RULER);
      g.lineTo(cx, HEIGHT);
      g.stroke();
      g.fillStyle = accentText;
      g.beginPath();
      g.moveTo(cx - 5, RULER - 6);
      g.lineTo(cx + 5, RULER - 6);
      g.lineTo(cx, RULER);
      g.fill();
    }
    if (head != null) {
      const hx = Math.round(toX(head)) + 0.5;
      g.strokeStyle = "#ef4444";
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(hx, 0);
      g.lineTo(hx, HEIGHT);
      g.stroke();
      g.lineWidth = 1;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip, sel, cursor, pps, view, width, head, total, rate]);

  // Keep the playhead in view while playing.
  useEffect(() => {
    if (head == null) return;
    const x = toX(head);
    if (x > width - 30 || x < 0) setView(head / rate - 30 / pps);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [head]);

  // Mouse: drag to select, click to place the cursor, Shift+click to stretch the selection,
  // wheel to scroll, Ctrl+wheel to zoom around the pointer.
  const xOf = (e: { clientX: number }) => e.clientX - (canvas.current?.getBoundingClientRect().left ?? 0);
  const onDown = (e: React.PointerEvent) => {
    if (!clip) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const s = toSample(xOf(e));
    if (e.shiftKey) {
      const anchor = selection ? (Math.abs(s - selection.a) < Math.abs(s - selection.b) ? selection.b : selection.a) : cursor;
      setSel({ a: anchor, b: s });
      drag.current = { from: anchor, moved: true };
      return;
    }
    drag.current = { from: s, moved: false };
    setCursor(s);
    setSel(null);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const s = toSample(xOf(e));
    if (Math.abs(toX(s) - toX(d.from)) > 3) d.moved = true;
    if (d.moved) setSel({ a: d.from, b: s });
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.moved && sel) setCursor(Math.min(sel.a, sel.b));
  };
  useEffect(() => {
    const cv = canvas.current;
    if (!cv) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const x = xOf(e);
      if (e.ctrlKey || e.metaKey) {
        const at = view + x / pps;
        const next = Math.max(5, Math.min(4000, pps * (e.deltaY < 0 ? 1.25 : 0.8)));
        setPps(next);
        setView(Math.max(0, at - x / next));
      } else {
        const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        setView((v) => Math.max(0, Math.min(Math.max(0, seconds - width / pps / 2), v + dx / pps)));
      }
    };
    cv.addEventListener("wheel", wheel, { passive: false });
    return () => cv.removeEventListener("wheel", wheel);
  });

  const save = async () => {
    if (!clip || !total) return;
    const s = await keepSound(S.encodeWav(clip), "wav", name, phase);
    if (s) {
      setDirty(false);
      setPhase("");
    }
  };

  const recSecs = rec ? (now - rec.startedAt) / 1000 : 0;
  const fileInput = useRef<HTMLInputElement>(null);
  const zoomPos = Math.round((1000 * Math.log(pps / 5)) / Math.log(4000 / 5));

  return (
    <div className="space-y-3">
      <section className="tile space-y-3 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <select value={source} onChange={(e) => void open(e.target.value)} className={`${smallSelect} py-1.5`} aria-label="Open a sound">
            <option value="">Open…</option>
            {lastTake() && <option value="__take">Last recording</option>}
            <option value="__empty">New, empty</option>
            {c.sounds.length > 0 && (
              <optgroup label="Library">
                {c.sounds.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <button onClick={() => fileInput.current?.click()} className={`${smallSelect} py-1.5 hover:bg-panel-2`}>
            Open file…
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="audio/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void openFile(f);
              e.target.value = "";
            }}
          />
          <div className="ml-auto flex items-center gap-2">
            <button
              onClick={() => void (rec ? stopRec() : startRec())}
              className={`press inline-flex h-9 items-center gap-2 rounded-full px-4 text-[12.5px] font-medium ${rec ? "bg-bad text-white" : "bg-panel-3 text-text"}`}
              title={selection ? "Record in place of the selection" : "Record at the cursor"}
            >
              {rec ? <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-white" /> : <MicIcon size={14} />}
              {rec ? `Stop · ${recSecs.toFixed(1)} s` : selection ? "Record over selection" : "Record at cursor"}
            </button>
            <button
              onClick={play}
              disabled={!total}
              className="press inline-flex h-9 items-center gap-2 rounded-full bg-solid px-4 text-[12.5px] font-medium text-solid-ink disabled:opacity-40"
              title="Play (Space), dry"
            >
              {head != null ? <StopIcon size={12} /> : <PlayIcon size={12} />}
              {head != null ? "Stop" : selection ? "Play selection" : "Play"}
            </button>
            <button onClick={playPa} disabled={!total} className="press inline-flex h-9 items-center rounded-full bg-panel-3 px-4 text-[12.5px] text-text disabled:opacity-40" title="Through the cabin PA, with the chime">
              Through the PA
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-0.5 rounded-xl bg-panel-2 p-1" role="toolbar" aria-label="Edit">
          <Tool onClick={undo} disabled={!past.length} title="Undo (Ctrl+Z)">
            Undo
          </Tool>
          <Tool onClick={redo} disabled={!future.length} title="Redo (Ctrl+Y)">
            Redo
          </Tool>
          <span className="mx-1 h-5 w-px bg-line" />
          <Tool onClick={cmd.cut} disabled={!selection} title="Cut (Ctrl+X)">
            Cut
          </Tool>
          <Tool onClick={cmd.copy} disabled={!selection} title="Copy (Ctrl+C)">
            Copy
          </Tool>
          <Tool onClick={cmd.paste} disabled={!hasClip} title={selection ? "Paste in place of the selection (Ctrl+V)" : "Paste at the cursor (Ctrl+V)"}>
            Paste
          </Tool>
          <Tool onClick={cmd.del} disabled={!selection} title="Delete (Del)" danger>
            Delete
          </Tool>
          <Tool onClick={cmd.crop} disabled={!selection} title="Keep only the selection">
            Crop
          </Tool>
          <span className="mx-1 h-5 w-px bg-line" />
          <Tool onClick={cmd.fadeIn} disabled={!total} title="Fade in (the selection, or the first 0.3 s)">
            Fade in
          </Tool>
          <Tool onClick={cmd.fadeOut} disabled={!total} title="Fade out (the selection, or the last 0.5 s)">
            Fade out
          </Tool>
          <Tool onClick={cmd.silence} disabled={!selection} title="Make the selection silent">
            Silence
          </Tool>
          <Tool onClick={cmd.gap} disabled={!clip} title="Put 0.5 s of silence at the cursor">
            + Pause
          </Tool>
          <span className="mx-1 h-5 w-px bg-line" />
          <Tool onClick={cmd.softer} disabled={!total} title="3 dB softer (the selection, or everything)">
            −3 dB
          </Tool>
          <Tool onClick={cmd.louder} disabled={!total} title="3 dB louder (the selection, or everything)">
            +3 dB
          </Tool>
          <Tool onClick={cmd.normalize} disabled={!total} title="Loudest point to −1 dB (the selection, or everything)">
            Normalize
          </Tool>
          <Tool onClick={cmd.trim} disabled={!total} title="Cut the quiet start and end">
            Trim silence
          </Tool>
        </div>

        <div ref={box} className="relative overflow-hidden rounded-xl border border-line bg-panel-2">
          <canvas
            ref={canvas}
            style={{ width: "100%", height: HEIGHT, display: "block", cursor: clip ? "text" : "default", touchAction: "none" }}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onDoubleClick={cmd.all}
          />
          {!total && !rec && (
            <div className="pointer-events-none absolute inset-0 grid place-items-center text-center text-[12.5px] text-muted">
              <div>
                Open a sound, or press <span className="text-text">Record at cursor</span> to start.
                <br />
                Drag to select, double-click for everything.
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[11.5px] text-muted">
          <span className="tabular">
            Cursor <span className="text-text">{fmtTime(cursor / rate)}</span>
          </span>
          {selection && (
            <span className="tabular">
              Selection <span className="text-text">{fmtTime(selection.a / rate)}</span> – <span className="text-text">{fmtTime(selection.b / rate)}</span> ·{" "}
              <span className="text-text">{((selection.b - selection.a) / rate).toFixed(2)} s</span>
            </span>
          )}
          <span className="tabular">
            Length <span className="text-text">{fmtTime(seconds)}</span>
          </span>
          <label className="ml-auto flex items-center gap-2">
            Zoom
            <input
              type="range"
              min={0}
              max={1000}
              value={zoomPos}
              onChange={(e) => {
                const next = 5 * Math.pow(4000 / 5, Number(e.target.value) / 1000);
                const centre = view + width / pps / 2;
                setPps(next);
                setView(Math.max(0, centre - width / next / 2));
              }}
              className="h-4 w-32 cursor-pointer accent-[var(--solid)]"
            />
          </label>
          <button onClick={() => fit(clip)} className="rounded-full px-2 py-0.5 hover:bg-panel-3 hover:text-text">
            Fit
          </button>
        </div>
        <p className="text-[11px] text-muted">
          Space play · Ctrl+X/C/V cut, copy, paste · Del delete · Ctrl+Z/Y undo, redo · Ctrl+A everything · Shift+click stretches the selection · Ctrl+wheel zoom, wheel scroll.
        </p>
      </section>

      {total > 0 && (
        <section className="tile flex flex-wrap items-center gap-2 p-3">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, like ‘Welcome aboard’" className={`${smallSelect} min-w-[200px] flex-1 py-2`} aria-label="Name of the sound" />
          <select value={phase} onChange={(e) => setPhase(e.target.value)} className={`${smallSelect} py-2`} aria-label="Play it at">
            <option value="">Only in the library</option>
            {PHASES.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <Button onClick={() => void save()}>{dirty ? "Save as new sound" : "Save a copy"}</Button>
        </section>
      )}
    </div>
  );
}
