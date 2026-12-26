// Omroep runtime: settings, sound library, the announcement queue, recording,
// live PA and joystick buttons. One instance for the whole app, started once
// in the desktop app, so announcements play on every screen and while the
// window sits in the tray. Screens read it through useOmroep().

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { hasTracker, tracker, type TrackerStatus } from "../tracker";
import { CHIMES, DEFAULT_FX, PAEngine, normGain, type AnnounceJob, type Fx } from "./engine";
import { MUSIC_ENDS, PHASES, TIME_SLOTS, byTime, defaultPhaseConfig, endsMusic, phaseReady, phaseSounds, slotAt, type MusicEnd, type PhaseConfig, type TimeSlot } from "./phases";
import { DEFAULT_PRESET, PRESETS, TUNING_KEYS, cleanTuning, clone, pickTuning, type Tuning } from "./presets";
import { DEFAULT_PROFILE, FAMILIES, aircraftOf, bestProfile, familyOf, matchesType, profileFit, type PaAircraft, type PaProfile } from "./profiles";

export interface Sound {
  id: string;
  name: string;
  file: string;
  /** Seconds. */
  duration?: number;
  /** Came with this (shared) profile. */
  profile?: string;
  /** As music: the gain that brings it to the level of the announcements. */
  level?: number;
}

/** Boarding music; which music is up to the profile. */
export interface MusicSettings {
  volume: number;
  shuffle: boolean;
  /** Start and stop with the flight. */
  auto: boolean;
  end: MusicEnd;
  /** Again at the gate after landing. */
  after: boolean;
}

export interface Binding {
  device: string;
  name: string;
  button: number;
}

export interface UserPreset {
  label: string;
  tuning: Partial<Tuning>;
}

export interface OmroepConfig {
  version: number;
  sounds: Sound[];
  /** The active profile's announcements and PA sound: the same objects as in `profiles`. */
  phases: Record<string, PhaseConfig>;
  fx: Fx;
  /** Always holds the default profile. */
  profiles: PaProfile[];
  active: string;
  /** Follow the aircraft in the simulator: its profile, and its PA sound. */
  auto: { profile: boolean; sound: boolean };
  /** Choices made by hand, remembered: a profile per aircraft and airline, a PA preset per type. */
  chosen: { profile: Record<string, string>; sound: Record<string, string> };
  /** A changed preset, kept while another aircraft's PA sound is on. */
  tuned: Record<string, Partial<Tuning>>;
  /** Whose clock tells morning from evening. */
  clock: "sim" | "computer";
  userPresets: Record<string, UserPreset>;
  bindings: Record<string, Binding>;
  music: MusicSettings;
  /** Audio devices for the PA; empty ids mean the system default. Labels are kept to show a device that is unplugged. */
  audio?: { output?: string; outputLabel?: string; input?: string; inputLabel?: string };
}

/** Mirrors omroep_core::Telemetry. */
export interface CabinTelemetry {
  altFt: number;
  aglFt: number;
  onGround: boolean;
  gsKt: number;
  vsFpm: number;
  iasKt: number;
  engines: number;
  pushback: boolean;
  parkingBrake: boolean;
  gearDown: boolean;
  strobe: boolean;
  seatbelt: boolean | null;
  doorOpen: boolean | null;
}

export interface JoyDevice {
  key: string;
  name: string;
  buttons: number;
}

interface JoyButton {
  device: string;
  name: string;
  button: number;
  pressed: boolean;
}

export interface LogLine {
  time: number;
  text: string;
  error: boolean;
}

export interface OmroepState {
  config: OmroepConfig | null;
  /** Phase id being announced now ("" for a test or a replay). */
  playing: string | null;
  /** The boarding music that plays now (a sound id). */
  music: string | null;
  /** The PA is silent until it is switched on again, or the app restarts. */
  muted: boolean;
  /** Phases that went off during this flight. */
  fired: string[];
  /** Phases that went off in the last few seconds (highlighted). */
  recent: string[];
  cabin: { key: string; t: CabinTelemetry | null };
  /** The aircraft in the simulator. */
  aircraft: PaAircraft | null;
  recording: { mode: "rec" | "ptt"; startedAt: number } | null;
  /** The last recording, ready to replay or save. */
  take: { duration: number } | null;
  /** Action waiting for a joystick button. */
  capturing: string | null;
  devices: JoyDevice[];
  log: LogLine[];
  notice: { text: string; error: boolean; id: number } | null;
}

export const ALLOWED_EXT = ["mp3", "wav", "ogg", "oga", "opus", "webm", "m4a", "flac"];

export const BIND_ACTIONS = [
  { id: "ptt", label: "Live PA", hint: "hold to talk" },
  { id: "rec", label: "Record start/stop" },
  { id: "replay", label: "Instant replay" },
  { id: "music", label: "Boarding music", hint: "on or off" },
  { id: "mute", label: "Mute", hint: "on or off" },
  { id: "stop", label: "Stop", hint: "the announcements; again for the music" },
  { id: "reset", label: "New flight" },
] as const;

/** The volume sliders and dials go up to this (1 = 100%). */
export const MAX_VOLUME = 1.5;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ------------------------------------------------------------------ state

let state: OmroepState = {
  config: null,
  playing: null,
  music: null,
  muted: false,
  fired: [],
  recent: [],
  cabin: { key: "unknown", t: null },
  aircraft: null,
  recording: null,
  take: null,
  capturing: null,
  devices: [],
  log: [],
  notice: null,
};
const subs = new Set<() => void>();
function set(patch: Partial<OmroepState>) {
  state = { ...state, ...patch };
  subs.forEach((f) => f());
  publishSoon();
}

// The PA's state for the Stream Deck keys (through the app's local API).
let published = "";
let publishTimer: ReturnType<typeof setTimeout> | undefined;
function publishSoon() {
  if (!started) return;
  clearTimeout(publishTimer);
  publishTimer = setTimeout(() => {
    const c = state.config;
    if (!c) return;
    const pa = {
      playing: state.playing,
      music: musicList(c).ids.length ? state.music !== null : null,
      volume: Math.round(c.fx.volume * 100),
      musicVolume: Math.round(c.music.volume * 100),
      muted: state.muted,
      recording: state.recording?.mode ?? null,
      recordingSince: state.recording?.startedAt ?? null,
      take: state.take ? state.take.duration : null,
      phases: PHASES.map((p) => ({ id: p.id, name: p.name, sounds: c.phases[p.id] ? (byTime(c.phases[p.id]) ? 1 : c.phases[p.id].sounds.length) : 0, enabled: c.phases[p.id]?.enabled ?? false, fired: state.fired.includes(p.id) })),
    };
    const json = JSON.stringify(pa);
    if (json === published) return;
    published = json;
    void invoke("omroep_publish_state", { pa }).catch(() => (published = ""));
  }, 80);
}
/** Config changed in place: render again and save. */
function touch() {
  set({ config: state.config ? { ...state.config } : null });
  save();
}

