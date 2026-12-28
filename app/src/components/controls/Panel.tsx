import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  controlName,
  holds,
  number,
  pressOnScreen,
  useControls,
  useDown,
  useLook,
  useText,
  usualFor,
  type Action,
  type Binding,
  type Config,
  type Family,
  type Input,
  type Label,
  type PanelSetup,
  type PanelState,
  type Profile,
  type Show,
  type Slot,
} from "../../lib/controls";
import { Toggle } from "../../pages/settings/controls";
import { Button, inputClass } from "../ui";

export interface At {
  device: string;
  slot: string;
}

/** What this light or window shows in this aircraft, when that is not the usual. */
export const showOf = (at: At, profile: Profile, all: Profile | undefined): Show | undefined => [...(profile.shows ?? []), ...(all?.shows ?? [])].find((s) => s.device === at.device && s.slot === at.slot);

const sideOf = (l: Label) => (l.group.endsWith(", right") ? "right" : l.group.endsWith(", left") ? "left" : "");

/** The light that is in this button. */
export const lightOf = (p: PanelState | undefined, l: Label | undefined) => l && p?.slots.find((s) => s.kind === "light" && (s.name === l.name || s.name === `${l.name}, ${sideOf(l)}`));

interface Dial {
  name: string;
  down: Label;
  up: Label;
  push?: Label;
  pull?: Label;
}

/** Two buttons called "Speed down" and "Speed up" are one dial. */
function dialsOf(labels: Label[]): Dial[] {
  const at = (group: string, name: string) => labels.find((l) => l.group === group && l.name === name);
  return labels.flatMap((l) => {
    const m = /^(.+) (down|left)$/.exec(l.name);
    if (!m || !/^(Speed|Heading|Altitude|V\/S|Baro|Course)/.test(l.name)) return [];
    const up = at(l.group, `${m[1]} ${m[2] === "down" ? "up" : "right"}`);
    return up ? [{ name: m[1]!, down: l, up, push: at(l.group, `${m[1]} push`), pull: at(l.group, `${m[1]} pull`) }] : [];
  });
}

/** Positions of one switch stand together under its name. */
const SWITCHES = /^(Speed brake|Parking brake|Range|Mode|Needle \d|Flaps|Bank|Left|Right|Trim|Engine \d|FD left|FD right|A\/P disengage|A\/THR off|A\/T|Reverser) (.+)$/;
function clusters(list: Label[]) {
  const out: { name: string; keys: { label: Label; text: string }[] }[] = [];
  for (const label of list) {
    const m = SWITCHES.exec(label.name);
    const together = m && list.filter((l) => l.name.startsWith(`${m[1]} `)).length > 1;
    const name = together ? m[1]! : "";
    const text = together ? m[2]![0]!.toUpperCase() + m[2]!.slice(1) : label.name;
    const at = out.find((c) => c.name === name);
    if (at) at.keys.push({ label, text });
    else out.push({ name, keys: [{ label, text }] });
  }
  return out;
}

const WINDOWS: Record<string, string> = { Speed: "speed", Heading: "heading", Altitude: "altitude", "V/S": "vs", "Course left": "course1", "Course right": "course2" };

interface Common {
  panel: PanelState;
  profile: Profile;
  all: Profile | undefined;
  selected: Input | null;
  at: At | null;
  trying: boolean;
  used: Set<string>;
  onSelect: (i: Input) => void;
  onSlot: (at: At) => void;
}

function Lamp({ slot, c }: { slot: Slot; c: Common }) {
  const show = showOf({ device: c.panel.device, slot: slot.id }, c.profile, c.all);
  const source = show ? show.source : slot.shows ? ({ from: "value", id: slot.shows } as const) : null;
  const [now] = useLook(source ? [source] : []);
  const on = now != null && (show ? holds(show, now) : Math.abs(now) > 0.5);
  return <i className={on ? "is-on" : ""} />;
}

