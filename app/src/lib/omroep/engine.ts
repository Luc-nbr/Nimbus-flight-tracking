// Cabin PA sound chain (Web Audio).
//
//   source ─► high-pass (12–48 dB/oct) ─► 6 parametric bands ─► amplifier (soft clip)
//          ─► compressor ─► low-pass (12–48 dB/oct) ─► make-up ─► ceiling speakers (comb filter)
//          ─► metallic cabin reverb ─► engine level step ─► master ─► limiter ─► out
//   + PA hiss, 400 Hz hum and a click when keyed (only during an announcement;
//     the simulator makes the cabin noise itself).
//   + boarding music through the same chain, turned down while someone speaks.

import dingdongUrl from "./dingdong.mp3";
import { DEFAULT_PRESET, PRESETS, pickTuning, type Band, type Eq, type Pass, type Tuning } from "./presets";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const dbToGain = (db: number) => Math.pow(10, db / 20);

interface Chime {
  label: string;
  /** A recording instead of synthesis. */
  file?: string;
  /** [start s, frequency Hz] */
  notes?: [number, number][];
  /** [frequency multiple, amplitude] */
  partials?: [number, number][];
  decay?: number;
}

export const CHIMES: Record<string, Chime> = {
  dingdong: { label: "Ding-dong (aircraft recording)", file: dingdongUrl },
  // Boeing / analogue: high-low around 585/495 Hz, bell-like with overtones
  boeing: {
    label: "High-low analogue (Boeing / regional)",
    notes: [
      [0, 585],
      [0.5, 495],
    ],
    partials: [
      [1, 1],
      [2, 0.32],
      [2.76, 0.12],
      [4.07, 0.06],
      [5.4, 0.03],
    ],
    decay: 0.7,
  },
  // Airbus CIDS: low tone 392 Hz, the high one a third above, almost a pure sine
  airbus: {
    label: "High-low CIDS (Airbus)",
    notes: [
      [0, 494],
      [0.5, 392],
    ],
    partials: [
      [1, 1],
      [2, 0.08],
      [3, 0.02],
    ],
    decay: 0.5,
  },
  hilo: {
    label: "Ding-dong (bright, synthesised)",
    notes: [
      [0, 1318.5],
      [0.62, 1046.5],
    ],
  },
  single: { label: "Single ding", notes: [[0, 1174.7]] },
  lohi: {
    label: "Dong-ding (low-high)",
    notes: [
      [0, 987.8],
      [0.55, 1318.5],
    ],
  },
  triple: {
    label: "Three tones",
    notes: [
      [0, 1046.5],
      [0.42, 1318.5],
      [0.84, 1046.5],
    ],
  },
  none: { label: "No chime", notes: [] },
};

export interface Fx extends Tuning {
  /** Built-in preset key, or "user:<id>". */
  preset: string;
  /** Changed since the preset was loaded. */
  presetDirty?: boolean;
  /** A key of CHIMES, or "sound:<id>" from the library. */
  chime: string;
  chimeVolume: number;
  volume: number;
}

export const DEFAULT_FX: Fx = {
  preset: DEFAULT_PRESET,
  ...(pickTuning(PRESETS[DEFAULT_PRESET]) as Tuning),
  chime: "dingdong",
  chimeVolume: 0.7,
  volume: 0.9,
};

// Butterworth Q values per cascade (12/24/36/48 dB per octave)
const BUTTERWORTH: Record<number, number[]> = {
  12: [0.7071],
  24: [0.5412, 1.3066],
  36: [0.5176, 0.7071, 1.9319],
  48: [0.5098, 0.6013, 0.9, 2.5629],
};
const MAX_STAGES = 4;

const curveCache = new Map<number, Float32Array<ArrayBuffer>>();
function driveCurve(drive: number) {
  const key = Math.round(drive * 100);
  let curve = curveCache.get(key);
  if (!curve) {
    const k = 0.05 + 6.5 * (key / 100) ** 2;
    const n = 2048;
    curve = new Float32Array(n);
    const norm = Math.tanh(k);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      curve[i] = Math.tanh(k * x) / norm;
    }
    curveCache.set(key, curve);
  }
  return curve;
}

function noiseBuffer(ctx: BaseAudioContext, seconds: number) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }
  return buf;
}

/** Reverb time (RT60) for a cabin size 0..1: 0.12 s (small regional cabin) to 0.62 s. */
export const roomRt60 = (size: number) => 0.12 + 0.5 * size;

