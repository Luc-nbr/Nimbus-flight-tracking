// Omroep runtime: settings, sound library, the announcement queue, recording,
// live PA and joystick buttons. One instance for the whole app, started once
// in the desktop app, so announcements play on every screen and while the
// window sits in the tray. Screens read it through useOmroep().

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { hasTracker, type TrackerStatus } from "../tracker";
import { CHIMES, DEFAULT_FX, PAEngine, type AnnounceJob, type Fx } from "./engine";
import { PHASES, defaultPhaseConfig, type PhaseConfig } from "./phases";
import { DEFAULT_PRESET, PRESETS, TUNING_KEYS, clone, pickTuning, type Tuning } from "./presets";

export interface Sound {
  id: string;
  name: string;
  file: string;
  /** Seconds. */
  duration?: number;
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
  phases: Record<string, PhaseConfig>;
  fx: Fx;
  userPresets: Record<string, UserPreset>;
  bindings: Record<string, Binding>;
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
  /** Phases that went off during this flight. */
  fired: string[];
  /** Phases that went off in the last few seconds (highlighted). */
  recent: string[];
  cabin: { key: string; t: CabinTelemetry | null };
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
  { id: "stop", label: "Stop all" },
  { id: "reset", label: "New flight" },
] as const;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ------------------------------------------------------------------ state

let state: OmroepState = {
  config: null,
  playing: null,
  fired: [],
  recent: [],
  cabin: { key: "unknown", t: null },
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
      recording: state.recording?.mode ?? null,
      recordingSince: state.recording?.startedAt ?? null,
      take: state.take ? state.take.duration : null,
      phases: PHASES.map((p) => ({ id: p.id, name: p.name, sounds: c.phases[p.id]?.sounds.length ?? 0, enabled: c.phases[p.id]?.enabled ?? false, fired: state.fired.includes(p.id) })),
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
  const c: OmroepConfig = { version: 1, sounds: [], phases: {}, userPresets: {}, bindings: {}, ...(stored ?? {}), fx: migrateFx((stored?.fx ?? {}) as Partial<Fx> & Record<string, unknown>) };
  // Settings of the stand-alone app that do not apply here (Kronos connects to the simulator).
  const loose = c as unknown as Record<string, unknown>;
  delete loose.source;
  delete loose.dllPath;
  const ids = new Set(c.sounds.map((s) => s.id));
  for (const p of PHASES) {
    const pc = { ...defaultPhaseConfig(p.id), ...(c.phases[p.id] ?? {}) };
    pc.sounds = pc.sounds.filter((id) => ids.has(id));
    c.phases[p.id] = pc;
  }
  if (c.fx.chime.startsWith("sound:") && !ids.has(c.fx.chime.slice(6))) c.fx.chime = "dingdong";
  set({ config: c });
  void applyOutput();
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
export function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (state.config) invoke("omroep_save_config", { config: state.config }).catch((e) => notify(`Saving failed: ${errText(e)}`, true));
  }, 300);
}

// ------------------------------------------------------------------ sounds

const bufferCache = new Map<string, Promise<AudioBuffer>>();
export function getBuffer(id: string): Promise<AudioBuffer> {
  let p = bufferCache.get(id);
  if (!p) {
    const s = soundById(id);
    if (!s) return Promise.reject(new Error("Sound not found."));
    p = invoke<ArrayBuffer | number[]>("omroep_read_sound", { file: s.file }).then((data) => {
      const ab = data instanceof ArrayBuffer ? data : new Uint8Array(data).buffer;
      return engine().ctx.decodeAudioData(ab);
    });
    p.catch(() => bufferCache.delete(id));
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

async function addSound(bytes: Uint8Array, ext: string, name: string): Promise<Sound | null> {
  let buf: AudioBuffer;
  try {
    buf = await engine().ctx.decodeAudioData(bytes.slice().buffer);
  } catch {
    notify(`${name}: this audio file cannot be read.`, true);
    return null;
  }
  let res: { id: string; file: string };
  try {
    res = await invoke<{ id: string; file: string }>("omroep_import_sound", bytes, { headers: { "x-ext": ext } });
  } catch (e) {
    notify(`${name}: saving failed (${errText(e)}).`, true);
    return null;
  }
  const s: Sound = { id: res.id, name, file: res.file, duration: buf.duration };
  cfg().sounds.push(s);
  bufferCache.set(s.id, Promise.resolve(buf));
  touch();
  log(`Added: ${name}`);
  return s;
}

export async function importFiles(files: File[]) {
  for (const f of files) {
    const ext = (f.name.split(".").pop() ?? "").toLowerCase();
    if (!ALLOWED_EXT.includes(ext)) {
      notify(`${f.name}: this file type is not supported.`, true);
      continue;
    }
    await addSound(new Uint8Array(await f.arrayBuffer()), ext, f.name.replace(/\.[^.]+$/, ""));
  }
}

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
  for (const pc of Object.values(c.phases)) pc.sounds = pc.sounds.filter((x) => x !== id);
  if (c.fx.chime === `sound:${id}`) c.fx.chime = "dingdong";
  bufferCache.delete(id);
  chimeCache.delete(`sound:${id}`);
  touch();
  log(`Deleted: ${s.name}`);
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
  if (!pc.sounds.length) return log(`${def.name}: no sound assigned`);

  const ids = pickSounds(pc);
  const delay = manual ? 0 : Math.max(0, Number(pc.delay) || 0);
  log(`${def.name}${manual ? " (by hand)" : ""}${delay ? ` · in ${delay} s` : ""}`);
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
  capture = { stream, src, analyser, recorder, chunks, mode, mime: recorder.mimeType || mime || "audio/webm" };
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
function onRemote(cmd: { action: string; phase?: string }) {
  if (!state.config) return;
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
  else if (id === "stop") stopAll();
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

  await listen<{ phase: string }>("omroep://trigger", (e) => triggerPhase(e.payload.phase));
  await listen<{ key: string; t: CabinTelemetry }>("omroep://telemetry", (e) => {
    set({ cabin: e.payload });
    pa.setEngines(e.payload.t.engines > 0); // the PA level step, as in the real aircraft
  });
  await listen<TrackerStatus>("tracker://status", (e) => {
    if (!e.payload.sim && state.cabin.t) {
      set({ cabin: { key: "unknown", t: null } });
      pa.setEngines(true); // without a simulator: the reference level
    }
  });
  await listen<JoyDevice[]>("omroep://joy-devices", (e) => set({ devices: e.payload }));
  await listen<JoyButton>("omroep://joy-button", (e) => onJoyButton(e.payload));
  await listen<{ action: string; phase?: string }>("omroep://remote", (e) => onRemote(e.payload));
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

export function loadPreset(key: string) {
  const c = cfg();
  const src = key.startsWith("user:") ? c.userPresets[key.slice(5)]?.tuning : PRESETS[key];
  if (!src) return;
  Object.assign(c.fx, pickTuning(src), { preset: key, presetDirty: false });
  engine().apply(c.fx);
  touch();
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
