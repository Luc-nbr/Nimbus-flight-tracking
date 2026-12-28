import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { askConfirm } from "../components/ConfirmDialog";
import { Curve, Drawn, Light } from "../components/controls/Console";
import { ComparePick, Field, Fields, SourcePick, Steps, TextField, When } from "../components/controls/Does";
import { agree, More, Sharing } from "../components/controls/More";
import { Claude } from "../components/controls/Claude";
import { Msfs } from "../components/controls/Msfs";
import { lightOf, Panel, showOf, slotTitle, type At } from "../components/controls/Panel";
import { KeyCatch, Picker } from "../components/controls/Picker";
import { Loading } from "../components/Loading";
import { Button, inputClass } from "../components/ui";
import {
  bindingName,
  isCockpit,
  ALL,
  controlName,
  craftName,
  craftsOf,
  DEFAULT_SHAPE,
  functionOf,
  howName,
  isAxis,
  isDial,
  labelOf,
  listed,
  KEYBOARD,
  keyDown,
  keyOf,
  msfsUse,
  newBinding,
  openControls,
  plainName,
  profileFor,
  sameCraft,
  sameInput,
  saveControls,
  setStage,
  testAction,
  clearDid,
  useControls,
  useDid,
  useDown,
  withCrafts,
  type Action,
  type Binding,
  type Config,
  type Craft,
  type Input,
  type PanelState,
  type Profile,
  type Show,
  type SimFunction,
  type Step,
  type Trigger,
} from "../lib/controls";
import { withoutSounds } from "../lib/controlsShare";
import { useExtended } from "../lib/prefs";
import { tracker, useTrackerStatus } from "../lib/tracker";
import { Page } from "../shell/Page";
import "./controls.css";
import { Segmented, Toggle } from "./settings/controls";

/** What nearly every pilot sets first, for who starts with nothing. */
const FIRST = ["throttle", "pitch", "roll", "yaw", "flaps-down", "gear", "parking-brake", "landing-lights", "at-disconnect", "toga"];

type Doing =
  | { do: "look" }
  /** Choosing a function for the control, instead of `instead`. */
  | { do: "pick"; instead: Binding | null; zone?: boolean }
  /** One more thing in a row. */
  | { do: "pick-step"; b: Binding }
  /** The function first: the next control that moves gets it. */
  | { do: "pick-first" }
  | { do: "want"; f: SimFunction }
  | { do: "key"; f?: SimFunction }
  | { do: "with"; b: Binding };

const isPick = (d: Doing) => d.do === "pick" || d.do === "pick-first" || d.do === "pick-step";