/** A button of the panel. While trying, it is pressed; else it is chosen. */
function Key({ label, c, text }: { label: Label; c: Common; text?: string }) {
  const input = { device: c.panel.device, control: label.control };
  const down = useDown(input);
  const held = useRef(false);
  const press = (to: boolean) => {
    if (held.current === to) return;
    held.current = to;
    void pressOnScreen(input, to);
  };
  // Never leave it pressed.
  useEffect(() => () => void (held.current && pressOnScreen({ device: c.panel.device, control: label.control }, false)), [c.panel.device, label.control]);
  const lamp = lightOf(c.panel, label);
  const try_ = c.trying
    ? {
        onPointerDown: () => press(true),
        onPointerUp: () => press(false),
        onPointerLeave: () => press(false),
        onPointerCancel: () => press(false),
        onKeyDown: (e: React.KeyboardEvent) => (e.key === " " || e.key === "Enter") && !e.repeat && press(true),
        onKeyUp: () => press(false),
        onBlur: () => press(false),
      }
    : { onClick: () => c.onSelect(input) };
  const used = c.used.has(label.control);
  return (
    <button
      {...try_}
      title={label.name}
      aria-pressed={!c.trying && c.selected?.device === input.device && c.selected.control === input.control}
      aria-label={`${label.name}${used ? "" : ", does nothing yet"}`}
      className={`deck-key ${down ? "is-down" : ""} ${used ? "is-used" : ""}`}
    >
      {lamp && <Lamp slot={lamp} c={c} />}
      {text ?? label.name}
    </button>
  );
}

/** The number in a window, as wide as it is on the panel. */
const inWindow = (slot: string, v: number) => {
  if (/baro/.test(slot)) return v > 100 ? String(Math.round(v)) : v.toFixed(2);
  if (slot === "speed" && v > 0 && v < 10) return v.toFixed(2).replace(/^0/, "");
  if (slot === "vs") return v ? `${v > 0 ? "+" : "-"}${String(Math.abs(Math.round(v))).padStart(4, "0")}` : "0000";
  if (/speed|heading|course/.test(slot)) return String(Math.round(v)).padStart(3, "0");
  return slot === "trim" ? `${v < 0 ? "L" : v > 0 ? "R" : ""} ${Math.abs(v).toFixed(1)}` : number(Math.round(v));
};

function Readout({ slot, c }: { slot: Slot; c: Common }) {
  const at = { device: c.panel.device, slot: slot.id };
  const show = showOf(at, c.profile, c.all);
  const [now] = useLook(show ? (show.source ? [show.source] : []) : [{ from: "value", id: slot.shows }]);
  return (
    <button className="deck-window" title={slot.name} aria-label={slot.name} aria-pressed={c.at?.device === at.device && c.at.slot === slot.id} onClick={() => c.onSlot(at)}>
      {now == null ? (show && !show.source ? " " : "---") : inWindow(slot.id, now)}
    </button>
  );
}

function Knob({ dial, c }: { dial: Dial; c: Common }) {
  const side = sideOf(dial.down);
  const slot = c.panel.slots.find((s) => s.kind === "number" && s.id === (dial.name === "Baro" ? `${side}-baro` : WINDOWS[dial.name]));
  return (
    <div className="deck-dial" role="group" aria-label={dial.name}>
      {slot ? <Readout slot={slot} c={c} /> : null}
      <span>{dial.name}</span>
      <div>
        <Key label={dial.down} c={c} text="−" />
        <Key label={dial.up} c={c} text="+" />
        {dial.push && <Key label={dial.push} c={c} text="Push" />}
        {dial.pull && <Key label={dial.pull} c={c} text="Pull" />}
      </div>
    </div>
  );
}

function Line({ slot, c }: { slot: Slot; c: Common }) {
  const at = { device: c.panel.device, slot: slot.id };
  const text = useText(showOf(at, c.profile, c.all)?.text ?? slot.shows);
  const [left, right = ""] = text.split("|");
  return (
    <button aria-label={`${slot.name}: ${text.trim() || "empty"}`} aria-pressed={c.at?.device === at.device && c.at.slot === slot.id} onClick={() => c.onSlot(at)}>
      <span>{left}</span>
      <span>{right}</span>
    </button>
  );
}

const FAMILIES: [Family | "", string][] = [
  ["", "Aircraft that use the simulator’s own controls"],
  ["fenix", "Fenix Airbus"],
  ["ng3", "PMDG 737"],
  ["b777", "PMDG 777"],
];

