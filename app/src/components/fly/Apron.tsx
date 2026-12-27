import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { prefersReducedMotion, useExtended } from "../../lib/prefs";
import { addonTitle, isOn, otherLiveries, planes, switchAddons, useAddons, type AddonsState, type FlightChoices } from "../../lib/addons";
import { Toggle } from "../../pages/settings/controls";
import { SearchIcon } from "../icons";
import { partsOf, switchFleet, typeNames, usePicture, type Fleet, type Paint, type PlaneType, type Version } from "./fleet";
import { Cutout } from "./Stage";

/** Lime under the chosen one; it glides there from the one before. */
function useMarker(chosen: string | undefined) {
  const list = useRef<HTMLElement>(null);
  const bar = useRef<HTMLSpanElement>(null);
  const place = () => {
    const at = list.current?.querySelector<HTMLElement>("[aria-pressed=true] > span");
    if (!bar.current) return;
    bar.current.style.opacity = at ? "1" : "0";
    if (!at) return;
    const [a, l] = [at.getBoundingClientRect(), list.current!.getBoundingClientRect()];
    bar.current.style.transform = `translate(${a.left - l.left}px, ${a.bottom - l.top + list.current!.scrollTop + 3}px) scaleX(${a.width / 100})`;
  };
  useLayoutEffect(place);
  // The names come in with a movement of their own: once more when they are there.
  useEffect(() => {
    const names = list.current?.getAnimations({ subtree: true }).filter((a) => a.effect?.getComputedTiming().endTime !== Infinity) ?? [];
    void Promise.allSettled(names.map((a) => a.finished)).then(place);
  }, []);
  useEffect(() => {
    list.current?.querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "nearest" });
  }, [chosen]);
  return { list, bar };
}

function PaintButton({ paint, image, chosen, on, onChoose }: { paint: Paint; image: string | null; chosen: boolean; on: boolean; onChoose: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const seen = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setNear(true), { rootMargin: "300px" });
    seen.observe(ref.current!);
    return () => seen.disconnect();
  }, []);
  // The one chosen (also the one from the flight plan) is always in view.
  useEffect(() => {
    if (chosen) ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [chosen]);
  const p = usePicture(image, near);
  return (
    <button ref={ref} onClick={onChoose} aria-pressed={chosen} title={[paint.name, paint.detail].filter(Boolean).join(", ")} className="fly-paint">
      <span className="fly-paint-picture">{p && (p.cutout ? <Cutout p={p} style={{ width: "100%" }} /> : <img src={p.url} alt="" draggable={false} />)}</span>
      <span>{paint.name}</span>
      <span>{paint.detail}</span>
      {!on && <em>Off</em>}
    </button>
  );
}

/** How many of the simulator's own aircraft a search shows: it knows thousands. */
const SHOWN = 40;
/** More liveries than this do not fit next to each other. */
const IN_A_ROW = 6;

