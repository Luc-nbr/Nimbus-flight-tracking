import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { Ground, Stand } from "../../lib/addons";
import { prefersReducedMotion } from "../../lib/prefs";
import { STAND_SIZES, standSize, type StandSize } from "../../lib/stands";
import { runwayEnds, type Place } from "./GroundPlan";

/** "Gates", and in it pier D with its numbers. */
interface Kind {
  name: string;
  piers: Pier[];
}
interface Pier {
  name: string;
  stands: { number: string; name: string; size?: StandSize }[];
}

const KINDS: [string, string[]][] = [
  ["Gates", ["gate"]],
  ["Stands", ["ramp", "dock"]],
  ["Cargo", ["cargo"]],
  ["Military", ["military"]],
];
/** Stands without a letter: "Parking 12". */
const LOOSE = "Other";
/** With more stands than this, looking for one by name is faster. */
const MANY = 40;

/** A place to leave an aircraft, not one for fuel trucks. */
export const isParking = (s: Stand) => KINDS.some(([, kinds]) => kinds.includes(s.kind));

export function arrange(stands: Stand[], sized: boolean): Kind[] {
  return KINDS.map(([name, kinds]) => {
    const piers = new Map<string, Map<string, { number: string; size?: StandSize }>>();
    for (const s of stands) {
      if (!kinds.includes(s.kind)) continue;
      const short = s.name.replace(/^(gate|parking|stand|ramp|dock)\b\s*/i, "").trim();
      const letter = /^[A-Z]{1,2}(?=\s*\d|$)/.exec(short)?.[0];
      const pier = letter ?? LOOSE;
      const list = piers.get(pier) ?? new Map<string, { number: string; size?: StandSize }>();
      list.set(s.name, { number: (letter ? short.slice(letter.length).trim() : short) || s.name, size: sized ? standSize(s) : undefined });
      piers.set(pier, list);
    }
    const order = (a: string, b: string) => Number(a === LOOSE) - Number(b === LOOSE) || a.localeCompare(b);
    return {
      name,
      piers: [...piers].sort(([a], [b]) => order(a, b)).map(([pier, list]) => ({ name: pier, stands: [...list].map(([full, s]) => ({ name: full, ...s })).sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true })) })),
    };
  }).filter((k) => k.piers.length);
}

/** One row of the table: the letter of the pier, then its numbers. Drawn again only when something in it changes. */
const Row = memo(function Row({ pier, kind, chosen, pointed, onChange, onPoint, onLook }: { pier: Pier; kind: string; chosen: string | null; pointed: string | null; onChange: (p: Place) => void; onPoint: (p: Place | null) => void; onLook: (names: string[]) => void }) {
  const loose = pier.name === LOOSE;
  return (
    <tr>
      <th scope="row">
        <button onClick={() => onLook(pier.stands.map((s) => s.name))} aria-label={`Show ${kind}${loose ? "" : ` ${pier.name}`} on the map`} title="Show on the map">
          {loose ? "" : pier.name}
        </button>
      </th>
      <td>
        {pier.stands.map((s) => {
          const place = { runway: false, name: s.name };
          return (
            <button
              key={s.name}
              data-stand={s.name}
              data-pointed={pointed === s.name || undefined}
              aria-pressed={chosen === s.name}
              aria-label={s.size ? `${s.name}, ${s.size.name}` : s.name}
              title={s.size && `${s.size.name}: ${s.size.like}`}
              onClick={() => onChange(place)}
              onPointerEnter={() => onPoint(place)}
              onPointerLeave={() => onPoint(null)}
            >
              {s.number}
              {s.size && <small>{s.size.short}</small>}
            </button>
          );
        })}
      </td>
    </tr>
  );
});

/**
 * Every place to start, as a table: a row for each pier. What the pointer is
 * on lights up on the plan too, and the other way round.
 */