/** The usual function for every button that has none yet. */
function SetUp({ c, isAll, flying, onUsual }: { c: Common; isAll: boolean; flying: Family | null; onUsual: (list: { control: string; action: Action; faster: number }[], text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [family, setFamily] = useState<Family | "">("");
  const [list, setList] = useState<{ control: string; action: Action; faster: number }[] | null>(null);
  useEffect(() => setFamily(isAll ? "" : (flying ?? "")), [isAll, flying]);
  const device = c.panel.device;
  useEffect(() => {
    if (!open) return;
    let here = true;
    void usualFor(device, family || null).then((l) => here && setList(l), () => {});
    return () => void (here = false);
  }, [open, family, device]);
  const free = list?.filter((u) => !c.profile.bindings.some((b) => b.device === device && b.control === u.control)) ?? [];
  if (!open)
    return (
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Set up this panel for me
      </Button>
    );
  return (
    <div className="deck-setup body-enter">
      <label>
        For
        <select className={inputClass} value={family} onChange={(e) => setFamily(e.target.value as Family | "")}>
          {FAMILIES.map(([v, t]) => (
            <option key={v} value={v} disabled={isAll && v !== ""}>
              {t}
            </option>
          ))}
        </select>
      </label>
      <Button
        disabled={!free.length}
        onClick={() => {
          onUsual(free, `${free.length} buttons were set up.`);
          setOpen(false);
        }}
      >
        {list && !free.length ? (list.length ? "Every button has a function" : "Nothing to set up for these") : `Set up ${free.length} buttons`}
      </Button>
      <button className="press quiet" onClick={() => setOpen(false)}>
        Cancel
      </button>
      <p>
        Buttons that already do something stay as they are.
        {isAll && " For a Fenix or PMDG, choose that aircraft above first: its cockpit needs something else."}
      </p>
    </div>
  );
}

/** The panel as it stands on the desk, with what it shows now. */
export function Panel({
  config,
  extended,
  children,
  onConfig,
  onUsual,
  ...c
}: Omit<Common, "used"> & { config: Config; extended: boolean; rows: Binding[]; children?: ReactNode; onConfig: (c: Config) => void; onUsual: (device: string, list: { control: string; action: Action; faster: number }[], text: string) => void }) {
  const { rival, family } = useControls();
  const { panel, profile, rows } = c;
  const here = c.selected?.device === panel.device || c.at?.device === panel.device;
  // A long list says less than the panel itself.
  const [open, setOpen] = useState(rows.length > 8);
  // It opens when you touch it.
  useEffect(() => {
    if (here) setOpen(true);
  }, [here]);
  const common: Common = { ...c, used: new Set(rows.filter((b) => b.action.type !== "nothing").map((b) => b.control)) };
  const setup: PanelSetup = config.panels?.find((p) => p.device === panel.device) ?? { device: panel.device, on: false, backlight: 80, screen: 80, lights: 80 };
  const change = (to: Partial<PanelSetup>) => onConfig({ ...config, panels: [...(config.panels ?? []).filter((p) => p.device !== panel.device), { ...setup, ...to }] });

  const dials = dialsOf(panel.labels);
  const inDial = new Set(dials.flatMap((d) => [d.down, d.up, d.push, d.pull]).map((l) => l?.control));
  const lsk = (l: Label) => l.group === "Beside the screen";
  const groups = new Map<string, { keys: Label[]; dials: Dial[] }>();
  for (const l of panel.labels) {
    if (lsk(l)) continue;
    const g = groups.get(l.group) ?? { keys: [], dials: [] };
    groups.set(l.group, g);
    if (!inDial.has(l.control)) g.keys.push(l);
    const d = dials.find((d) => d.down === l);
    if (d) g.dials.push(d);
  }
  const all = [...groups];
  // The dials with their windows stand in one row, like on the panel itself.
  const only = all.filter(([, g]) => g.dials.length && !g.keys.some((k) => !/^Steps/.test(k.name)));
  const rest = all.filter((g) => !only.includes(g));
  const lines = panel.slots.filter((s) => s.kind === "text");
  const loose = panel.slots.filter((s) => (s.kind === "light" && !panel.labels.some((l) => lightOf(panel, l) === s)) || (s.kind === "number" && s.id === "trim"));
  const keys = (list: Label[]) => list.map((l) => <Key key={l.control} label={l} c={common} />);

  return (
    <div className="deck-around">
      <div className="deck-do">
        <Button variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? (rows.length ? "Show as a list" : "Hide the panel") : "Show the panel"}
        </Button>
        <SetUp c={common} isAll={profile.id === c.all?.id} flying={family} onUsual={(list, text) => (setOpen(true), onUsual(panel.device, list, text))} />
        {panel.slots.length > 0 && (
          <label className="console-check">
            <Toggle checked={setup.on} onChange={(on) => change({ on })} label="Kronos Flight drives its lights and displays" />
            Lights and displays
          </label>
        )}
      </div>
      {setup.on && rival && <p className="deck-note text-warn">SimAppPro is running too and writes to the same displays. Close it, or switch this panel off there.</p>}
      {setup.on && panel.problem && <p className="deck-note text-bad">{panel.problem}</p>}
      {setup.on && lines.length > 0 && (family === "ng3" || family === "b777") && <p className="deck-note">The FMC of your PMDG shows here once EnableCDUBroadcast.0=1 is under [SDK] in the options file of the aircraft.</p>}
      {!open && children}
      {open && (
        <div className="deck frame body-enter">
          {lines.length > 0 && (
            <div className="deck-cdu">
              <div>{panel.labels.filter((l) => lsk(l) && l.name.startsWith("L")).map((l) => <Key key={l.control} label={l} c={common} />)}</div>
              <div className="deck-screen">
                {lines.map((s) => (
                  <Line key={s.id} slot={s} c={common} />
                ))}
              </div>
              <div>{panel.labels.filter((l) => lsk(l) && l.name.startsWith("R")).map((l) => <Key key={l.control} label={l} c={common} />)}</div>
            </div>
          )}
          {only.length > 0 && (
            <div className="deck-dials">
              {only.flatMap(([, g]) => g.dials).map((d) => (
                <Knob key={d.down.control} dial={d} c={common} />
              ))}
              {only.some(([, g]) => g.keys.length) && <div className="deck-keys">{keys(only.flatMap(([, g]) => g.keys))}</div>}
            </div>
          )}
          {rest.map(([g, { keys: list, dials: own }]) => (
            <section key={g}>
              <h4>{g}</h4>
              <div className="deck-group">
                {own.map((d) => (
                  <Knob key={d.down.control} dial={d} c={common} />
                ))}
                {clusters(list).map((s) => (
                  <div key={s.name} role="group" aria-label={s.name || g}>
                    {s.name && s.name !== g && <h5>{s.name}</h5>}
                    <div className={`deck-keys ${g === "Keys" ? "is-letters" : ""}`}>
                      {s.keys.map((k) => (
                        <Key key={k.label.control} label={k.label} c={common} text={k.text} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
          {loose.length > 0 && (
            <section>
              <h4>{loose.some((s) => s.kind === "number") ? "Lights and trim display" : "Lights"}</h4>
              <div className="deck-keys">
                {loose.map((s) =>
                  s.kind === "number" ? (
                    <Readout key={s.id} slot={s} c={common} />
                  ) : (
                    <button key={s.id} className="deck-key is-used" aria-pressed={c.at?.device === panel.device && c.at.slot === s.id} onClick={() => c.onSlot({ device: panel.device, slot: s.id })}>
                      <Lamp slot={s} c={common} />
                      {s.name}
                    </button>
                  ),
                )}
              </div>
            </section>
          )}
        </div>
      )}
      {open && extended && setup.on && (
        <div className="deck-bright">
          {(
            [
              ["backlight", "Behind the letters"],
              ["screen", "Displays"],
              ["lights", "Lights"],
            ] as const
          ).map(([k, t]) => (
            <Percent key={k} label={t} value={setup[k]} onChange={(v) => change({ [k]: v })} />
          ))}
        </div>
      )}
    </div>
  );
}

function Percent({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const save = () => v !== value && onChange(v);
  return (
    <label>
      <span>
        {label} <output>{v}%</output>
      </span>
      <input type="range" min={0} max={100} step={5} value={v} onChange={(e) => setV(Number(e.target.value))} onPointerUp={save} onKeyUp={save} onBlur={save} />
    </label>
  );
}

export const slotTitle = (panel: PanelState | undefined, slot: string) => {
  const s = panel?.slots.find((x) => x.id === slot);
  const l = s && panel?.labels.find((x) => lightOf(panel, x) === s);
  return l ? `The light in ${controlName({ device: panel!.device, control: l.control })}` : s?.kind === "light" ? `The light ${s.name}` : (s?.name ?? slot);
};
