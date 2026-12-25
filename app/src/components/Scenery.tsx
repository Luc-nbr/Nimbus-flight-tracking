import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useEffect, useId, useRef, useState } from "react";
import { timeAgo } from "../lib/format";
import { openLink } from "../lib/links";
import { DEFAULT_PREFS, setPref, usePrefs } from "../lib/prefs";
import {
  addSceneryFolder,
  findSceneryUrl,
  openSceneryFolder,
  readScenerySite,
  removeSceneryFolder,
  scanScenery,
  sceneryImage,
  scenerySiteName,
  sceneryTitle,
  switchSceneryFolder,
  useScenery,
  type SceneryFolder,
  type SceneryPackage,
} from "../lib/scenery";
import { hasTracker } from "../lib/tracker";
import { Toggle } from "../pages/settings/controls";
import { Button, inputClass } from "./ui";

/** The gold airport marker of the map: filled when the simulator loads the scenery, a ring when it is only in your library. */
export function GoldMark({ active = true, size = 22 }: { active?: boolean; size?: number }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden className="shrink-0">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff0b8" />
          <stop offset="0.45" stopColor="#efbe4b" />
          <stop offset="1" stopColor="#a96f10" />
        </linearGradient>
      </defs>
      <path d="M20 1.5 24 10h-8zM20 38.5 16 30h8zM1.5 20 10 16v8zM38.5 20 30 24v-8z" fill={`url(#${id})`} />
      {active ? <circle cx="20" cy="20" r="12" fill={`url(#${id})`} stroke="#5f3d05" strokeOpacity="0.45" /> : <circle cx="20" cy="20" r="10" fill="none" stroke={`url(#${id})`} strokeWidth="4" />}
    </svg>
  );
}

/** The package's own picture, read from disk once it scrolls into view and let go when it leaves the screen. */
function SceneryPicture({ p }: { p: SceneryPackage }) {
  const box = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!p.image || !box.current) return;
    let live = true;
    let made: string | null = null;
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      void sceneryImage(p)
        .then((u) => {
          if (!live) return URL.revokeObjectURL(u);
          made = u;
          setUrl(u);
        })
        .catch(() => {});
    });
    seen.observe(box.current);
    return () => {
      live = false;
      seen.disconnect();
      if (made) URL.revokeObjectURL(made);
      setUrl(null);
    };
  }, [p.path, p.image]);
  return (
    <div ref={box} className="grid h-11 w-[72px] shrink-0 place-items-center overflow-hidden rounded-sm bg-panel-3">
      {url ? <img src={url} alt="" className="fade-enter h-full w-full object-cover" /> : <GoldMark active={p.active} size={18} />}
    </div>
  );
}

/** One installed scenery: picture, title, maker, and whether the simulator loads it. */
export function SceneryRow({ p }: { p: SceneryPackage }) {
  const [error, setError] = useState<string | null>(null);
  const title = sceneryTitle(p);
  return (
    <li className="flex items-center gap-3 py-2">
      <SceneryPicture p={p} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-body text-text" title={`${title}\n${p.path}`}>
          {title}
        </div>
        <div className="truncate text-[11px] text-muted">{[p.creator, p.version && `v${p.version}`].filter(Boolean).join(" · ") || p.name}</div>
        <div className={`text-[11px] ${p.active ? "text-gold" : "text-muted"}`}>{p.active ? `In ${p.sims.join(" and ") || "the simulator"}` : "In your library, not linked"}</div>
        {error && <div className="text-[11px] text-bad">{error}</div>}
      </div>
      <button
        onClick={() => void openSceneryFolder(p).catch((e) => setError(String(e)))}
        className="press shrink-0 rounded-full px-2.5 py-1 text-[11px] text-muted hover:bg-panel-3 hover:text-text"
        aria-label={`Open the folder of ${title}`}
      >
        Folder
      </button>
    </li>
  );
}

/** On an airport: the sceneries you have for it, and where to find (more). */
export function SceneryCard({ code }: { code: string }) {
  const s = useScenery();
  const { scenerySite } = usePrefs();
  const here = s.airports.get(code);
  return (
    <section className={here ? "gold-card px-4 py-3" : "tile px-4 py-3"} aria-label={`Scenery for ${code}`}>
      <div className="flex items-center gap-2.5">
        {here && <GoldMark active={here.active} />}
        <div className="min-w-0 flex-1">
          <div className={here ? "caps text-gold" : "label"}>{here ? "Your scenery" : "Scenery"}</div>
          {!here && <div className="mt-0.5 text-body text-muted">{!hasTracker ? "Your installed sceneries show in the desktop app." : s.ready ? `None installed for ${code}` : "Looking for your sceneries…"}</div>}
        </div>
        {here && <span className="gold-pill">{here.sceneries.length === 1 ? "Installed" : `${here.sceneries.length} installed`}</span>}
      </div>
      {here && (
        <ul className="mt-1.5 divide-y divide-hair">
          {here.sceneries.map((p) => (
            <SceneryRow key={p.path} p={p} />
          ))}
        </ul>
      )}
      <button onClick={() => openLink(findSceneryUrl(code, scenerySite))} className="press mt-2 flex w-full items-center justify-between rounded-md bg-panel-3 px-3 py-2 text-left text-[12px] text-text hover:bg-[var(--primary-hover)]">
        <span>
          Find {here ? "more " : ""}scenery for {code} on {scenerySiteName(scenerySite)}
        </span>
        <span className="text-muted" aria-hidden>
          ↗
        </span>
      </button>
    </section>
  );
}