/** Short, heavily damped and slightly metallic impulse response of an aircraft cabin. size 0..1 */
function cabinIR(ctx: BaseAudioContext, size: number) {
  const rate = ctx.sampleRate;
  const rt = roomRt60(size);
  const seconds = rt * 1.3 + 0.05;
  const decay = 6.9 / rt; // amplitude falls 60 dB in rt seconds
  const len = Math.floor(rate * seconds);
  const buf = ctx.createBuffer(2, len, rate);
  const early = 0.008 + size * 0.02; // early reflections: overhead bins, windows, floor
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / rate;
      lp += 0.45 * (Math.random() * 2 - 1 - lp);
      d[i] = lp * Math.exp(-t * decay) * 0.5;
    }
    for (let k = 0; k < 18; k++) {
      const at = Math.floor(rate * (0.002 + Math.random() * early));
      d[at] += (Math.random() * 2 - 1) * (1 - at / (rate * (early + 0.005))) * 0.9;
    }
  }
  return buf;
}

type Setter = (param: AudioParam, v: number) => void;

/** Set a row of biquads as a Butterworth high or low pass with the chosen slope. */
function setPass(nodes: BiquadFilterNode[], type: BiquadFilterType, cfg: Pass, set: Setter) {
  const qs = cfg.on ? (BUTTERWORTH[cfg.slope] ?? BUTTERWORTH[24]) : [];
  nodes.forEach((n, i) => {
    if (i < qs.length) {
      if (n.type !== type) n.type = type;
      set(n.frequency, cfg.freq);
      set(n.Q, qs[i]);
    } else if (n.type !== "allpass") {
      n.type = "allpass";
    }
  });
}

function setBand(node: BiquadFilterNode, b: Band, set: Setter) {
  const type = b.on ? b.type : "peaking";
  if (node.type !== type) node.type = type;
  set(node.frequency, b.freq);
  set(node.Q, b.q);
  set(node.gain, b.on ? b.gain : 0);
}

export interface Playing extends Promise<void> {
  stop: () => void;
}

export interface AnnounceJob {
  buffers: AudioBuffer[];
  chime: boolean;
  chimeBuffer?: AudioBuffer | null;
}

/** How far boarding music goes down while someone speaks. */
const HUSHED = 0.1;

interface Tap {
  d: DelayNode;
  lp: BiquadFilterNode;
  g: GainNode;
  delay: number;
  base: number;
}

export class PAEngine {
  readonly ctx: AudioContext;
  readonly analyser: AnalyserNode;
  fx: Fx = { ...DEFAULT_FX };
  private active = new Set<{ stop: () => void }>();
  private cancelled = false;
  private keyed = false;
  private muted = false;
  private roomKey: number | null = null;
  private enginesRunning = true; // without a simulator: the engines-running level
  private limiter: DynamicsCompressorNode;
  private master: GainNode;
  private input: GainNode;
  private chainIn: GainNode;
  private bypassGain: GainNode;
  private hpf: BiquadFilterNode[];
  private bands: BiquadFilterNode[];
  private shaper: WaveShaperNode;
  private comp: DynamicsCompressorNode;
  private lpf: BiquadFilterNode[];
  private makeup: GainNode;
  private speakerSum: GainNode;
  private taps: Tap[];
  private dry: GainNode;
  private wet: GainNode;
  private conv: ConvolverNode;
  private damp: BiquadFilterNode;
  private paOut: GainNode;
  private paLevel: GainNode;
  private humGain: GainNode;
  private hissFilter: BiquadFilterNode;
  private hissGain: GainNode;
  // Boarding music: streamed by an audio element, so an hour of it takes no memory to speak of.
  private music = new Audio();
  private musicLevel: GainNode;
  private musicFade: GainNode;
  private musicDuck: GainNode;
  private musicTimer: ReturnType<typeof setTimeout> | undefined;
  private hushed = 0;
  private unhush: (() => void) | null = null;
  /** Filters that are not connected, only for drawing the EQ curve. */
  private graphNodes: { hpf: BiquadFilterNode[]; bands: BiquadFilterNode[]; lpf: BiquadFilterNode[] };