/** Recording level 0..1, updated every frame while recording (separate, so the page does not re-render). */
let meter = 0;
const meterSubs = new Set<() => void>();

export function useOmroep(): OmroepState {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => state,
  );
}

export function useMeter(): number {
  return useSyncExternalStore(
    (f) => {
      meterSubs.add(f);
      return () => meterSubs.delete(f);
    },
    () => meter,
  );
}

function log(text: string, error = false) {
  set({ log: [{ time: Date.now(), text, error }, ...state.log].slice(0, 200) });
}

let noticeId = 0;
export function notify(text: string, error = false) {
  const id = ++noticeId;
  set({ notice: { text, error, id } });
  if (error) log(text, true);
  setTimeout(() => state.notice?.id === id && set({ notice: null }), 4000);
}

// ------------------------------------------------------------------ engine and config

let pa: PAEngine | null = null;
/** The PA sound engine (created on start). */
export function engine(): PAEngine {
  if (!pa) {
    pa = new PAEngine();
    void applyOutput();
  }
  return pa;
}

// ------------------------------------------------------------------ audio devices

/** Send the PA to the chosen output device, or the default when it is not there. */
async function applyOutput() {
  if (!pa) return;
  const want = state.config?.audio?.output ?? "";
  try {
    await pa.setOutput(want);
  } catch (e) {
    if (!want) return;
    notify(`${state.config?.audio?.outputLabel || "The chosen output device"} is not available; the PA plays on the default device. ${errText(e)}`, true);
    await pa.setOutput("").catch(() => undefined);
  }
}

/** Choose the output device for every announcement ("" for the system default). */
export async function setOutputDevice(deviceId: string, label: string) {
  if (!state.config) return;
  state.config.audio = { ...state.config.audio, output: deviceId, outputLabel: deviceId ? label : "" };
  touch();
  await applyOutput();
}

/** Choose the microphone for recording and live PA ("" for the system default). */
export function setInputDevice(deviceId: string, label: string) {
  if (!state.config) return;
  state.config.audio = { ...state.config.audio, input: deviceId, inputLabel: deviceId ? label : "" };
  touch();
}

/** Open the chosen microphone (or the default one when it is unplugged). */
export async function openMic(): Promise<MediaStream> {
  const base: MediaTrackConstraints = { echoCancellation: false, noiseSuppression: true, autoGainControl: false, channelCount: 1 };
  const id = state.config?.audio?.input;
  if (id) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: id } } });
    } catch (e) {
      if (!(e instanceof DOMException && (e.name === "OverconstrainedError" || e.name === "NotFoundError"))) throw e;
      notify(`${state.config?.audio?.inputLabel || "The chosen microphone"} is not available; recording with the default microphone.`, true);
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio: base });
}

export interface AudioDevices {
  outputs: MediaDeviceInfo[];
  inputs: MediaDeviceInfo[];
  /** Device names are hidden until the microphone was allowed once. */
  named: boolean;
  /** The webview can send audio to a chosen output. */
  canChooseOutput: boolean;
}

/** The audio devices of this computer, kept up to date when one is plugged in or out. */
export function useAudioDevices(): [AudioDevices, () => Promise<void>] {
  const [devices, setDevices] = useState<AudioDevices>({ outputs: [], inputs: [], named: false, canChooseOutput: false });
  const refresh = useCallback(async () => {
    const all = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
    // "default" and "communications" are aliases of real devices; the empty choice stands for the default.
    const real = (kind: MediaDeviceKind) => all.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications");
    setDevices({
      outputs: real("audiooutput"),
      inputs: real("audioinput"),
      named: all.some((d) => d.label),
      canChooseOutput: "setSinkId" in AudioContext.prototype,
    });
  }, []);
  useEffect(() => {
    void refresh();
    navigator.mediaDevices.addEventListener("devicechange", refresh);
    return () => navigator.mediaDevices.removeEventListener("devicechange", refresh);
  }, [refresh]);
  /** Ask for the microphone once, so the devices get their names. */
  const unlock = useCallback(async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
    } catch (e) {
      notify(`No access to the microphone: ${errText(e)}`, true);
    }
    await refresh();
  }, [refresh]);
  return [devices, unlock];
}

const cfg = () => state.config!;
export const soundById = (id: string) => state.config?.sounds.find((s) => s.id === id);

/** Fill in old or incomplete sound settings with the defaults. */
function migrateFx(input: Partial<Fx> & Record<string, unknown> = {}): Fx {
  let stored = input;
  const def = clone(DEFAULT_FX);
  // A built-in preset that no longer exists: replace unchanged sound settings.
  if (stored.preset && !stored.preset.startsWith("user:") && !PRESETS[stored.preset]) {
    if (stored.presetDirty) stored = { ...stored, preset: DEFAULT_PRESET };
    else {
      const keep: Record<string, unknown> = {};
      for (const k of ["chime", "chimeVolume", "volume"]) if (k in stored) keep[k] = stored[k];
      stored = keep;
    }
  }
  const fx = { ...def, ...stored } as Fx & Record<string, unknown>;
  delete fx.intensity;
  delete fx.dingdongSet;
  const eq = fx.eq;
  const okEq = eq && eq.hpf && eq.lpf && Array.isArray(eq.bands) && eq.bands.length === 6;
  fx.eq = okEq ? { hpf: { ...def.eq.hpf, ...eq.hpf }, lpf: { ...def.eq.lpf, ...eq.lpf }, bands: eq.bands.map((b, i) => ({ ...def.eq.bands[i], ...b })) } : def.eq;
  fx.comp = { ...def.comp, ...fx.comp };
  const numbers = fx as unknown as Record<string, unknown>;
  const defaults = def as unknown as Record<string, unknown>;
  for (const k of TUNING_KEYS) if (typeof defaults[k] === "number" && !Number.isFinite(numbers[k])) numbers[k] = defaults[k];
  if (!(fx.chime in CHIMES) && !fx.chime.startsWith("sound:")) fx.chime = "dingdong";
  return fx;
}

async function loadConfig() {
  let stored: Partial<OmroepConfig> | null = null;
  try {
    stored = await invoke<Partial<OmroepConfig> | null>("omroep_load_config");
  } catch (e) {
    notify(`Could not load the cabin PA settings: ${errText(e)}`, true);
  }
  const c: OmroepConfig = {
    version: 1,
    sounds: [],
    phases: {},
    userPresets: {},
    bindings: {},
    profiles: [],
    active: DEFAULT_PROFILE,
    tuned: {},
    clock: "sim",
    ...(stored ?? {}),
    music: { volume: 0.5, shuffle: true, auto: true, end: "doors_closed", after: true, ...stored?.music },
    auto: { profile: true, sound: true, ...stored?.auto },
    chosen: { profile: { ...stored?.chosen?.profile }, sound: { ...stored?.chosen?.sound } },
    fx: (stored?.fx ?? {}) as Fx,
  };
  // Settings of the stand-alone app that do not apply here (Kronos connects to the simulator).
  const loose = c as unknown as Record<string, unknown>;
  delete loose.source;
  delete loose.dllPath;
  // Settings from before there were profiles become the default profile.
  if (!c.profiles.some((p) => p.id === DEFAULT_PROFILE)) c.profiles.unshift({ id: DEFAULT_PROFILE, name: "Default", airline: "", airlineName: "", types: [], phases: c.phases, fx: c.fx });
  for (const p of c.profiles) cleanProfile(p, c.sounds);
  if (!MUSIC_ENDS.includes(c.music.end)) c.music.end = "doors_closed";
  useProfile(c, c.active);
  set({ config: c });
  void applyOutput();
}

