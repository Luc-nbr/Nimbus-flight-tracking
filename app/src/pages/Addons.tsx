import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { askConfirm } from "../components/ConfirmDialog";
import { countryName } from "../components/Flag";
import { dropPictures, fleets, partsOf, switchFleet, usePicture, type Fleet, type Parts } from "../components/fly/fleet";
import { Loading } from "../components/Loading";
import { Button, Empty, Spinner, inputClass } from "../components/ui";
import { addonTitle, applyPreset, deletePreset, flightChoices, isOn, keepForFlight, loadAddons, openAddon, removeBroken, renamePreset, savePreset, setAlways, setCommunity, switchAddons, useAddons, type Addon, type AddonsState, type FlightChoices, type PresetMode } from "../lib/addons";
import { useExtended } from "../lib/prefs";
import { useScenery } from "../lib/scenery";
import { useAddressed } from "../lib/useAddressed";
import { Page } from "../shell/Page";
import "./addons.css";
import { Segmented, Toggle } from "./settings/controls";

type Show = "aircraft" | "scenery" | "other" | "presets" | "livery" | "folders" | "check";
const SHOWS: readonly Show[] = ["aircraft", "scenery", "other", "presets", "livery", "folders", "check"];
type Filter = "all" | "on" | "off";
const small = "press rounded-full bg-panel-3 px-3 py-1 text-[12px] text-text hover:bg-[var(--primary-hover)] disabled:opacity-40";
const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one.replace(/y$/, "ie")}s`}`;

