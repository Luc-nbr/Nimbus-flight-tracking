import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { askConfirm } from "../components/ConfirmDialog";
import { Button, Empty, inputClass, Spinner } from "../components/ui";
import { addonTitle, applyPreset, deletePreset, isOn, loadAddons, openAddon, removeBroken, renamePreset, savePreset, setAlways, setCommunity, switchAddons, useAddons, type Addon, type AddonsState, type PresetMode } from "../lib/addons";
import { useScenery } from "../lib/scenery";
import { Panel, PanelStack } from "../shell/Panel";
import { Toggle } from "./settings/controls";

type Filter = "all" | "on" | "off";
const FILTERS: [Filter, string][] = [
  ["all", "All"],
  ["on", "On"],
  ["off", "Off"],
];
const small = "press rounded-full bg-panel-3 px-3 py-1 text-[12px] text-text hover:bg-[var(--primary-hover)] disabled:opacity-40";

function AddonRow({ a, s, busy }: { a: Addon; s: AddonsState; busy: boolean }) {
  const on = isOn(a, s);
  const always = s.always.includes(a.path);
  return (
    <li className="flex items-center gap-2 py-2">
      <button onClick={() => void openAddon(a.path)} title={`${a.name}\nOpen the folder`} className="min-w-0 flex-1 text-left hover:text-accent">
        <span className="block truncate text-body">{addonTitle(a)}</span>
        <span className="block truncate text-[12px] text-muted">
          {[a.creator, a.version].filter(Boolean).join(", ") || a.name}
          {a.noLayout && <span className="text-warn">, no layout.json, so the simulator does not load it</span>}
        </span>
      </button>
      {a.library ? (
        <>
          <button
            onClick={() => void setAlways([a.path], !always)}
            aria-pressed={always}
            aria-label={`Always on: ${addonTitle(a)}`}
            title="Stays on in every preset"
            className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${always ? "bg-accent text-accent-ink" : "text-muted hover:bg-panel-3 hover:text-text"}`}
          >
            Always
          </button>
          <Toggle checked={on} disabled={busy} onChange={(v) => void switchAddons(v ? [a.path] : [], v ? [] : [a.path])} label={addonTitle(a)} />
        </>
      ) : (
        <span className="shrink-0 text-[11px] text-muted" title="It is not in a library folder, so Kronos Flight leaves it alone">
          Not in your library
        </span>
      )}
    </li>
  );
}

function Presets({ s, busy, onApply }: { s: AddonsState; busy: boolean; onApply: (name: string, mode: PresetMode) => void }) {
  const [name, setName] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [rename, setRename] = useState<string | null>(null);
  const names = Object.keys(s.presets);
  const save = async () => {
    const n = name.trim();
    if (!n || (n in s.presets && !(await askConfirm({ title: `Replace ${n}?`, message: "The preset will hold the add-ons that are on now.", confirm: "Replace" })))) return;
    if (await savePreset(n)) setName("");
  };
  return (
    <section className="mt-4">
      <h3 className="label mb-1.5">Presets</h3>
      <div className="tile divide-y divide-hair px-3.5">
        {names.map((n) => (
          <div key={n} className="py-2">
            <div className="flex items-center gap-2">
              <button onClick={() => (setOpen(open === n ? null : n), setRename(null))} aria-expanded={open === n} className="min-w-0 flex-1 text-left hover:text-accent">
                <span className="block truncate text-body">{n}</span>
                <span className="block text-[12px] text-muted">{s.presets[n]!.length === 1 ? "1 add-on" : `${s.presets[n]!.length} add-ons`}</span>
              </button>
              <button className={small} disabled={busy} onClick={() => onApply(n, "only")} title="Switch these on and everything else off, except what is always on">
                Use
              </button>
            </div>
            {open === n && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {rename === null ? (
                  <>
                    <button className={small} disabled={busy} onClick={() => onApply(n, "add")}>Also switch on</button>
                    <button className={small} disabled={busy} onClick={() => onApply(n, "remove")}>Switch off</button>
                    <button className={small} onClick={() => setRename(n)}>Rename</button>
                    <button className={small} onClick={() => void askConfirm({ title: `Delete ${n}?`, message: "Only the preset goes. Your add-ons stay as they are.", confirm: "Delete", danger: true }).then((ok) => ok && deletePreset(n))}>Delete</button>
                  </>
                ) : (
                  <form className="flex w-full gap-2" onSubmit={(e) => (e.preventDefault(), void renamePreset(n, rename).then((ok) => ok && (setRename(null), setOpen(null))))}>
                    <input autoFocus value={rename} onChange={(e) => setRename(e.target.value)} aria-label="New name" className={inputClass} />
                    <Button type="submit" variant="secondary" disabled={!rename.trim()}>Rename</Button>
                  </form>
                )}
              </div>
            )}
          </div>
        ))}
        <form className="flex gap-2 py-2.5" onSubmit={(e) => (e.preventDefault(), void save())}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Save what is on now as…" aria-label="Name of a new preset" className={inputClass} />
          <Button type="submit" variant="secondary" disabled={!name.trim() || busy}>Save</Button>
        </form>
      </div>
    </section>
  );
}

/** Every add-on of the pilot: on or off in the simulator, in presets, and what needs a look. */
export function AddonsPage() {
  const { state: s, busy, error } = useAddons();
  const scenery = useScenery();
  const [filter, setFilter] = useState<Filter>("all");
  const [find, setFind] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [undo, setUndo] = useState<string[] | null>(null);
  const q = find.trim().toLowerCase();
  useEffect(() => void loadAddons(), []);

  const groups = useMemo(() => {
    const by = new Map<string, Addon[]>();
    for (const a of s?.addons ?? []) {
      if (filter !== "all" && isOn(a, s!) !== (filter === "on")) continue;
      if (q && !`${addonTitle(a)} ${a.name} ${a.creator} ${a.group}`.toLowerCase().includes(q)) continue;
      const g = a.library ? a.group || "Library" : "In Community, not in your library";
      by.set(g, [...(by.get(g) ?? []), a]);
    }
    return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([g, list]) => [g, list.sort((x, y) => addonTitle(x).localeCompare(addonTitle(y)))] as const);
  }, [s, filter, q]);

  // Airports with more than one scenery on: they get in each other's way.
  const double = useMemo(() => {
    if (!s) return [];
    const byPath = new Map(s.addons.map((a) => [a.path.toLowerCase(), a]));
    return [...scenery.airports.values()]
      .map((a) => ({ airport: a.airport, on: a.sceneries.map((p) => byPath.get(p.path.toLowerCase())).filter((x): x is Addon => Boolean(x && isOn(x, s))) }))
      .filter((a) => a.on.length > 1)
      .sort((a, b) => a.airport.ident.localeCompare(b.airport.ident));
  }, [s, scenery.airports]);

  const library = s?.addons.filter((a) => a.library) ?? [];
  const onPaths = () => library.filter((a) => isOn(a, s!)).map((a) => a.path);
  const apply = async (name: string, mode: PresetMode) => {
    const before = onPaths();
    if (await applyPreset(name, mode)) setUndo(before);
  };
  const goBack = async () => {
    const was = new Set(undo ?? []);
    if (await switchAddons([...was], library.filter((a) => isOn(a, s!) && !was.has(a.path)).map((a) => a.path))) setUndo(null);
  };
  const shown = groups.flatMap(([, list]) => list).filter((a) => a.library);

  return (
    <PanelStack>
      <Panel
        place
        title="Add-ons"
        width="w-[460px]"
        className="min-h-0"
        actions={
          <Link to="/settings/scenery" className="rounded-full bg-panel-2 px-3 py-1.5 text-[12px] text-muted hover:bg-panel-3 hover:text-text">
            Folders
          </Link>
        }
      >
        {error && <p role="alert" className="mt-3 rounded-lg bg-bad/10 px-3 py-2 text-[12px] text-bad">{error}</p>}
        {!s ? (
          !error && <Spinner />
        ) : (
          <>
            <p role="status" className="mt-3 px-1 text-[12px] text-muted">
              {onPaths().length} of {library.length} add-ons on{busy && ", working…"}
            </p>
            {s.simRuns && <p className="mt-2 rounded-lg bg-warn/10 px-3 py-2 text-[12px] text-warn">The simulator is running. It only sees changes after a restart.</p>}
            {s.failed.length > 0 && (
              <ul role="alert" className="mt-2 rounded-lg bg-bad/10 px-3 py-2 text-[12px] text-bad">
                {s.failed.map((f) => (
                  <li key={f.name}>{f.name}: {f.reason}</li>
                ))}
              </ul>
            )}
            {undo && (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-panel-2 px-3 py-2 text-[12px]">
                <span>The preset is on.</span>
                <button className={small} disabled={busy} onClick={() => void goBack()}>Undo</button>
              </div>
            )}
            {s.communities.length > 1 && (
              <label className="mt-3 flex items-center justify-between gap-3 px-1 text-[12px] text-muted">
                Switch add-ons on in
                <select value={s.community ?? ""} onChange={(e) => void setCommunity(e.target.value)} className="max-w-[260px] rounded-full bg-panel-3 px-3 py-1 text-text">
                  {s.communities.map((c) => (
                    <option key={c.path} value={c.path} title={c.path}>
                      {[c.sim, c.path.split("\\").pop()].filter(Boolean).join(", ")}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {s.broken.length > 0 && (
              <section className="mt-4">
                <h3 className="label mb-1.5">Broken links</h3>
                <div className="tile px-3.5 py-2.5 text-[12px]">
                  <p className="text-muted">These lead to a folder that is not there. Is it on a drive that is not connected? Then leave them.</p>
                  <ul className="my-2 space-y-1">
                    {s.broken.map((b) => (
                      <li key={b.path} className="truncate" title={b.target}>{b.name}</li>
                    ))}
                  </ul>
                  <button
                    className={small}
                    disabled={busy}
                    onClick={() =>
                      void askConfirm({ title: "Remove the broken links?", message: `${s.broken.length === 1 ? "One link goes" : `${s.broken.length} links go`} from your Community folder. No files are deleted.`, confirm: "Remove", danger: true }).then(
                        (ok) => ok && removeBroken(s.broken.map((b) => b.path)),
                      )
                    }
                  >
                    Remove
                  </button>
                </div>
              </section>
            )}

            {double.length > 0 && (
              <section className="mt-4">
                <h3 className="label mb-1.5">More than one scenery on</h3>
                <ul className="space-y-2">
                  {double.map((d) => (
                    <li key={d.airport.ident} className="tile px-3.5 py-2">
                      <div className="text-[12px] text-muted"><span className="code text-text">{d.airport.ident}</span> {d.airport.municipality || d.airport.name}</div>
                      <ul className="divide-y divide-hair">
                        {d.on.map((a) => (
                          <AddonRow key={a.path} a={a} s={s} busy={busy} />
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <Presets s={s} busy={busy} onApply={(n, m) => void apply(n, m)} />

            <div className="mt-4 space-y-2">
              <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Name, maker or folder" aria-label="Search your add-ons" className={inputClass} />
              <div role="tablist" aria-label="Which add-ons" className="flex gap-1 bg-panel-2 p-1">
                {FILTERS.map(([id, label]) => (
                  <button key={id} role="tab" aria-selected={filter === id} onClick={() => setFilter(id)} className="flex-1 px-2 py-1 text-muted hover:text-text">
                    {label}
                  </button>
                ))}
              </div>
              {shown.length > 0 && (
                <div className="flex items-center justify-end gap-1.5 px-1">
                  <span className="mr-auto text-[12px] text-muted">{shown.length} shown</span>
                  <button className={small} disabled={busy} onClick={() => void switchAddons(shown.map((a) => a.path), [])}>All on</button>
                  <button className={small} disabled={busy} onClick={() => void switchAddons([], shown.filter((a) => !s.always.includes(a.path)).map((a) => a.path))}>All off</button>
                </div>
              )}
            </div>
            {groups.map(([g, list]) => {
              const show = Boolean(q) || open.has(g);
              const own = list.filter((a) => a.library);
              const on = list.filter((a) => isOn(a, s)).length;
              return (
                <section key={g} className="tile mt-2 px-3.5">
                  <div className="flex items-center gap-2 py-2.5">
                    <button
                      onClick={() => setOpen((o) => { const n = new Set(o); if (!n.delete(g)) n.add(g); return n; })}
                      aria-expanded={show}
                      className="min-w-0 flex-1 text-left hover:text-accent"
                    >
                      <span className="block truncate text-body font-medium">{g.replaceAll("/", " › ")}</span>
                      <span className="block text-[12px] text-muted">{on} of {list.length} on</span>
                    </button>
                    {own.length > 0 && (
                      <Toggle
                        checked={own.every((a) => isOn(a, s))}
                        disabled={busy}
                        onChange={(v) => void switchAddons(v ? own.map((a) => a.path) : [], v ? [] : own.map((a) => a.path))}
                        label={`Everything in ${g}`}
                      />
                    )}
                  </div>
                  {show && (
                    <ul className="divide-y divide-hair border-t border-hair">
                      {list.map((a) => (
                        <AddonRow key={a.path} a={a} s={s} busy={busy} />
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
            {!groups.length && (
              <Empty title={s.addons.length ? "Nothing matches" : "No add-ons found"}>
                {s.addons.length ? "Try another word, or show all your add-ons." : "Add the folder you keep your add-ons in under Folders."}
              </Empty>
            )}
          </>
        )}
      </Panel>
    </PanelStack>
  );
}
