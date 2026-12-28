import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useEffect, useId, useState, type ReactNode } from "react";
import {
  actionName,
  catchNext,
  controlName,
  functionOf,
  holds,
  scriptMistake,
  told,
  sourceOf,
  useControls,
  useLook,
  useText,
  type Action,
  type Compare,
  type Condition,
  type Mode,
  type Named,
  type SimFunction,
  type Source,
  type Step,
} from "../../lib/controls";
import { Toggle } from "../../pages/settings/controls";
import { Button, inputClass } from "../ui";

/** A field that is saved when the pilot is done with it. */
export function Field({ value, onSave, label, hidden, number: isNumber, className = "", ...rest }: { value: string; onSave: (v: string) => void; label: string; hidden?: boolean; number?: boolean; placeholder?: string; list?: string; maxLength?: number; className?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const save = () => {
    const to = isNumber ? v.replace(",", ".").trim() : v.trim();
    if (isNumber && (to === "" || !Number.isFinite(Number(to)))) return setV(value);
    if (to !== value) onSave(to);
  };
  return (
    <label className={`does-field ${className}`}>
      <span className={hidden ? "sr-only" : ""}>{label}</span>
      <input className={inputClass} {...rest} value={v} spellCheck={false} inputMode={isNumber ? "decimal" : undefined} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && save()} />
    </label>
  );
}

const byGroup = (values: Named[]) => {
  const by = new Map<string, Named[]>();
  for (const v of values) by.set(v.group, [...(by.get(v.group) ?? []), v]);
  return [...by];
};

export function sourceName(s: Source, values: Named[]) {
  if (s.from === "value") return values.find((v) => v.id === s.id)?.name ?? s.id;
  return s.from === "button" ? controlName(s) : s.name;
}

/** Which value of the aircraft. `none` is what choosing nothing is called. */
export function SourcePick({ source, onChange, label, none }: { source: Source | null; onChange: (s: Source | null) => void; label: string; none?: string }) {
  const { values, config } = useControls();
  const [asking, setAsking] = useState<"button" | "name" | null>(null);
  useEffect(() => () => catchNext(null), []);
  // What the pilot's own buttons keep.
  const own = new Set<string>();
  const find = (a: Action) => {
    if (a.type === "own" && a.name) own.add(a.name);
    if (a.type === "steps") a.steps.forEach((s) => find(s.action));
  };
  config?.profiles.forEach((p) => p.bindings.forEach((b) => find(b.action)));
  if (source?.from === "own") own.add(source.name);
  const now = !source ? "" : source.from === "value" ? `value ${source.id}` : source.from === "own" ? `own ${source.name}` : "this";
  if (asking === "button")
    return (
      <span className="does-ask" role="status">
        Press the button or switch
        <button className="press quiet" onClick={() => (catchNext(null), setAsking(null))}>
          Cancel
        </button>
      </span>
    );
  if (asking === "name")
    return (
      <Field
        label="Name of the variable"
        hidden
        value=""
        placeholder="L:MY_SWITCH, or a dataref"
        className="is-wide"
        onSave={(n) => {
          setAsking(null);
          if (!n) return;
          const s = sourceOf(n, []);
          onChange(s.from === "own" ? { from: "variable", name: n, unit: "" } : s);
        }}
      />
    );
  return (
    <select
      className={`${inputClass} does-source`}
      aria-label={label}
      value={now}
      onChange={(e) => {
        const v = e.target.value;
        if (v === "ask button") {
          setAsking("button");
          catchNext((i) => (setAsking(null), onChange({ from: "button", ...i })));
        } else if (v === "ask name") setAsking("name");
        else if (!v) onChange(null);
        else if (v !== "this") onChange(v.startsWith("own ") ? { from: "own", name: v.slice(4) } : { from: "value", id: v.slice(6) });
      }}
    >
      {(none || !source) && <option value="">{none ?? "Choose…"}</option>}
      {now === "this" && <option value="this">{sourceName(source!, values)}</option>}
      {byGroup(values).map(([g, list]) => (
        <optgroup key={g} label={g}>
          {list.map((v) => (
            <option key={v.id} value={`value ${v.id}`}>
              {v.name}
            </option>
          ))}
        </optgroup>
      ))}
      <optgroup label="Your own">
        {[...own].map((n) => (
          <option key={n} value={`own ${n}`}>
            {n}
          </option>
        ))}
        <option value="ask button">Another button or switch…</option>
        <option value="ask name">A variable by its name…</option>
      </optgroup>
    </select>
  );
}

const COMPARES: [Compare, string][] = [
  ["is", "is"],
  ["not", "is not"],
  ["above", "is above"],
  ["below", "is below"],
];

