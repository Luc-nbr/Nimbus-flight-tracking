// Studio: the edits of the recording studio (cut, copy, paste, fades, …) on
// plain sample arrays, and a WAV encoder to keep the result. Every edit
// returns a new clip, so undo is a list of earlier clips.

/** Audio to edit: one array of samples per channel. */
export interface Clip {
  channels: Float32Array[];
  sampleRate: number;
}

export const clipLength = (c: Clip) => c.channels[0]?.length ?? 0;
export const clipSeconds = (c: Clip) => clipLength(c) / c.sampleRate;

export function fromBuffer(b: AudioBuffer): Clip {
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < b.numberOfChannels; ch++) channels.push(new Float32Array(b.getChannelData(ch)));
  return { channels, sampleRate: b.sampleRate };
}

export function toBuffer(ctx: BaseAudioContext, c: Clip): AudioBuffer {
  const b = ctx.createBuffer(c.channels.length, Math.max(1, clipLength(c)), c.sampleRate);
  c.channels.forEach((d, ch) => b.copyToChannel(d as Float32Array<ArrayBuffer>, ch));
  return b;
}

export const empty = (sampleRate: number, channels = 1): Clip => ({ channels: Array.from({ length: channels }, () => new Float32Array(0)), sampleRate });

/** Another clip in this clip's sample rate and channel count (linear resampling). */
export function conform(src: Clip, like: Clip): Clip {
  const n = like.channels.length || 1;
  const ratio = like.sampleRate / src.sampleRate;
  const len = Math.round(clipLength(src) * ratio);
  const channels = Array.from({ length: n }, (_, ch) => {
    const from = src.channels[Math.min(ch, src.channels.length - 1)];
    if (ratio === 1) return new Float32Array(from);
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const x = i / ratio;
      const j = Math.floor(x);
      const f = x - j;
      out[i] = (from[j] ?? 0) * (1 - f) + (from[j + 1] ?? from[j] ?? 0) * f;
    }
    return out;
  });
  return { channels, sampleRate: like.sampleRate };
}

const range = (c: Clip, a: number, b: number): [number, number] => {
  const n = clipLength(c);
  const lo = Math.max(0, Math.min(n, Math.round(Math.min(a, b))));
  const hi = Math.max(0, Math.min(n, Math.round(Math.max(a, b))));
  return [lo, hi];
};

/** Samples a..b (a copy). */
export function slice(c: Clip, a: number, b: number): Clip {
  const [lo, hi] = range(c, a, b);
  return { channels: c.channels.map((d) => d.slice(lo, hi)), sampleRate: c.sampleRate };
}

/** Without samples a..b. */
export function remove(c: Clip, a: number, b: number): Clip {
  const [lo, hi] = range(c, a, b);
  return {
    channels: c.channels.map((d) => {
      const out = new Float32Array(d.length - (hi - lo));
      out.set(d.subarray(0, lo));
      out.set(d.subarray(hi), lo);
      return out;
    }),
    sampleRate: c.sampleRate,
  };
}

/** `piece` put in at sample `at`, or in place of a..b when `replaceTo` is given. */
export function insert(c: Clip, at: number, piece: Clip, replaceTo?: number): Clip {
  const p = conform(piece, c.channels.length ? c : { ...piece });
  const [lo, hi] = replaceTo === undefined ? range(c, at, at) : range(c, at, replaceTo);
  const n = Math.max(c.channels.length, p.channels.length);
  return {
    channels: Array.from({ length: n }, (_, ch) => {
      const d = c.channels[Math.min(ch, c.channels.length - 1)] ?? new Float32Array(0);
      const q = p.channels[Math.min(ch, p.channels.length - 1)];
      const out = new Float32Array(d.length - (hi - lo) + q.length);
      out.set(d.subarray(0, lo));
      out.set(q, lo);
      out.set(d.subarray(hi), lo + q.length);
      return out;
    }),
    sampleRate: c.channels.length ? c.sampleRate : piece.sampleRate,
  };
}

