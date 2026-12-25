// PA sound presets per aircraft family. A preset sets everything except the
// chime, the chime volume and the master volume.
//
// Grounded in research on cabin PA systems: the PA steps up about +6 dB once
// the engines run (A320, 737), speakers cover roughly 150–250 Hz to 6–10 kHz,
// several ceiling speakers give short comb-filter delays, old analogue chains
// carry a 400 Hz hum from the aircraft AC bus, and turboprops (83–92 dB(A)
// cabins) need more drive and compression. The exact EQ, drive and reverb
// values are estimates within those ranges.

export type BandType = "peaking" | "lowshelf" | "highshelf" | "notch";
export interface Band {
  on: boolean;
  type: BandType;
  freq: number;
  gain: number;
  q: number;
}
export interface Pass {
  on: boolean;
  freq: number;
  slope: 12 | 24 | 36 | 48;
}
export interface Eq {
  hpf: Pass;
  lpf: Pass;
  bands: Band[];
}
export interface Comp {
  threshold: number;
  ratio: number;
  /** ms */
  attack: number;
  /** ms */
  release: number;
}

/** Everything a preset sets. */
export interface Tuning {
  eq: Eq;
  drive: number;
  comp: Comp;
  /** Make-up gain, dB. */
  output: number;
  /** How much louder the PA is with the engines running, dB. */
  engineBoost: number;
  speakers: number;
  spread: number;
  speakerTone: number;
  reverb: number;
  roomSize: number;
  roomDamping: number;
  hiss: number;
  hissTone: number;
  hum: number;
  click: number;
}

export interface Preset extends Tuning {
  label: string;
  group: string;
  types: string;
}

export const TUNING_KEYS = [
  "eq",
  "drive",
  "comp",
  "output",
  "engineBoost",
  "speakers",
  "spread",
  "speakerTone",
  "reverb",
  "roomSize",
  "roomDamping",
  "hiss",
  "hissTone",
  "hum",
  "click",
] as const satisfies readonly (keyof Tuning)[];

const band = (type: BandType, freq: number, gain: number, q = 1, on = true): Band => ({ on, type, freq, gain, q });

type PresetInput = Partial<Omit<Tuning, "eq" | "comp">> & { hpf?: Partial<Pass>; lpf?: Partial<Pass>; bands: Band[]; comp?: Partial<Comp> };

function preset(label: string, group: string, types: string, p: PresetInput): Preset {
  return {
    label,
    group,
    types,
    eq: {
      hpf: { on: true, freq: 300, slope: 24, ...p.hpf },
      lpf: { on: true, freq: 4500, slope: 24, ...p.lpf },
      bands: p.bands,
    },
    drive: p.drive ?? 0.6,
    comp: { threshold: -28, ratio: 5, attack: 6, release: 220, ...p.comp },
    output: p.output ?? 1,
    engineBoost: p.engineBoost ?? 6,
    speakers: p.speakers ?? 0.6,
    spread: p.spread ?? 1,
    speakerTone: p.speakerTone ?? 3000,
    reverb: p.reverb ?? 0.35,
    roomSize: p.roomSize ?? 0.3,
    roomDamping: p.roomDamping ?? 6000,
    hiss: p.hiss ?? 0.4,
    hissTone: p.hissTone ?? 3000,
    hum: p.hum ?? 0,
    click: p.click ?? 0.4,
  };
}

