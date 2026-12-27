import { Link } from "react-router";
import { SceneryFolders, ScenerySite, ScenerySummary } from "../../components/Scenery";
import { setPref, usePrefs } from "../../lib/prefs";
import { hasTracker } from "../../lib/tracker";
import { Group, Row, Toggle } from "./controls";

export function SceneryPane() {
  const p = usePrefs();
  if (!hasTracker) return <p className="tile px-4 py-3 text-body text-muted">Your sceneries are found by the desktop app, on the PC you fly on.</p>;
  return (
    <div className="space-y-6">
      <ScenerySummary />
      <section className="space-y-2">
        <div className="px-1">
          <h3 className="caps">Folders</h3>
          <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
            Your Community folders and the Addons Linker library are found automatically. Switch off what should not count, or add a folder of your own. Your files are never changed: switching an add-on on or off only makes or removes a link in Community.
          </p>
        </div>
        <SceneryFolders />
      </section>
      <section className="space-y-2">
        <div className="px-1">
          <h3 className="caps">Website to find sceneries</h3>
          <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
            "Find scenery" on an airport's page opens this website. Search for EHAM on the site you like and paste the address here: Kronos Flight fills in the right airport each time.
          </p>
        </div>
        <ScenerySite />
      </section>
      <Group title="On the map">
        <Row label="Airports with scenery in gold" hint="Filled gold: the simulator loads the scenery. A gold ring: it is only in your library.">
          <Toggle checked={p.goldAirports} onChange={(v) => setPref("goldAirports", v)} label="Airports with scenery in gold" />
        </Row>
        <Row label="Your add-ons" hint="Switch aircraft, liveries and sceneries on and off, with presets.">
          <Link to="/addons" className="press inline-flex h-10 items-center rounded-full bg-panel-3 px-5 text-[13px] font-medium text-text hover:bg-[var(--primary-hover)]">
            Open
          </Link>
        </Row>
        <Row label="All your sceneries" hint="Per country and airport, with a search.">
          <Link to="/scenery" className="press inline-flex h-10 items-center rounded-full bg-panel-3 px-5 text-[13px] font-medium text-text hover:bg-[var(--primary-hover)]">
            Open
          </Link>
        </Row>
      </Group>
    </div>
  );
}