/** "is Down", or "is above 1000 ft". */
export function ComparePick({ c, onChange }: { c: Condition; onChange: (to: Partial<Condition>) => void }) {
  const { values } = useControls();
  const known = c.source.from === "value" ? values.find((v) => v.id === (c.source as { id: string }).id) : undefined;
  const states = c.source.from === "button" ? ["Held or on", "Released or off"] : known?.states;
  if (states)
    return (
      <select className={inputClass} aria-label="How it should be" value={c.is === "not" ? 1 - c.value : c.value} onChange={(e) => onChange({ is: "is", value: Number(e.target.value) })}>
        <option value={1}>is {states[0]}</option>
        <option value={0}>is {states[1]}</option>
      </select>
    );
  return (
    <>
      <select className={inputClass} aria-label="Compare" value={c.is} onChange={(e) => onChange({ is: e.target.value as Compare })}>
        {COMPARES.map(([v, t]) => (
          <option key={v} value={v}>
            {t}
          </option>
        ))}
      </select>
      <Field label="Number" hidden number value={String(c.value)} className="is-number" onSave={(v) => onChange({ value: Number(v) })} />
      {known?.unit && <span>{known.unit}</span>}
    </>
  );
}

function Now({ c }: { c: Condition }) {
  const [now] = useLook([c.source]);
  const { values } = useControls();
  if (now == null) return <small>Not known now</small>;
  const known = c.source.from === "value" ? values.find((v) => v.id === (c.source as { id: string }).id) : undefined;
  return (
    <small>
      Now {known?.states ? known.states[now > 0.5 ? 0 : 1] : told(c.source, now, values)}
      {holds(c, now) ? ", so yes" : ", so not"}
    </small>
  );
}

