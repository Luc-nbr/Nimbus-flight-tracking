import { useEffect, useRef } from "react";
import { NavLink, useParams } from "react-router";
import { change } from "../lib/motion";
import { setPref, useExtended } from "../lib/prefs";
import { Page } from "../shell/Page";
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
  const extended = useExtended();
  // On a phone the sections are a scrolling row of tabs: keep the chosen one in view.
  useEffect(() => {
    const list = nav.current;
    const el = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (list && el && list.scrollWidth > list.clientWidth) list.scrollTo({ left: el.offsetLeft - (list.clientWidth - el.offsetWidth) / 2, behavior: "smooth" });
  }, [current]);
  return (
    <Page title="Settings">
      <div className="flex gap-16 pt-1 max-lg:gap-8 max-md:flex-col max-md:gap-3">
        <nav aria-label="Settings sections" className="sticky top-4 z-10 w-60 shrink-0 self-start max-md:static max-md:-mx-3 max-md:w-auto max-md:self-stretch">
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
        <div ref={body} key={current.label} className="body-enter min-w-0 max-w-[820px] flex-1 space-y-12 pb-2">
          {current.parts.map(({ id, pane: Pane }) => (
            <div key={id} data-part={id} className="scroll-mt-2">
              <Pane />
            </div>
          ))}
          {/* What the simple view leaves out here, and how to get at it. */}
          {!extended && ["Display", "Printer"].includes(current.label) && (
            <p className="border-t border-hair pt-4 text-[14px] text-muted">
              {current.label === "Display" ? "More colours, for routes, your aircraft and the flight path," : "The letters, the layout and the logo on the paper"} are in the extended view.{" "}
              <button onClick={() => change("view", () => setPref("view", "extended"))} className="text-accent hover:underline">
                Show everything
              </button>
            </p>
          )}
        </div>
      </div>
    </Page>
  );
}