  /**
   * Play through this output device ("" for the system default). Rejects when
   * the device is gone or the webview cannot choose one.
   */
  async setOutput(deviceId: string) {
    const ctx = this.ctx as AudioContext & { setSinkId?: (id: string) => Promise<void>; sinkId?: string };
    if (!ctx.setSinkId) throw new Error("Choosing an output device is not supported here.");
    if ((ctx.sinkId ?? "") === deviceId) return;
    await ctx.setSinkId(deviceId);
  }

  constructor() {
    const c = (this.ctx = new AudioContext({ latencyHint: "interactive" }));

    // Final limiter so chime and speech never clip.
    this.limiter = c.createDynamicsCompressor();
    this.limiter.threshold.value = -6;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001;
    this.limiter.release.value = 0.1;
    this.limiter.connect(c.destination);
    this.master = c.createGain();
    this.master.connect(this.limiter);
    // Analyser for the spectrum in the EQ.
    this.analyser = c.createAnalyser();
    this.analyser.fftSize = 4096;
    this.analyser.smoothingTimeConstant = 0.8;
    this.limiter.connect(this.analyser);

    const bq = (type: BiquadFilterType, f = 1000, q = 0.707, g = 0) => {
      const n = c.createBiquadFilter();
      n.type = type;
      n.frequency.value = f;
      n.Q.value = q;
      n.gain.value = g;
      return n;
    };

    // --- PA chain ---
    this.input = c.createGain();
    this.chainIn = c.createGain();
    this.bypassGain = c.createGain();
    this.bypassGain.gain.value = 0;
    this.input.connect(this.chainIn);
    this.input.connect(this.bypassGain).connect(this.master);

    this.hpf = Array.from({ length: MAX_STAGES }, () => bq("allpass"));
    this.bands = Array.from({ length: 6 }, () => bq("peaking"));
    this.shaper = c.createWaveShaper();
    this.shaper.oversample = "4x";
    this.comp = c.createDynamicsCompressor();
    this.comp.knee.value = 6;
    this.lpf = Array.from({ length: MAX_STAGES }, () => bq("allpass"));
    this.makeup = c.createGain();

    let node: AudioNode = this.chainIn;
    for (const n of [...this.hpf, ...this.bands, this.shaper, this.comp, ...this.lpf, this.makeup]) {
      node = node.connect(n);
    }

    // Several ceiling speakers at different distances: 1–3 m further than the
    // nearest one, so about 3–16 ms later and 5 to 13 dB quieter.
    this.speakerSum = c.createGain();
    this.makeup.connect(this.speakerSum);
    const tapSpecs: [number, number, number][] = [
      [0.003, 0.55, -0.5],
      [0.007, 0.4, 0.45],
      [0.011, 0.3, -0.3],
      [0.016, 0.22, 0.35],
    ];
    this.taps = tapSpecs.map(([delay, gain, pan]) => {
      const d = c.createDelay(0.2);
      d.delayTime.value = delay;
      const lp = bq("lowpass", 2800);
      const g = c.createGain();
      g.gain.value = gain;
      const p = c.createStereoPanner();
      p.pan.value = pan;
      this.makeup.connect(d).connect(lp).connect(g).connect(p).connect(this.speakerSum);
      return { d, lp, g, delay, base: gain };
    });

    // Reverb
    this.dry = c.createGain();
    this.wet = c.createGain();
    this.conv = c.createConvolver();
    this.damp = bq("lowpass", 8000);
    this.paOut = c.createGain();
    // Level step: the PA goes up once the engines run (A320 +6 dB, 737 about +6 dB).
    this.paLevel = c.createGain();
    this.speakerSum.connect(this.dry).connect(this.paOut);
    this.speakerSum.connect(this.conv).connect(this.damp).connect(this.wet).connect(this.paOut);
    this.paOut.connect(this.paLevel).connect(this.master);

    // 400 Hz hum from the aircraft AC bus, audible on old analogue amplifiers.
    const hum = c.createOscillator();
    hum.type = "sawtooth";
    hum.frequency.value = 400;
    this.humGain = c.createGain();
    this.humGain.gain.value = 0;
    hum.connect(bq("lowpass", 1800, 0.7)).connect(this.humGain).connect(this.speakerSum);
    hum.start();

    // PA hiss (open microphone and amplifier).
    const hissSrc = c.createBufferSource();
    hissSrc.buffer = noiseBuffer(c, 3);
    hissSrc.loop = true;
    this.hissFilter = bq("bandpass", 2800, 0.6);
    this.hissGain = c.createGain();
    this.hissGain.gain.value = 0;
    hissSrc.connect(this.hissFilter).connect(this.hissGain).connect(this.speakerSum);
    hissSrc.start();

    this.musicLevel = c.createGain();
    this.musicFade = c.createGain();
    this.musicDuck = c.createGain();
    c.createMediaElementSource(this.music).connect(this.musicLevel).connect(this.musicFade).connect(this.musicDuck).connect(this.input);

    this.graphNodes = { hpf: this.hpf.map(() => bq("allpass")), bands: this.bands.map(() => bq("peaking")), lpf: this.lpf.map(() => bq("allpass")) };

    this.apply(this.fx);
  }