export function Stands({ ground, stands, sized, only, onOnly, value, point, onChange, onPoint, onLook }: { ground: Ground; stands: Stand[]; /** How large they are is known. */ sized: boolean; /** Only the stands of this size. */ only: string | null; onOnly: (size: string | null) => void; value: Place | null; point: Place | null; onChange: (p: Place | null) => void; onPoint: (p: Place | null) => void; onLook: (names: string[]) => void }) {
  const kinds = useMemo(() => arrange(stands, sized), [stands, sized]);
  const sizes = useMemo(() => (sized ? STAND_SIZES.filter((z) => stands.some((s) => standSize(s) === z)) : []), [stands, sized]);
  const ends = useMemo(() => runwayEnds(ground).map((e) => e.name).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), [ground]);
  const [q, setQ] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => {
    const term = q.replace(/\s/g, "").toUpperCase();
    if (!term && !only) return kinds;
    const fits = (s: Pier["stands"][number]) => s.name.replace(/\s/g, "").toUpperCase().includes(term) && (!only || s.size?.name === only);
    return kinds.map((k) => ({ ...k, piers: k.piers.map((p) => ({ ...p, stands: p.stands.filter(fits) })).filter((p) => p.stands.length) })).filter((k) => k.piers.length);
  }, [kinds, q, only]);

  // Chosen on the plan: bring it into view here.
  useEffect(() => {
    if (value) list.current?.querySelector("[aria-pressed='true']")?.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }, [value]);

  const chosen = value && !value.runway ? value.name : null;
  const pointed = point && !point.runway ? point.name : null;
  // Of the one under the pointer, else of the one chosen.
  const about = sized ? stands.find((s) => s.name === (pointed ?? chosen)) : undefined;
  const size = about && standSize(about);
  const within = (p: Pier, name: string | null) => (name && p.stands.some((s) => s.name === name) ? name : null);
  return (
    <>
      {stands.length > 0 && (
        <p className="fly-how">{size ? <><b>{about!.name}: {size.name}</b><br />{size.like}</> : "Choose a gate in the table, or click a dot on the map."}</p>
      )}
      {sizes.length > 1 && (
        <div className="fly-sizes" role="group" aria-label="Stands for">
          <button aria-pressed={!only} onClick={() => onOnly(null)}>All</button>
          {sizes.map((z) => (
            <button key={z.name} aria-pressed={only === z.name} title={z.like} onClick={() => onOnly(only === z.name ? null : z.name)}>{z.name}</button>
          ))}
        </div>
      )}
      {stands.length > MANY && (
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            const first = shown[0]?.piers[0]?.stands[0];
            if (e.key === "Enter" && q.trim() && first) onChange({ runway: false, name: first.name });
          }}
          placeholder="Find a gate, for example B 12"
          aria-label="Find a gate"
          spellCheck={false}
        />
      )}
      <div ref={list} className="fly-stands scroll-thin">
        {!q && !only && <button aria-pressed={!value} onClick={() => onChange(null)} className="fly-any">Choose one for me</button>}
        {shown.map((k) => (
          <table key={k.name}>
            <caption>{k.name}</caption>
            <tbody>
              {k.piers.map((p) => (
                <Row key={p.name} pier={p} kind={k.name} chosen={within(p, chosen)} pointed={within(p, pointed)} onChange={onChange} onPoint={onPoint} onLook={onLook} />
              ))}
            </tbody>
          </table>
        ))}
        {q && !shown.length && <p>No {only ? `stand for ${only} ` : "gate or stand "}here is called "{q.trim()}".</p>}
        {!q && ends.length > 0 && (
          <table>
            <caption>On the runway</caption>
            <tbody>
              <tr>
                <th aria-hidden />
                <td>
                  {ends.map((name) => (
                    <button key={name} data-pointed={(point?.runway && point.name === name) || undefined} aria-pressed={Boolean(value?.runway) && value?.name === name} aria-label={`Runway ${name}`} onClick={() => onChange({ runway: true, name })} onPointerEnter={() => onPoint({ runway: true, name })} onPointerLeave={() => onPoint(null)}>{name}</button>
                  ))}
                </td>
              </tr>
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