/** Only when all of these hold. */
export function When({ list, onChange, add = "Only when…" }: { list: Condition[]; onChange: (list: Condition[]) => void; add?: string }) {
  const [adding, setAdding] = useState(false);
  const change = (n: number, to: Partial<Condition>) => onChange(list.map((c, i) => (i === n ? { ...c, ...to } : c)));
  return (
    <>
      {list.map((c, n) => (
        <div key={n} className="does-when">
          <span>{n ? "and" : "Only when"}</span>
          <SourcePick label="What to look at" source={c.source} onChange={(source) => source && change(n, { source, is: "is", value: 1 })} />
          <ComparePick c={c} onChange={(to) => change(n, to)} />
          <Now c={c} />
          <button className="press quiet" onClick={() => onChange(list.filter((_, i) => i !== n))}>
            Remove
          </button>
        </div>
      ))}
      {adding ? (
        <div className="does-when">
          <span>{list.length ? "and" : "Only when"}</span>
          <SourcePick label="What to look at" source={null} onChange={(source) => (setAdding(false), source && onChange([...list, { source, is: "is", value: 1 }]))} />
          <button className="press quiet" onClick={() => setAdding(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button className="press quiet" onClick={() => setAdding(true)}>
          {list.length ? "And only when…" : add}
        </button>
      )}
    </>
  );
}

/** A text with values of the aircraft in it. */
export function TextField({ value, onSave, label, placeholder }: { value: string; onSave: (v: string) => void; label: string; placeholder: string }) {
  const { values } = useControls();
  const filled = useText(value);
  return (
    <div className="does-text">
      <Field label={label} hidden value={value} placeholder={placeholder} maxLength={500} className="is-wide" onSave={onSave} />
      <select className={inputClass} aria-label="Add a value of the aircraft" value="" onChange={(e) => e.target.value && onSave(`${value}${value && !value.endsWith(" ") ? " " : ""}{${e.target.value}}`)}>
        <option value="">Add a value…</option>
        {byGroup(values).map(([g, list]) => (
          <optgroup key={g} label={g}>
            {list.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {value.includes("{") && <small>Now: {filled}</small>}
    </div>
  );
}

const SCRIPT_HELP: [string, string][] = [
  ["do landing-lights on", "A function by its name; on, off or nothing for switching over"],
  ["if altitude < 10000 and gear == 1", "Then what to do, with else and end"],
  ["wait 1.5", "Seconds"],
  ["set count = count + 1", "A number of your own, that other buttons can look at"],
  ["repeat 3", "Three times, up to end"],
  ['say "Passing {altitude} feet"', "Read aloud"],
  ['play "C:\\Sounds\\bell.mp3"', "A sound file"],
  ['press "Ctrl+KeyG"', "A key for the program in front"],
  ['event "TOGGLE_NAV_LIGHTS" 0', "An event of MSFS; input, write and command work the same way"],
];

function Script({ text, onSave }: { text: string; onSave: (t: string) => void }) {
  const [v, setV] = useState(text);
  const [wrong, setWrong] = useState<{ line: number; text: string } | null>(null);
  const [help, setHelp] = useState(!text);
  const id = useId();
  useEffect(() => setV(text), [text]);
  useEffect(() => {
    const t = setTimeout(() => void scriptMistake(v).then(setWrong, () => {}), 300);
    return () => clearTimeout(t);
  }, [v]);
  return (
    <div className="does-script">
      <textarea className={inputClass} rows={8} value={v} spellCheck={false} aria-label="Your script" aria-describedby={id} placeholder={"if gear == 0\n  do gear on\n  say \"Gear down\"\nend"} onChange={(e) => setV(e.target.value)} onBlur={() => v !== text && onSave(v)} />
      <p id={id} role="status" className={wrong ? "text-bad" : ""}>
        {wrong ? `Line ${wrong.line}: ${wrong.text}` : v.trim() ? "No mistakes found." : "One thing on each line."}
      </p>
      <button className="press quiet -ml-3" aria-expanded={help} onClick={() => setHelp(!help)}>
        {help ? "Hide what you can write" : "What can I write?"}
      </button>
      {help && (
        <dl>
          {SCRIPT_HELP.map(([code, what]) => (
            <div key={code}>
              <dt>{code}</dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** What can be set about an action, besides which one it is. */
export function Fields({ action, onChange, children }: { action: Action; onChange: (a: Action) => void; children?: ReactNode }) {
  const { functions } = useControls();
  const f = functionOf(action, functions);
  const row = (what: ReactNode) => (
    <div className="does-row">
      {what}
      {children}
    </div>
  );
  if (action.type === "function" && f?.kind === "switch")
    return row(
      <select className={inputClass} aria-label="How" value={action.mode} onChange={(e) => onChange({ ...action, mode: e.target.value as Mode })}>
        <option value="toggle">Switch over</option>
        <option value="on">{f.states?.[0] ?? "On"}</option>
        <option value="off">{f.states?.[1] ?? "Off"}</option>
      </select>,
    );
  if (action.type === "say") return row(<TextField label="What to say" value={action.text} placeholder="Passing {altitude} feet" onSave={(text) => onChange({ ...action, text })} />);
  if (action.type === "sound")
    return row(
      <Button
        variant="secondary"
        onClick={async () => {
          const file = await openDialog({ multiple: false, title: "Choose a sound", filters: [{ name: "Sounds", extensions: ["mp3", "wav", "ogg", "m4a", "flac", "opus"] }] });
          if (typeof file === "string") onChange({ ...action, file });
        }}
      >
        {action.file ? "Another file" : "Choose a file"}
      </Button>,
    );
  if (action.type === "own")
    return row(
      <>
        <Field label="Name of your own" hidden value={action.name} placeholder="A name, like count" maxLength={40} onSave={(name) => name && onChange({ ...action, name })} />
        <select className={inputClass} aria-label="What happens to it" value={action.change} onChange={(e) => onChange({ ...action, change: e.target.value as "set" | "add" | "flip" })}>
          <option value="flip">switches on and off</option>
          <option value="add">goes up by</option>
          <option value="set">becomes</option>
        </select>
        {action.change !== "flip" && <Field label="Number" hidden number value={String(action.value)} className="is-number" onSave={(v) => onChange({ ...action, value: Number(v) })} />}
      </>,
    );
  if (action.type === "custom" && action.kind !== "command")
    return row(
      <>
        <span className="does-id">{action.name}</span>
        <Field label="Value" number value={String(action.value)} className="is-number" onSave={(v) => onChange({ ...action, value: Number(v) })} />
        {(action.kind === "variable" || action.kind === "dataref") && (
          <span className="console-check">
            <Toggle checked={Boolean(action.add)} onChange={(add) => onChange({ ...action, add })} label="Add it to what it is now" />
            Add it to what it is now
          </span>
        )}
      </>,
    );
  if (action.type === "script") return <Script text={action.text} onSave={(text) => onChange({ ...action, text })} />;
  return children ? <div className="does-row">{children}</div> : null;
}

/** Several things after each other. */
export function Steps({ steps, functions, extended, onChange, onAdd }: { steps: Step[]; functions: SimFunction[]; extended: boolean; onChange: (s: Step[]) => void; onAdd: () => void }) {
  const change = (n: number, to: Partial<Step>) => onChange(steps.map((s, i) => (i === n ? { ...s, ...to } : s)));
  const move = (n: number, by: number) => {
    const to = [...steps];
    const [s] = to.splice(n, 1);
    to.splice(n + by, 0, s!);
    onChange(to);
  };
  return (
    <>
      {steps.length > 0 && (
        <ol className="does-steps">
          {steps.map((s, n) => (
            <li key={n}>
              <div className="does-step">
                <b>{actionName(s.action, functions)}</b>
                {n > 0 && (
                  <Field label="after" number value={String(s.wait / 1000)} className="is-number is-inline" onSave={(v) => change(n, { wait: Math.round(Math.min(60, Math.max(0, Number(v))) * 1000) })} />
                )}
                {n > 0 && <span>seconds</span>}
                <span className="does-order">
                  {n > 0 && (
                    <button className="press quiet" onClick={() => move(n, -1)}>
                      Earlier
                    </button>
                  )}
                  {n < steps.length - 1 && (
                    <button className="press quiet" onClick={() => move(n, 1)}>
                      Later
                    </button>
                  )}
                  <button className="press quiet" onClick={() => onChange(steps.filter((_, i) => i !== n))}>
                    Remove
                  </button>
                </span>
              </div>
              <Fields action={s.action} onChange={(action) => change(n, { action })} />
              {(extended || s.when.length > 0) && <When list={s.when} onChange={(when) => change(n, { when })} />}
            </li>
          ))}
        </ol>
      )}
      <Button variant="secondary" className="mt-4" disabled={steps.length >= 40} onClick={onAdd}>
        {steps.length ? "Then…" : "Choose the first thing"}
      </Button>
    </>
  );
}
