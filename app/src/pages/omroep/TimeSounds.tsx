import { useRef, useState } from "react";
import { TIME_SLOTS, byTime, type PhaseDef, type TimeSlot } from "../../lib/omroep/phases";
import { ALLOWED_EXT, currentSlot, importFiles, playSound, setTimeSound, type OmroepConfig } from "../../lib/omroep/store";
import { PlayIcon, smallSelect } from "./controls";

const UPLOAD = "__upload";

/** A morning, an afternoon and an evening sound for one announcement; with all three, the local time picks one. */
export function TimeSounds({ def, c }: { def: PhaseDef; c: OmroepConfig }) {
  const pc = c.phases[def.id];
  const input = useRef<HTMLInputElement>(null);
  const [slot, setSlot] = useState<TimeSlot>("morning");
  const filled = TIME_SLOTS.filter((t) => pc.times?.[t.id]).length;
  const active = byTime(pc);
  const now = currentSlot();
  return (
    <div>
      <div className="mb-1.5 text-[12px] text-text">By local time</div>
      <div className="grid gap-2 sm:grid-cols-3">
        {TIME_SLOTS.map((t) => {
          const id = pc.times?.[t.id] ?? "";
          return (
            <div key={t.id} className={`rounded-xl bg-panel-3 p-2 ${active && now === t.id ? "ring-1 ring-inset ring-accent/60" : ""}`}>
              <div className="flex items-baseline justify-between px-1 text-[11.5px]">
                <span className="text-text">{t.label}</span>
                <span className="tabular text-muted">{t.hours} h</span>
              </div>
              <div className="mt-1 flex items-center gap-1">
                <select
                  value={id}
                  onChange={(e) => {
                    if (e.target.value === UPLOAD) {
                      setSlot(t.id);
                      input.current?.click();
                    } else setTimeSound(def.id, t.id, e.target.value);
                  }}
                  className={`${smallSelect} !bg-panel-2 min-w-0 flex-1`}
                  aria-label={`${t.label} sound for ${def.name}`}
                >
                  <option value="">No sound</option>
                  <option value={UPLOAD}>Upload a file…</option>
                  {c.sounds.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <button
                  className="icon-pop grid h-7 w-7 shrink-0 place-items-center rounded-full text-muted hover:bg-panel hover:text-text disabled:opacity-30"
                  disabled={!id}
                  onClick={() => void playSound(id)}
                  aria-label={`Play the ${t.label.toLowerCase()} sound`}
                  title="Play through the PA"
                >
                  <PlayIcon size={12} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-1.5 text-[11.5px] text-muted">
        {active
          ? `The local time picks one of these three${pc.sounds.length ? ", instead of the sounds above" : ""}.`
          : filled
            ? `Fill in all three to use them (${3 - filled} to go). Until then ${pc.sounds.length ? "the sounds above play" : "nothing plays"}.`
            : "Optional: fill in all three, and the local time picks the right one."}
      </p>
      <input
        ref={input}
        type="file"
        accept={ALLOWED_EXT.map((e) => `.${e}`).join(",")}
        className="hidden"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          void importFiles(files).then(([s]) => s && setTimeSound(def.id, slot, s.id));
        }}
      />
    </div>
  );
}