/** Fill in what is missing in a profile and drop sounds that are gone. */
function cleanProfile(p: PaProfile, sounds: Sound[]) {
  const ids = new Set(sounds.map((s) => s.id));
  const phases: Record<string, PhaseConfig> = {};
  for (const { id } of PHASES) {
    const pc: PhaseConfig = { ...defaultPhaseConfig(id), ...(p.phases?.[id] ?? {}) };
    pc.sounds = pc.sounds.filter((x) => ids.has(x));
    pc.times = Object.fromEntries(TIME_SLOTS.map((t) => [t.id, pc.times?.[t.id]] as const).filter(([, x]) => x && ids.has(x)));
    phases[id] = pc;
  }
  p.phases = phases;
  p.music = (p.music ?? []).filter((x) => ids.has(x));
  p.fx = migrateFx(p.fx as Partial<Fx> & Record<string, unknown>);
  if (p.fx.chime.startsWith("sound:") && !ids.has(p.fx.chime.slice(6))) p.fx.chime = "dingdong";
}

/** Make a profile the active one: `phases` and `fx` point into it. */
function useProfile(c: OmroepConfig, id: string) {
  const p = c.profiles.find((x) => x.id === id) ?? c.profiles.find((x) => x.id === DEFAULT_PROFILE)!;
  c.active = p.id;
  c.phases = p.phases;
  c.fx = p.fx;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
export function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (state.config) invoke("omroep_save_config", { config: state.config }).catch((e) => notify(`Saving failed: ${errText(e)}`, true));
  }, 300);
}

// ------------------------------------------------------------------ sounds

/** Longer sounds (seconds) are music: a minute in memory takes 20 MB. */
const KEEP_S = 90;
const DECODE_S = 15 * 60;

const readSound = (file: string) => invoke<ArrayBuffer | number[]>("omroep_read_sound", { file }).then((data) => (data instanceof ArrayBuffer ? data : new Uint8Array(data).buffer));

const bufferCache = new Map<string, Promise<AudioBuffer>>();
export function getBuffer(id: string): Promise<AudioBuffer> {
  let p = bufferCache.get(id);
  if (!p) {
    const s = soundById(id);
    if (!s) return Promise.reject(new Error("Sound not found."));
    if ((s.duration ?? 0) > DECODE_S) return Promise.reject(new Error("This sound is too long for an announcement; it can play as boarding music."));
    p = readSound(s.file).then((ab) => engine().ctx.decodeAudioData(ab));
    p.then((b) => b.duration > KEEP_S && bufferCache.delete(id), () => bufferCache.delete(id));
    bufferCache.set(id, p);
  }
  return p;
}

/** Cut the silence before and after a chime, so the message starts right after the dong. */
function trimSilence(buf: AudioBuffer, threshold = 0.01, pre = 0.01, post = 0.3) {
  let first = buf.length;
  let last = 0;
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < d.length; i++) {
      if (Math.abs(d[i]) > threshold) {
        if (i < first) first = i;
        if (i > last) last = i;
      }
    }
  }
  if (first >= last) return buf;
  const start = Math.max(0, first - Math.floor(pre * buf.sampleRate));
  const end = Math.min(buf.length, last + Math.floor(post * buf.sampleRate));
  const out = engine().ctx.createBuffer(buf.numberOfChannels, end - start, buf.sampleRate);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) out.copyToChannel(buf.getChannelData(ch).subarray(start, end), ch);
  return out;
}

const fetchBuffer = (url: string) =>
  fetch(url)
    .then((r) => r.arrayBuffer())
    .then((ab) => engine().ctx.decodeAudioData(ab));

const chimeCache = new Map<string, Promise<AudioBuffer>>();
/** The chosen chime as a recording (null for a synthesised chime). */
export async function chimeBuffer(): Promise<AudioBuffer | null> {
  const c = cfg().fx.chime;
  let p = chimeCache.get(c);
  if (!p) {
    const file = CHIMES[c]?.file;
    const raw = c.startsWith("sound:") ? getBuffer(c.slice(6)) : file ? fetchBuffer(file) : null;
    if (!raw) return null;
    p = raw.then((b) => trimSilence(b));
    p.catch(() => chimeCache.delete(c));
    chimeCache.set(c, p);
  }
  try {
    return await p;
  } catch (e) {
    log(`The chime could not be loaded: ${errText(e)}`, true);
    return null;
  }
}

/** A sound for the EQ preview: a library sound, or the chime. */
export async function sampleBuffer(value: string): Promise<AudioBuffer> {
  if (value !== "__chime") return getBuffer(value);
  return (await chimeBuffer()) ?? fetchBuffer(CHIMES.dingdong.file!);
}

/** Put audio in the library; `profile` for a sound that comes with a shared profile. */
export async function addSound(bytes: Uint8Array, ext: string, name: string, profile?: string): Promise<Sound | null> {
  let buf: AudioBuffer;
  try {
    buf = await engine().ctx.decodeAudioData(bytes.slice().buffer);
  } catch {
    notify(`${name}: this audio file cannot be read.`, true);
    return null;
  }
  const s = await storeSound(bytes, ext, name, buf.duration, profile);
  if (s && buf.duration <= KEEP_S) bufferCache.set(s.id, Promise.resolve(buf));
  return s;
}

/** Copy a file into the library. */
async function storeSound(bytes: Uint8Array, ext: string, name: string, duration: number | undefined, profile?: string): Promise<Sound | null> {
  let res: { id: string; file: string };
  try {
    res = await invoke<{ id: string; file: string }>("omroep_import_sound", bytes, { headers: { "x-ext": ext } });
  } catch (e) {
    notify(`${name}: saving failed (${errText(e)}).`, true);
    return null;
  }
  const s: Sound = { id: res.id, name, file: res.file, duration, ...(profile ? { profile } : {}) };
  cfg().sounds.push(s);
  touch();
  log(`Added: ${name}`);
  return s;
}

async function importWith(files: File[], add: (f: File, ext: string, name: string) => Promise<Sound | null>): Promise<Sound[]> {
  const added: Sound[] = [];
  for (const f of files) {
    const ext = (f.name.split(".").pop() ?? "").toLowerCase();
    if (!ALLOWED_EXT.includes(ext)) {
      notify(`${f.name}: this file type is not supported.`, true);
      continue;
    }
    const s = await add(f, ext, f.name.replace(/\.[^.]+$/, ""));
    if (s) added.push(s);
  }
  return added;
}

