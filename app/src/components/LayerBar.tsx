import { useEffect, useState } from "react";
import { ageLabel, setLayer, useLayers, type LayerSettings } from "../lib/networks";

export interface LayerInfo {
  key: Exclude<keyof LayerSettings, "basemap">;
  code: string;
  name: string;
  color: string;
  count?: number;
  updatedAt?: number | null;
  note?: string;
  error?: string | null;
}

/**
 * Right-hand map toolbar: one square switch per traffic source plus 3D, and a
 * legend that says how many aircraft each source shows and how old the data is.
 */
export function LayerBar({ items }: { items: LayerInfo[] }) {
  const layers = useLayers();
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 5000);
    return () => clearInterval(t);
  }, []);
  const active = items.filter((i) => layers[i.key] && i.key !== "terrain3d");

  return (
    <div className="pointer-events-none absolute right-3 top-3 z-10 flex items-start gap-2">
      {active.length > 0 && (
        <ul className="pointer-events-auto w-56 space-y-1.5 rounded-xl border border-white/[0.06] bg-panel/95 p-3 backdrop-blur-md" aria-label="Map legend">
          {active.map((i) => {
            const age = i.updatedAt !== undefined ? ageLabel(i.updatedAt) : null;
            return (
              <li key={i.key} className="text-micro">
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: i.color }} aria-hidden="true" />
                  <span className="flex-1 text-text">{i.name}</span>
                  <span className="tabular text-text">{i.count ?? 0}</span>
                </div>
                <div className={`pl-4 ${i.error ? "text-bad" : age?.stale ? "text-warn" : "text-muted"}`}>
                  {i.error ? i.error : i.note ? i.note : age ? `${age.text}${age.stale ? " · stale" : ""}` : "live"}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="pointer-events-auto flex flex-col overflow-hidden rounded-xl border border-white/[0.06] bg-panel/95 backdrop-blur-md" role="toolbar" aria-label="Map layers">
        {items.map((i) => {
          const on = layers[i.key];
          return (
            <button
              key={i.key}
              onClick={() => setLayer(i.key, !on)}
              aria-pressed={on}
              title={`${on ? "Hide" : "Show"} ${i.name}`}
              aria-label={`${on ? "Hide" : "Show"} ${i.name}`}
              className={`relative grid h-10 w-11 cursor-pointer place-items-center border-b border-line text-[11px] font-medium last:border-b-0 ${on ? "text-text" : "text-muted hover:text-text"}`}
            >
              {on && <span className="absolute bottom-2 left-0 top-2 w-[3px] rounded-r-full" style={{ background: i.color }} aria-hidden="true" />}
              {i.code}
            </button>
          );
        })}
      </div>
    </div>
  );
}