// Bands: [low shelf, boxiness, cone resonance, presence, upper resonance, high shelf]
export const PRESETS: Record<string, Preset> = {
  // ------------------------------------------------------------ Boeing & Douglas
  vintage: preset("Vintage analogue", "Classic", "727, 737-100/-200, DC-9, DC-10, 747 Classic, F28, A300/A310", {
    hpf: { freq: 380 },
    lpf: { freq: 3300 },
    bands: [band("lowshelf", 200, -2, 0.7), band("peaking", 650, -1.5, 1), band("peaking", 1400, 3.5, 2.5), band("peaking", 2100, 5.5, 1), band("peaking", 2900, 2, 3), band("highshelf", 3200, -2, 0.7)],
    drive: 0.95,
    comp: { threshold: -32, ratio: 7.5, attack: 4, release: 180 },
    output: 1.5,
    speakers: 0.75,
    spread: 1.3,
    speakerTone: 2600,
    reverb: 0.4,
    roomSize: 0.35,
    roomDamping: 4500,
    hiss: 0.75,
    hissTone: 2600,
    hum: 0.55,
    click: 0.6,
  }),
  analog: preset("Analogue ARINC 715 (1980–2005)", "Boeing & Douglas", "737 Classic/NG, 757, 767, 747-400, 777, MD-80/90, MD-11, 717, F70/F100, BAe 146/RJ", {
    hpf: { freq: 300 },
    lpf: { freq: 4300 },
    bands: [band("lowshelf", 180, -1.5, 0.7), band("peaking", 550, -2, 1), band("peaking", 1250, 2.5, 2.2), band("peaking", 2500, 4, 1), band("peaking", 3600, 1.5, 3), band("highshelf", 4000, -1.5, 0.7)],
    drive: 0.72,
    comp: { threshold: -29, ratio: 5, attack: 6, release: 220 },
    output: -0.5,
    speakers: 0.65,
    spread: 1,
    speakerTone: 3000,
    reverb: 0.35,
    roomSize: 0.25,
    hiss: 0.5,
    hum: 0.12,
  }),
  b737sky: preset("Boeing 737 Sky Interior / MAX", "Boeing & Douglas", "737 NG with Sky Interior, 737 MAX", {
    hpf: { freq: 280 },
    lpf: { freq: 5300 },
    bands: [band("lowshelf", 170, -1, 0.7), band("peaking", 500, -1.5, 1), band("peaking", 1300, 1.5, 2), band("peaking", 2500, 3, 1), band("peaking", 4000, 1, 3), band("highshelf", 5000, -1, 0.7)],
    drive: 0.5,
    comp: { threshold: -27, ratio: 4, attack: 7, release: 230 },
    speakers: 0.6,
    spread: 0.8,
    speakerTone: 3600,
    reverb: 0.33,
    roomSize: 0.25,
    hiss: 0.3,
  }),
  boeingnet: preset("Boeing digital (787 / 747-8 / 777X)", "Boeing & Douglas", "787, 747-8, 777X (Panasonic CSS)", {
    hpf: { freq: 250 },
    lpf: { freq: 6800 },
    bands: [band("lowshelf", 160, -1, 0.7), band("peaking", 480, -1.5, 1), band("peaking", 1300, 1, 1.8), band("peaking", 3000, 3, 1), band("peaking", 4800, 0.5, 2.5), band("highshelf", 6500, -1.5, 0.7)],
    drive: 0.3,
    comp: { threshold: -24, ratio: 3.5, attack: 8, release: 250 },
    output: 2,
    speakers: 0.8,
    spread: 0.7,
    speakerTone: 4200,
    reverb: 0.42,
    roomSize: 0.6,
    roomDamping: 7000,
    hiss: 0.12,
  }),
  // ------------------------------------------------------------ Airbus
  airbusnarrow: preset("Airbus A320 family", "Airbus", "A318, A319, A320, A321 ceo/neo (CIDS)", {
    hpf: { freq: 280 },
    lpf: { freq: 5600 },
    bands: [band("lowshelf", 170, -1, 0.7), band("peaking", 520, -1.5, 1), band("peaking", 1250, 1.5, 2), band("peaking", 2500, 3.5, 1), band("peaking", 4200, 1, 2.5), band("highshelf", 5200, -1, 0.7)],
    drive: 0.5,
    comp: { threshold: -27, ratio: 4, attack: 7, release: 220 },
    output: 2.8,
    speakers: 0.55,
    spread: 0.5,
    speakerTone: 3800,
    reverb: 0.3,
    roomSize: 0.15,
    hiss: 0.3,
  }),
  airbuswide: preset("Airbus widebody", "Airbus", "A330/A330neo, A340, A380 (CIDS)", {
    hpf: { freq: 280 },
    lpf: { freq: 6000 },
    bands: [band("lowshelf", 165, -1, 0.7), band("peaking", 500, -1.5, 1), band("peaking", 1250, 1.2, 2), band("peaking", 2500, 3, 1), band("peaking", 4300, 1, 2.5), band("highshelf", 5800, -1, 0.7)],
    drive: 0.5,
    comp: { threshold: -27, ratio: 4, attack: 7, release: 230 },
    output: 1.5,
    speakers: 0.7,
    spread: 0.8,
    speakerTone: 4000,
    reverb: 0.4,
    roomSize: 0.55,
    roomDamping: 6500,
    hiss: 0.3,
  }),
  a350: preset("Airbus A350", "Airbus", "A350-900/-1000 (CIDS)", {
    hpf: { freq: 250 },
    lpf: { freq: 7500 },
    bands: [band("lowshelf", 160, -0.5, 0.7), band("peaking", 480, -1, 1), band("peaking", 1300, 0.5, 1.8), band("peaking", 2800, 2.5, 1), band("peaking", 5000, 0.5, 2.5), band("highshelf", 7000, -1, 0.7)],
    drive: 0.28,
    comp: { threshold: -23, ratio: 3, attack: 8, release: 250 },
    output: 2.5,
    speakers: 0.5,
    spread: 0.6,
    speakerTone: 4800,
    reverb: 0.38,
    roomSize: 0.55,
    roomDamping: 7500,
    hiss: 0.1,
  }),
  a220: preset("Airbus A220", "Airbus", "A220-100/-300 (Panasonic)", {
    hpf: { freq: 250 },
    lpf: { freq: 6500 },
    bands: [band("lowshelf", 160, -1, 0.7), band("peaking", 500, -1, 1), band("peaking", 1300, 1, 1.8), band("peaking", 2700, 3, 1), band("peaking", 4600, 0.5, 2.5), band("highshelf", 6200, -1, 0.7)],
    drive: 0.3,
    comp: { threshold: -25, ratio: 3.5, attack: 8, release: 240 },
    output: 4,
    speakers: 0.5,
    spread: 0.5,
    speakerTone: 4200,
    reverb: 0.3,
    roomSize: 0.15,
    hiss: 0.12,
  }),
  // ------------------------------------------------------------ Regional
  regional: preset("Regional jets", "Regional", "CRJ100–1000, ERJ-135/145, E170–E195, E2", {
    hpf: { freq: 300 },
    lpf: { freq: 4800 },
    bands: [band("lowshelf", 180, -1.5, 0.7), band("peaking", 600, -1.5, 1), band("peaking", 1300, 2.5, 2.2), band("peaking", 2500, 4.5, 1), band("peaking", 3800, 1.5, 3), band("highshelf", 4500, -1.5, 0.7)],
    drive: 0.6,
    comp: { threshold: -28, ratio: 5, attack: 6, release: 210 },
    speakers: 0.45,
    spread: 0.5,
    speakerTone: 3400,
    reverb: 0.25,
    roomSize: 0.1,
    hiss: 0.35,
  }),
  turboprop: preset("Turboprops", "Regional", "ATR 42/72, Dash 8, Q400, F27, Fokker 50", {
    hpf: { freq: 330 },
    lpf: { freq: 4200 },
    bands: [band("lowshelf", 200, -2.5, 0.7), band("peaking", 650, -1.5, 1), band("peaking", 1250, 3, 2.2), band("peaking", 2500, 5, 1), band("peaking", 3400, 1.5, 3), band("highshelf", 3900, -2, 0.7)],
    drive: 0.85,
    comp: { threshold: -31, ratio: 7, attack: 5, release: 200 },
    output: 1.5,
    engineBoost: 7,
    speakers: 0.45,
    spread: 0.5,
    speakerTone: 3000,
    reverb: 0.22,
    roomSize: 0.1,
    hiss: 0.55,
    hissTone: 2700,
    hum: 0.08,
  }),
  // ------------------------------------------------------------ Other
  clean: preset("Clean (no PA effect)", "Other", "No PA colouring", {
    hpf: { on: false, freq: 80, slope: 12 },
    lpf: { on: false, freq: 16000, slope: 12 },
    bands: [band("lowshelf", 150, 0, 0.7), band("peaking", 500, 0, 1), band("peaking", 1000, 0, 1), band("peaking", 2300, 0, 1), band("peaking", 3600, 0, 1), band("highshelf", 6000, 0, 0.7)],
    drive: 0,
    comp: { threshold: -14, ratio: 2, attack: 5, release: 200 },
    output: 0,
    engineBoost: 0,
    speakers: 0,
    reverb: 0,
    hiss: 0,
    click: 0,
  }),
};

