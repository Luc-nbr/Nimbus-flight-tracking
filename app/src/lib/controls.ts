// The pilot's own controls: which button, lever or key does what in the
// simulator. The desktop side reads the devices and sends the functions
// (crates/nimbus-core/src/controls); this keeps what the page shows.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { hasTracker } from "./tracker";

export const KEYBOARD = "keyboard";
export const STREAM_DECK = "streamdeck";
export const ALL = "all";

export interface Input {
  device: string;
  control: string;
}
export type Trigger = "press" | "double" | "long" | "release";
export type Mode = "toggle" | "on" | "off" | "follow";
export type CustomKind = "event" | "input" | "variable" | "command" | "dataref";
export type Action = { type: "function"; id: string; mode: Mode } | Simple | { type: "steps"; steps: Step[] } | { type: "script"; text: string };
export type Change = "set" | "add" | "flip";
type Simple = { type: "keys"; keys: string } | { type: "custom"; kind: CustomKind; name: string; value: number; add?: boolean } | { type: "own"; name: string; change: Change; value: number } | { type: "say"; text: string } | { type: "sound"; file: string } | { type: "nothing" };
/** Where a value comes from; the aircraft decides where it really is. */
export type Source = { from: "value"; id: string } | { from: "variable"; name: string; unit: string } | { from: "dataref"; name: string } | { from: "own"; name: string } | ({ from: "button" } & Input);
export type Compare = "is" | "not" | "above" | "below";
export interface Condition {
  source: Source;
  is: Compare;
  value: number;
}
/** One thing of several in a row, `wait` milliseconds after the one before. */
export interface Step {
  wait: number;
  when: Condition[];
  action: Action;
}
export interface Shape {
  reverse: boolean;
  deadzone: number;
  ends: number;
  curve: number;
}
export interface Binding extends Input {
  id: string;
  deviceName: string;
  trigger: Trigger;
  with: Input | null;
  action: Action;
  shape: Shape;
  repeat: boolean;
  when: Condition[];
  /** For a dial: this many times when it turns fast. */
  faster: number;
  /** A part of the travel of a lever, 0 to 1, that works like a button. */
  zone: [number, number] | null;
  /** The values at both ends of a lever, for a variable. */
  range: [number, number] | null;
  /** Taken over from MSFS: it rests while `takeOver` is off. */
  fromMsfs?: boolean;
}
/** What a light, window or line shows instead of what it always does. */
export interface Show {
  device: string;
  slot: string;
  source: Source | null;
  is: Compare;
  value: number;
  text: string;
}
export interface PanelSetup {
  device: string;
  on: boolean;
  backlight: number;
  screen: number;
  lights: number;
}
/** An aircraft by its type, or by its name in the simulator. */
export interface Craft {
  icao: string | null;
  title: string | null;
}
export interface Profile {
  id: string;
  name: string;
  aircraft: Craft;
  /** Other aircraft that use the same buttons. */
  also?: Craft[];
  bindings: Binding[];
  shows?: Show[];
}
export interface Config {
  on: boolean;
  profiles: Profile[];
  sync?: boolean;
  /** Kronos does what MSFS did with the pilot's devices. */
  takeOver?: boolean;
  panels?: PanelSetup[];
  midi?: boolean;
  boards?: string[];
}
export interface Slot {
  id: string;
  name: string;
  kind: "light" | "number" | "text";
  /** The value it shows by itself, or the text. */
  shows: string;
}
export interface Label {
  control: string;
  name: string;
  group: string;
}
/** A panel that Kronos Flight knows: what is printed on it, and what lights up. */
export interface PanelState {
  device: string;
  labels: Label[];
  slots: Slot[];
  problem: string | null;
}
export type Family = "fenix" | "ng3" | "b777";
/** Something of the aircraft that can be looked at. */
export interface Named {
  id: string;
  name: string;
  group: string;
  states: [string, string] | null;
  unit: string;
}
export interface Device {
  key: string;
  name: string;
  buttons: string[];
  axes: string[];
}
export interface SimFunction {
  id: string;
  name: string;
  group: string;
  kind: "button" | "switch" | "axis";
  words: string;
  repeat: boolean;
  states: [string, string] | null;
  ends: [string, string] | null;
  centre: boolean;
  msfs: unknown;
  xplane: unknown;
}
/** What MSFS itself does with a button. */
export interface MsfsUse {
  pid: string;
  control: string;
  action: string;
  profile: string;
  /** Only MSFS itself can do this: cameras, menus. */
  stays: boolean;
}
/** A profile of MSFS that can be taken over. */
export interface MsfsOffer {
  pid: string;
  name: string;
  category: string | null;
  /** The newest of its kind: most likely the one MSFS uses. */
  current: boolean;
  changed: number;
  bindings: (Pick<Binding, "control" | "trigger" | "action" | "shape" | "repeat" | "range"> & { with: string | null })[];
  stays: string[];
}
/** What the last function came to: `problem` says why it could not be sent. */
export interface Did {
  binding: string | null;
  what: "" | "on" | "off" | "up" | "value" | "held";
  problem: string | null;
  at: number;
}

