import { useState } from "react";
import { atisFacts, useAirportAtc, type Atis } from "../lib/atis";
import { timeAgo } from "../lib/format";

const NET_CLASS = { VATSIM: "text-[var(--t-vatsim)]", IVAO: "text-[var(--t-ivao)]" } as const;

function Fact({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div className="rounded-md bg-panel-3 px-2 py-1">
      <div className="text-[10px] uppercase tracking-wide text-muted">{label}</div>
      <div className="tabular text-[12px] text-text">{value}</div>
    </div>
  );
}

/** "EHAM_A_ATIS" → "Arrival", "EHAM_D_ATIS" → "Departure". */
const kind = (a: Atis) => (/_A_ATIS$/i.test(a.callsign) ? "Arrival" : /_D_ATIS$/i.test(a.callsign) ? "Departure" : null);

/** Online ATIS (with the key facts picked out) and controllers at an airport. */
export function AtisCard({ icao }: { icao: string }) {
  const { atis, controllers, loading } = useAirportAtc(icao);
  const [pick, setPick] = useState(0);
  const [open, setOpen] = useState(false);
  if (loading) return null;
  if (!atis.length && !controllers.length) {
    return <p className="px-2 pb-2 text-[12px] text-muted">No ATIS or controllers online here on VATSIM or IVAO.</p>;
  }
  const a = atis[Math.min(pick, atis.length - 1)];
  const text = a ? a.lines.join(" ").replace(/\s+/g, " ").trim() : "";
  const f = a ? atisFacts(text) : null;

  return (
    <div className="tile mb-3 space-y-2.5 px-3 py-3">
      {a && (
        <>
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-accent/15 text-h2 font-semibold leading-none text-accent" aria-label={`Information ${a.letter ?? "unknown"}`}>
              {a.letter ?? "?"}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-body text-text">
                ATIS{kind(a) ? ` · ${kind(a)}` : ""}
                {a.frequency && <span className="tabular ml-2 text-muted">{a.frequency}</span>}
              </div>
              <div className="truncate text-[11px] text-muted">
                <span className={NET_CLASS[a.network]}>{a.network}</span> · {a.callsign}
                {a.updated ? ` · ${timeAgo(a.updated)}` : ""}
              </div>
            </div>
          </div>
          {atis.length > 1 && (
            <div className="flex flex-wrap gap-1" role="tablist" aria-label="ATIS">
              {atis.map((x, i) => (
                <button
                  key={`${x.network}-${x.callsign}`}
                  role="tab"
                  aria-selected={i === pick}
                  onClick={() => setPick(i)}
                  className={`press rounded-sm px-2.5 py-0.5 text-[11px] ${i === pick ? "bg-panel-3 text-text" : "text-muted hover:text-text"}`}
                >
                  {kind(x) ?? x.callsign} · {x.network}
                </button>
              ))}
            </div>
          )}
          {f && (f.wind || f.pressure || f.arrival || f.departure || f.inUse || f.tl) && (
            <div className="flex flex-wrap gap-1.5">
              <Fact label="Wind" value={f.wind} />
              <Fact label="Pressure" value={f.pressure} />
              <Fact label="Arrival rwy" value={f.arrival} />
              <Fact label="Departure rwy" value={f.departure} />
              <Fact label="Runway in use" value={f.inUse} />
              <Fact label="Trans. level" value={f.tl ? `FL${f.tl}` : null} />
            </div>
          )}
          {text && (
            <button onClick={() => setOpen((o) => !o)} className="block w-full text-left" aria-expanded={open}>
              <span className="block rounded-lg bg-panel-2 px-3 py-2">
                <span className={`selectable tabular block text-[12px] leading-relaxed text-text ${open ? "" : "line-clamp-2"}`}>{text}</span>
              </span>
              <span className="mt-1 block px-1 text-[11px] text-accent">{open ? "Show less" : "Full ATIS"}</span>
            </button>
          )}
        </>
      )}
      {controllers.length > 0 && (
        <div>
          <div className="label mb-1">Online ATC</div>
          <div className="flex flex-wrap gap-1.5">
            {controllers.map((c) => (
              <span key={`${c.network}-${c.callsign}`} className="rounded-md bg-panel-3 px-2 py-1 text-[12px]" title={[c.callsign, c.name, c.network].filter(Boolean).join(" · ")}>
                <span className="font-medium text-text">{c.position}</span>
                {c.frequency && <span className="tabular ml-1.5 text-muted">{c.frequency}</span>}
                <span className={`ml-1.5 text-[10px] ${NET_CLASS[c.network]}`}>{c.network === "VATSIM" ? "VAT" : "IVA"}</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
