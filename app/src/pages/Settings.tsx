import { useEffect, useRef } from "react";
import { NavLink, useParams } from "react-router";
import { Panel, PanelStack } from "../shell/Panel";
import { AboutPane } from "./settings/AboutPane";
import { AccountPane } from "./settings/AccountPane";
import { AppearancePane } from "./settings/AppearancePane";
import { ConnectionsPane } from "./settings/ConnectionsPane";
import { DataPane } from "./settings/DataPane";
import { PreferencesPane } from "./settings/PreferencesPane";
import { PrinterPane } from "./settings/PrinterPane";
import { SceneryPane } from "./settings/SceneryPane";
import { SimulatorPane } from "./settings/SimulatorPane";

const SECTIONS = [
  { id: "account", label: "Account", hint: "Profile, email, password", pane: AccountPane },
  { id: "preferences", label: "Preferences", hint: "Units, time, map, privacy", pane: PreferencesPane },
  { id: "appearance", label: "Appearance", hint: "Colour, map style, motion", pane: AppearancePane },
  { id: "connections", label: "Connections", hint: "SimBrief, VATSIM, IVAO…", pane: ConnectionsPane },
  { id: "simulator", label: "Simulator", hint: "Connection, screenshots", pane: SimulatorPane },
  { id: "scenery", label: "Scenery", hint: "Folders, gold airports", pane: SceneryPane },
  { id: "printer", label: "Printer", hint: "Flight papers, Stream Deck", pane: PrinterPane },
  { id: "data", label: "Data", hint: "Import and export", pane: DataPane },
  { id: "about", label: "About", hint: "Version, updates, credits", pane: AboutPane },
] as const;

/** Settings: a list of sections on the left (tabs on a phone), the chosen one on the right. */
export function Settings() {
  const { section } = useParams();
  const current = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];
  const Pane = current.pane;
  const nav = useRef<HTMLUListElement>(null);
  // On a phone the sections are a scrolling row of tabs: keep the chosen one in view.
  useEffect(() => {
    const list = nav.current;
    const el = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (list && el && list.scrollWidth > list.clientWidth) list.scrollTo({ left: el.offsetLeft - (list.clientWidth - el.offsetWidth) / 2, behavior: "smooth" });
  }, [current.id]);
  return (
    <PanelStack>
      <Panel eyebrow="Settings" title={current.label} width="w-[860px]" className="min-h-0">
        <div className="flex gap-5 pt-1 max-md:flex-col max-md:gap-3">
          <nav aria-label="Settings sections" className="sticky top-0 z-10 w-52 shrink-0 self-start max-md:static max-md:-mx-3 max-md:w-auto max-md:self-stretch">
            <ul ref={nav} className="relative space-y-0.5 max-md:flex max-md:gap-1 max-md:space-y-0 max-md:overflow-x-auto max-md:px-3 max-md:pb-1 [&::-webkit-scrollbar]:hidden">
              {SECTIONS.map((s) => (
                <li key={s.id} className="max-md:shrink-0">
                  <NavLink
                    to={`/settings/${s.id}`}
                    className={() =>
                      `block rounded-2xl px-4 py-2 transition-colors max-md:rounded-full max-md:py-1.5 ${
                        s.id === current.id ? "bg-solid text-solid-ink [&_span]:!text-current" : "text-text hover:bg-panel-2"
                      }`
                    }
                    aria-current={s.id === current.id ? "page" : undefined}
                  >
                    <span className="block text-body">{s.label}</span>
                    <span className="block text-[11px] text-muted max-md:hidden">{s.hint}</span>
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <div className="min-w-0 flex-1 pb-2">
            <Pane />
          </div>
        </div>
      </Panel>
    </PanelStack>
  );
}