  resume() {
    if (this.ctx.state !== "running") void this.ctx.resume();
  }

  apply(fx: Partial<Fx>) {
    this.fx = { ...this.fx, ...fx };
    const f = this.fx;
    const now = this.ctx.currentTime;
    const set: Setter = (param, v) => param.setTargetAtTime(v, now, 0.02);

    setPass(this.hpf, "highpass", f.eq.hpf, set);
    setPass(this.lpf, "lowpass", f.eq.lpf, set);
    this.bands.forEach((n, i) => setBand(n, f.eq.bands[i], set));

    this.shaper.curve = driveCurve(f.drive);
    set(this.comp.threshold, f.comp.threshold);
    set(this.comp.ratio, f.comp.ratio);
    set(this.comp.attack, f.comp.attack / 1000);
    set(this.comp.release, f.comp.release / 1000);
    set(this.makeup.gain, dbToGain(f.output));

    for (const t of this.taps) {
      set(t.g.gain, t.base * f.speakers);
      set(t.d.delayTime, Math.min(0.19, t.delay * f.spread));
      set(t.lp.frequency, f.speakerTone);
    }

    const roomKey = Math.round(f.roomSize * 20);
    if (roomKey !== this.roomKey) {
      this.roomKey = roomKey;
      this.conv.buffer = cabinIR(this.ctx, roomKey / 20);
    }
    set(this.damp.frequency, f.roomDamping);
    set(this.dry.gain, 1 - 0.35 * f.reverb);
    set(this.wet.gain, f.reverb * 1.3);

    set(this.hissFilter.frequency, f.hissTone);
    set(this.master.gain, this.muted ? 0 : f.volume);
    set(this.paLevel.gain, this.enginesRunning ? 1 : dbToGain(-(f.engineBoost || 0)));
    if (this.keyed) {
      set(this.hissGain.gain, this.hissLevel());
      set(this.humGain.gain, this.humLevel());
    }
  }

  /** Everything silent, while it plays on. */
  setMuted(on: boolean) {
    this.muted = on;
    this.master.gain.setTargetAtTime(on ? 0 : this.fx.volume, this.ctx.currentTime, 0.02);
  }

  /** Engines on or off in the simulator: switches the level step. */
  setEngines(running: boolean) {
    if (running === this.enginesRunning) return;
    this.enginesRunning = running;
    const g = running ? 1 : dbToGain(-(this.fx.engineBoost || 0));
    this.paLevel.gain.setTargetAtTime(g, this.ctx.currentTime, 0.15);
  }

  private humLevel() {
    return 0.004 * (this.fx.hum || 0);
  }

  private hissLevel() {
    return 0.015 * this.fx.hiss * (0.4 + this.fx.drive * 0.8);
  }

  /** A/B: true plays everything without the PA effect. */
  setBypass(on: boolean) {
    const now = this.ctx.currentTime;
    this.chainIn.gain.setTargetAtTime(on ? 0 : 1, now, 0.01);
    this.paOut.gain.setTargetAtTime(on ? 0 : 1, now, 0.01);
    this.bypassGain.gain.setTargetAtTime(on ? 0.6 : 0, now, 0.01);
  }

  /** Compressor gain reduction in dB (≤ 0). */
  get reduction() {
    return this.comp.reduction;
  }