export const importFiles = (files: File[]) => importWith(files, async (f, ext, name) => addSound(new Uint8Array(await f.arrayBuffer()), ext, name));

export function renameSound(id: string, name: string) {
  const s = soundById(id);
  if (!s || !name.trim()) return;
  s.name = name.trim();
  touch();
}

export async function deleteSound(id: string) {
  const s = soundById(id);
  if (!s) return;
  try {
    await invoke("omroep_delete_sound", { file: s.file });
  } catch (e) {
    notify(`Deleting failed: ${errText(e)}`, true);
  }
  const c = cfg();
  c.sounds = c.sounds.filter((x) => x.id !== id);
  for (const p of c.profiles) {
    for (const pc of Object.values(p.phases)) {
      pc.sounds = pc.sounds.filter((x) => x !== id);
      for (const t of TIME_SLOTS) if (pc.times?.[t.id] === id) delete pc.times[t.id];
    }
    if (p.fx.chime === `sound:${id}`) p.fx.chime = "dingdong";
    p.music = p.music?.filter((x) => x !== id);
  }
  followMusic();
  bufferCache.delete(id);
  chimeCache.delete(`sound:${id}`);
  touch();
  log(`Deleted: ${s.name}`);
}

export async function removeSounds(ids: string[]) {
  for (const id of ids) await deleteSound(id);
}

export const openFolder = () => invoke("omroep_open_folder").catch((e) => notify(errText(e), true));

// ------------------------------------------------------------------ playback queue

interface Job extends AnnounceJob {
  phaseId: string | null;
}
const queue: Job[] = [];
let running = false;
const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

function enqueue(job: Job) {
  queue.push(job);
  if (!running) void runQueue();
}

async function runQueue() {
  running = true;
  while (queue.length) {
    const job = queue.shift()!;
    set({ playing: job.phaseId ?? "" });
    try {
      await engine().announce(job);
    } catch (e) {
      log(`Playback failed: ${errText(e)}`, true);
    }
    set({ playing: null });
  }
  running = false;
}

export function stopAll() {
  queue.length = 0;
  for (const t of pendingTimers) clearTimeout(t);
  pendingTimers.clear();
  pa?.stop();
  set({ playing: null });
}

/** The Stop button: the announcements, or the boarding music when nobody speaks. */
export function stopPa() {
  const speaking = state.playing !== null || queue.length > 0;
  stopAll();
  if (!speaking) stopMusic();
}

function pickSounds(pc: PhaseConfig): string[] {
  const list = pc.sounds;
  if (pc.mode === "all") return [...list];
  if (pc.mode === "sequence") {
    const id = list[(pc.seq || 0) % list.length];
    pc.seq = ((pc.seq || 0) + 1) % list.length;
    save();
    return [id];
  }
  // Random, but not the same one twice in a row.
  let i = Math.floor(Math.random() * list.length);
  if (list.length > 1 && list[i] === pc.last) i = (i + 1) % list.length;
  pc.last = list[i];
  return [list[i]];
}

const chimeOn = () => cfg().fx.chime !== "none";

export function triggerPhase(id: string, { manual = false } = {}) {
  const def = PHASES.find((p) => p.id === id);
  const c = state.config;
  if (!def || !c) return;
  const pc = c.phases[id];
  if (!manual) {
    set({ fired: [...new Set([...state.fired, id])], recent: [...state.recent, id] });
    setTimeout(() => set({ recent: state.recent.filter((x) => x !== id) }), 4000);
  }
  if (!manual && !pc.enabled) return log(`${def.name}: switched off`);
  if (!phaseReady(pc)) return log(`${def.name}: no sound assigned`);

  // With a sound for each part of the day, the local time picks one.
  const slot = byTime(pc) ? currentSlot() : null;
  const ids = slot ? [pc.times![slot]!] : pickSounds(pc);
  const delay = manual ? 0 : Math.max(0, Number(pc.delay) || 0);
  log(`${def.name}${slot ? ` · ${TIME_SLOTS.find((t) => t.id === slot)!.label.toLowerCase()}` : ""}${manual ? " (by hand)" : ""}${delay ? ` · in ${delay} s` : ""}`);
  const go = async () => {
    try {
      const buffers = await Promise.all(ids.map(getBuffer));
      enqueue({ phaseId: id, buffers, chime: pc.chime && chimeOn(), chimeBuffer: await chimeBuffer() });
    } catch (e) {
      log(`Could not load the sound for ${def.name}: ${errText(e)}`, true);
    }
  };
  if (delay) {
    const t = setTimeout(() => {
      pendingTimers.delete(t);
      void go();
    }, delay * 1000);
    pendingTimers.add(t);
  } else void go();
}

/** Play a library sound through the PA, or dry (without the effect). */
export async function playSound(id: string, dry = false) {
  engine().resume();
  try {
    const buf = await getBuffer(id);
    if (dry) {
      stopAll();
      engine().playBuffer(buf, { dry: true });
    } else enqueue({ phaseId: null, buffers: [buf], chime: false });
  } catch (e) {
    notify(`Cannot play: ${errText(e)}`, true);
  }
}

export async function testChime() {
  engine().resume();
  enqueue({ phaseId: null, buffers: [], chime: chimeOn(), chimeBuffer: await chimeBuffer() });
}

export async function resetFlight() {
  try {
    await invoke("omroep_reset_flight");
  } catch (e) {
    notify(errText(e), true);
  }
  set({ fired: [], recent: [] });
  log("New flight: every announcement is armed again.");
}

// ------------------------------------------------------------------ boarding music

/** The music for the active profile: its own, else that of the default profile. */
export function musicList(c: OmroepConfig): { ids: string[]; own: boolean } {
  const own = activeProfile(c).music ?? [];
  if (own.length) return { ids: own, own: true };
  return { ids: c.profiles.find((p) => p.id === DEFAULT_PROFILE)?.music ?? [], own: c.active === DEFAULT_PROFILE };
}

/** After landing the music plays this long. */
const AFTER_MS = 10 * 60_000;
/** Music should play now; it does once there is any. */
let wanted = false;
/** Goes up with every start and stop, so a piece that was still loading is dropped. */
let musicRun = 0;
let failed = 0;
let shuffled: string[] = [];
let afterTimer: ReturnType<typeof setTimeout> | undefined;

function nextPiece(ids: string[], last: string | null): string {
  if (!cfg().music.shuffle) return ids[(ids.indexOf(last ?? "") + 1) % ids.length];
  shuffled = shuffled.filter((x) => ids.includes(x));
  if (!shuffled.length) {
    shuffled = [...ids];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    // Not the same piece twice in a row.
    if (shuffled.length > 1 && shuffled[0] === last) shuffled.push(shuffled.shift()!);
  }
  return shuffled.shift()!;
}

/** The gain that brings a piece to the level of the announcements, from its first minutes. */
async function levelOf(data: ArrayBuffer): Promise<number> {
  try {
    return Math.min(2, Math.max(0.05, normGain(await engine().ctx.decodeAudioData(data.slice(0, 3_000_000)))));
  } catch {
    return 0.5; // part of the file is not enough to read it
  }
}