type Notice =
  | { type: "devices"; devices: Device[] }
  | ({ type: "button"; down: boolean; first: boolean } & Input)
  | ({ type: "axis"; value: number } & Input)
  /** For the whole app, see ControlsVoice; the same as a sound to this page. */
  | { type: "say" }
  /** Claude changed something. */
  | { type: "changed"; text: string }
  | { type: "did"; binding: string | null; what: Did["what"]; problem: string | null };

export const keyOf = (i: Input) => `${i.device} ${i.control}`;
export const sameInput = (a: Input | null, b: Input | null) => a?.device === b?.device && a?.control === b?.control;
/** The same as in values.rs. */
export function holds(c: Pick<Condition, "is" | "value">, now: number) {
  const same = Math.abs(now - c.value) < 0.005;
  return { is: same, not: !same, above: now > c.value && !same, below: now < c.value && !same }[c.is];
}
export const DEFAULT_SHAPE: Shape = { reverse: false, deadzone: 0, ends: 0.01, curve: 0 };

// ---- What is set up ----

interface Store {
  config: Config | null;
  devices: Device[];
  functions: SimFunction[];
  msfs: { uses: MsfsUse[]; offers: MsfsOffer[]; events: string[] };
  values: Named[];
  panels: PanelState[];
  /** SimAppPro is running as well. */
  rival: boolean;
  family: Family | null;
  error: string | null;
}
let store: Store = { config: null, devices: [], functions: [], msfs: { uses: [], offers: [], events: [] }, values: [], panels: [], rival: false, family: null, error: null };
const watchers = new Set<() => void>();
const set = (to: Partial<Store>) => {
  store = { ...store, ...to };
  watchers.forEach((w) => w());
};
const watch = (w: () => void) => (watchers.add(w), () => void watchers.delete(w));
export const useControls = () => useSyncExternalStore(watch, () => store);

let saving = Promise.resolve();
/** Show the change at once and save it; the simulator follows it straight away. */
export function saveControls(config: Config) {
  const before = store.config;
  set({ config, error: null });
  saving = saving.then(() =>
    invoke<Config>("controls_save", { config }).then(
      () => {},
      (e) => set({ error: String(e), ...(store.config === config ? { config: before } : {}) }),
    ),
  );
  return saving;
}

// ---- What the pilot's hands do, live: separate, so that a moving lever draws only itself ----

const down = new Set<string>();
const axes = new Map<string, number>();
const live = new Map<string, Set<() => void>>();
const tell = (key: string) => live.get(key)?.forEach((w) => w());
const watchOne = (key: string) => (w: () => void) => {
  if (!live.has(key)) live.set(key, new Set());
  live.get(key)!.add(w);
  return () => void live.get(key)?.delete(w);
};
export const useDown = (i: Input) => useSyncExternalStore(watchOne(keyOf(i)), () => down.has(keyOf(i)));
/** 0..1, or nothing while it has not been heard of. */
export const useAxis = (i: Input) => useSyncExternalStore(watchOne(keyOf(i)), () => axes.get(keyOf(i)) ?? null);

/** The next button goes here instead of to the page. */
let caught: ((i: Input) => void) | null = null;
export const catchNext = (to: ((i: Input) => void) | null) => void (caught = to);

let did: Did | null = null;
export const useDid = () => useSyncExternalStore(watchOne("did"), () => did);
export const clearDid = () => ((did = null), tell("did"));

/** A key that the page itself hears, so that it is seen to go down as well. */
export function keyDown(control: string, on: boolean) {
  const key = keyOf({ device: KEYBOARD, control });
  if (on) down.add(key);
  else down.delete(key);
  tell(key);
}