function AddonRow({ a, s, busy, extended, name }: { a: Addon; s: AddonsState; busy: boolean; extended: boolean; name?: string }) {
  const on = isOn(a, s);
  const always = s.always.includes(a.path);
  return (
    <li className="flex items-center gap-3 py-2.5">
      <button onClick={() => void openAddon(a.path)} title={`${a.name}\nOpen the folder`} className="min-w-0 flex-1 text-left hover:text-accent">
        <span className="block truncate text-body">{name ?? addonTitle(a)}</span>
        <span className="block truncate text-[12px] text-muted">
          {[name && addonTitle(a), a.creator, extended && a.version].filter(Boolean).join(", ") || a.name}
          {a.noLayout && <span className="text-warn">, no layout.json, so the simulator does not load it</span>}
        </span>
      </button>
      {a.library ? (
        <>
          {extended && (
            <button
              onClick={() => void setAlways([a.path], !always)}
              aria-pressed={always}
              aria-label={`Always on: ${addonTitle(a)}`}
              title="Stays on in every preset"
              className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${always ? "bg-accent text-accent-ink" : "text-muted hover:bg-panel-3 hover:text-text"}`}
            >
              Always
            </button>
          )}
          <Toggle checked={on} disabled={busy} onChange={(v) => void switchAddons(v ? [a.path] : [], v ? [] : [a.path])} label={addonTitle(a)} />
        </>
      ) : (
        <span className="shrink-0 text-[12px] text-muted" title="It is not in a library folder, so Kronos Flight leaves it alone">
          Not in your library
        </span>
      )}
    </li>
  );
}

/** Add-ons under a heading, with how many are on. */
function Rows({ title, list, children, ...row }: { title?: ReactNode; list: Addon[]; children?: ReactNode; s: AddonsState; busy: boolean; extended: boolean; nameOf?: (a: Addon) => string | undefined }) {
  const { nameOf, ...rest } = row;
  if (!list.length) return null;
  return (
    <section>
      {title && (
        <h3>
          {title} <span>{list.filter((a) => isOn(a, row.s)).length} of {list.length} on</span>
          {children}
        </h3>
      )}
      <ul className="addon-rows">
        {list.map((a) => (
          <AddonRow key={a.path} a={a} name={nameOf?.(a)} {...rest} />
        ))}
      </ul>
    </section>
  );
}

/** The aircraft standing on the line under it, all at the same scale of the picture. */
function PlanePicture({ path, name }: { path: string | null; name: string }) {
  const p = usePicture(path);
  if (!p) return p === null ? <span>{name}</span> : null;
  if (!p.cutout) return <img src={p.url} alt="" className="is-photo" />;
  const { left, right, top, bottom } = p.box;
  const width = Math.min(100 / (right - left), (100 * p.ratio) / (2.5 * (bottom - top)));
  return <img src={p.url} alt="" style={{ width: `${width}%`, left: `${50 - (width * (left + right)) / 2}%`, transform: `translateY(${(1 - bottom) * 100}%)` }} />;
}

const imageOf = (f: Fleet) => {
  const paints = f.types.flatMap((t) => t.paints);
  return paints.find((p) => p.airline && p.options[0]?.image)?.options[0]!.image ?? paints.find((p) => p.options[0]?.image)?.options[0]!.image ?? f.types.flatMap((t) => t.planes).find((p) => p.image)?.image ?? null;
};

/** The pilot's fleet, by maker, with a switch for each aircraft and everything that belongs to it. */
function Hangar({ all, s, busy, extended }: { all: [Fleet, Parts][]; s: AddonsState; busy: boolean; extended: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const makers = [...new Set(all.map(([f]) => f.maker))];
  return makers.map((maker) => (
    <section key={maker}>
      <h3 className="mb-3">{maker}</h3>
      <div className="hangar">
        {all
          .filter(([f]) => f.maker === maker)
          .map(([f, parts]) => {
            const shown = open === f.name;
            const liveries = f.types.reduce((n, t) => n + t.paints.length, 0);
            const toggle = () => setOpen(shown ? null : f.name);
            return (
              <Fragment key={f.name}>
                <div className={`hangar-plane ${parts.on ? "" : "is-off"}`}>
                  <button className="hangar-pic" onClick={toggle} tabIndex={-1} aria-hidden>
                    <PlanePicture path={imageOf(f)} name={f.name} />
                  </button>
                  <div className="hangar-about">
                    <button onClick={toggle} aria-expanded={shown} title={f.name}>
                      <b>{f.name}</b>
                      <small>
                        {parts.on ? "On" : "Off"}, {count(liveries, "livery")}
                      </small>
                    </button>
                    {parts.own ? (
                      <Toggle checked={parts.on} disabled={busy} onChange={(v) => void switchFleet(f, parts, v)} label={`${f.name} in your Community folder`} />
                    ) : (
                      <small title="It is not in a library folder, so Kronos Flight leaves it alone">Not in your library</small>
                    )}
                  </div>
                </div>
                {shown && (
                  <div className="hangar-parts fade-enter">
                    <Rows title={f.name} list={parts.aircraft} s={s} busy={busy} extended={extended} />
                    <Rows title="Liveries" list={parts.liveries} s={s} busy={busy} extended={extended} />
                  </div>
                )}
              </Fragment>
            );
          })}
      </div>
    </section>
  ));
}

function Presets({ s, busy, onApply }: { s: AddonsState; busy: boolean; onApply: (name: string, mode: PresetMode) => void }) {
  const [name, setName] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [rename, setRename] = useState<string | null>(null);
  const names = Object.keys(s.presets);
  const titles = useMemo(() => new Map(s.addons.map((a) => [a.path.toLowerCase(), addonTitle(a)])), [s.addons]);
  const save = async () => {
    const n = name.trim();
    if (!n || (n in s.presets && !(await askConfirm({ title: `Replace ${n}?`, message: "The preset will hold the add-ons that are on now.", confirm: "Replace" })))) return;
    if (await savePreset(n)) setName("");
  };
  return (
    <section className="max-w-[760px]">
      <p className="mb-4 text-[15px] text-muted">A preset is a set of add-ons, for one kind of flying. Use it, and those are on and the rest is off.</p>
      <div className="divide-y divide-hair border-y border-hair">
        {names.map((n) => (
          <div key={n} className="py-3">
            <div className="flex items-center gap-3">
              <button onClick={() => (setOpen(open === n ? null : n), setRename(null))} aria-expanded={open === n} className="min-w-0 flex-1 text-left hover:text-accent">
                <span className="block truncate text-[17px] font-medium">{n}</span>
                <span className="block text-[13px] text-muted">{count(s.presets[n]!.length, "add-on")}</span>
              </button>
              <Button variant="secondary" disabled={busy} onClick={() => onApply(n, "only")}>
                Use
              </Button>
            </div>
            {open === n && (
              <div className="fade-enter mt-3">
                <p className="mb-3 text-[13px] leading-relaxed text-muted">{s.presets[n]!.map((p) => titles.get(p.toLowerCase()) ?? p.split("\\").pop()).join(", ") || "Nothing in it."}</p>
                <div className="flex flex-wrap gap-1.5">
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
              </div>
            )}
          </div>
        ))}
        <form className="flex gap-2 py-4" onSubmit={(e) => (e.preventDefault(), void save())}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Save what is on now as…" aria-label="Name of a new preset" className={inputClass} />
          <Button type="submit" variant="secondary" disabled={!name.trim() || busy}>Save</Button>
        </form>
      </div>
    </section>
  );
}

/** Every add-on of the pilot by what it is: on or off in the simulator, in presets, and what needs a look. */
export function AddonsPage() {
  const { state: s, busy, error } = useAddons();
  const scenery = useScenery();
  const extended = useExtended();
  const [show] = useAddressed<Show>("show", SHOWS);
  const [filter, setFilter] = useState<Filter>("all");
  const [find, setFind] = useState("");
  const [undo, setUndo] = useState<string[] | null>(null);
  const [choices, setChoices] = useState<FlightChoices | null | undefined>();
  const q = find.trim().toLowerCase();
  useEffect(() => {
    void loadAddons();
    // Without the aircraft themselves their add-ons are a plain list.
    void flightChoices().then(setChoices, () => setChoices(null));
    return dropPictures;
  }, []);

  const airportOf = useMemo(() => {
    const by = new Map<string, { ident: string; name: string; country: string }>();
    for (const a of scenery.airports.values())
      for (const p of a.sceneries) if (!by.has(p.path.toLowerCase())) by.set(p.path.toLowerCase(), { ident: a.airport.ident, name: a.airport.municipality || a.airport.name, country: countryName(a.airport.iso_country ?? "") || "Other" });
    return by;
  }, [scenery.airports]);

  // Airports with more than one scenery on: they get in each other's way.
  const double = useMemo(() => {
    if (!s) return [];
    const byPath = new Map(s.addons.map((a) => [a.path.toLowerCase(), a]));
    return [...scenery.airports.values()]
      .map((a) => ({ airport: a.airport, on: a.sceneries.map((p) => byPath.get(p.path.toLowerCase())).filter((x): x is Addon => Boolean(x && isOn(x, s))) }))
      .filter((a) => a.on.length > 1)
      .sort((a, b) => a.airport.ident.localeCompare(b.airport.ident));
  }, [s, scenery.airports]);

  const fleet = useMemo(() => (s && choices ? fleets(choices, s.addons).map((f): [Fleet, Parts] => [f, partsOf(f, choices, s)]) : []), [s, choices]);

  const fits = (a: Addon) => {
    if (filter !== "all" && isOn(a, s!) !== (filter === "on")) return false;
    const at = airportOf.get(a.path.toLowerCase());
    return !q || `${addonTitle(a)} ${a.name} ${a.creator} ${a.group} ${at ? `${at.ident} ${at.name} ${at.country}` : ""}`.toLowerCase().includes(q);
  };
  const byName = (list: Addon[]) => [...list].sort((x, y) => addonTitle(x).localeCompare(addonTitle(y)));
  /** Under a heading each, in order; what belongs nowhere last. */
  const grouped = (list: Addon[], of: (a: Addon) => string, rest: string) => {
    const by = new Map<string, Addon[]>();
    for (const a of byName(list)) by.set(of(a) || rest, [...(by.get(of(a) || rest) ?? []), a]);
    return [...by].sort(([a], [b]) => Number(a === rest) - Number(b === rest) || a.localeCompare(b));
  };

  const addons = s?.addons ?? [];
  const library = addons.filter((a) => a.library);
  const onPaths = () => library.filter((a) => isOn(a, s!)).map((a) => a.path);
  const apply = async (name: string, mode: PresetMode) => {
    const before = onPaths();
    if (await applyPreset(name, mode)) setUndo(before);
  };
  const goBack = async () => {
    const was = new Set(undo ?? []);
    if (await switchAddons([...was], library.filter((a) => isOn(a, s!) && !was.has(a.path)).map((a) => a.path))) setUndo(null);
  };

  if (scenery.communityOnly)
    return (
      <Page place title="Add-ons">
        <Empty title="Kronos Flight leaves your add-ons alone">
          You chose to only read your Community folder. To switch add-ons on and off here, choose the folder you keep them in.
          <Link to="/settings/scenery" className="press mx-auto mt-5 flex h-11 w-fit items-center rounded-full bg-solid px-6 text-[14px] font-medium text-[var(--on-solid)]">
            Choose your folder
          </Link>
        </Empty>
      </Page>
    );

  if (!s)
    return (
      <Page place title="Add-ons">
        {error ? <p role="alert" className="text-bad">{error}</p> : <Loading what="Looking through your add-ons" />}
      </Page>
    );

  const forFlight = addons.filter((a) => isOn(a, s) && !s.always.includes(a.path) && s.forFlight.some((f) => f.path === a.path));
  const noLayout = addons.filter((a) => a.noLayout);
  const wrong = double.length + (s.broken.length ? 1 : 0) + noLayout.length;
  const kinds = (kind: Addon["kind"]) => addons.filter((a) => a.kind === kind);
  const share = (list: Addon[]) => `${list.filter((a) => isOn(a, s)).length} of ${list.length}`;
  const inFleet = new Set(fleet.flatMap(([, p]) => [...p.aircraft, ...p.liveries]).map((a) => a.path));
  const planes = fleet.length ? `${fleet.filter(([, p]) => p.on).length} of ${fleet.length}` : share(kinds("aircraft"));
  const nav: [Show, string, string][] = [
    ["aircraft", "Aircraft", planes],
    ...(extended ? ([["livery", "Liveries", share(kinds("livery"))]] as [Show, string, string][]) : []),
    ["scenery", "Sceneries", share(kinds("scenery"))],
    ["other", "Tools and other", share(kinds("other"))],
    ["presets", "Presets", String(Object.keys(s.presets).length)],
    ...(extended ? ([["folders", "By folder", share(library)]] as [Show, string, string][]) : []),
    ...(wrong || show === "check" ? ([["check", "Needs a look", String(wrong)]] as [Show, string, string][]) : []),
  ];

  const row = { s, busy, extended };
  const sceneryName = (a: Addon) => {
    const at = airportOf.get(a.path.toLowerCase());
    return at && `${at.name} ${at.ident}`;
  };
  const country = (a: Addon) => airportOf.get(a.path.toLowerCase())?.country ?? "";
  const planeOf = (a: Addon) => fleet.find(([, p]) => p.liveries.includes(a))?.[0].name ?? "";
  const lists: Record<Exclude<Show, "presets" | "check">, [string, Addon[]][]> = {
    aircraft: q || !fleet.length ? grouped(kinds("aircraft").filter(fits), (a) => a.creator, "Other makers") : [["More aircraft add-ons", byName(kinds("aircraft").filter((a) => !inFleet.has(a.path) && fits(a)))]],
    livery: grouped(kinds("livery").filter(fits), planeOf, "For other aircraft"),
    scenery: grouped(kinds("scenery").filter(fits), country, "Without an airport"),
    other: grouped(kinds("other").filter(fits), (a) => (a.library ? a.group.split("/")[0]! : "Not in your library"), "Loose in your library"),
    folders: grouped(addons.filter(fits), (a) => (a.library ? a.group.replaceAll("/", " › ") || "Library" : ""), "In Community, not in your library"),
  };
  // Looking for something: wherever it is.
  const found: [string, Addon[]][] = q
    ? (
        [
          ["Aircraft", kinds("aircraft")],
          ["Liveries", kinds("livery")],
          ["Sceneries", kinds("scenery")],
          ["Tools and other", kinds("other")],
        ] as [string, Addon[]][]
      ).map(([t, list]) => [t, byName(list.filter(fits))])
    : [];
  const listed = q ? found : show === "presets" || show === "check" ? [] : lists[show];
  const shown = listed.flatMap(([, list]) => list).filter((a) => a.library);
  const hangar = show === "aircraft" && !q ? fleet.filter(([, p]) => filter === "all" || p.on === (filter === "on")) : [];
  const waiting = show === "aircraft" && choices === undefined;

  return (
    <Page
      place
      title="Add-ons"
      subtitle={
        <span role="status">
          {onPaths().length} of {library.length} add-ons on{busy && ", working…"}
        </span>
      }
      actions={
        <Link to="/settings/scenery" className="press rounded-full bg-panel-2 px-4 py-2 text-[14px] hover:bg-panel-3">
          Folders
        </Link>
      }
    >
      <div className="addons">
        <nav aria-label="Kinds of add-ons">
          <ul>
            {nav.map(([id, label, n]) => (
              <li key={id}>
                <Link to={id === "aircraft" ? "/addons" : `/addons?show=${id}`} replace onClick={() => setFind("")} aria-current={show === id && !q ? "page" : undefined} className={id === "check" && wrong ? "is-warn" : undefined}>
                  <span>{label}</span> <span>{n}</span>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0">
          {error && <p role="alert" className="mb-4 rounded-lg bg-bad/10 px-4 py-2.5 text-[13px] text-bad">{error}</p>}
          {s.simRuns && <p className="mb-4 rounded-lg bg-warn/10 px-4 py-2.5 text-[13px] text-warn">The simulator is running. It only sees changes after a restart.</p>}
          {forFlight.length > 0 && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-panel-2 px-4 py-3 text-[14px]">
              <span className="min-w-0 flex-1 basis-[260px]">
                {count(forFlight.length, "add-on")} for your flight
                <span className="mt-0.5 block text-[13px] text-muted">
                  {forFlight.slice(0, 3).map(addonTitle).join(", ")}
                  {forFlight.length > 3 && ` and ${forFlight.length - 3} more`}. Off again when the simulator closes.
                </span>
              </span>
              <Button variant="secondary" disabled={busy} onClick={() => void keepForFlight()}>
                Keep on
              </Button>
            </div>
          )}
          {s.failed.length > 0 && (
            <ul role="alert" className="mb-4 rounded-lg bg-bad/10 px-4 py-2.5 text-[13px] text-bad">
              {s.failed.map((f) => (
                <li key={f.name}>{f.name}: {f.reason}</li>
              ))}
            </ul>
          )}
          {undo && (
            <div className="mb-4 flex items-center justify-between gap-2 rounded-lg bg-panel-2 px-4 py-2.5 text-[13px]">
              <span>The preset is on.</span>
              <button className={small} disabled={busy} onClick={() => void goBack()}>Undo</button>
            </div>
          )}

          <div className="addons-find">
            <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Name, maker, airport or folder" aria-label="Search your add-ons" className={inputClass} />
            <Segmented
              label="Which add-ons"
              value={filter}
              onChange={setFilter}
              options={[
                ["all", "All"],
                ["on", "On"],
                ["off", "Off"],
              ]}
            />
            {extended && shown.length > 0 && (
              <span className="flex items-center gap-1.5">
                <button className={small} disabled={busy} onClick={() => void switchAddons(shown.map((a) => a.path), [])} title={`Switch on what is in the lists below: ${count(shown.length, "add-on")}`}>All on</button>
                <button className={small} disabled={busy} onClick={() => void switchAddons([], shown.filter((a) => !s.always.includes(a.path)).map((a) => a.path))}>All off</button>
              </span>
            )}
            {s.communities.length > 1 && (
              <label className="flex items-center gap-2 text-[13px] text-muted">
                In
                <select value={s.community ?? ""} onChange={(e) => void setCommunity(e.target.value)} className="max-w-[260px] rounded-full bg-panel-3 px-3 py-1.5 text-text" aria-label="Switch add-ons on in">
                  {s.communities.map((c) => (
                    <option key={c.path} value={c.path} title={c.path}>
                      {[c.sim, c.path.split("\\").pop()].filter(Boolean).join(", ")}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {!q && show === "presets" && <Presets s={s} busy={busy} onApply={(n, m) => void apply(n, m)} />}

          {!q && show === "check" && (
            <>
              {!wrong && <Empty title="Everything is in order" />}
              {s.broken.length > 0 && (
                <section className="max-w-[760px]">
                  <h3>Broken links</h3>
                  <p className="text-[14px] text-muted">These lead to a folder that is not there. Is it on a drive that is not connected? Then leave them.</p>
                  <ul className="my-3 divide-y divide-hair border-y border-hair text-body">
                    {s.broken.map((b) => (
                      <li key={b.path} className="truncate py-2" title={b.target}>{b.name}</li>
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
                </section>
              )}
              {double.length > 0 && (
                <section>
                  <h3>More than one scenery on</h3>
                  <p className="mb-3 text-[14px] text-muted">Two sceneries of one airport get in each other's way. Leave the one you want to see.</p>
                  {double.map((d) => (
                    <div key={d.airport.ident} className="mb-5">
                      <div className="mb-1 text-body font-medium">
                        {d.airport.municipality || d.airport.name} <span className="text-muted">{d.airport.ident}</span>
                      </div>
                      <ul className="addon-rows">
                        {d.on.map((a) => (
                          <AddonRow key={a.path} a={a} {...row} />
                        ))}
                      </ul>
                    </div>
                  ))}
                </section>
              )}
              <Rows title="Not complete" list={byName(noLayout)} {...row} />
            </>
          )}

          {waiting ? <Spinner /> : hangar.length > 0 && <Hangar all={hangar} {...row} />}
          {listed.map(([title, list]) => (
            <Rows key={title} title={title} list={list} {...row} nameOf={!q && show === "scenery" ? sceneryName : undefined}>
              {extended && !q && show === "folders" && list.some((a) => a.library) && (
                <span className="ml-auto">
                  <Toggle
                    checked={list.filter((a) => a.library).every((a) => isOn(a, s))}
                    disabled={busy}
                    onChange={(v) => {
                      const own = list.filter((a) => a.library).map((a) => a.path);
                      void switchAddons(v ? own : [], v ? [] : own);
                    }}
                    label={`Everything in ${title}`}
                  />
                </span>
              )}
            </Rows>
          ))}
          {!waiting && show !== "presets" && show !== "check" && !hangar.length && !listed.some(([, list]) => list.length) && (
            <Empty title={addons.length ? "Nothing matches" : "No add-ons found"}>
              {addons.length ? "Try another word, or show all your add-ons." : "Add the folder you keep your add-ons in under Folders."}
            </Empty>
          )}
        </div>
      </div>
    </Page>
  );
}
