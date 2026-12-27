import { useSyncExternalStore } from "react";
import { BASE_MAPS } from "../lib/map";
import { ageLabel, setLayer, useLayers, type LayerSettings } from "../lib/networks";
import { hasTracker } from "../lib/tracker";
import { useTick } from "../lib/useTick";
import { Toggle } from "../pages/settings/controls";

type Source = "nimbus" | "vatsim" | "ivao" | "ai";

/** What a source of traffic shows now; only known where the map shows traffic (pages/MapHome). */
export interface TrafficInfo {
  key: Source;
  count?: number;
  updatedAt?: number | null;
  note?: string;
  error?: string | null;
}

let traffic: TrafficInfo[] = [];
const subs = new Set<() => void>();
export function setTraffic(items: TrafficInfo[]) {
  traffic = items;
  subs.forEach((f) => f());
}
const useTraffic = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => traffic,
  );

const SOURCES: { key: Source; name: string; color: string }[] = [
  { key: "nimbus", name: "Kronos Flight pilots", color: "var(--t-nimbus)" },
  { key: "vatsim", name: "VATSIM", color: "var(--t-vatsim)" },
  { key: "ivao", name: "IVAO", color: "var(--t-ivao)" },
  ...(hasTracker ? [{ key: "ai" as const, name: "Traffic in your simulator", color: "var(--t-ai)" }] : []),
];

function Line({ name, hint, bad, color, layer }: { name: string; hint?: string; bad?: boolean; color?: string; layer: Source | "dayNight" }) {
  const layers = useLayers();
  return (
    <li className="flex items-center gap-3 py-2">
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-body">
          {name}
          {color && <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} aria-hidden />}
        </span>
        {hint && <span className={`block text-[12px] ${bad ? "text-bad" : "text-muted"}`}>{hint}</span>}
      </span>
      <Toggle checked={layers[layer]} onChange={(v) => setLayer(layer, v)} label={name} />
    </li>
  );
}

/** Everything about how the map looks, in one place: its style and what is on it. */
export function MapMenu() {
  useTick(5000);
  const { basemap, ...layers } = useLayers();
  const infos = useTraffic();
  const hint = (key: Source): { hint?: string; bad?: boolean } => {
    const i = infos.find((x) => x.key === key);
    if (!i || !layers[key]) return {};
    if (i.error) return { hint: i.error, bad: true };
    if (i.note) return { hint: i.note };
    const age = i.updatedAt ? ageLabel(i.updatedAt) : null;
    return { hint: `${i.count ?? 0} flying${age?.stale ? `, ${age.text}` : ""}` };
  };
  return (
    <>
      <div role="radiogroup" aria-label="Map style" className="grid grid-cols-4 gap-2">
        {BASE_MAPS.map((b) => (
          <button key={b.id} role="radio" aria-checked={b.id === basemap} onClick={() => setLayer("basemap", b.id as LayerSettings["basemap"])} className="press map-style">
            <span style={{ background: b.swatch }} aria-hidden />
            {b.name}
          </button>
        ))}
      </div>
      <ul className="mt-3 divide-y divide-hair">
        {SOURCES.map((s) => (
          <Line key={s.key} layer={s.key} name={s.name} color={s.color} {...hint(s.key)} />
        ))}
        <Line layer="dayNight" name="Day and night" />
      </ul>
    </>
  );
}