// ---- What the aircraft says, for what is on the screen ----

const looks = new Map<string, { source: Source; count: number }>();
const seen = new Map<string, number | null>();
let looking: ReturnType<typeof setInterval> | null = null;
async function lookNow() {
  const all = [...looks];
  if (!all.length) return;
  const now = await invoke<(number | null)[]>("controls_look", { sources: all.map(([, l]) => l.source) }).catch(() => null);
  all.forEach(([key], n) => {
    const v = now?.[n] ?? null;
    if (seen.get(key) === v) return;
    seen.set(key, v);
    tell(`look ${key}`);
  });
}
/** What these are now; nothing for what is not known. */
export function useLook(sources: Source[]): (number | null)[] {
  const keys = sources.map((s) => JSON.stringify(s));
  const all = keys.join("\n");
  const [, again] = useState(0);
  useEffect(() => {
    if (!all || !hasTracker) return;
    const mine = all.split("\n");
    const stop = mine.map((k) => {
      const l = looks.get(k) ?? { source: JSON.parse(k) as Source, count: 0 };
      l.count++;
      looks.set(k, l);
      return watchOne(`look ${k}`)(() => again((n) => n + 1));
    });
    looking ??= setInterval(() => void lookNow(), 250);
    void lookNow();
    return () => {
      stop.forEach((s) => s());
      for (const k of mine) {
        const l = looks.get(k);
        if (l && --l.count <= 0) (looks.delete(k), seen.delete(k));
      }
      if (!looks.size && looking) (clearInterval(looking), (looking = null));
    };
  }, [all]);
  return keys.map((k) => seen.get(k) ?? null);
}

/** As script.rs writes a number. */
export function number(v: number) {
  const places = Number.isInteger(Math.round(v * 200) / 200) || Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 100 ? 3 : 2;
  const t = v.toFixed(places);
  return (places ? t.replace(/\.?0+$/, "") : t).replace(/^-0$/, "0");
}
/** The same as told in script.rs. */
export function told(s: Source, v: number, values: Named[]) {
  const n = s.from === "value" ? values.find((x) => x.id === s.id) : undefined;
  if (!n) return number(v);
  if (n.unit === "MHz") return v.toFixed(3);
  if ((n.unit === "kt" || n.unit === "hPa") && Math.abs(v) < 40 && n.group !== "Flight") return number(v);
  if (n.id === "rudder_trim") return number(Math.round(v * 10) / 10);
  if (n.id === "squawk") return v.toFixed(0).padStart(4, "0");
  return ["kt", "hPa", "°", "°C", "%", "kg", "ft", "ft/min"].includes(n.unit) ? number(Math.round(v)) : number(v);
}
const IN_TEXT = /\{([^{}]+)\}/g;
/** "{altitude}": one that Kronos knows, else the pilot's own. */
export const sourceOf = (name: string, values: Named[]): Source => {
  const id = name.trim().toLowerCase().replaceAll("-", "_");
  if (values.some((v) => v.id === id)) return { from: "value", id };
  if (name.includes("/")) return { from: "dataref", name: name.trim() };
  return name.includes(":") ? { from: "variable", name: name.trim(), unit: "" } : { from: "own", name: name.trim() };
};
/** A text with the values of now in it. */
export function useText(text: string) {
  const { values } = useControls();
  const names = useMemo(() => [...text.matchAll(IN_TEXT)].map((m) => m[1]!), [text]);
  const sources = names.map((n) => sourceOf(n, values));
  const now = useLook(sources);
  let n = 0;
  return text.replace(IN_TEXT, () => {
    const s = sources[n]!;
    const v = now[n++];
    return v == null ? "---" : told(s, v, values);
  });
}