const musicGain = (s: Sound) => (s.level ?? 0.5) * cfg().music.volume;

/** Play a piece, or the next one. */
async function playPiece(id?: string) {
  const { ids } = musicList(cfg());
  if (!ids.length || failed >= ids.length) return stopMusic();
  const s = soundById(id ?? nextPiece(ids, state.music))!;
  const run = ++musicRun;
  const next = () => {
    if (run === musicRun) void playPiece();
  };
  const skip = (e?: unknown) => {
    if (run !== musicRun) return;
    failed++;
    log(`${s.name} could not be played${e ? `: ${errText(e)}` : "."}`, true);
    next();
  };
  set({ music: s.id });
  try {
    const data = await readSound(s.file);
    s.level ??= await levelOf(data);
    if (run !== musicRun) return;
    await engine().playMusic(new Blob([data]), musicGain(s), {
      end: () => {
        failed = 0;
        next();
      },
      error: skip,
    });
    if (run === musicRun) log(`Music: ${s.name}`);
    save(); // the level, so it is worked out once
  } catch (e) {
    skip(e);
  }
}

/** Start the boarding music, with this piece or any. */
export function startMusic(id?: string) {
  const c = state.config;
  if (!c) return;
  if (!musicList(c).ids.length) return notify("Add boarding music first, under Cabin PA, Music.", true);
  clearTimeout(afterTimer);
  wanted = true;
  failed = 0;
  void playPiece(id);
}

export function stopMusic() {
  clearTimeout(afterTimer);
  wanted = false;
  musicRun++;
  if (state.music === null) return;
  pa?.stopMusic();
  set({ music: null });
}

export const toggleMusic = () => (state.music === null ? startMusic() : stopMusic());

/** After a change of profile or list: play what belongs to it now. */
function followMusic() {
  const { ids } = musicList(cfg());
  if (!wanted || (state.music !== null && ids.includes(state.music))) return;
  if (ids.length) {
    failed = 0;
    return void playPiece();
  }
  // Nothing to play any more, but it may start again with another profile.
  stopMusic();
  wanted = true;
}

/** Boarding: music on. Doors closed (or later): off. At the gate after landing: on for a while. */
function musicMoment(phase: string) {
  const m = state.config?.music;
  if (!m?.auto) return;
  if (phase === "boarding" || (phase === "arrival" && m.after)) {
    clearTimeout(afterTimer);
    wanted = true;
    followMusic();
    if (phase === "arrival") afterTimer = setTimeout(stopMusic, AFTER_MS);
  } else if (endsMusic(phase, m.end)) stopMusic();
}

export function setMusic(patch: Partial<MusicSettings>) {
  const c = cfg();
  Object.assign(c.music, patch);
  if (patch.shuffle !== undefined) shuffled = [];
  const now = state.music && soundById(state.music);
  if (now && patch.volume !== undefined) engine().setMusicLevel(musicGain(now));
  touch();
}

/** The active profile's own music. */
export function setMusicList(ids: string[]) {
  activeProfile(cfg()).music = [...new Set(ids)];
  touch();
  followMusic();
}

/** Length in seconds without reading all of it into memory. */
function audioLength(f: File): Promise<number> {
  const el = new Audio();
  const url = URL.createObjectURL(f);
  return new Promise<number>((resolve, reject) => {
    el.preload = "metadata";
    el.onloadedmetadata = () => resolve(el.duration);
    el.onerror = () => reject(new Error("this audio file cannot be read"));
    el.src = url;
  }).finally(() => {
    el.onerror = null;
    el.removeAttribute("src");
    URL.revokeObjectURL(url);
  });
}

/** Put music files in the library and in the active profile. */
export async function importMusic(files: File[]) {
  const added = await importWith(files, async (f, ext, name) => {
    try {
      const secs = await audioLength(f);
      return await storeSound(new Uint8Array(await f.arrayBuffer()), ext, name, Number.isFinite(secs) ? secs : undefined);
    } catch (e) {
      notify(`${name}: ${errText(e)}.`, true);
      return null;
    }
  });
  if (added.length) setMusicList([...(activeProfile(cfg()).music ?? []), ...added.map((s) => s.id)]);
}

// ------------------------------------------------------------------ local time

/** The simulator's local time at the last report, seconds after midnight. */
let simTime: number | null = null;

/** The local time the parts of the day go by: at the aircraft in the simulator, else this computer's. */
export function localTime(): { seconds: number; source: "sim" | "computer" } {
  if (state.config?.clock !== "computer" && simTime !== null) return { seconds: simTime, source: "sim" };
  const d = new Date();
  return { seconds: d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds(), source: "computer" };
}
export const currentSlot = (): TimeSlot => slotAt(localTime().seconds);

export function setClock(clock: OmroepConfig["clock"]) {
  cfg().clock = clock;
  touch();
}

/** Set or clear the sound for a part of the day. */
export function setTimeSound(phaseId: string, slot: TimeSlot, soundId: string) {
  const pc = cfg().phases[phaseId];
  pc.times = { ...pc.times };
  if (soundId) pc.times[slot] = soundId;
  else delete pc.times[slot];
  touch();
}

// ------------------------------------------------------------------ profiles

export const activeProfile = (c: OmroepConfig) => c.profiles.find((p) => p.id === c.active) ?? c.profiles[0];

/** Switch the announcements and the PA sound to a profile. */
function activate(id: string) {
  const c = cfg();
  const volume = c.fx.volume; // the volume is yours, not the profile's
  useProfile(c, id);
  c.fx.volume = volume;
  followSound();
  engine().apply(c.fx);
  touch();
  followMusic();
}

/** The aircraft a profile was last chosen for by hand. */
let picked = "";

/** Choose a profile by hand; remembered for the aircraft in the simulator. */
export function chooseProfile(id: string) {
  const c = cfg();
  if (state.aircraft) {
    c.chosen.profile[state.aircraft.key] = id;
    picked = state.aircraft.key;
  }
  activate(id);
  log(`Profile: ${activeProfile(c).name}`);
}

/** The aircraft's own PA sound, unless the profile is made for certain aircraft and brings one. */
function followSound() {
  const c = cfg();
  const type = state.aircraft?.type;
  if (!c.auto.sound || !type || activeProfile(c).types.length) return;
  const mine = c.chosen.sound[type];
  const exists = mine && (mine.startsWith("user:") ? c.userPresets[mine.slice(5)] : PRESETS[mine]);
  const key = exists ? mine : familyOf(type)?.preset;
  if (!key || key === c.fx.preset) return;
  // Changes to a preset are kept, and come back with the aircraft.
  if (c.fx.presetDirty) c.tuned[c.fx.preset] = pickTuning(c.fx);
  const src = c.tuned[key] ?? (key.startsWith("user:") ? c.userPresets[key.slice(5)].tuning : PRESETS[key]);
  Object.assign(c.fx, pickTuning(src), { preset: key, presetDirty: Boolean(c.tuned[key]) });
  delete c.tuned[key];
  engine().apply(c.fx);
  log(`PA sound: ${presetName(c.fx, c.userPresets)} for the ${type}`);
}