export function ControlsPage() {
  const extended = useExtended();
  const { config, devices, functions, msfs, panels, error } = useControls();
  const status = useTrackerStatus();
  const [input, setInput] = useState<Input | null>(null);
  const [doing, setDoing] = useState<Doing>({ do: "look" });
  /** A light or window of a panel, instead of a control. */
  const [at, setAt] = useState<At | null>(null);
  const [trying, setTrying] = useState(false);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Profile | null>(null);
  const [undo, setUndo] = useState<{ config: Config; text: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const console_ = useRef<HTMLElement>(null);

  // ---- The aircraft ----
  const aircraft = status?.aircraft ?? null;
  const now = config && aircraft ? profileFor(config.profiles, aircraft) : undefined;
  const ready = config !== null;
  // Opens on the buttons that count now.
  useEffect(() => {
    if (ready) setProfileId((id) => id ?? now?.id ?? ALL);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
  const profiles = config ? [...config.profiles, ...(draft ? [draft] : [])] : [];
  const profile = profiles.find((p) => p.id === profileId) ?? profiles[0];
  const everywhere = config?.profiles.find((p) => p.id === ALL)?.bindings ?? [];

  const deviceName = (i: Input) => (i.device === KEYBOARD ? "Keyboard" : (devices.find((d) => d.key === i.device)?.name ?? [...everywhere, ...(profile?.bindings ?? [])].find((b) => b.device === i.device)?.deviceName ?? "Unknown device"));

  // ---- Changes ----
  const write = (make: (bindings: Binding[]) => Binding[], text?: string, shows?: (shows: Show[]) => Show[]) => {
    if (!config || !profile) return;
    if (text) setUndo({ config, text });
    else setUndo(null);
    const changed = { ...profile, bindings: make(profile.bindings), ...(shows ? { shows: shows(profile.shows ?? []) } : {}) };
    const known = config.profiles.some((p) => p.id === profile.id);
    if (!known) setDraft(null);
    void saveControls({ ...config, profiles: known ? config.profiles.map((p) => (p.id === profile.id ? changed : p)) : [...config.profiles, changed] });
  };
  /** The same buttons in one more aircraft; it leaves the profile it was in. */
  const addCraft = async (p: Profile, c: Craft) => {
    if (!config || craftsOf(p).some((x) => sameCraft(x, c))) return;
    const other = config.profiles.find((x) => x.id !== ALL && x.id !== p.id && craftsOf(x).some((y) => sameCraft(y, c)));
    if (other?.bindings.length && !(await askConfirm({ title: `Use these buttons in the ${craftName(c)}?`, message: craftsOf(other).length > 1 ? `It then no longer uses those of the ${other.name}. You can undo it right after.` : `Its own ${other.bindings.length} buttons go. You can undo it right after.`, confirm: "Use these" }))) return;
    const cockpit = p.bindings.filter(isCockpit).length;
    const profiles = config.profiles.flatMap((x) => (x.id === p.id ? withCrafts(p, [...craftsOf(p), c])! : x.id === other?.id ? (withCrafts(x, craftsOf(x).filter((y) => !sameCraft(y, c))) ?? []) : x));
    setUndo({ config, text: `These buttons count in the ${craftName(c)} as well.${cockpit ? ` ${cockpit} of them press the cockpit itself and only work in aircraft of the same maker.` : ""}` });
    void saveControls({ ...config, profiles });
  };
  const change = (b: Binding, to: Partial<Binding>) => write((all) => (all.some((x) => x.id === b.id) ? all.map((x) => (x.id === b.id ? { ...x, ...to } : x)) : [...all, { ...b, ...to, id: crypto.randomUUID() }]));
  const assign = (i: Input, action: Action, f?: SimFunction, instead?: Binding | null, more: Partial<Binding> = {}) => {
    clearDid();
    const made = { ...newBinding(i, deviceName(i), action, f), ...more };
    // A lever gives a variable of the simulator everything between two values.
    if (isAxis(i) && !made.zone && !instead?.zone && (action.type === "custom" || action.type === "own")) made.range = [0, 1];
    write((all) => (instead && all.some((x) => x.id === instead.id) ? all.map((x) => (x.id === instead.id ? { ...x, action, repeat: made.repeat, faster: made.faster, range: made.range, shape: DEFAULT_SHAPE } : x)) : [...all, made]));
    setInput(i);
    setDoing({ do: "look" });
  };

  // Straight from the menu of the title bar, also when this page is already open.
  const { key: visit, search } = useLocation();
  useEffect(() => {
    const to = new URLSearchParams(search).get("do");
    setTrying(to === "try");
    setDoing({ do: to === "function" ? "pick-first" : to === "key" ? "key" : "look" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visit]);
  useEffect(() => {
    if (ready && new URLSearchParams(search).get("do") === "msfs") document.getElementById("controls-msfs")?.scrollIntoView({ block: "start", behavior: "smooth" });
    // Also once the profiles of MSFS have been read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visit, ready, msfs.offers.length > 0]);

  // ---- What the pilot touches ----
  const touched = useRef<(i: Input) => void>(() => {});
  const lastLever = useRef(0);
  touched.current = (i) => {
    if (isPick(doing) || doing.do === "key") return;
    if (doing.do === "with") {
      if (isAxis(i) || sameInput(i, doing.b)) return;
      change(doing.b, { with: i });
      return setDoing({ do: "look" });
    }
    if (doing.do === "want") {
      if (isAxis(i) !== (doing.f.kind === "axis")) return;
      return assign(i, { type: "function", id: doing.f.id, mode: "toggle" }, doing.f, profile?.bindings.find((b) => sameInput(b, i)));
    }
    // A stick moves two axes at once: the first one keeps the screen for a moment.
    if (isAxis(i)) {
      if (input && isAxis(input) && !sameInput(i, input) && performance.now() - lastLever.current < 900) return;
      lastLever.current = performance.now();
    }
    if (!sameInput(i, input)) clearDid();
    setAt(null);
    setInput(i);
  };
  useEffect(
    () =>
      openControls(
        (i) => touched.current(i),
        (config, text) => setUndo({ config, text: `Claude ${text}.` }),
      ),
    [],
  );
  useEffect(() => {
    void setStage(trying ? "try" : "setup").catch(() => {});
  }, [trying]);
  // The keyboard is only heard in the simulator, so the page lights its own key.
  useEffect(() => {
    if (input?.device !== KEYBOARD) return;
    const key = input.control.split("+").at(-1);
    const hear = (e: KeyboardEvent) => e.code === key && keyDown(input.control, e.type === "keydown");
    window.addEventListener("keydown", hear);
    window.addEventListener("keyup", hear);
    return () => (window.removeEventListener("keydown", hear), window.removeEventListener("keyup", hear), keyDown(input.control, false));
  }, [input]);

  const select = (i: Input) => {
    clearDid();
    setAt(null);
    setInput(i);
    setDoing({ do: "look" });
    console_.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

  if (!config || !profile) return <Page place title="Controls">{error ? <p role="alert" className="text-bad">{error}</p> : <Loading what="Looking for your controls" />}</Page>;

  const isAll = profile.id === ALL;
  const own = input ? profile.bindings.filter((b) => sameInput(b, input)) : [];
  // The lever itself goes before what happens at a part of its travel.
  const shown = [...(own.length || isAll || !input ? own : everywhere.filter((b) => sameInput(b, input)))].sort((a, b) => Number(Boolean(a.zone)) - Number(Boolean(b.zone)));
  const inherited = !own.length && shown.length > 0;
  const main = shown[0];
  const fMain = main && functionOf(main.action, functions);
  const sim = status?.sim === "msfs" || status?.sim === "xplane" ? status.sim : null;
  const alsoInMsfs = input && sim !== "xplane" ? msfsUse(input, msfs.uses) : [];
  const total = config.profiles.reduce((n, p) => n + p.bindings.length, 0);
  const stop = () => setDoing({ do: "look" });
  const all = config.profiles.find((p) => p.id === ALL);
  const chooseSlot = (to: At) => {
    setAt(to);
    setDoing({ do: "look" });
    console_.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  const setShow = (to: At, show: Show | null) => {
    setUndo(null);
    const changed = { ...profile, shows: [...(profile.shows ?? []).filter((s) => s.device !== to.device || s.slot !== to.slot), ...(show ? [show] : [])] };
    const known = config.profiles.some((p) => p.id === profile.id);
    if (!known) setDraft(null);
    void saveControls({ ...config, profiles: known ? config.profiles.map((p) => (p.id === profile.id ? changed : p)) : [...config.profiles, changed] });
  };
  const light = input && lightOf(panels.find((p) => p.device === input.device), labelOf(input));
  /** Choosing for a lever as a whole, and not for a part of its travel. */
  const pickAxis = doing.do === "pick" && isAxis(input!) && !doing.zone && !doing.instead?.zone;

  const importFile = async (file: File) => {
    try {
      const got = JSON.parse(await file.text()) as Config & { one?: boolean };
      if (!Array.isArray(got.profiles)) throw new Error();
      // Sounds of another computer are not here, and what is not read well becomes nothing.
      got.profiles = got.profiles.map((p) => (Array.isArray(p.bindings) ? withoutSounds(p) : { ...p, bindings: [] }));
      if (got.one && got.profiles[0]) {
        const p = got.profiles[0];
        if (!(await agree(`Use the buttons of the ${p.name}?`, [p], `${p.bindings.length} buttons take the place of yours on the same buttons, in ${isAll ? "all aircraft" : `the ${profile.name}`}. You can undo it right after.`))) return;
        setNote(null);
        return useShared(p, `The buttons of the ${p.name} are in use.`);
      }
      if (!(await agree("Use this file?", got.profiles, total ? "It takes the place of everything you have set up here. You can undo it right after." : "Your controls become the ones in this file."))) return;
      setUndo({ config, text: "Your controls were replaced." });
      setProfileId(ALL);
      await saveControls(got);
      setNote(null);
    } catch {
      setNote("This is not a file with controls of Kronos Flight.");
    }
  };
  /** `mine`: from another aircraft of this pilot, so what came from MSFS still does. */
  const useShared = (got: Profile, text: string, mine = false) => {
    const taken = new Set(got.bindings.map(keyOf));
    const slots = new Set((got.shows ?? []).map((s) => `${s.device} ${s.slot}`));
    write((had) => [...had.filter((b) => !taken.has(keyOf(b))), ...got.bindings.map((b) => ({ ...b, id: crypto.randomUUID(), fromMsfs: mine && b.fromMsfs }))], text, (mine) => [...mine.filter((s) => !slots.has(`${s.device} ${s.slot}`)), ...(got.shows ?? [])]);
  };

  const msfsPart = sim !== "xplane" && (
    <Msfs
      config={config}
      profile={profile}
      onConfig={(c) => void saveControls(c)}
      onNote={setNote}
      onTake={(d, list, text) => write((mine) => [...mine.filter((b) => b.device !== d.key || !b.fromMsfs), ...list], text)}
    />
  );

  return (
    <Page
      place
      title="Controls"
      subtitle="Your joystick, throttle, panels and keys, for every aircraft"
      actions={
        <>
          <Segmented label="What your buttons do now" value={trying ? "try" : "setup"} onChange={(v) => setTrying(v === "try")} options={[["setup", "Set up"], ["try", "Try out"]]} />
          <label className="controls-on">
            {config.on ? "On" : "Off"}
            <Toggle checked={config.on} onChange={(on) => void saveControls({ ...config, on })} label="Kronos Flight controls" />
          </label>
        </>
      }
    >
      <section ref={console_} className={`console frame ${isPick(doing) ? "is-small" : ""}`} aria-label="The control you use now">
        <div className="console-drawn">
          <Drawn input={doing.do === "want" || doing.do === "key" || at ? null : input} f={fMain} shape={main?.shape ?? DEFAULT_SHAPE} />
        </div>
        <div className="console-text" aria-live="polite">
          {doing.do === "key" ? (
            <>
              <h3>{doing.f ? `A key for ${doing.f.name}` : "Press a key"}</h3>
              <KeyCatch
                onCancel={stop}
                onKey={(control) => {
                  const i = { device: KEYBOARD, control };
                  if (doing.f) return assign(i, { type: "function", id: doing.f.id, mode: "toggle" }, doing.f, profile.bindings.find((b) => sameInput(b, i)));
                  setInput(i);
                  stop();
                }}
              >
                With Ctrl, Shift or Alt if you like
              </KeyCatch>
            </>
          ) : doing.do === "want" ? (
            <>
              <h3>{doing.f.kind === "axis" ? `Move the lever for ${doing.f.name}` : `Press the button for ${doing.f.name}`}</h3>
              <p>{doing.f.kind === "axis" ? "Move it well up and down." : "The first button you press gets it."}</p>
              <div className="console-do">
                {doing.f.kind !== "axis" && <Button variant="secondary" onClick={() => setDoing({ do: "key", f: doing.f })}>Use a key instead</Button>}
                <Button variant="secondary" onClick={stop}>Cancel</Button>
              </div>
            </>
          ) : doing.do === "with" ? (
            <>
              <h3>Press the button to hold</h3>
              <p>{controlName(doing.b)} then only does this while you hold that other button.</p>
              <div className="console-do">
                <Button variant="secondary" onClick={stop}>Cancel</Button>
              </div>
            </>
          ) : at ? (
            <SlotEdit at={at} panel={panels.find((p) => p.device === at.device)} name={deviceName({ device: at.device, control: "" })} show={showOf(at, profile, all)} own={(profile.shows ?? []).some((s) => s.device === at.device && s.slot === at.slot)} onChange={(show) => setShow(at, show)} onClose={() => setAt(null)} />
          ) : !input ? (
            <>
              <h3>Press a button or move a lever</h3>
              <p>{devices.length ? "It shows up here, and you choose what it does." : "Kronos Flight does not see a joystick or throttle yet. Plug it in and it appears by itself."}</p>
              <div className="console-do">
                <Button variant="secondary" onClick={() => setDoing({ do: "key" })}>Use a key</Button>
                <Button variant="secondary" onClick={() => setDoing({ do: "pick-first" })}>Start from a function</Button>
              </div>
            </>
          ) : (
            <>
              <h3>{main ? bindingName(main, functions) : controlName(input)}</h3>
              <p>
                {main && `${controlName(input)} on `}
                {input.device === KEYBOARD && main ? "the keyboard" : deviceName(input)}
                {inherited && ", from All aircraft"}
              </p>
              {!main ? (
                <div className="console-do">
                  <Button className="is-go" onClick={() => setDoing({ do: "pick", instead: null })}>Choose what it does</Button>
                </div>
              ) : (
                <>
                  {shown.map((b, n) => (
                    <Settings
                      key={b.id}
                      b={b}
                      first={n === 0}
                      functions={functions}
                      extended={extended}
                      onChange={(to) => change(b, to)}
                      onPick={() => setDoing({ do: "pick", instead: b })}
                      onWith={() => setDoing({ do: "with", b })}
                      onStep={() => setDoing({ do: "pick-step", b })}
                      onRemove={inherited ? null : () => write((all) => all.filter((x) => x.id !== b.id), !isAll && everywhere.some((x) => sameInput(x, b)) ? `${controlName(b)} follows All aircraft again.` : shown.length > 1 ? `${bindingName(b, functions)} was removed.` : `${controlName(b)} does nothing now.`)}
                      sim={sim}
                      canTest={config.on}
                    />
                  ))}
                  {extended && !isPick(doing) && !inherited && (
                    <button className="press quiet -ml-3 mt-2" onClick={() => setDoing({ do: "pick", instead: null, zone: isAxis(input) })}>
                      {isAxis(input) ? "Do something at a part of its travel" : "Add another function to this button"}
                    </button>
                  )}
                </>
              )}
              {light && !isPick(doing) && (
                <button className="press quiet -ml-3 mt-2" onClick={() => chooseSlot({ device: input.device, slot: light.id })}>
                  When its light is on
                </button>
              )}
              {main?.fromMsfs && !config.takeOver && <p className="console-msfs">This came from MSFS and rests here now. Let Kronos Flight take over to use it.</p>}
              {alsoInMsfs.length > 0 && !(main?.fromMsfs && !config.takeOver) && (
                <p className={main ? "console-warn" : "console-msfs"}>
                  {main ? (
                    <>
                      MSFS uses this one as well, for {alsoInMsfs.map((u) => plainName(u.action)).join(" and ")}. Clear it in the Controls of MSFS, in “{alsoInMsfs[0]!.profile}”, or both happen.
                    </>
                  ) : (
                    <>In MSFS: {alsoInMsfs.map((u) => plainName(u.action)).join(" and ")}</>
                  )}
                </p>
              )}
            </>
          )}
        </div>
      </section>

      {trying && <p className="controls-note">Every button works now, also here in Kronos Flight. {sim ? "Watch your cockpit." : "Start a flight in your simulator to see it happen."}</p>}
      {!config.on && <p className="controls-note text-warn">Your controls are off, so no button does anything. Switch them on at the top.</p>}
      {(error ?? note) && <p role="alert" className="controls-note text-bad">{error ?? note}</p>}
      {undo && !isPick(doing) && (
        <p className="controls-note pop-enter" role="status">
          {undo.text}{" "}
          <button className="press underline underline-offset-4" onClick={() => (void saveControls(undo.config), setUndo(null))}>
            Undo
          </button>
        </p>
      )}

      {isPick(doing) ? (
        <Picker
          key={doing.do === "pick" ? keyOf(input!) : doing.do}
          title={doing.do === "pick" ? (isAxis(input!) && !pickAxis ? "What should happen there?" : `What should ${controlName(input!)} do?`) : doing.do === "pick-step" ? "What comes next?" : "What do you want to control?"}
          functions={doing.do === "pick" ? functions.filter((f) => (f.kind === "axis") === pickAxis) : doing.do === "pick-step" ? functions.filter((f) => f.kind !== "axis") : functions}
          events={msfs.events}
          taken={[...profile.bindings, ...everywhere]}
          sim={sim}
          extended={extended && doing.do !== "pick-first"}
          axis={pickAxis}
          step={doing.do === "pick-step"}
          own={isAll || doing.do !== "pick" ? null : profile.name}
          onClose={stop}
          onPick={(a, f) => {
            if (doing.do === "pick") assign(input!, a, f, doing.instead, doing.zone ? { zone: [0.9, 1] } : {});
            else if (doing.do === "pick-step") {
              const { b } = doing;
              if (b.action.type === "steps") change(b, { action: { type: "steps", steps: [...b.action.steps, { wait: 0, when: [], action: a }] } });
              stop();
            } else if (f) setDoing({ do: "want", f });
          }}
        />
      ) : (
        <>
          <Aircraft
            profiles={profiles}
            id={profile.id}
            now={aircraft ? { icao: aircraft.icao, title: aircraft.title, known: now?.id ?? null } : null}
            onChoose={(id) => (setProfileId(id), setUndo(null), id !== draft?.id && setDraft(null))}
            onNew={(p) => (setDraft(p), setProfileId(p.id))}
            onAdd={(p, c) => void addCraft(p, c)}
            onLess={(p, c) => {
              setUndo({ config, text: `The ${craftName(c)} no longer uses these buttons.` });
              void saveControls({ ...config, profiles: config.profiles.map((x) => (x.id === p.id ? withCrafts(x, craftsOf(x).filter((y) => !sameCraft(y, c)))! : x)) });
            }}
            onCopy={(from) => useShared(from, `The buttons of ${from.id === ALL ? "all aircraft" : `the ${from.name}`} were copied.`, true)}
            onRemove={async (p) => {
              if (!(await askConfirm({ title: `Remove the ${p.name}?`, message: "Its own buttons go. It then uses the ones for all aircraft.", confirm: "Remove", danger: true }))) return;
              setUndo({ config, text: `The ${p.name} was removed.` });
              setProfileId(ALL);
              setDraft(null);
              void saveControls({ ...config, profiles: config.profiles.filter((x) => x.id !== p.id) });
            }}
          />
          {!total && !config.takeOver && msfsPart}
          <Lists
            profile={profile}
            all={all}
            config={config}
            everywhere={everywhere}
            selected={at ? null : input}
            at={at}
            trying={trying}
            onSelect={select}
            onSlot={chooseSlot}
            onUsual={(device, list, text) =>
              write((mine) => [...mine, ...list.map((u) => ({ ...newBinding({ device, control: u.control }, deviceName({ device, control: u.control }), u.action, functionOf(u.action, functions)), faster: u.faster }))], text)
            }
            extended={extended}
            onWant={(f) => (setDoing({ do: "want", f }), console_.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }))}
          />
          {(total > 0 || config.takeOver) && msfsPart}
          {extended && <More config={config} onConfig={(c) => void saveControls(c)} onNote={setNote} />}
          <Claude onNote={setNote} />
          {extended && <Sharing profile={profile} onUse={useShared} onNote={setNote} />}
          {extended && (
            <div className="controls-files">
              <Button variant="secondary" disabled={!total} onClick={() => void tracker.saveTextFile("Kronos Flight controls.json", JSON.stringify(config, null, 2)).catch((e) => setNote(String(e)))}>
                Save to a file
              </Button>
              <label className="press">
                Open a file
                <input type="file" accept=".json,application/json" className="sr-only" onChange={(e) => (e.target.files?.[0] && void importFile(e.target.files[0]), (e.target.value = ""))} />
              </label>
              {!isAll && (
                <Button variant="secondary" disabled={!profile.bindings.length} onClick={() => void tracker.saveTextFile(`Kronos Flight controls ${profile.name.replace(/[^\w ,-]/g, "")}.json`, JSON.stringify({ on: true, one: true, profiles: [profile] }, null, 2)).catch((e) => setNote(String(e)))}>
                  Save only the {profile.name}
                </Button>
              )}
              <span>To keep a copy, or to share with another pilot</span>
            </div>
          )}
        </>
      )}
    </Page>
  );
}

const TRIGGERS: [Trigger, string][] = [
  ["press", "Press"],
  ["double", "Twice"],
  ["long", "Hold"],
  ["release", "Release"],
];

/** How one function works, right under its name. */
function Settings({
  b,
  first,
  functions,
  extended,
  sim,
  canTest,
  onChange,
  onPick,
  onWith,
  onStep,
  onRemove,
}: {
  b: Binding;
  first: boolean;
  functions: SimFunction[];
  extended: boolean;
  sim: "msfs" | "xplane" | null;
  canTest: boolean;
  onChange: (to: Partial<Binding>) => void;
  onPick: () => void;
  onWith: () => void;
  onStep: () => void;
  onRemove: (() => void) | null;
}) {
  const f = functionOf(b.action, functions);
  // A lever by itself; at a part of its travel it works like a button.
  const axis = isAxis(b) && !b.zone;
  const dial = isDial(b);
  const setAction = (action: Action) => onChange({ action });
  const shape = (to: Partial<Binding["shape"]>) => onChange({ shape: { ...b.shape, ...to } });
  const action = b.action;
  return (
    <div className={first ? "" : "console-next"}>
      {!first && <h4>{bindingName(b, functions)}</h4>}
      {f?.kind === "switch" && action.type === "function" && (
        <div className="console-how">
          <Segmented
            label="What the button does"
            value={action.mode}
            onChange={(mode) => onChange({ action: { ...action, mode } })}
            options={[
              ["toggle", "Switch over"],
              ["on", f.states?.[0] ?? "On"],
              ["off", f.states?.[1] ?? "Off"],
              ["follow", "Follow the switch"],
            ]}
          />
          {action.mode === "follow" && <small>For a switch that stays where you put it.</small>}
        </div>
      )}
      {b.zone && <Zone b={b} zone={b.zone} onChange={(zone) => onChange({ zone })} />}
      {isCockpit(b) && !extended ? null : action.type === "steps" ? <Steps steps={action.steps} functions={functions} extended={extended} onChange={(steps: Step[]) => setAction({ type: "steps", steps })} onAdd={onStep} /> : !f && !axis && <Fields action={action} onChange={setAction} />}
      {axis && !f && b.range && (
        <div className="does-row">
          <Field label="At the start" number className="is-number" value={String(b.range[0])} onSave={(v) => onChange({ range: [Number(v), b.range![1]] })} />
          <Field label="At the end" number className="is-number" value={String(b.range[1])} onSave={(v) => onChange({ range: [b.range![0], Number(v)] })} />
          {action.type === "own" && <Field label="Name" value={action.name} placeholder="count" onSave={(name) => name && setAction({ ...action, name })} />}
        </div>
      )}
      {axis && (
        <div className="console-how">
          <label className="console-check">
            <Toggle checked={b.shape.reverse} onChange={(reverse) => shape({ reverse })} label="Reverse the lever" />
            Reverse
          </label>
          <small>Move it: does it go the right way?</small>
        </div>
      )}
      {extended && axis && (
        <div className="console-curve">
          <Curve input={b} shape={b.shape} centre={Boolean(f?.centre)} />
          <div>
            <Slide label={f?.centre ? "Calmer around the middle" : "Calmer at the start"} min={-0.9} max={0.9} value={b.shape.curve} onChange={(curve) => shape({ curve })} />
            {f?.centre && <Slide label="Dead area in the middle" min={0} max={0.3} value={b.shape.deadzone} onChange={(deadzone) => shape({ deadzone })} />}
            <Slide label="Dead area at the ends" min={0} max={0.2} value={b.shape.ends} onChange={(ends) => shape({ ends })} />
          </div>
        </div>
      )}
      {extended && !axis && b.action.type !== "nothing" && (
        <div className="console-how">
          {!(action.type === "function" && action.mode === "follow") && <Segmented label="When" value={b.trigger} onChange={(trigger) => onChange({ trigger })} options={TRIGGERS} />}
          {(dial || (extended && (f?.repeat || ((action.type === "custom" || action.type === "own") && isStepUp(action))))) && b.trigger === "press" && !b.repeat && (
            <label className="console-check">
              When I turn fast
              <select className={inputClass} value={b.faster} onChange={(e) => onChange({ faster: Number(e.target.value) })}>
                <option value={0}>the same</option>
                {[...new Set([3, 5, 10, b.faster])].filter((n) => n > 1).sort((x, y) => x - y).map((n) => (
                  <option key={n} value={n}>
                    {n} at a time
                  </option>
                ))}
              </select>
            </label>
          )}
          {f?.kind === "button" && !dial && b.trigger === "press" && (
            <label className="console-check">
              <Toggle checked={b.repeat} onChange={(repeat) => onChange({ repeat })} label="Repeat while held" />
              Repeat while held
            </label>
          )}
          <button className="press quiet" onClick={() => (b.with ? onChange({ with: null }) : onWith())}>
            {b.with ? `Only with ${controlName(b.with)}. Remove` : "Only while I hold…"}
          </button>
        </div>
      )}
      {(extended || b.when.length > 0) && !axis && action.type !== "nothing" && (
        <div className="-ml-3 mt-1">
          <When list={b.when} add={action.type === "steps" ? "Do all of this only when…" : undefined} onChange={(when) => onChange({ when })} />
        </div>
      )}
      <div className="console-do">
        {!axis && b.action.type !== "nothing" && b.action.type !== "keys" && (
          <Button className="is-go" disabled={!canTest || (!sim && !HERE.has(action.type)) || (action.type === "steps" && !action.steps.length)} onClick={() => void testAction(b.action)}>
            Try it
          </Button>
        )}
        <Button variant="secondary" onClick={onPick}>
          Change
        </Button>
        {onRemove && (
          <Button variant="secondary" onClick={onRemove}>
            Remove
          </Button>
        )}
        {canTest && <Result id={b.id} sim={sim} axis={axis} here={HERE.has(action.type)} />}
      </div>
    </div>
  );
}

/** What came of it, in words. */
function Result({ id, sim, axis, here }: { id: string; sim: "msfs" | "xplane" | null; axis: boolean; here: boolean }) {
  const did = useDid();
  if (did && (did.binding === null || did.binding === id))
    return did.problem ? (
      <span role="alert" className="console-result text-bad">
        {did.problem}
      </span>
    ) : (
      !axis && (
        <span key={did.at} className="console-result pop-enter">
          {did.what === "held" ? "Not done: its condition does not hold" : here ? "Done" : `Sent to ${sim === "xplane" ? "X-Plane" : "MSFS"}`}
        </span>
      )
    );
  return !sim && !axis && !here ? <span className="console-result">Start your simulator to try it</span> : null;
}

/** These need no simulator. */
const HERE = new Set<Action["type"]>(["say", "sound", "own", "script", "steps"]);
const isStepUp = (a: Action) => (a.type === "custom" && a.add) || (a.type === "own" && a.change === "add");

/** The part of the travel where a lever works like a button. */
function Zone({ b, zone, onChange }: { b: Binding; zone: [number, number]; onChange: (z: [number, number]) => void }) {
  return (
    <div className="console-curve">
      <div className="zone" aria-hidden>
        <i style={{ bottom: `${zone[0] * 100}%`, top: `${100 - zone[1] * 100}%` }} />
        <Light input={b} />
      </div>
      <div>
        <Slide label="From" min={0} max={1} value={zone[0]} onChange={(v) => onChange([Math.min(v, zone[1]), zone[1]])} />
        <Slide label="To" min={0} max={1} value={zone[1]} onChange={(v) => onChange([zone[0], Math.max(v, zone[0])])} />
      </div>
    </div>
  );
}

/** What a light, a window or a line of a panel shows. */
function SlotEdit({ at, panel, name, show, own, onChange, onClose }: { at: At; panel: PanelState | undefined; name: string; show: Show | undefined; own: boolean; onChange: (s: Show | null) => void; onClose: () => void }) {
  const slot = panel?.slots.find((s) => s.id === at.slot);
  if (!slot) return null;
  const now: Show = show ?? { ...at, source: slot.kind !== "text" && slot.shows ? { from: "value", id: slot.shows } : null, is: "not", value: 0, text: slot.kind === "text" ? slot.shows : "" };
  const change = (to: Partial<Show>) => onChange({ ...now, ...to });
  return (
    <>
      <h3>{slotTitle(panel, at.slot)}</h3>
      <p>{name}</p>
      {slot.kind === "text" ? (
        <>
          <div className="does-row">
            <TextField label="What this line says" value={now.text} placeholder="ALT {altitude}|{airspeed} KT" onSave={(text) => change({ text })} />
          </div>
          <p>What comes after | stands at the right. The screen has 24 places.</p>
        </>
      ) : (
        <div className="does-when">
          <span>{slot.kind === "light" ? "On when" : "Shows"}</span>
          <SourcePick label="What it shows" source={now.source} none="Nothing" onChange={(source) => change({ source, is: "is", value: 1 })} />
          {slot.kind === "light" && now.source && <ComparePick c={{ source: now.source, is: now.is, value: now.value }} onChange={(to) => change(to)} />}
        </div>
      )}
      <div className="console-do">
        <Button variant="secondary" onClick={onClose}>
          Done
        </Button>
        {own && (
          <Button variant="secondary" onClick={() => onChange(null)}>
            Back to the usual
          </Button>
        )}
      </div>
    </>
  );
}

function Slide({ label, min, max, value, onChange }: { label: string; min: number; max: number; value: number; onChange: (v: number) => void }) {
  // Saved when the pilot lets go; the drawing follows at once.
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const save = () => v !== value && onChange(v);
  return (
    <label>
      <span>
        {label} <output>{Math.round(v * 100)}%</output>
      </span>
      <input type="range" min={min} max={max} step={0.01} value={v} onChange={(e) => setV(Number(e.target.value))} onPointerUp={save} onKeyUp={save} onBlur={save} />
    </label>
  );
}

/** Which aircraft the list is for. */
function Aircraft({
  profiles,
  id,
  now,
  onChoose,
  onNew,
  onAdd,
  onLess,
  onCopy,
  onRemove,
}: {
  profiles: Profile[];
  id: string;
  now: { icao: string | null; title: string; known: string | null } | null;
  onChoose: (id: string) => void;
  onNew: (p: Profile) => void;
  /** The same buttons in one more aircraft. */
  onAdd: (p: Profile, c: Craft) => void;
  onLess: (p: Profile, c: Craft) => void;
  onCopy: (from: Profile) => void;
  onRemove: (p: Profile) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [code, setCode] = useState("");
  const [sharing, setSharing] = useState(false);
  useEffect(() => (setSharing(false), setCode("")), [id]);
  const craft = (icao: string | null, title: string | null): Craft => ({ icao: icao?.toUpperCase() ?? null, title: icao ? null : title });
  const make = (icao: string | null, title: string | null) => {
    const c = craft(icao, title);
    const known = profiles.find((p) => p.id !== ALL && craftsOf(p).some((x) => sameCraft(x, c)));
    if (known) onChoose(known.id);
    else onNew({ id: crypto.randomUUID(), name: craftName(c), aircraft: c, bindings: [] });
    setAdding(false);
    setCode("");
  };
  const open = profiles.find((p) => p.id === id)!;
  const crafts = craftsOf(open);
  const flying = now && now.known !== id ? craft(now.icao, now.title) : null;
  const others = profiles.filter((p) => p.id !== id && p.bindings.length > 0);
  const typed = (label: string, done: (c: string) => void, close: () => void) => (
    <form onSubmit={(e) => (e.preventDefault(), code.trim().length > 1 && done(code.trim()))}>
      <input autoFocus className={inputClass} value={code} maxLength={4} placeholder="Type, like B738" aria-label="Type of the aircraft" onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} onKeyDown={(e) => e.key === "Escape" && close()} />
      <Button type="submit" disabled={code.trim().length < 2}>
        {label}
      </Button>
    </form>
  );
  return (
    <div className="controls-aircraft">
      <div role="group" aria-label="Aircraft">
        {profiles.map((p) => (
          <button key={p.id} aria-pressed={p.id === id} className="press" onClick={() => onChoose(p.id)}>
            {p.name}
            {p.id === now?.known && <small>flying now</small>}
          </button>
        ))}
        {now && !now.known && !profiles.some((p) => p.id !== ALL && p.id === id && p.name === (now.icao?.toUpperCase() ?? now.title)) && (
          <button className="press is-new" title={now.title} onClick={() => make(now.icao, now.title)}>
            Only the {now.icao?.toUpperCase() ?? now.title}
          </button>
        )}
        {adding ? (
          typed("Add", (c) => make(c, null), () => setAdding(false))
        ) : (
          <button className="press is-new" onClick={() => (setAdding(true), setSharing(false), setCode(""))}>
            Another aircraft…
          </button>
        )}
      </div>
      {id !== ALL && (
        <p>
          What you choose here only counts in the {listed(crafts.map(craftName))}. The rest comes from All aircraft.{" "}
          <button className="press underline underline-offset-4" onClick={() => onRemove(open)}>
            {crafts.length > 1 ? "Remove these aircraft" : "Remove this aircraft"}
          </button>
        </p>
      )}
      {id !== ALL && (
        <div className="controls-crafts">
          {crafts.length > 1 &&
            crafts.map((c) => (
              <button key={`${c.icao} ${c.title}`} className="press quiet" onClick={() => onLess(open, c)}>
                Take out the {craftName(c)}
              </button>
            ))}
          {open.bindings.length > 0 && flying && (
            <button className="press quiet" onClick={() => onAdd(open, flying)}>
              Also use in the {craftName(flying)}
            </button>
          )}
          {open.bindings.length > 0 &&
            (sharing ? (
              typed("Use there too", (c) => (onAdd(open, craft(c, null)), setSharing(false), setCode("")), () => setSharing(false))
            ) : (
              <button className="press quiet" onClick={() => (setSharing(true), setAdding(false), setCode(""))}>
                Also use in another aircraft…
              </button>
            ))}
          {others.length > 0 && (
            <select className={inputClass} aria-label={`Copy buttons to the ${open.name}`} value="" onChange={(e) => onCopy(others.find((p) => p.id === e.target.value)!)}>
              <option value="">Copy the buttons of…</option>
              {others.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
    </div>
  );
}

/** Everything that has a function, per device. */
function Lists({
  profile,
  all,
  config,
  everywhere,
  selected,
  at,
  trying,
  extended,
  onSelect,
  onSlot,
  onUsual,
  onWant,
}: {
  profile: Profile;
  all: Profile | undefined;
  config: Config;
  everywhere: Binding[];
  selected: Input | null;
  at: At | null;
  trying: boolean;
  extended: boolean;
  onSelect: (i: Input) => void;
  onSlot: (at: At) => void;
  onUsual: (device: string, list: { control: string; action: Action; faster: number }[], text: string) => void;
  onWant: (f: SimFunction) => void;
}) {
  const { devices, functions, panels } = useControls();
  const board = (key: string, rows: Binding[], list: ReactNode = null) => {
    const panel = panels.find((p) => p.device === key);
    if (panel) return <Panel panel={panel} rows={rows} profile={profile} all={all} config={config} extended={extended} selected={selected} at={at} trying={trying} onSelect={onSelect} onSlot={onSlot} onUsual={onUsual} onConfig={(c) => void saveControls(c)}>{list}</Panel>;
    return (
      <>
        {list}
        {extended && <Board device={key} rows={rows} selected={selected} onSelect={onSelect} />}
      </>
    );
  };
  const list = useMemo(() => {
    const own = new Set(profile.bindings.map(keyOf));
    const rest = profile.id === ALL ? [] : everywhere.filter((b) => !own.has(keyOf(b)));
    const by = new Map<string, { b: Binding; from: boolean }[]>();
    for (const [all, from] of [[profile.bindings, false], [rest, true]] as const) for (const b of all) by.set(b.device, [...(by.get(b.device) ?? []), { b, from }]);
    // In the order of the device itself: levers, buttons, hats.
    const at = (b: Binding) => {
      const d = devices.find((x) => x.key === b.device);
      return [...(d?.axes ?? []), ...(d?.buttons ?? [])].indexOf(b.control);
    };
    for (const l of by.values()) l.sort((x, y) => at(x.b) - at(y.b) || x.b.control.localeCompare(y.b.control, undefined, { numeric: true }));
    // And the devices always in the same place: plugged in first, then the keyboard.
    const place = (key: string) => {
      const n = devices.findIndex((d) => d.key === key);
      return n >= 0 ? n : key === KEYBOARD ? devices.length : devices.length + 1;
    };
    return [...by].sort(([a], [b]) => place(a) - place(b));
  }, [profile, everywhere, devices]);
  const connected = (key: string) => key === KEYBOARD || devices.some((d) => d.key === key);
  const free = devices.filter((d) => !list.some(([key]) => key === d.key));
  const shownFree = free.filter((d) => extended || panels.some((p) => p.device === d.key));
  const other = free.filter((d) => !shownFree.includes(d));

  return (
    <>
      {!list.length && (
        <section className="controls-first">
          <h3>Or start with one of these</h3>
          <ul>
            {FIRST.map((id) => functions.find((f) => f.id === id))
              .filter((f) => f !== undefined)
              .map((f) => (
                <li key={f.id}>
                  <button className="press" onClick={() => onWant(f)}>
                    {f.name}
                  </button>
                </li>
              ))}
          </ul>
        </section>
      )}
      {list.map(([key, rows]) => (
        <section key={key} className="controls-device">
          <h3>
            {key === KEYBOARD ? "Keyboard" : (devices.find((d) => d.key === key)?.name ?? rows[0]!.b.deviceName)}
            {!connected(key) && <small>Not connected</small>}
          </h3>
          {board(
            key,
            rows.map((r) => r.b),
            <ul>
              {rows.map(({ b, from }) => (
              <li key={b.id}>
                <button aria-pressed={sameInput(b, selected)} className={from ? "is-from" : ""} onClick={() => onSelect({ device: b.device, control: b.control })}>
                  <span className="controls-name">
                    <Light input={b} reverse={b.shape.reverse} />
                    {controlName(b)}
                  </span>
                  <span>
                    {bindingName(b, functions)}
                    <small>{[howName(b, functions), from && "All aircraft", b.fromMsfs && !config.takeOver && "Rests, MSFS does it"].filter(Boolean).join(", ")}</small>
                  </span>
                </button>
              </li>
              ))}
            </ul>,
          )}
        </section>
      ))}
      {shownFree.map((d) => (
        <section key={d.key} className="controls-device">
          <h3>{d.name}</h3>
          {board(d.key, [])}
        </section>
      ))}
      {other.length > 0 && <p className="controls-free">Also connected: {other.map((d) => d.name).join(", ")}</p>}
    </>
  );
}

/** Every button and lever of a device; the one you touch lights up. */
function Board({ device, rows, selected, onSelect }: { device: string; rows: Binding[]; selected: Input | null; onSelect: (i: Input) => void }) {
  const d = useControls().devices.find((x) => x.key === device);
  const [open, setOpen] = useState(false);
  if (!d) return null;
  const all = [...d.axes, ...d.buttons];
  const used = new Set(rows.map((b) => b.control));
  return (
    <>
      <button className="press quiet -ml-3" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Hide the buttons" : `Show all ${all.length} buttons and levers`}
      </button>
      {open && (
        <div className="board body-enter">
          {all.map((c) => (
            <Peg key={c} input={{ device, control: c }} used={used.has(c)} on={sameInput(selected, { device, control: c })} onSelect={onSelect} />
          ))}
        </div>
      )}
    </>
  );
}

function Peg({ input, used, on, onSelect }: { input: Input; used: boolean; on: boolean; onSelect: (i: Input) => void }) {
  const down = useDown(input);
  const name = controlName(input);
  return (
    <button className={`${down ? "is-down" : ""} ${used ? "is-used" : ""} ${isAxis(input) ? "is-lever" : ""}`} aria-pressed={on} aria-label={`${name}${used ? ", has a function" : ""}`} onClick={() => onSelect(input)}>
      {isAxis(input) && <Light input={input} />}
      {name.replace(/^Button /, "")}
    </button>
  );
}
