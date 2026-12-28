import { useEffect, useMemo, useRef, useState } from "react";
import { cockpitControls, comboOf, controlName, plainName, type Action, type Binding, type CustomKind, type SimFunction } from "../../lib/controls";
import { Button, inputClass } from "../ui";

/** Listens for one key of the keyboard, whatever it does elsewhere in the app. */
export function KeyCatch({ onKey, onCancel, children }: { onKey: (combo: string) => void; onCancel: () => void; children: string }) {
  const [held, setHeld] = useState("");
  const done = useRef(onKey);
  done.current = onKey;
  useEffect(() => {
    const hear = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const combo = comboOf(e);
      if (e.type === "keydown" && combo) return done.current(combo);
      setHeld([e.ctrlKey && "Ctrl", e.shiftKey && "Shift", e.altKey && "Alt"].filter(Boolean).join(" + "));
    };
    window.addEventListener("keydown", hear, true);
    window.addEventListener("keyup", hear, true);
    return () => {
      window.removeEventListener("keydown", hear, true);
      window.removeEventListener("keyup", hear, true);
    };
  }, []);
  return (
    <div className="key-catch pop-enter" role="status">
      <kbd>{held ? `${held} +` : "…"}</kbd>
      <span>{children}</span>
      <button className="press quiet" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

const KINDS: { kind: CustomKind; label: string; hint: string }[] = [
  { kind: "event", label: "MSFS event", hint: "TOGGLE_NAV_LIGHTS" },
  { kind: "input", label: "Cockpit control (MSFS)", hint: "The name in the cockpit of this aircraft" },
  { kind: "variable", label: "MSFS variable", hint: "L:MY_SWITCH" },
  { kind: "command", label: "X-Plane command", hint: "sim/lights/nav_lights_toggle" },
  { kind: "dataref", label: "X-Plane dataref", hint: "sim/cockpit2/switches/beacon_on" },
];

/** A function by the name it has in the simulator, for what is not in the list. */
function ByName({ events, axis, onPick }: { events: string[]; axis: boolean; onPick: (a: Action) => void }) {
  const [kind, setKind] = useState<CustomKind>("event");
  const [name, setName] = useState("");
  const [value, setValue] = useState("0");
  const [cockpit, setCockpit] = useState<{ names: string[]; problem: string | null } | null>(null);
  useEffect(() => {
    if (kind === "input") void cockpitControls().then((names) => setCockpit({ names, problem: null }), (e) => setCockpit({ names: [], problem: String(e) }));
  }, [kind]);
  const known = kind === "event" ? events : kind === "input" ? (cockpit?.names ?? []) : [];
  const q = name.trim().toLowerCase();
  const near = q ? known.filter((n) => n.toLowerCase().includes(q) && n.toLowerCase() !== q).slice(0, 12) : [];
  const number = Number(value.replace(",", "."));
  const ok = q !== "" && (axis || Number.isFinite(number));
  return (
    <form
      className="by-name"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) onPick({ type: "custom", kind, name: name.trim(), value: kind === "command" || axis ? 0 : number });
      }}
    >
      <label>
        What kind
        <select className={inputClass} value={kind} onChange={(e) => setKind(e.target.value as CustomKind)}>
          {KINDS.filter((k) => !axis || k.kind !== "command").map((k) => (
            <option key={k.kind} value={k.kind}>
              {k.label}
            </option>
          ))}
        </select>
      </label>
      <label className="is-wide">
        Name
        <input className={inputClass} value={name} spellCheck={false} placeholder={KINDS.find((k) => k.kind === kind)!.hint} onChange={(e) => setName(e.target.value)} />
      </label>
      {kind !== "command" && !axis && (
        <label>
          Value
          <input className={inputClass} value={value} inputMode="decimal" onChange={(e) => setValue(e.target.value)} />
        </label>
      )}
      <Button type="submit" disabled={!ok}>
        Choose
      </Button>
      {kind === "input" && cockpit?.problem && <p className="text-warn">{cockpit.problem}</p>}
      {near.length > 0 && (
        <ul aria-label="Names that look like it">
          {near.map((n) => (
            <li key={n}>
              <button type="button" className="press" onClick={() => setName(n)}>
                {n}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

/** Every function in plain words: search, or look through the groups. */
export function Picker({
  title,
  functions,
  events,
  taken,
  sim,
  extended,
  axis,
  own,
  step = false,
  onPick,
  onClose,
}: {
  title: string;
  /** The ones that this control can do. */
  functions: SimFunction[];
  events: string[];
  /** What already has a control. */
  taken: Binding[];
  sim: "msfs" | "xplane" | null;
  extended: boolean;
  axis: boolean;
  /** For one aircraft: then the control can also do nothing there. */
  own: string | null;
  /** One of several things in a row: nothing that is itself more than one. */
  step?: boolean;
  onPick: (a: Action, f?: SimFunction) => void;
  onClose: () => void;
}) {
  const [find, setFind] = useState("");
  const [asKey, setAsKey] = useState(false);
  const [group, setGroup] = useState<string | null>(null);
  const words = find.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => search.current?.focus({ preventScroll: true }), []);
  const groups = useMemo(() => {
    // "light" is the lights, not the flight director: only words that start with it, as long as there are any.
    const starts = (text: string, w: string) => ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ")}`.includes(` ${w}`);
    const every = (f: SimFunction) => `${f.name} ${f.group} ${f.words}`;
    const begin = functions.filter((f) => words.every((w) => starts(every(f), w)));
    const all = begin.length ? begin : functions.filter((f) => words.every((w) => every(f).toLowerCase().includes(w)));
    // A word in the name itself goes before one that only belongs to it.
    const rank = (f: SimFunction) => words.filter((w) => !starts(f.name, w)).length;
    const by = new Map<string, SimFunction[]>();
    for (const f of [...all].sort((a, b) => rank(a) - rank(b))) by.set(f.group, [...(by.get(f.group) ?? []), f]);
    return [...by];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [functions, find]);
  // One group at a time; a search looks through all of them.
  const names = groups.map(([g]) => g);
  const open = words.length ? null : group && names.includes(group) ? group : names[0];
  const usedBy = (f: SimFunction) => taken.find((b) => b.action.type === "function" && b.action.id === f.id);
  const first = groups[0]?.[1][0];
  const raw = extended && !axis && words.length > 0 ? events.filter((e) => words.every((w) => e.toLowerCase().replace(/_/g, " ").includes(w))).slice(0, 24) : [];

  return (
    <section className="picker body-enter" aria-label={title} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onClose())}>
      <div className="picker-head">
        <h3>{title}</h3>
        <Button variant="secondary" onClick={onClose}>
          Back
        </Button>
      </div>
      <input
        ref={search}
        type="search"
        className={`${inputClass} picker-find`}
        value={find}
        placeholder={axis ? "Search: throttle, rudder, brake…" : "Search: gear, landing lights, autopilot…"}
        aria-label="Search a function"
        onChange={(e) => setFind(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && find.trim() && first && onPick({ type: "function", id: first.id, mode: "toggle" }, first)}
      />
      {asKey ? (
        <KeyCatch onCancel={() => setAsKey(false)} onKey={(keys) => onPick({ type: "keys", keys })}>
          Press the key that this button should press for you
        </KeyCatch>
      ) : (
        !axis &&
        !words.length && (
          <div className="picker-more">
            <button className="press" onClick={() => setAsKey(true)}>
              Press a key for me
            </button>
            {!step && (
              <button className="press" onClick={() => onPick({ type: "steps", steps: [] })}>
                Several things in a row
              </button>
            )}
            <button className="press" onClick={() => onPick({ type: "say", text: "" })}>
              Say something
            </button>
            <button className="press" onClick={() => onPick({ type: "sound", file: "" })}>
              Play a sound
            </button>
            {extended && (
              <button className="press" onClick={() => onPick({ type: "own", name: "my switch", change: "flip", value: 1 })}>
                Something of my own
              </button>
            )}
            {extended && !step && (
              <button className="press" onClick={() => onPick({ type: "script", text: "" })}>
                Write a script
              </button>
            )}
            {own && (
              <button className="press" onClick={() => onPick({ type: "nothing" })}>
                Nothing in the {own}
              </button>
            )}
          </div>
        )
      )}
      <div className={open && names.length > 1 ? "picker-body" : ""}>
        {open && names.length > 1 && (
          <nav aria-label="Kinds of functions">
            {names.map((g) => (
              <button key={g} aria-current={g === open || undefined} onClick={() => setGroup(g)}>
                {g}
              </button>
            ))}
          </nav>
        )}
        <div className="picker-groups">
          {groups
            .filter(([g]) => !open || g === open)
            .map(([g, list]) => (
              <section key={g}>
                <h4 className={open && names.length > 1 ? "sr-only" : ""}>{g}</h4>
                <ul>
                  {list.map((f) => {
                    const by = usedBy(f);
                    const missing = sim !== null && !f[sim];
                    return (
                      <li key={f.id}>
                        <button className={words.length && f === first ? "is-first" : ""} onClick={() => onPick({ type: "function", id: f.id, mode: "toggle" }, f)}>
                          <span>{f.name}</span>
                          {(missing || by) && <small>{missing ? `Not in ${sim === "msfs" ? "MSFS" : "X-Plane"}` : controlName(by!)}</small>}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          {raw.length > 0 && (
            <section>
              <h4>More from MSFS</h4>
              <ul>
                {raw.map((e) => (
                  <li key={e}>
                    <button title={e} onClick={() => onPick({ type: "custom", kind: "event", name: e, value: 0 })}>
                      <span>{plainName(e)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
      {!groups.length && !raw.length && (
        <p className="picker-none">
          No function with these words. Try one word, such as “lights”{extended ? ", or fill in its name below" : ""}.
        </p>
      )}
      {extended && (
        <section className="mt-10">
          <h4>By its name in the simulator</h4>
          <ByName events={events} axis={axis} onPick={onPick} />
        </section>
      )}
    </section>
  );
}