/** The button of the cockpit itself, for a panel that was set up for a Fenix or PMDG. */
export function isCockpit(b: Binding) {
  const own = (a: Action): boolean => (a.type === "custom" && /^(L:[SE]_|#)/.test(a.name)) || (a.type === "steps" && a.steps.length > 0 && a.steps.every((s) => own(s.action)));
  return Boolean(labelOf(b)) && own(b.action);
}
export const bindingName = (b: Binding, all: SimFunction[]) => (isCockpit(b) ? `${labelOf(b)!.name} in the cockpit` : actionName(b.action, all));

/** What is known about the panels; asked again while the page is open. */
async function lookAtPanels() {
  const got = await invoke<[PanelState[], boolean]>("controls_panels").catch(() => null);
  if (!got) return;
  const [panels, rival] = got;
  if (rival !== store.rival || JSON.stringify(panels) !== JSON.stringify(store.panels)) (name(panels), set({ panels, rival }));
}
/** What MSFS does with every device now. */
export const lookAtMsfs = () => invoke<Store["msfs"]>("controls_msfs").then((msfs) => set({ msfs }));
export const usualFor = (device: string, family: Family | null) => invoke<{ control: string; action: Action; faster: number }[]>("controls_usual", { device, family });
export const pressOnScreen = (input: Input, down: boolean) => invoke<void>("controls_press", { input, down });
export const matchSwitches = () => invoke<void>("controls_sync");
export const serialPorts = () => invoke<string[]>("controls_ports");
export const scriptMistake = (text: string) => invoke<{ line: number; text: string } | null>("controls_script", { text });

/** Windows puts "Joystick - " before the name of some. */
const named = (all: Device[]) => all.map((d) => ({ ...d, name: d.name.replace(/^Joystick - /, "") }));

/** A lever has to move this far before it counts as chosen: many of them tremble. */
const MOVED = 0.12;

/** Listen for as long as the page is open. `used` gets what the pilot touches, `changed` how it was before Claude changed it. */
export function openControls(used: (i: Input) => void, changed: (before: Config, text: string) => void) {
  if (!hasTracker) return () => {};
  let open = true;
  /** Where each lever was when it last lay still or was chosen. */
  const rest = new Map<string, number>();
  const use = (i: Input) => {
    if (!caught || isAxis(i)) return used(i);
    const to = caught;
    caught = null;
    to(i);
  };
  const hear = (n: Notice) => {
    if (n.type === "devices") return void (set({ devices: named(n.devices) }), lookAtPanels());
    if (n.type === "say") return;
    if (n.type === "changed")
      // After what the pilot just did here, or that would be shown as undone.
      return void saving
        .then(() => invoke<{ config: Config }>("controls_state"))
        .then(({ config }) => {
          const before = store.config;
          if (!open || !before) return;
          set({ config, error: null });
          changed(before, n.text);
        })
        .catch((e) => set({ error: String(e) }));
    if (n.type === "did") {
      did = { binding: n.binding, what: n.what, problem: n.problem, at: Date.now() };
      return tell("did");
    }
    const key = keyOf(n);
    if (n.type === "button") {
      if (n.down) down.add(key);
      else down.delete(key);
      tell(key);
      if (n.down && !n.first) use({ device: n.device, control: n.control });
    } else {
      axes.set(key, n.value);
      tell(key);
      if (!rest.has(key)) rest.set(key, n.value);
      else if (Math.abs(n.value - rest.get(key)!) > MOVED) {
        rest.set(key, n.value);
        used({ device: n.device, control: n.control });
      }
    }
  };
  const stop = listen<Notice>("controls", (e) => open && hear(e.payload));
  void stop
    .then(() => invoke("controls_stage", { stage: "setup" }))
    .then(() => invoke<{ config: Config; devices: Device[]; down: Input[]; axes: (Input & { value: number })[]; panels: PanelState[]; family: Family | null }>("controls_state"))
    .then((s) => {
      down.clear();
      s.down.forEach((i) => down.add(keyOf(i)));
      s.axes.forEach((a) => (axes.set(keyOf(a), a.value), rest.set(keyOf(a), a.value)));
      name(s.panels);
      set({ config: s.config, devices: named(s.devices), panels: s.panels, family: s.family });
      live.forEach((_, key) => tell(key));
    })
    .catch((e) => set({ error: String(e) }));
  if (!store.functions.length) void invoke<SimFunction[]>("controls_functions").then((functions) => set({ functions }), () => {});
  if (!store.values.length) void invoke<Named[]>("controls_values").then((values) => set({ values }), () => {});
  const again = setInterval(() => void lookAtPanels(), 3000);
  void lookAtMsfs().catch(() => {});
  return () => {
    open = false;
    caught = null;
    clearInterval(again);
    void stop.then((f) => f());
    void invoke("controls_stage", { stage: "off" });
  };
}

export const setStage = (stage: "setup" | "try") => invoke<void>("controls_stage", { stage });
export const testAction = (action: Action) => (clearDid(), invoke<void>("controls_test", { action, value: null }));
/** The controls in the cockpit of the aircraft that is loaded in MSFS. */
export const cockpitControls = () => invoke<string[]>("controls_inputs");

// ---- Words ----

const AXES: Record<string, string> = {
  x: "X axis",
  y: "Y axis",
  z: "Z axis",
  rx: "X rotation",
  ry: "Y rotation",
  rz: "Z rotation",
  slider: "Slider",
  dial: "Dial",
  wheel: "Wheel",
  aileron: "Aileron axis",
  elevator: "Elevator axis",
  rudder: "Rudder axis",
  throttle: "Throttle axis",
  brake: "Brake axis",
  accelerator: "Accelerator axis",
};
const KEYS: Record<string, string> = {
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Backslash: "\\",
  Comma: ",",
  Period: ".",
  Slash: "/",
  ArrowUp: "Up arrow",
  ArrowDown: "Down arrow",
  ArrowLeft: "Left arrow",
  ArrowRight: "Right arrow",
  PageUp: "Page Up",
  PageDown: "Page Down",
  CapsLock: "Caps Lock",
  ScrollLock: "Scroll Lock",
  IntlBackslash: "< >",
  Escape: "Esc",
  NumpadMultiply: "Num *",
  NumpadAdd: "Num +",
  NumpadSubtract: "Num -",
  NumpadDecimal: "Num .",
  NumpadDivide: "Num /",
  NumpadEnter: "Num Enter",
};
export const keyName = (combo: string) =>
  combo
    .split("+")
    .map((k) => KEYS[k] ?? k.replace(/^Key|^Digit/, "").replace(/^Numpad/, "Num "))
    .join(" + ");

export const isAxis = (i: Input) => {
  if (i.device === KEYBOARD || i.device === STREAM_DECK) return false;
  if (i.device.startsWith("midi:")) return !/^n|-(up|down)$/.test(i.control);
  return !/^(b\d|hat)/.test(i.control);
};

/** What is printed at the buttons of the panels we know. */
const printed = new Map<string, Label>();
function name(panels: PanelState[]) {
  for (const p of panels) for (const l of p.labels) printed.set(keyOf({ device: p.device, control: l.control }), l);
}
export const labelOf = (i: Input) => printed.get(keyOf(i));

/** "Button 12", "Hat up", "Slider 2", "Ctrl + G". */
export function controlName(i: Input) {
  if (i.device === KEYBOARD) return keyName(i.control);
  if (i.device === STREAM_DECK) return i.control;
  const label = labelOf(i);
  if (label) return label.name;
  if (i.device.startsWith("midi:")) {
    const m = /^(n|cc|bend)(\d+)-?(\d*)-?(up|down)?$/.exec(i.control);
    if (m) return m[1] === "bend" ? "Pitch bend" : `${m[1] === "n" ? "Key" : "Knob"} ${m[3]}${m[4] === "up" ? " right" : m[4] ? " left" : ""}${m[2] === "1" ? "" : ` (channel ${m[2]})`}`;
  }
  const knob = /^a(\d+)$/.exec(i.control);
  if (knob) return `Knob ${knob[1]}`;
  const button = /^b(\d+)(?:-(\d+))?/.exec(i.control);
  if (button) return `Button ${button[1]}${button[2] ? ` (${button[2]})` : ""}`;
  const hat = /^hat(\d*)-(.+)$/.exec(i.control);
  if (hat) return `Hat ${hat[1] ? `${hat[1]} ` : ""}${hat[2]}`;
  const axis = /^(.*?)-?(\d*)$/.exec(i.control);
  const name = AXES[axis?.[1] ?? ""] ?? i.control;
  return axis?.[2] ? `${name} ${axis[2]}` : name;
}

/** "KEY_TOGGLE_NAV_LIGHTS" becomes "Toggle nav lights". */
export function plainName(event: string) {
  const s = event.replace(/^KEY_/, "").replace(/_/g, " ").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const functionOf = (a: Action, all: SimFunction[]) => (a.type === "function" ? all.find((f) => f.id === a.id) : undefined);

/** What it does, in a few words. */
export function actionName(a: Action, all: SimFunction[]): string {
  if (a.type === "nothing") return "Nothing";
  if (a.type === "keys") return `Press ${keyName(a.keys)}`;
  if (a.type === "custom") return a.kind === "event" && !a.name.startsWith("#") ? plainName(a.name) : a.name;
  if (a.type === "steps") return a.steps.length === 0 ? "Several things in a row" : a.steps.length === 1 ? actionName(a.steps[0]!.action, all) : `${actionName(a.steps[0]!.action, all)} and ${a.steps.length - 1} more`;
  if (a.type === "say") return a.text ? `Say “${a.text}”` : "Say something";
  if (a.type === "sound") return a.file ? `Play ${a.file.split(/[\\/]/).at(-1)}` : "Play a sound";
  if (a.type === "own") return a.name ? `${{ set: "Set", add: "Add to", flip: "Switch over" }[a.change]} ${a.name}` : "Something of my own";
  if (a.type === "script") return "My script";
  return functionOf(a, all)?.name ?? a.id;
}

/** How: "Down", "Follows the switch", "Held". */
export function howName(b: Binding, all: SimFunction[]) {
  const f = functionOf(b.action, all);
  const parts: string[] = [];
  if (b.trigger !== "press") parts.push({ double: "Pressed twice", long: "Held", release: "On release" }[b.trigger]);
  if (b.with) parts.push(`With ${controlName(b.with)}`);
  if (b.action.type === "function" && f?.kind === "switch" && b.action.mode !== "toggle") parts.push(b.action.mode === "follow" ? "Follows the switch" : f.states![b.action.mode === "on" ? 0 : 1]);
  if (f?.kind === "axis" && b.shape.reverse) parts.push("Reversed");
  if (b.zone) parts.push(`From ${Math.round(b.zone[0] * 100)} to ${Math.round(b.zone[1] * 100)}%`);
  if (b.when.length) parts.push("On a condition");
  return parts.join(", ");
}

/** The words of a key press as the desktop side knows them; nothing for a lone Ctrl, Shift or Alt. */
export function comboOf(e: KeyboardEvent) {
  if (/^(Control|Shift|Alt|Meta|OS)/.test(e.code) || !e.code) return null;
  return [e.ctrlKey && "Ctrl", e.shiftKey && "Shift", e.altKey && "Alt", e.code].filter(Boolean).join("+");
}

/** The product number of a device, as MSFS writes it. */
export const pidOf = (device: string) => device.split(":")[1]?.replace(/#.*/, "").toUpperCase();
export const msfsUse = (i: Input, uses: MsfsUse[]) => uses.filter((u) => u.control === i.control && u.pid.toUpperCase() === pidOf(i.device));

// ---- Which aircraft ----

export const craftsOf = (p: Profile) => [p.aircraft, ...(p.also ?? [])];
export const craftName = (c: Craft) => c.icao?.toUpperCase() ?? c.title ?? "";
export const listed = (names: string[]) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const sameWord = (a: string | null, b: string | null) => Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());
export const sameCraft = (a: Craft, b: Craft) => (a.title || b.title ? sameWord(a.title, b.title) : sameWord(a.icao, b.icao));
/** The same as profile_for in mod.rs. */
export function profileFor(profiles: Profile[], c: Craft) {
  const find = (fits: (x: Craft) => boolean) => profiles.find((p) => p.id !== ALL && craftsOf(p).some(fits));
  return find((x) => sameWord(x.title, c.title)) ?? find((x) => !x.title && sameWord(x.icao, c.icao));
}
/** The profile for exactly these aircraft; nothing when there are none. */
export function withCrafts(p: Profile, crafts: Craft[]): Profile | null {
  const [aircraft, ...also] = crafts;
  return aircraft ? { ...p, aircraft, also, name: crafts.length > 3 ? `${craftName(aircraft)} and ${also.length} more` : listed(crafts.map(craftName)) } : null;
}

export const newBinding = (input: Input, deviceName: string, action: Action, f?: SimFunction): Binding => ({
  id: crypto.randomUUID(),
  ...input,
  deviceName,
  trigger: "press",
  with: null,
  action,
  shape: DEFAULT_SHAPE,
  repeat: Boolean(f?.repeat) && !isDial(input),
  when: [],
  faster: isDial(input) && f?.repeat ? 5 : 0,
  zone: null,
  range: null,
});
/** One click of a dial presses its button once: holding it says nothing. */
export const isDial = (i: Input) => (i.device === STREAM_DECK && / (left|right)$/.test(i.control)) || (i.device.startsWith("midi:") && /-(up|down)$/.test(i.control)) || /^(Speed|Heading|Altitude|V\/S|Baro|Course.*) (down|up|left|right)$/.test(labelOf(i)?.name ?? "");