  /** Frequency response (dB) of high pass + bands + low pass, in total and per element. */
  response(eq: Eq, freqs: Float32Array<ArrayBuffer>) {
    const n = freqs.length;
    const mag = new Float32Array(n);
    const phase = new Float32Array(n);
    const set: Setter = (param, v) => {
      param.value = v;
    };
    const g = this.graphNodes;
    setPass(g.hpf, "highpass", eq.hpf, set);
    setPass(g.lpf, "lowpass", eq.lpf, set);
    g.bands.forEach((node, i) => setBand(node, eq.bands[i], set));

    const dbOf = (nodes: BiquadFilterNode[]) => {
      const out = new Float32Array(n);
      for (const node of nodes) {
        node.getFrequencyResponse(freqs, mag, phase);
        for (let i = 0; i < n; i++) out[i] += 20 * Math.log10(Math.max(mag[i], 1e-6));
      }
      return out;
    };
    const parts = { hpf: dbOf(g.hpf), lpf: dbOf(g.lpf), bands: g.bands.map((b) => dbOf([b])) };
    const total = new Float32Array(n);
    for (let i = 0; i < n; i++) total[i] = parts.hpf[i] + parts.lpf[i] + parts.bands.reduce((s, b) => s + b[i], 0);
    return { total, parts };
  }