export const PRESET_GROUPS = ["Boeing & Douglas", "Airbus", "Regional", "Classic", "Other"];
export const DEFAULT_PRESET = "analog";

export const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o)) as T;

/** Only the sound settings of an fx object (for user presets). */
export function pickTuning(fx: Partial<Tuning>): Partial<Tuning> {
  const out: Partial<Record<keyof Tuning, unknown>> = {};
  for (const k of TUNING_KEYS) if (fx[k] !== undefined) out[k] = clone(fx[k]);
  return out as Partial<Tuning>;
}

/** A number within a range, or `or` when it is none. */
export const within = (v: unknown, min: number, max: number, or: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : or);
/** An object, or an empty one. */
export const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The ranges of the PA controls; a shared profile stays within them. */
const TUNING_RANGES: Partial<Record<keyof Tuning, [number, number]>> = {
  drive: [0, 1],
  output: [-12, 12],
  engineBoost: [0, 12],
  speakers: [0, 1],
  spread: [0.3, 3],
  speakerTone: [1000, 8000],
  reverb: [0, 1],
  roomSize: [0, 1],
  roomDamping: [1500, 12000],
  hiss: [0, 1],
  hissTone: [800, 8000],
  hum: [0, 1],
  click: [0, 1],
};

/** Tuning from another pilot, on top of `base`: only known values, within the ranges of the controls. */
export function cleanTuning(input: unknown, base: Tuning): Tuning {
  const x = record(input);
  const out = clone(pickTuning(base)) as Tuning & Record<string, unknown>;
  for (const k of TUNING_KEYS) {
    const r = TUNING_RANGES[k];
    if (r) out[k] = within(x[k], r[0], r[1], base[k] as number) as never;
  }
  const c = record(x.comp);
  out.comp = {
    threshold: within(c.threshold, -50, 0, base.comp.threshold),
    ratio: within(c.ratio, 1, 20, base.comp.ratio),
    attack: within(c.attack, 0.5, 100, base.comp.attack),
    release: within(c.release, 20, 1000, base.comp.release),
  };
  const eq = record(x.eq);
  const pass = (v: unknown, b: Eq["hpf"]): Eq["hpf"] => {
    const p = record(v);
    return { on: typeof p.on === "boolean" ? p.on : b.on, freq: within(p.freq, 20, 20000, b.freq), slope: ([12, 24, 36, 48] as const).find((s) => s === p.slope) ?? b.slope };
  };
  const bands = Array.isArray(eq.bands) ? eq.bands : [];
  out.eq = {
    hpf: pass(eq.hpf, base.eq.hpf),
    lpf: pass(eq.lpf, base.eq.lpf),
    bands: base.eq.bands.map((b, i) => {
      const v = record(bands[i]);
      return {
        on: typeof v.on === "boolean" ? v.on : b.on,
        type: (["peaking", "lowshelf", "highshelf", "notch"] as const).find((t) => t === v.type) ?? b.type,
        freq: within(v.freq, 20, 20000, b.freq),
        gain: within(v.gain, -24, 24, b.gain),
        q: within(v.q, 0.1, 18, b.q),
      };
    }),
  };
  return out;
}