let seen = { key: "", since: 0 };
let applied = "";
/** The report of the simulator has to stay the same this long: title, livery and airline arrive one by one. */
const SETTLE_MS = 2000;

/** Follow the aircraft in the simulator: another one brings its profile and PA sound. */
function followAircraft(status: TrackerStatus) {
  const next = aircraftOf(status);
  if (!next) {
    if (state.aircraft) set({ aircraft: null });
    return;
  }
  const now = state.aircraft;
  // The flight plan is gone after a flight: the same aircraft keeps its airline.
  if (now && !next.airline && !next.airlineName && next.title === now.title && next.type === now.type) return;
  const id = `${next.key}|${next.title}`;
  if (seen.key !== id) seen = { key: id, since: Date.now() };
  if (now && id === `${now.key}|${now.title}`) return;
  if (Date.now() - seen.since < SETTLE_MS) return;
  // Loading a flight plan tells the airline: that does not undo a choice made a moment ago.
  if (now && picked === now.key && !now.airline && now.title === next.title) {
    cfg().chosen.profile[next.key] ??= cfg().active;
    picked = next.key;
  }
  set({ aircraft: next });
  if (applied === id) return; // the simulator reconnected with the same aircraft
  applied = id;
  matchAircraft(true);
}

/** Pick the profile (your own choice for this aircraft, else the best fit, else the default) and the PA sound. */
function matchAircraft(tell: boolean) {
  const c = state.config;
  const a = state.aircraft;
  if (!c || !a) return;
  if (c.auto.profile) {
    const mine = c.chosen.profile[a.key];
    const id = mine && c.profiles.some((p) => p.id === mine) ? mine : bestProfile(c.profiles, a);
    if (id !== c.active) {
      activate(id);
      const text = `${a.type ?? a.title}: profile “${activeProfile(c).name}”`;
      log(text);
      if (tell) notify(text);
      return;
    }
  }
  followSound();
  touch();
}

export function setAuto(patch: Partial<OmroepConfig["auto"]>) {
  Object.assign(cfg().auto, patch);
  touch();
  matchAircraft(false);
}

/** Forget choices by hand for the aircraft a new or changed profile is meant for, so it is picked. */
function forgetChoices(p: PaProfile) {
  const chosen = cfg().chosen.profile;
  for (const [key, id] of Object.entries(chosen)) {
    const [type, airline] = key.split("|");
    if (id !== p.id && (p.types.length ? matchesType(p, type) : p.airline && p.airline === airline)) delete chosen[key];
  }
}

/** Use a profile that was just made or loaded; remembered for the aircraft in the simulator only if it is meant for it. */
function startUsing(p: PaProfile) {
  forgetChoices(p);
  if (state.aircraft && profileFit(p, state.aircraft)) chooseProfile(p.id);
  else activate(p.id);
}

const newId = () => `p${Date.now().toString(36)}`;

/** A new profile, empty or as a copy of the active one, and use it. */
export function createProfile(info: Pick<PaProfile, "name" | "airline" | "airlineName" | "types">, copy: boolean) {
  const c = cfg();
  const p: PaProfile = { ...info, id: newId(), phases: copy ? clone(c.phases) : {}, fx: clone(c.fx), music: copy ? [...(activeProfile(c).music ?? [])] : [] };
  cleanProfile(p, c.sounds);
  // Made for an aircraft: start with that aircraft's PA sound.
  const preset = FAMILIES.find((f) => f.id === info.types[0] || f.types.includes(info.types[0]))?.preset;
  if (preset && preset !== p.fx.preset) Object.assign(p.fx, pickTuning(PRESETS[preset]), { preset, presetDirty: false });
  c.profiles.push(p);
  startUsing(p);
  return p;
}

/** Change a profile's name, airline or aircraft. */
export function editProfile(id: string, info: Pick<PaProfile, "name" | "airline" | "airlineName" | "types">) {
  const p = cfg().profiles.find((x) => x.id === id);
  if (!p) return;
  Object.assign(p, info);
  forgetChoices(p);
  touch();
}

/** Sounds that came with a profile and that no other profile uses. */
export function soundsOnlyIn(id: string): Sound[] {
  const c = cfg();
  const elsewhere = new Set(c.profiles.filter((p) => p.id !== id).flatMap((p) => [...Object.values(p.phases).flatMap(phaseSounds), p.fx.chime.replace(/^sound:/, ""), ...(p.music ?? [])]));
  return c.sounds.filter((s) => s.profile === id && !elsewhere.has(s.id));
}

/** Delete a profile, with the sounds that came with it. Your own sounds stay in the library. */
export async function deleteProfile(id: string) {
  const c = cfg();
  if (id === DEFAULT_PROFILE) return;
  const p = c.profiles.find((x) => x.id === id);
  if (!p) return;
  const sounds = soundsOnlyIn(id);
  c.profiles = c.profiles.filter((x) => x.id !== id);
  for (const [k, v] of Object.entries(c.chosen.profile)) if (v === id) delete c.chosen.profile[k];
  if (c.active === id) activate(state.aircraft && c.auto.profile ? bestProfile(c.profiles, state.aircraft) : DEFAULT_PROFILE);
  touch();
  await removeSounds(sounds.map((s) => s.id));
  notify(`Deleted: ${p.name}`);
}

/** Preset key and, for a preset of your own, its name: what another pilot needs. */
export function bundleFx(fx: Fx): { preset: string; label?: string } {
  if (!fx.preset.startsWith("user:")) return { preset: fx.preset };
  return { preset: "user", label: cfg().userPresets[fx.preset.slice(5)]?.label ?? "Shared" };
}

/** Add a profile another pilot shared (its sounds are in the library already) and use it. */
export function installProfile(p: PaProfile, presetLabel?: string) {
  const c = cfg();
  const known = Object.keys(PRESETS).includes(p.fx.preset);
  const tuning = cleanTuning(p.fx, PRESETS[known ? p.fx.preset : DEFAULT_PRESET]);
  let preset = p.fx.preset;
  if (!known) {
    // Tuned from a preset the other pilot made: keep it as one of yours.
    const key = Date.now().toString(36);
    c.userPresets[key] = { label: presetLabel ?? p.name, tuning: clone(tuning) };
    preset = `user:${key}`;
  }
  const changed = known && JSON.stringify(tuning) !== JSON.stringify(pickTuning(PRESETS[preset]));
  p.fx = { ...tuning, preset, presetDirty: changed, chime: p.fx.chime, chimeVolume: p.fx.chimeVolume, volume: c.fx.volume };
  cleanProfile(p, c.sounds);
  c.profiles.push(p);
  startUsing(p);
  notify(`“${p.name}” is loaded.`);
}

