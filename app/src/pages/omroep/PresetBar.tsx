import { useState } from "react";
import { PRESETS, PRESET_GROUPS } from "../../lib/omroep/presets";
import { choosePreset, deleteUserPreset, resetPreset, saveUserPreset, useOmroep } from "../../lib/omroep/store";
import { smallSelect } from "./controls";

/** Choose an aircraft preset, go back to it, or keep the current sound as your own preset. */
export function PresetBar() {
  const { config } = useOmroep();
  const [naming, setNaming] = useState<string | null>(null);
  if (!config) return null;
  const fx = config.fx;
  const user = Object.entries(config.userPresets);
  const isUser = fx.preset.startsWith("user:");

  if (naming !== null)
    return (
      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (naming.trim()) saveUserPreset(naming);
          setNaming(null);
        }}
      >
        <input autoFocus value={naming} onChange={(e) => setNaming(e.target.value)} placeholder="Name of your preset" className={`${smallSelect} w-48`} aria-label="Preset name" />
        <button type="submit" disabled={!naming.trim()} className="rounded-full bg-solid px-3 py-1 text-[12px] font-medium text-solid-ink disabled:opacity-40">
          Save
        </button>
        <button type="button" onClick={() => setNaming(null)} className="rounded-full px-2 py-1 text-[12px] text-muted hover:text-text">
          Cancel
        </button>
      </form>
    );

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <select value={fx.preset} onChange={(e) => choosePreset(e.target.value)} className={`${smallSelect} max-w-[280px]`} aria-label="Aircraft preset">
        {PRESET_GROUPS.map((g) => (
          <optgroup key={g} label={g}>
            {Object.entries(PRESETS)
              .filter(([, p]) => p.group === g)
              .map(([k, p]) => (
                <option key={k} value={k}>
                  {p.label}
                </option>
              ))}
          </optgroup>
        ))}
        {user.length > 0 && (
          <optgroup label="Your presets">
            {user.map(([id, p]) => (
              <option key={id} value={`user:${id}`}>
                {p.label}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {fx.presetDirty && (
        <button onClick={resetPreset} className="rounded-full px-2.5 py-1 text-[12px] text-warn hover:bg-warn/10" title="Go back to the preset as it was">
          Changed · reset
        </button>
      )}
      <button onClick={() => setNaming("")} className="rounded-full px-2.5 py-1 text-[12px] text-muted hover:bg-panel-2 hover:text-text">
        Save as…
      </button>
      {isUser && (
        <button onClick={deleteUserPreset} className="rounded-full px-2.5 py-1 text-[12px] text-bad hover:bg-bad/10">
          Delete preset
        </button>
      )}
    </div>
  );
}
