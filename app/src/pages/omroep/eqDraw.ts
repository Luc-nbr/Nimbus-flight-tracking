// Drawing the PA tuner's response graph on a canvas (log 20 Hz–20 kHz, ±24 dB).
// The graph sits on the dark frame colour in both themes, like an analyser screen.

import type { PAEngine } from "../../lib/omroep/engine";
import type { Eq } from "../../lib/omroep/presets";

export const FMIN = 20;
export const FMAX = 20000;
export const DB_RANGE = 24;
export const NPTS = 320;
export const FREQS = new Float32Array(NPTS).map((_, i) => FMIN * Math.pow(FMAX / FMIN, i / (NPTS - 1)));
/** Element colours: low cut, bands 1–6, high cut. */
export const COLORS = ["#a6a6ab", "#f5b83d", "#ff6b6f", "#38bdf8", "#bbb2f5", "#8f7ff2", "#6fd37b", "#a6a6ab"];
const CURVE = "#d9f064";

export const xOf = (f: number, w: number) => (Math.log(f / FMIN) / Math.log(FMAX / FMIN)) * w;
export const fOf = (x: number, w: number) => FMIN * Math.pow(FMAX / FMIN, Math.min(1, Math.max(0, x / w)));
export const yOf = (db: number, h: number) => h / 2 - (db / DB_RANGE) * (h / 2 - 10);
export const dbOf = (y: number, h: number) => ((h / 2 - y) / (h / 2 - 10)) * DB_RANGE;

export type Curve = ReturnType<PAEngine["response"]>;

export function sizeCanvas(cv: HTMLCanvasElement) {
  const r = cv.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) {
    cv.width = Math.round(r.width * dpr);
    cv.height = Math.round(r.height * dpr);
  }
  const ctx = cv.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { w: r.width, h: r.height, ctx };
}

export function curvePath(ctx: CanvasRenderingContext2D, data: Float32Array, w: number, h: number) {
  ctx.beginPath();
  for (let i = 0; i < NPTS; i++) {
    const x = (i / (NPTS - 1)) * w;
    const y = yOf(Math.max(-DB_RANGE - 4, Math.min(DB_RANGE + 4, data[i])), h);
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  }
}

export function drawGrid(ctx: CanvasRenderingContext2D, w: number, h: number, labels: boolean) {
  ctx.lineWidth = 1;
  ctx.font = '10.5px "Poppins", system-ui, sans-serif';
  ctx.textBaseline = "top";
  for (const f of [30, 50, 100, 200, 300, 500, 1000, 2000, 3000, 5000, 10000, 20000]) {
    const x = Math.round(xOf(f, w)) + 0.5;
    const major = [100, 1000, 10000].includes(f);
    ctx.strokeStyle = major ? "rgba(255,255,255,.14)" : "rgba(255,255,255,.06)";
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
    if (labels && f < 20000) {
      ctx.fillStyle = "rgba(255,255,255,.5)";
      ctx.fillText(f >= 1000 ? `${f / 1000}k` : String(f), x + 3, h - 15);
    }
  }
  for (let db = -DB_RANGE; db <= DB_RANGE; db += 6) {
    const y = Math.round(yOf(db, h)) + 0.5;
    ctx.strokeStyle = db === 0 ? "rgba(255,255,255,.3)" : "rgba(255,255,255,.06)";
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
    if (labels && db % 12 === 0 && Math.abs(db) < DB_RANGE) {
      ctx.fillStyle = "rgba(255,255,255,.5)";
      ctx.fillText(`${db > 0 ? "+" : ""}${db}`, 5, y + 2);
    }
  }
}

/** The total curve, filled toward 0 dB. */
export function drawTotal(ctx: CanvasRenderingContext2D, c: Curve, w: number, h: number, width = 2.5, glow = true) {
  curvePath(ctx, c.total, w, h);
  ctx.lineTo(w, yOf(0, h));
  ctx.lineTo(0, yOf(0, h));
  ctx.closePath();
  ctx.fillStyle = "rgba(217,240,100,.12)";
  ctx.fill();
  curvePath(ctx, c.total, w, h);
  ctx.strokeStyle = CURVE;
  ctx.lineWidth = width;
  if (glow) {
    ctx.shadowColor = "rgba(217,240,100,.45)";
    ctx.shadowBlur = 8;
  }
  ctx.stroke();
  ctx.shadowBlur = 0;
}

const spectrum = new Map<AnalyserNode, Float32Array<ArrayBuffer>>();
/** The live output spectrum, behind the curve. */
export function drawSpectrum(ctx: CanvasRenderingContext2D, pa: PAEngine, w: number, h: number) {
  let data = spectrum.get(pa.analyser);
  if (!data) {
    data = new Float32Array(pa.analyser.frequencyBinCount);
    spectrum.set(pa.analyser, data);
  }
  pa.analyser.getFloatFrequencyData(data);
  const nyq = pa.ctx.sampleRate / 2;
  const bins = data.length;
  let any = false;
  ctx.beginPath();
  ctx.moveTo(0, h);
  for (let x = 0; x <= w; x += 2) {
    const f = fOf(x, w);
    const v = data[Math.min(bins - 1, Math.round((f / nyq) * bins))];
    if (v > -100) any = true;
    const t = Math.max(0, Math.min(1, (v + 100) / 80));
    ctx.lineTo(x, h - t * h * 0.85);
  }
  ctx.lineTo(w, h);
  ctx.closePath();
  if (!any) return;
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, "rgba(56,189,248,.28)");
  grad.addColorStop(1, "rgba(56,189,248,.02)");
  ctx.fillStyle = grad;
  ctx.fill();
}

/** Small curve for the Sound tab. */
export function drawMini(cv: HTMLCanvasElement, pa: PAEngine, eq: Eq) {
  const { w, h, ctx } = sizeCanvas(cv);
  if (!w || !h) return;
  ctx.clearRect(0, 0, w, h);
  drawGrid(ctx, w, h, false);
  drawTotal(ctx, pa.response(eq, FREQS), w, h, 2, false);
}