/** The website that "Find scenery" on an airport opens: any address, saved on Enter or when leaving the field. */
export function ScenerySite() {
  const { scenerySite } = usePrefs();
  const [text, setText] = useState(scenerySite);
  const [bad, setBad] = useState(false);
  useEffect(() => setText(scenerySite), [scenerySite]);
  const save = () => {
    if (!text.trim()) return setPref("scenerySite", DEFAULT_PREFS.scenerySite);
    const site = readScenerySite(text);
    setBad(!site);
    if (!site) return;
    setPref("scenerySite", site);
    setText(site);
  };
  const perAirport = scenerySite.includes("{icao}");
  return (
    <div>
      <input
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setBad(false);
        }}
        onBlur={save}
        onKeyDown={(e) => e.key === "Enter" && save()}
        placeholder={DEFAULT_PREFS.scenerySite}
        aria-label="Website to find sceneries"
        aria-invalid={bad}
        spellCheck={false}
        autoComplete="off"
        inputMode="url"
        className={inputClass}
      />
      <div className="mt-1.5 flex items-start justify-between gap-3 text-[12px] leading-relaxed" role="status">
        <span className={bad ? "text-bad" : "text-muted"}>
          {bad
            ? "This is not a web address. It should look like https://example.com/search?q={icao}"
            : perAirport
              ? `Opens ${scenerySiteName(scenerySite)} with the airport's code in place of {icao}.`
              : `Opens this page of ${scenerySiteName(scenerySite)} for every airport. Put {icao} in the address where the airport's code belongs.`}
        </span>
        <span className="flex shrink-0 gap-3">
          <button onClick={() => openLink(findSceneryUrl("EHAM", scenerySite))} className="text-accent hover:underline">
            Try with EHAM ↗
          </button>
          {scenerySite !== DEFAULT_PREFS.scenerySite && (
            <button
              onClick={() => {
                setBad(false);
                setPref("scenerySite", DEFAULT_PREFS.scenerySite);
              }}
              className="text-muted hover:text-text hover:underline"
            >
              Reset
            </button>
          )}
        </span>
      </div>
    </div>
  );
}

/** What was found, in one line, with a button to search again. */
export function ScenerySummary() {
  const s = useScenery();
  const active = [...s.airports.values()].filter((a) => a.active).length;
  const n = s.airports.size;
  return (
    <div className={`flex items-center gap-3 px-4 py-3 ${n ? "gold-card" : "tile"}`} role="status">
      <GoldMark active={n > 0} size={28} />
      <div className="min-w-0 flex-1">
        <div className="text-body font-medium text-text">
          {n ? `Scenery for ${n} ${n === 1 ? "airport" : "airports"}` : s.scanning || !s.ready ? "Looking for your sceneries…" : "No airport sceneries found yet"}
        </div>
        <div className={`text-[12px] ${s.error ? "text-bad" : "text-muted"}`}>
          {s.error ?? (n ? `${active} in the simulator, ${n - active} only in your library${s.scannedAtMs ? ` · ${s.scanning ? "searching" : timeAgo(new Date(s.scannedAtMs).toISOString())}` : ""}` : s.scanning ? "This takes a few seconds the first time." : "Add the folder your sceneries are in.")}
        </div>
      </div>
      <Button variant="secondary" className="!h-8 shrink-0 !px-3.5" disabled={s.scanning} onClick={() => void scanScenery()}>
        {s.scanning ? "Searching…" : "Search again"}
      </Button>
    </div>
  );
}

const kindOf = (f: SceneryFolder) =>
  !f.exists ? "Not found on this PC" : f.kind === "community" ? `Community folder${f.sim ? ` · ${f.sim}` : ""}` : f.custom ? "Added by you" : "Addons Linker library";

/** The folders Kronos Flight searches: found by itself, switched on or off, and the pilot's own. */
export function SceneryFolders() {
  const s = useScenery();
  const add = async () => {
    const picked = await openDialog({ directory: true, multiple: false, title: "Folder with sceneries" });
    if (typeof picked === "string") await addSceneryFolder(picked);
  };
  return (
    <div>
      <ul className="divide-y divide-hair rounded-xl border border-hair text-[12px]">
        {!s.folders.length && <li className="px-4 py-3 text-muted">{s.ready ? "No Community folder or Addons Linker found. Add the folder your sceneries are in." : "Looking for your folders…"}</li>}
        {s.folders.map((f) => (
          <li key={f.path} className="flex items-center gap-3 px-4 py-2.5">
            <div className={`min-w-0 flex-1 ${f.off ? "opacity-55" : ""}`}>
              <div className="text-text">{kindOf(f)}</div>
              <div className="selectable truncate text-[11px] text-muted" title={f.path}>
                {f.path}
              </div>
            </div>
            {f.custom && (
              <button onClick={() => void removeSceneryFolder(f.path)} className="press shrink-0 rounded-sm px-2 py-0.5 text-muted hover:bg-panel-3 hover:text-text">
                Remove
              </button>
            )}
            <Toggle checked={!f.off} onChange={(v) => void switchSceneryFolder(f.path, v)} label={`Search ${f.path}`} />
          </li>
        ))}
      </ul>
      <Button variant="secondary" className="mt-3" onClick={() => void add()}>
        Add folder…
      </Button>
    </div>
  );
}
