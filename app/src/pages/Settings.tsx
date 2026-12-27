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

/** Five subjects; each shows everything about it, so nothing is a menu deeper. Every part keeps its own address. */
const SECTIONS = [
  { label: "Account", hint: "Profile and SimBrief", parts: [{ id: "account", pane: AccountPane }, { id: "connections", pane: ConnectionsPane }] },
  { label: "Display", hint: "Colours, motion, units", parts: [{ id: "appearance", pane: AppearancePane }, { id: "preferences", pane: PreferencesPane }] },
  { label: "Simulator", hint: "Connection and folders", parts: [{ id: "simulator", pane: SimulatorPane }, { id: "scenery", pane: SceneryPane }] },
  { label: "Printer", hint: "Papers and Stream Deck", parts: [{ id: "printer", pane: PrinterPane }] },
  { label: "App and data", hint: "Updates and import", parts: [{ id: "about", pane: AboutPane }, { id: "data", pane: DataPane }] },
] as const;

/** Settings: a list of sections on the left (tabs on a phone), the chosen one on the right. */
export function Settings() {
  const { section } = useParams();
  const current = SECTIONS.find((s) => s.parts.some((p) => p.id === section)) ?? SECTIONS[0];
  const body = useRef<HTMLDivElement>(null);
  // An address of a part further down: go to it.
  useEffect(() => {
    const el = section && section !== current.parts[0].id ? body.current?.querySelector(`[data-part="${section}"]`) : null;
    if (el) el.scrollIntoView({ block: "start" });
    else body.current?.closest(".scroll-thin")?.scrollTo(0, 0);
  }, [section, current]);
  const nav = useRef<HTMLUListElement>(null);
  // On a phone the sections are a scrolling row of tabs: keep the chosen one in view.
  useEffect(() => {
    const list = nav.current;
    const el = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (list && el && list.scrollWidth > list.clientWidth) list.scrollTo({ left: el.offsetLeft - (list.clientWidth - el.offsetWidth) / 2, behavior: "smooth" });
  }, [current]);
  return (
    <PanelStack>
      <Panel title="Settings" width="w-[860px]" className="min-h-0">
        <div className="flex gap-5 pt-1 max-md:flex-col max-md:gap-3">
          <nav aria-label="Settings sections" className="sticky top-0 z-10 w-52 shrink-0 self-start max-md:static max-md:-mx-3 max-md:w-auto max-md:self-stretch">
            <ul ref={nav} className="relative space-y-0.5 max-md:flex max-md:gap-1 max-md:space-y-0 max-md:overflow-x-auto max-md:px-3 max-md:pb-1 [&::-webkit-scrollbar]:hidden">
              {SECTIONS.map((s) => (
                <li key={s.label} className="max-md:shrink-0">
                  <NavLink
                    to={`/settings/${s.parts[0].id}`}
                    className={() =>
                      `block rounded-2xl px-4 py-2 transition-colors max-md:rounded-full max-md:py-1.5 ${
                        s === current ? "bg-solid text-solid-ink [&_span]:!text-current" : "text-text hover:bg-panel-2"
                      }`
                    }
                    aria-current={s === current ? "page" : undefined}
                  >
                    <span className="block text-body">{s.label}</span>
                    <span className="block text-[11px] text-muted max-md:hidden">{s.hint}</span>
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <div ref={body} key={current.label} className="body-enter min-w-0 flex-1 space-y-10 pb-2">
            {current.parts.map(({ id, pane: Pane }) => (
              <div key={id} data-part={id} className="scroll-mt-2">
                <Pane />
              </div>
            ))}
          </div>
        </div>
      </Panel>
    </PanelStack>
  );
}