  private click(level = 0.35) {
    if (level <= 0) return;
    const c = this.ctx;
    const len = Math.floor(c.sampleRate * 0.012);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = Math.exp((-i / len) * 6);
      d[i] = ((Math.random() * 2 - 1) * 0.6 + Math.sin(i / 9) * 0.8) * env;
    }
    const s = c.createBufferSource();
    s.buffer = buf;
    const g = c.createGain();
    g.gain.value = level;
    s.connect(g).connect(this.input);
    s.start();
  }

  /** Boarding music down while someone speaks; call the result to bring it back. */
  hush() {
    let on = true;
    this.hushed++;
    this.duck();
    return () => {
      if (!on) return;
      on = false;
      this.hushed--;
      this.duck();
    };
  }

  private duck() {
    const now = this.ctx.currentTime;
    const g = this.musicDuck.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    if (this.hushed) g.setTargetAtTime(HUSHED, now, 0.1);
    else g.setTargetAtTime(1, now + 0.4, 0.5);
  }

  /** Play a piece of music through the PA, in place of the one that plays. Fails when it cannot be played. */
  async playMusic(data: Blob, level: number, on: { end: () => void; error: () => void }) {
    this.resume();
    clearTimeout(this.musicTimer);
    this.dropMusic();
    this.music.onended = on.end;
    this.music.onerror = on.error;
    this.setMusicLevel(level);
    const now = this.ctx.currentTime;
    this.musicFade.gain.cancelScheduledValues(now);
    this.musicFade.gain.setValueAtTime(0, now);
    this.musicFade.gain.setTargetAtTime(1, now, 0.5);
    this.music.src = URL.createObjectURL(data);
    await this.music.play();
  }

  setMusicLevel(level: number) {
    this.musicLevel.gain.setTargetAtTime(level, this.ctx.currentTime, 0.05);
  }

  /** Fade the music out. */
  stopMusic() {
    this.music.onended = this.music.onerror = null;
    this.musicFade.gain.cancelScheduledValues(this.ctx.currentTime);
    this.musicFade.gain.setTargetAtTime(0, this.ctx.currentTime, 0.6);
    clearTimeout(this.musicTimer);
    this.musicTimer = setTimeout(() => this.dropMusic(), 3000);
  }

  private dropMusic() {
    const url = this.music.src;
    if (!url) return;
    this.music.onended = this.music.onerror = null;
    this.music.pause();
    this.music.removeAttribute("src");
    this.music.load();
    URL.revokeObjectURL(url);
  }

  key() {
    this.unhush ??= this.hush();
    this.keyed = true;
    this.click(this.fx.click);
    this.hissGain.gain.setTargetAtTime(this.hissLevel(), this.ctx.currentTime, 0.04);
    this.humGain.gain.setTargetAtTime(this.humLevel(), this.ctx.currentTime, 0.04);
  }

  unkey() {
    if (!this.keyed) return;
    this.keyed = false;
    this.unhush?.();
    this.unhush = null;
    this.click(this.fx.click * 0.6);
    this.hissGain.gain.setTargetAtTime(0, this.ctx.currentTime + 0.05, 0.06);
    this.humGain.gain.setTargetAtTime(0, this.ctx.currentTime + 0.05, 0.06);
  }

  /** Play a buffer; dry skips the PA effect. */
  playBuffer(buffer: AudioBuffer, { dry = false, gain = 1, loop = false } = {}): Playing {
    let entry: { stop: () => void } | undefined;
    const done = new Promise<void>((resolve) => {
      const c = this.ctx;
      const src = c.createBufferSource();
      src.buffer = buffer;
      src.loop = loop;
      const g = c.createGain();
      g.gain.value = (dry ? 1 : normGain(buffer)) * gain;
      src.connect(g).connect(dry ? this.master : this.input);
      const e = { stop: () => src.stop() };
      entry = e;
      this.active.add(e);
      const unhush = dry ? this.hush() : null; // through the PA, key() does it
      src.onended = () => {
        unhush?.();
        this.active.delete(e);
        resolve();
      };
      src.start();
    }) as Playing;
    done.stop = () => {
      try {
        entry?.stop();
      } catch {
        /* already stopped */
      }
    };
    return done;
  }

  /** A looping preview through the PA (for tuning). */
  preview(buffer: AudioBuffer): Playing {
    this.resume();
    this.key();
    const p = this.playBuffer(buffer, { loop: true });
    void p.then(() => this.unkey());
    return p;
  }

  /** Synthesised PA chime, through the speakers as well. */
  private async chime(type = this.fx.chime) {
    // Chimes with a file are played as a buffer in announce(); otherwise fall back to synthesis.
    const pattern = CHIMES[type]?.notes ? CHIMES[type] : CHIMES.hilo;
    const notes = pattern.notes ?? [];
    if (!notes.length) return;
    const c = this.ctx;
    const t0 = c.currentTime + 0.03;
    const out = c.createGain();
    out.gain.value = this.fx.chimeVolume * 0.28;
    out.connect(this.input);
    const partials = pattern.partials ?? [
      [1, 1],
      [2, 0.2],
      [3, 0.07],
      [4.16, 0.035],
    ];
    const decay = pattern.decay ?? 0.55;
    for (const [at, freq] of notes) {
      const start = t0 + at;
      for (const [mult, amp] of partials) {
        const o = c.createOscillator();
        o.frequency.value = freq * mult;
        const g = c.createGain();
        g.gain.setValueAtTime(0, start);
        g.gain.linearRampToValueAtTime(amp, start + 0.004);
        g.gain.setTargetAtTime(0, start + 0.008, mult === 1 ? decay : decay * 0.45);
        o.connect(g).connect(out);
        o.start(start);
        o.stop(start + 3);
        const entry = { stop: () => o.stop() };
        this.active.add(entry);
        o.onended = () => this.active.delete(entry);
      }
    }
    const lastAt = notes[notes.length - 1][0];
    await sleep((lastAt + 1.25) * 1000);
  }

  /** A whole announcement: key → chime → message(s) → unkey. */
  async announce(job: AnnounceJob) {
    this.resume();
    this.cancelled = false;
    this.key();
    await sleep(180);
    if (job.chime && !this.cancelled) {
      if (job.chimeBuffer) {
        await this.playBuffer(job.chimeBuffer, { gain: this.fx.chimeVolume * 0.75 });
        await sleep(200);
      } else {
        await this.chime();
      }
    }
    for (const b of job.buffers) {
      if (this.cancelled) break;
      await this.playBuffer(b);
      if (!this.cancelled) await sleep(350);
    }
    await sleep(120);
    this.unkey();
  }

  stop() {
    this.cancelled = true;
    for (const e of [...this.active]) {
      try {
        e.stop();
      } catch {
        /* already stopped */
      }
    }
    this.active.clear();
    this.unkey();
  }

  /** Live microphone through the PA (push to talk). Returns the disconnect function. */
  connectLive(node: AudioNode) {
    const g = this.ctx.createGain();
    g.gain.value = 1.6;
    node.connect(g).connect(this.input);
    return () => g.disconnect();
  }
}

// Brings every recording or upload to about the same level (≈ −20 dBFS RMS).
const gainCache = new WeakMap<AudioBuffer, number>();
export function normGain(buffer: AudioBuffer) {
  const cached = gainCache.get(buffer);
  if (cached !== undefined) return cached;
  let sum = 0;
  let n = 0;
  let peak = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const d = buffer.getChannelData(ch);
    for (let i = 0; i < d.length; i += 4) {
      const v = Math.abs(d[i]);
      sum += v * v;
      n++;
      if (v > peak) peak = v;
    }
  }
  const rms = Math.sqrt(sum / Math.max(1, n)) || 1e-4;
  const g = Math.min(0.1 / rms, 0.95 / Math.max(peak, 1e-4), 8);
  gainCache.set(buffer, g);
  return g;
}