/** Each sample a..b changed by `f(sample, positionInRange 0..1)`. */
function shape(c: Clip, a: number, b: number, f: (v: number, t: number) => number): Clip {
  const [lo, hi] = range(c, a, b);
  const span = Math.max(1, hi - lo - 1);
  return {
    channels: c.channels.map((d) => {
      const out = new Float32Array(d);
      for (let i = lo; i < hi; i++) out[i] = f(d[i], (i - lo) / span);
      return out;
    }),
    sampleRate: c.sampleRate,
  };
}

export const silence = (c: Clip, a: number, b: number) => shape(c, a, b, () => 0);
// Equal-power curves: fades sound even, not sudden at the end.
export const fadeIn = (c: Clip, a: number, b: number) => shape(c, a, b, (v, t) => v * Math.sin((t * Math.PI) / 2));
export const fadeOut = (c: Clip, a: number, b: number) => shape(c, a, b, (v, t) => v * Math.cos((t * Math.PI) / 2));
export const gain = (c: Clip, a: number, b: number, db: number) => {
  const g = Math.pow(10, db / 20);
  return shape(c, a, b, (v) => Math.max(-1, Math.min(1, v * g)));
};

/** The loudest sample a..b brought to `peakDb` (−1 dBFS by default). */
export function normalize(c: Clip, a: number, b: number, peakDb = -1): Clip {
  const [lo, hi] = range(c, a, b);
  let peak = 0;
  for (const d of c.channels) for (let i = lo; i < hi; i++) peak = Math.max(peak, Math.abs(d[i]));
  if (peak < 1e-5) return c;
  const g = Math.pow(10, peakDb / 20) / peak;
  return shape(c, lo, hi, (v) => v * g);
}

/** Quiet at the start and end cut off (keeping a short lead-in and tail). */
export function trimSilence(c: Clip, threshold = 0.02, keep = 0.08): Clip {
  const n = clipLength(c);
  let first = n;
  let last = -1;
  for (const d of c.channels)
    for (let i = 0; i < n; i++)
      if (Math.abs(d[i]) > threshold) {
        if (i < first) first = i;
        if (i > last) last = i;
      }
  if (last < first) return c;
  const pad = Math.round(keep * c.sampleRate);
  return slice(c, Math.max(0, first - pad), Math.min(n, last + 1 + pad));
}

/** Silence of `seconds`, in this clip's format. */
export const silent = (like: Clip, seconds: number): Clip => ({
  channels: (like.channels.length ? like.channels : [null]).map(() => new Float32Array(Math.round(seconds * like.sampleRate))),
  sampleRate: like.sampleRate,
});

/** Peak per pixel column for drawing: [min, max] pairs for samples from..to over `cols` columns. */
export function peaks(c: Clip, from: number, to: number, cols: number): Float32Array {
  const out = new Float32Array(cols * 2);
  const per = (to - from) / cols;
  for (let x = 0; x < cols; x++) {
    const s = Math.floor(from + x * per);
    const e = Math.max(s + 1, Math.floor(from + (x + 1) * per));
    let lo = 0;
    let hi = 0;
    for (const d of c.channels) {
      // Very long columns: look at every few samples, it looks the same.
      const step = Math.max(1, Math.floor((e - s) / 400));
      for (let i = s; i < e && i < d.length; i += step) {
        const v = d[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    out[x * 2] = lo;
    out[x * 2 + 1] = hi;
  }
  return out;
}

/** 16-bit PCM WAV of a clip. */
export function encodeWav(c: Clip): Uint8Array {
  const ch = Math.max(1, c.channels.length);
  const n = clipLength(c);
  const bytes = new Uint8Array(44 + n * ch * 2);
  const v = new DataView(bytes.buffer);
  const text = (o: number, s: string) => [...s].forEach((x, i) => v.setUint8(o + i, x.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + n * ch * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, ch, true);
  v.setUint32(24, c.sampleRate, true);
  v.setUint32(28, c.sampleRate * ch * 2, true);
  v.setUint16(32, ch * 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, n * ch * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++)
    for (let k = 0; k < ch; k++) {
      const s = Math.max(-1, Math.min(1, c.channels[k]?.[i] ?? 0));
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  return bytes;
}
