import { useState } from "react";
import { askConfirm } from "../components/ConfirmDialog";
import { Loading } from "../components/Loading";
import { Button, Field, inputClass } from "../components/ui";
import { useExtended } from "../lib/prefs";
import { usePrograms, type Program, type When } from "../lib/programs";
import { Page } from "../shell/Page";
import { Segmented, StatusPill, Toggle } from "./settings/controls";

const WHEN: Record<When, string> = {
  simulator: "Starts with the simulator",
  connected: "Starts once the simulator is connected",
  kronos: "Starts with Kronos Flight",
};

/** A text that is saved when the pilot leaves it, or presses Enter. */
function Text({ label, hint, value, placeholder, onSave }: { label: string; hint?: string; value: string; placeholder?: string; onSave: (v: string) => void }) {
  const [text, setText] = useState(value);
  return (
    <Field label={label} hint={hint}>
      <input
        value={text}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text.trim() !== value && onSave(text)}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className={inputClass}
      />
    </Field>
  );
}

function ProgramCard({ p, extended, onStart, onChange, onRemove }: { p: Program; extended: boolean; onStart: () => void; onChange: (to: Partial<Program>) => void; onRemove: () => void }) {
  const problem = !p.exists ? "This program is not there any more. Remove it and add it again." : p.error && `It did not start. ${p.error}`;
  return (
    <li className="tile p-5">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-4">
        <div className="min-w-0 flex-1 basis-[240px]">
          <div className="flex items-center gap-3">
            <span className="truncate text-[18px] font-medium" title={p.path}>{p.name}</span>
            {p.running ? <StatusPill tone="good">Running</StatusPill> : p.starting && <StatusPill tone="muted">Starting…</StatusPill>}
          </div>
          <p className="mt-0.5 text-[13px] text-muted">{p.on ? WHEN[p.when] : "Only when you start it here"}</p>
        </div>
        <Toggle checked={p.on} onChange={(on) => onChange({ on })} label={`Start ${p.name} by itself`} />
        <div className="flex gap-2">
          <Button disabled={p.running || p.starting || !p.exists} onClick={onStart}>
            Start now
          </Button>
          <Button variant="danger" onClick={onRemove}>
            Remove
          </Button>
        </div>
      </div>
      {problem && <p role="alert" className="mt-3 rounded-lg bg-bad/10 px-4 py-2.5 text-[13px] text-bad">{problem}</p>}
      {extended && (
        <div className="mt-5 space-y-5 border-t border-hair pt-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-body">Start it</span>
            <Segmented
              label={`When ${p.name} starts`}
              value={p.when}
              onChange={(when) => onChange({ when, on: true })}
              options={[
                ["simulator", "With the simulator"],
                ["connected", "Once connected"],
                ["kronos", "With Kronos Flight"],
              ]}
            />
          </div>
          <div className="flex items-center justify-between gap-5">
            <div>
              <div className="text-body">Close it when the simulator closes</div>
              <div className="mt-0.5 text-[12px] leading-relaxed text-muted">Only if Kronos Flight started it. A program that hides in the system tray stays open.</div>
            </div>
            <Toggle checked={p.close} onChange={(close) => onChange({ close })} label={`Close ${p.name} when the simulator closes`} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Text key={`name ${p.name}`} label="Name" value={p.name} onSave={(name) => onChange({ name })} />
            <Text key={`args ${p.args}`} label="Start options" value={p.args} placeholder="None" onSave={(args) => onChange({ args })} />
          </div>
        </div>
      )}
    </li>
  );
}

/** The pilot's other programs, such as charts or traffic, which start along with the simulator. */
export function ProgramsPage() {
  const extended = useExtended();
  const { state, error, add, start, remove, change } = usePrograms();
  const [adding, setAdding] = useState(false);
  const choose = async () => {
    setAdding(true);
    await add();
    setAdding(false);
  };
  const list = state?.programs ?? [];
  const addButton = (
    <Button onClick={() => void choose()} disabled={adding}>
      Add a program
    </Button>
  );
  return (
    <Page place title="Programs" subtitle="They start by themselves when you start your simulator" actions={list.length > 0 && addButton}>
      <div className="max-w-[860px] space-y-4">
        {error && <p role="alert" className="rounded-lg bg-bad/10 px-4 py-2.5 text-[13px] text-bad">{error}</p>}
        {state?.simRanAlready && list.some((p) => p.on && p.when !== "kronos" && !p.running) && (
          <p className="rounded-lg bg-warn/10 px-4 py-2.5 text-[13px] text-warn">The simulator was open before Kronos Flight, so nothing starts by itself this time. Press Start now for what you need.</p>
        )}
        {!state ? (
          !error && <Loading what="Looking at your programs" />
        ) : list.length ? (
          <ul className="space-y-3">
            {list.map((p) => (
              <ProgramCard
                key={p.id}
                p={p}
                extended={extended}
                onStart={() => void start(p.id)}
                onChange={(to) => void change(p, to)}
                onRemove={() => void askConfirm({ title: `Remove ${p.name}?`, message: "It only goes from this list. The program stays on your PC.", confirm: "Remove", danger: true }).then((ok) => void (ok && remove(p.id)))}
              />
            ))}
          </ul>
        ) : (
          <div className="tile flex flex-col items-start gap-5 p-8">
            <div>
              <h3 className="display text-[24px] leading-tight">What do you fly with?</h3>
              <p className="mt-2 max-w-[52ch] text-body leading-relaxed text-muted">
                Add the programs you always open next to the simulator, such as charts, traffic or a head tracker. Kronos Flight opens them for you, also when you start the simulator yourself.
              </p>
            </div>
            {addButton}
          </div>
        )}
      </div>
    </Page>
  );
}