/** Change a phase's settings. */
export function updatePhase(id: string, patch: Partial<PhaseConfig>) {
  Object.assign(cfg().phases[id], patch);
  touch();
}

// ------------------------------------------------------------------ recording, live PA and replay

interface Capture {
  stream: MediaStream;
  src: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  recorder: MediaRecorder;
  chunks: Blob[];
  mode: "rec" | "ptt";
  mime: string;
  liveOff?: () => void;
  /** Brings the music back after a recording. */
  unhush: () => void;
}
let capture: Capture | null = null;
let take: { bytes: Uint8Array; ext: string; buffer: AudioBuffer } | null = null;
let pttHeld = false;
/** Replay a recording by itself when it stops. */
export const recordPrefs = { autoReplay: true, replayChime: true };

async function startCapture(mode: "rec" | "ptt") {
  if (capture) return;
  const pa = engine();
  pa.resume();
  let stream: MediaStream;
  try {
    stream = await openMic();
  } catch (e) {
    notify(`No access to the microphone: ${errText(e)}`, true);
    return;
  }
  if (mode === "ptt" && !pttHeld) {
    stream.getTracks().forEach((t) => t.stop());
    return;
  }
  const src = pa.ctx.createMediaStreamSource(stream);
  const analyser = pa.ctx.createAnalyser();
  analyser.fftSize = 1024;
  src.connect(analyser);
  const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((m) => MediaRecorder.isTypeSupported(m));
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  capture = { stream, src, analyser, recorder, chunks, mode, mime: recorder.mimeType || mime || "audio/webm", unhush: pa.hush() };
  if (mode === "ptt") {
    stopAll();
    pa.key();
    capture.liveOff = pa.connectLive(src);
  }
  recorder.start(100);
  set({ recording: { mode, startedAt: Date.now() } });
  meterLoop();
}

async function stopCapture() {
  if (!capture) return;
  const r = capture;
  capture = null;
  await new Promise<void>((resolve) => {
    r.recorder.onstop = () => resolve();
    r.recorder.stop();
  });
  if (r.liveOff) {
    r.liveOff();
    pa?.unkey();
  }
  r.unhush();
  r.stream.getTracks().forEach((t) => t.stop());
  r.src.disconnect();
  meter = 0;
  meterSubs.forEach((f) => f());
  set({ recording: null });

  const bytes = new Uint8Array(await new Blob(r.chunks, { type: r.mime }).arrayBuffer());
  let buffer: AudioBuffer;
  try {
    buffer = await engine().ctx.decodeAudioData(bytes.slice().buffer);
  } catch {
    notify("The recording could not be processed.", true);
    return;
  }
  if (buffer.duration < 0.3) {
    notify("The recording is too short.", true);
    return;
  }
  take = { bytes, ext: r.mime.includes("ogg") ? "ogg" : "webm", buffer };
  set({ take: { duration: buffer.duration } });
  log(`Recording ready (${buffer.duration.toFixed(1)} s)`);
  if (r.mode === "rec" && recordPrefs.autoReplay) void instantReplay();
}

function meterLoop() {
  const c = capture;
  if (!c) return;
  const data = new Float32Array(c.analyser.fftSize);
  c.analyser.getFloatTimeDomainData(data);
  let peak = 0;
  for (const v of data) peak = Math.max(peak, Math.abs(v));
  meter = Math.min(1, Math.sqrt(peak) * 1.1);
  meterSubs.forEach((f) => f());
  requestAnimationFrame(meterLoop);
}

/** Record start/stop (not while the live PA is on). */
export function toggleRecord() {
  if (capture?.mode === "ptt") return;
  void (capture ? stopCapture() : startCapture("rec"));
}

export function pttStart() {
  if (capture) return;
  pttHeld = true;
  void startCapture("ptt");
}

export function pttEnd() {
  pttHeld = false;
  if (capture?.mode === "ptt") void stopCapture();
}

export async function instantReplay() {
  if (!take) return;
  engine().resume();
  enqueue({ phaseId: null, buffers: [take.buffer], chime: recordPrefs.replayChime && chimeOn(), chimeBuffer: await chimeBuffer() });
}

/** Keep the last recording in the library, optionally for a phase. */
export async function saveTake(name: string, phaseId: string) {
  if (!take) return;
  const s = await addSound(take.bytes, take.ext, name.trim() || "Recording");
  if (!s) return;
  if (phaseId) {
    cfg().phases[phaseId].sounds.push(s.id);
    touch();
    notify(`Saved, and assigned to “${PHASES.find((p) => p.id === phaseId)?.name}”.`);
  } else notify("Saved in the library.");
  take = null;
  set({ take: null });
}

/** The last recording, for the studio. */
export const lastTake = () => take?.buffer ?? null;

/** Keep an edit from the studio in the library, optionally for a phase. */
export async function keepSound(bytes: Uint8Array, ext: string, name: string, phaseId: string) {
  const s = await addSound(bytes, ext, name.trim() || "Studio edit");
  if (!s) return null;
  if (phaseId) {
    cfg().phases[phaseId].sounds.push(s.id);
    touch();
    notify(`Saved, and assigned to “${PHASES.find((p) => p.id === phaseId)?.name}”.`);
  } else notify("Saved in the library.");
  return s;
}

/** Play audio through the PA, with the chime first if `chime`. */
export async function playThroughPa(buffer: AudioBuffer, chime = false) {
  engine().resume();
  enqueue({ phaseId: null, buffers: [buffer], chime: chime && chimeOn(), chimeBuffer: chime ? await chimeBuffer() : null });
}

export function discardTake() {
  take = null;
  set({ take: null });
}

// ------------------------------------------------------------------ joystick buttons

let captureTimer: ReturnType<typeof setTimeout> | undefined;

export const buttonName = (n: number) => (n > 100 ? `Hat ${["↑", "→", "↓", "←"][n - 101]}` : `Button ${n}`);
/** Button first, so it stays visible when a long device name is cut off. */
export const bindingText = (b: Binding) => `${buttonName(b.button)} · ${b.name.replace(/^Joystick - /, "")}`;

export function actionLabel(id: string) {
  if (id.startsWith("phase:")) return `Announce: ${PHASES.find((p) => p.id === id.slice(6))?.name ?? id}`;
  return BIND_ACTIONS.find((a) => a.id === id)?.label ?? id;
}

/** Wait (10 s) for the next joystick button for this action; again to cancel. */
export function startBindCapture(id: string | null) {
  const next = state.capturing === id ? null : id;
  clearTimeout(captureTimer);
  if (next) captureTimer = setTimeout(() => set({ capturing: null }), 10_000);
  set({ capturing: next });
}

export function clearBinding(id: string) {
  delete cfg().bindings[id];
  if (state.capturing === id) set({ capturing: null });
  touch();
}

