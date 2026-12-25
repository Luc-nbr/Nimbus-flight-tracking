import { useMemo, useState } from "react";
import { Link } from "react-router";
import { GoldMark, SceneryRow, ScenerySummary } from "../components/Scenery";
import { Empty, inputClass } from "../components/ui";
import { sceneryTitle, useScenery, type AirportScenery } from "../lib/scenery";
import { GoldAirportsLayer } from "../map/AirportsLayer";
import { Panel, PanelStack } from "../shell/Panel";

type Filter = "all" | "active" | "library";
const FILTERS: [Filter, string][] = [
  ["all", "All"],
  ["active", "In the simulator"],
  ["library", "Not linked"],
];

const countryName = (() => {
  try {
    const en = new Intl.DisplayNames(["en"], { type: "region" });
    return (code: string | null) => (code ? (en.of(code) ?? code) : "Other");
  } catch {
    return (code: string | null) => code ?? "Other";
  }
})();

/** Every scenery installed on this PC, per country and airport, with the same airports in gold on the map. */
export function SceneryPage() {
  const s = useScenery();
  const [filter, setFilter] = useState<Filter>("all");
  const [find, setFind] = useState("");
  const q = find.trim().toLowerCase();

  const countries = useMemo(() => {
    const by = new Map<string, AirportScenery[]>();
    for (const a of s.airports.values()) {
      if (filter !== "all" && a.active !== (filter === "active")) continue;
      const country = countryName(a.airport.iso_country);
      const text = [a.airport.ident, a.airport.iata_code, a.airport.name, a.airport.municipality, country, ...a.sceneries.flatMap((p) => [sceneryTitle(p), p.creator])].join(" ").toLowerCase();
      if (q && !text.includes(q)) continue;
      by.set(country, [...(by.get(country) ?? []), a]);
    }
    return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, list]) => [name, list.sort((a, b) => a.airport.ident.localeCompare(b.airport.ident))] as const);
  }, [s.airports, filter, q]);
  const other = useMemo(
    () => s.other.filter((p) => (filter === "all" || p.active === (filter === "active")) && (!q || `${sceneryTitle(p)} ${p.creator}`.toLowerCase().includes(q))),
    [s.other, filter, q],
  );

  return (
    <>
      <GoldAirportsLayer always />
      <PanelStack>
        <Panel
          eyebrow="Installed on this PC"
          title="Your sceneries"
          width="w-[430px]"
          className="min-h-0"
          actions={
            <Link to="/settings/scenery" className="rounded-full bg-panel-2 px-3 py-1.5 text-[12px] text-muted hover:bg-panel-3 hover:text-text">
              Folders
            </Link>
          }
        >
          <ScenerySummary />
          {(s.airports.size > 0 || s.other.length > 0) && (
            <div className="mt-3 space-y-2">
              <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Airport, city, country or maker" aria-label="Search your sceneries" className={inputClass} />
              <div role="tablist" aria-label="Which sceneries" className="flex gap-1 bg-panel-2 p-1">
                {FILTERS.map(([id, label]) => (
                  <button key={id} role="tab" aria-selected={filter === id} onClick={() => setFilter(id)} className="flex-1 px-2 py-1 text-muted hover:text-text">
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {countries.map(([country, list]) => (
            <section key={country} className="mt-4">
              <h3 className="label mb-1.5 px-1">{country}</h3>
              <ul className="space-y-2">
                {list.map((a) => (
                  <li key={a.airport.ident} className="tile px-3.5 py-2.5">
                    <Link to={`/airports/${a.airport.ident}`} className="flex items-center gap-2.5 hover:text-accent">
                      <GoldMark active={a.active} />
                      <span className="min-w-0 flex-1 truncate text-body font-medium">{a.airport.municipality || a.airport.name}</span>
                      <span className="tabular text-[12px] text-muted">{[a.airport.ident, a.airport.iata_code].filter(Boolean).join(" / ")}</span>
                    </Link>
                    <ul className="mt-1 divide-y divide-hair">
                      {a.sceneries.map((p) => (
                        <SceneryRow key={p.path} p={p} />
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {other.length > 0 && (
            <section className="mt-4">
              <h3 className="label mb-1.5 px-1">Other sceneries, without an airport</h3>
              <ul className="tile divide-y divide-hair px-3.5">
                {other.map((p) => (
                  <SceneryRow key={p.path} p={p} />
                ))}
              </ul>
            </section>
          )}
          {s.ready && !s.scanning && !countries.length && !other.length && (
            <Empty title={q || filter !== "all" ? "Nothing matches" : "No sceneries found"}>
              {q || filter !== "all" ? "Try another word, or show all your sceneries." : "Choose the folders Kronos Flight looks in under Folders."}
            </Empty>
          )}
        </Panel>
      </PanelStack>
    </>
  );
}