/** Choose an aircraft: the fleet by maker on the left, its types above it, and its liveries along the ground. */
export function Apron({
  choices,
  addons,
  fleet,
  aircraft,
  fleetNow,
  type,
  paint,
  version,
  onAircraft,
  onVersion,
}: {
  choices: FlightChoices;
  addons: AddonsState;
  fleet: Fleet[];
  /** Its name for the simulator. */
  aircraft: string;
  fleetNow: Fleet | undefined;
  type: PlaneType | undefined;
  paint: Paint | undefined;
  version: Version | undefined;
  onAircraft: (title: string) => void;
  onVersion: (v: Version) => void;
}) {
  const extended = useExtended();
  const [find, setFind] = useState("");
  const [all, setAll] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const { list, bar } = useMarker(fleetNow?.name);
  // From the row to all of them and back: every livery moves to its new place.
  const places = useRef<Map<Element, DOMRect> | null>(null);
  const toggle = (open: boolean) => {
    if (open === all) return;
    if (!prefersReducedMotion()) places.current = new Map([...row.current!.querySelectorAll(".fly-paint")].map((el) => [el, el.getBoundingClientRect()]));
    setAll(open);
  };
  useLayoutEffect(() => {
    const was = places.current;
    places.current = null;
    if (!was || !row.current) return;
    let i = 0;
    for (const [el, a] of was) {
      const b = el.getBoundingClientRect();
      const seen = (r: DOMRect) => r.left < window.innerWidth && r.top < window.innerHeight && r.bottom > 0;
      if (!seen(a) && !seen(b)) continue;
      el.animate([{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)` }, { transform: "none" }], { duration: 520, delay: Math.min(i++ * 9, 160), easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" });
    }
  }, [all]);
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  // Also by airline or registration: that is how a pilot remembers one.
  const text = (f: Fleet, t: PlaneType, p?: Paint) => `${f.maker} ${f.name} ${t.name} ${p ? `${p.name} ${p.detail}` : ""}`;
  const own = fleet.filter((f) => !words.length || f.types.some((t) => fits(text(f, t)) || t.paints.some((p) => fits(text(f, t, p)))));
  const makers = [...new Set(own.map((f) => f.maker))];
  const builtIn = useMemo(() => planes(choices).filter((p) => !p.own), [choices]);
  const others = words.length ? builtIn.filter((p) => fits(p.title)) : [];
  const unnamed = useMemo(() => otherLiveries(choices, aircraft), [choices, aircraft]);

  // What is in the Community folder, and switching it.
  const { error } = useAddons();
  const parts = useMemo(() => new Map(fleet.map((f) => [f, partsOf(f, choices, addons)])), [fleet, choices, addons]);
  const on = fleet.filter((f) => parts.get(f)?.on).length;
  const [switching, setSwitching] = useState<string | null>(null);
  const turn = async (what: string, work: Promise<unknown>) => {
    setSwitching(what);
    await work;
    setSwitching(null);
  };
  const byPath = useMemo(() => new Map(addons.addons.map((a) => [a.path, a])), [addons]);
  const has = (v: Version | undefined) => {
    const a = v && byPath.get(v.addon);
    return !a || isOn(a, addons);
  };
  const now = fleetNow && parts.get(fleetNow);
  const livery = version && byPath.get(version.addon);
  const apart = livery && now && !now.aircraft.includes(livery) ? livery : undefined;
  const wrong = error ?? (addons.failed[0] ? `${addons.failed[0].name}: ${addons.failed[0].reason}` : null);

  const choose = (f: Fleet) => {
    for (const t of f.types) {
      const p = words.length && !fits(f.name) ? t.paints.find((x) => fits(text(f, t, x))) : undefined;
      if (p) return onVersion(p.options[0]!);
    }
    onAircraft(f.name);
  };
  const groups: [string, Paint[]][] = [
    ["Airlines and operators", type?.paints.filter((p) => p.airline) ?? []],
    ["House and plain colours", type?.paints.filter((p) => !p.airline) ?? []],
  ];
  const filled = groups.filter(([, list]) => list.length);
  const names = fleetNow ? typeNames(fleetNow.types) : [];
  return (
    <>
      <nav ref={list} className="fly-fleet scroll-thin" aria-label="Your aircraft">
        <span ref={bar} className="fly-marker" aria-hidden />
        <label className="fly-search">
          <SearchIcon width={16} height={16} aria-hidden />
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Aircraft, airline, registration" aria-label="Find an aircraft" />
        </label>
        {fleet.length > 0 && (
          <p className="fly-count" role="status">
            {on} of {fleet.length} {on === 1 ? "is" : "are"} on in your Community folder.
            {addons.simRuns && " MSFS sees a change after a restart."}
          </p>
        )}
        {wrong && <p role="alert">{wrong}</p>}
        {makers.map((maker) => (
          <section key={maker}>
            <h3>{maker}</h3>
            <ul>
              {own
                .filter((f) => f.maker === maker)
                .map((f) => {
                  const p = parts.get(f)!;
                  return (
                    <li key={f.name} className={p.on ? "is-on" : ""}>
                      <button aria-pressed={f === fleetNow} onClick={() => (toggle(false), choose(f))}><span>{f.name}</span></button>
                      {p.own ? <Toggle checked={p.on} disabled={switching === f.name} onChange={(v) => void turn(f.name, switchFleet(f, p, v))} label={`${f.name} in your Community folder`} /> : <small>On</small>}
                    </li>
                  );
                })}
            </ul>
          </section>
        ))}
        {others.length > 0 && (
          <section className="fly-others">
            <h3>In the simulator itself</h3>
            <ul>
              {others.slice(0, SHOWN).map((p) => (
                <li key={p.title}>
                  <button aria-pressed={p.title === aircraft} onClick={() => onVersion({ aircraft: p.title, livery: "", tail: "", image: null, label: "", addon: "" })}><span>{p.title}</span></button>
                </li>
              ))}
            </ul>
            {others.length > SHOWN && <p>{others.length - SHOWN} more. Type more of the name.</p>}
          </section>
        )}
        {words.length > 0 && !own.length && !others.length && <p>{builtIn.length ? "Nothing found with these words." : "Not in your add-ons. The simulator's own aircraft can be found here once it has run with Kronos Flight open."}</p>}
        {!words.length && !fleet.length && <p>None of your add-ons is an aircraft. Find one of the simulator's own above.</p>}
      </nav>

      {fleetNow && type && (
        <div className="fly-types">
          {fleetNow.types.length > 1 && (
            <div role="group" aria-label="Type">
              {fleetNow.types.map((t, i) => (
                <button
                  key={t.name}
                  aria-pressed={t === type}
                  onClick={() => {
                    // The same livery on the other type, when it has one.
                    const same = t.paints.find((p) => p.name === paint?.name) ?? t.paints[0]!;
                    onVersion(same.options[0]!);
                  }}
                >
                  {names[i]}
                </button>
              ))}
            </div>
          )}
          {extended && paint && paint.options.length > 1 && (
            <select aria-label="Version" value={version?.aircraft} onChange={(e) => onVersion(paint.options.find((o) => o.aircraft === e.target.value)!)}>
              {paint.options.map((o) => (
                <option key={o.aircraft} value={o.aircraft}>{o.label}</option>
              ))}
            </select>
          )}
          {now && (
            <div className="fly-parts" role="group" aria-label="In your Community folder">
              <span>In your Community folder</span>
              {now.own ? (
                <label>Aircraft <Toggle checked={now.on} disabled={switching === fleetNow.name} onChange={(v) => void turn(fleetNow.name, switchFleet(fleetNow, now, v))} label="This aircraft" /></label>
              ) : (
                <span>Aircraft on</span>
              )}
              {apart?.library && (
                <label title={addonTitle(apart)}>Livery <Toggle checked={isOn(apart, addons)} disabled={switching === apart.path} onChange={(v) => void turn(apart.path, switchAddons(v ? [apart.path] : [], v ? [] : [apart.path]))} label="This livery" /></label>
              )}
              {(!now.on || !has(version)) && <span>Start switches it on for you.</span>}
            </div>
          )}
        </div>
      )}

      {((type?.paints.length ?? 0) > 1 || unnamed > 0) && (
        <div className={`fly-paints ${all ? "is-open" : ""}`}>
          <div
            ref={row}
            className="fly-paint-row scroll-thin"
            onWheel={(e) => {
              if (!all && !e.deltaX) row.current!.scrollLeft += e.deltaY;
            }}
          >
            {(type?.paints.length ?? 0) > 1 &&
              filled.map(([name, list]) => (
                <section key={`${fleetNow?.name} ${type?.name} ${name}`} aria-label={name}>
                  <h3>{name}</h3>
                  <div>
                    {list.map((p) => (
                      <PaintButton
                        key={p.key}
                        paint={p}
                        image={(p.options.find((o) => o.aircraft === aircraft) ?? p.options[0]!).image}
                        chosen={p === paint}
                        on={has(p.options.find((o) => o.aircraft === aircraft) ?? p.options[0])}
                        onChoose={() => (toggle(false), onVersion(p.options.find((o) => o.aircraft === aircraft) ?? p.options[0]!))}
                      />
                    ))}
                  </div>
                </section>
              ))}
            {unnamed > 0 && <p>{unnamed} more {unnamed === 1 ? "livery" : "liveries"} of the simulator itself can only be chosen in its own menu.</p>}
          </div>
          {(type?.paints.length ?? 0) > IN_A_ROW && (
            <button className="fly-all" aria-expanded={all} onClick={() => toggle(!all)}>{all ? "Show fewer" : `Show all ${type!.paints.length}`}</button>
          )}
        </div>
      )}
    </>
  );
}