function assignBinding(id: string, ev: JoyButton) {
  const bindings = cfg().bindings;
  // A button does one thing.
  for (const [k, b] of Object.entries(bindings)) {
    if (k !== id && b.device === ev.device && b.button === ev.button) {
      delete bindings[k];
      notify(`${buttonName(ev.button)} did “${actionLabel(k)}”, now it does “${actionLabel(id)}”.`);
    }
  }
  bindings[id] = { device: ev.device, name: ev.name, button: ev.button };
  touch();
  log(`Joystick: ${actionLabel(id)} → ${bindingText(bindings[id])}`);
}

/** A Stream Deck key, through the app's local API. */
function onRemote(cmd: { action: string; phase?: string; value?: number }) {
  if (!state.config) return;
  if (cmd.value !== undefined) {
    // A dial of the Stream Deck +, in percent.
    const v = Math.min(MAX_VOLUME, Math.max(0, cmd.value / 100));
    if (cmd.action === "volume") setPaVolume(v);
    else if (cmd.action === "music-volume") setMusic({ volume: v });
    return;
  }
  if (cmd.action === "ptt-down") return runAction("ptt", true);
  if (cmd.action === "ptt-up") return runAction("ptt", false);
  if (cmd.action === "chime") {
    engine().resume();
    return void testChime();
  }
  const id = cmd.action === "record" ? "rec" : cmd.action === "play" ? `phase:${cmd.phase}` : cmd.action;
  log(`Stream Deck: ${actionLabel(id)}`);
  runAction(id, true);
}

function runAction(id: string, pressed: boolean) {
  if (id === "ptt") return pressed ? pttStart() : pttEnd();
  if (!pressed) return;
  engine().resume();
  if (id === "rec") toggleRecord();
  else if (id === "replay") void instantReplay();
  else if (id === "music") toggleMusic();
  else if (id === "mute") toggleMute();
  else if (id === "stop") stopPa();
  else if (id === "reset") void resetFlight();
  else if (id.startsWith("phase:")) triggerPhase(id.slice(6), { manual: true });
}

function onJoyButton(ev: JoyButton) {
  if (!state.config) return;
  if (state.capturing) {
    if (!ev.pressed) return;
    const id = state.capturing;
    clearTimeout(captureTimer);
    set({ capturing: null });
    assignBinding(id, ev);
    return;
  }
  for (const [id, b] of Object.entries(state.config.bindings)) {
    if (b.device === ev.device && b.button === ev.button) runAction(id, ev.pressed);
  }
}

// ------------------------------------------------------------------ start

let started = false;

/** Start once, in the desktop app: load the settings and follow the simulator and the joysticks. */
export async function startOmroep() {
  if (started || !hasTracker) return;
  started = true;
  const pa = engine();
  await loadConfig();
  pa.apply(cfg().fx);
  // The audio may start suspended until the window is used; any click wakes it.
  window.addEventListener("pointerdown", () => pa.resume(), { capture: true });

  await listen<{ phase: string }>("omroep://trigger", (e) => {
    musicMoment(e.payload.phase);
    triggerPhase(e.payload.phase);
  });
  await listen<{ key: string; t: CabinTelemetry }>("omroep://telemetry", (e) => {
    set({ cabin: e.payload });
    pa.setEngines(e.payload.t.engines > 0); // the PA level step, as in the real aircraft
  });
  const follow = (s: TrackerStatus) => {
    simTime = s.sim ? (s.sample?.cabin?.localTimeS ?? null) : null;
    followAircraft(s);
  };
  await listen<TrackerStatus>("tracker://status", (e) => {
    follow(e.payload);
    if (!e.payload.sim && state.cabin.t) {
      set({ cabin: { key: "unknown", t: null } });
      if (state.config?.music.auto) stopMusic();
      pa.setEngines(true); // without a simulator: the reference level
    }
  });
  await listen<JoyDevice[]>("omroep://joy-devices", (e) => set({ devices: e.payload }));
  await listen<JoyButton>("omroep://joy-button", (e) => onJoyButton(e.payload));
  await listen<{ action: string; phase?: string; value?: number }>("omroep://remote", (e) => onRemote(e.payload));
  // The simulator may be running already.
  void tracker.status().then((s) => s && follow(s)).catch(() => undefined);
  publishSoon();
  const devices = async () => set({ devices: await invoke<JoyDevice[]>("omroep_joy_devices").catch(() => []) });
  await devices();
  // The first scan may still be running when the window starts.
  if (!state.devices.length) setTimeout(() => void devices(), 2500);
  const key = await invoke<string>("omroep_phase").catch(() => "unknown");
  set({ cabin: { ...state.cabin, key } });
  log("Cabin PA ready.");
}

// ------------------------------------------------------------------ sound settings

/** Apply the sound settings after a change, mark the preset as changed when it was the tuning, and save. */
export function fxChanged(tuning = true) {
  const fx = cfg().fx;
  if (tuning) fx.presetDirty = true;
  engine().apply(fx);
  touch();
}

/** The volume of the whole PA; changing it ends a mute. */
export function setPaVolume(v: number) {
  cfg().fx.volume = v;
  if (state.muted) toggleMute();
  fxChanged(false);
}

export function toggleMute() {
  engine().setMuted(!state.muted);
  set({ muted: !state.muted });
}

export function loadPreset(key: string) {
  const c = cfg();
  const src = key.startsWith("user:") ? c.userPresets[key.slice(5)]?.tuning : PRESETS[key];
  if (!src) return;
  Object.assign(c.fx, pickTuning(src), { preset: key, presetDirty: false });
  engine().apply(c.fx);
  touch();
}

/** Choose a preset by hand; remembered for the aircraft in the simulator. */
export function choosePreset(key: string) {
  const c = cfg();
  const type = state.aircraft?.type;
  if (type && c.auto.sound && !activeProfile(c).types.length) c.chosen.sound[type] = key;
  const mine = c.tuned[key];
  delete c.tuned[key];
  loadPreset(key);
  // Your own changes to this preset, set aside when the aircraft changed.
  if (mine) {
    Object.assign(c.fx, pickTuning(mine));
    fxChanged();
  }
}

export function saveUserPreset(label: string) {
  const c = cfg();
  const id = Date.now().toString(36);
  c.userPresets[id] = { label: label.trim(), tuning: pickTuning(c.fx) };
  c.fx.preset = `user:${id}`;
  c.fx.presetDirty = false;
  touch();
}

export function deleteUserPreset() {
  const c = cfg();
  const key = c.fx.preset;
  if (!key.startsWith("user:")) return;
  delete c.userPresets[key.slice(5)];
  c.fx.preset = DEFAULT_PRESET;
  c.fx.presetDirty = true;
  touch();
}

/** Back to the chosen preset as it was saved. */
export function resetPreset() {
  const c = cfg();
  const key = c.fx.preset;
  const exists = key.startsWith("user:") ? Boolean(c.userPresets[key.slice(5)]) : Boolean(PRESETS[key]);
  loadPreset(exists ? key : DEFAULT_PRESET);
}

export function presetName(fx: Fx, userPresets: Record<string, UserPreset>) {
  return fx.preset.startsWith("user:") ? userPresets[fx.preset.slice(5)]?.label : PRESETS[fx.preset]?.label;
}
