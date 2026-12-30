import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { Button, Field, inputClass } from "../../components/ui";
import { DOWNLOAD_URL } from "../../lib/supabase";
import { setPref, usePrefs } from "../../lib/prefs";
import { hasTracker, tracker, useTrackerStatus, type ScreenshotFolder, type TrackerSettings } from "../../lib/tracker";
import { Group, Msg, Row, Segmented, StatusPill, Toggle, useTrackerSettings } from "./controls";

function Connection() {
  const status = useTrackerStatus();
  const sim = status?.sim;
  return (
    <Row
      label={sim ? `Connected to ${status?.simDescription ?? sim}` : "Waiting for a simulator"}
      hint={sim ? status?.aircraft?.title ?? "No aircraft loaded yet." : "Start MSFS 2020 / 2024 or X-Plane 11 / 12; Kronos Flight finds it by itself."}
    >
      {sim ? <StatusPill tone="good">Connected</StatusPill> : <StatusPill tone="muted">Not connected</StatusPill>}
    </Row>
  );
}

function ConnectionSettings() {
  const [stored] = useTrackerSettings();
  const [s, setS] = useState<TrackerSettings | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => setS(stored), [stored]);
  if (!s) return null;
  const update = (patch: Partial<TrackerSettings>) => {
    setS({ ...s, ...patch });
    setMsg(null);
  };
  const save = async () => {
    const fresh = await tracker.getSettings();
    if (!fresh) return;
    await tracker.saveSettings({ ...fresh, sim: s.sim, xplaneHost: s.xplaneHost.trim() || "127.0.0.1", xplanePort: s.xplanePort, msfsHost: s.msfsHost.trim(), msfsPort: s.msfsPort });
    setMsg({ ok: true, text: "Saved. Kronos Flight reconnects with these settings." });
  };
  return (
    <div className="space-y-3 py-3">
      <Field label="Track flights from">
        <select value={s.sim} onChange={(e) => update({ sim: e.target.value as TrackerSettings["sim"] })} className={inputClass}>
          <option value="auto">Automatic (MSFS and X-Plane)</option>
          <option value="msfs">Microsoft Flight Simulator only</option>
          <option value="xplane">X-Plane only</option>
          <option value="off">Off (do not track)</option>
        </select>
      </Field>
      <div className="grid grid-cols-[1fr_110px] gap-3">
        <Field label="X-Plane address" hint="127.0.0.1 when X-Plane runs on this PC.">
          <input value={s.xplaneHost} onChange={(e) => update({ xplaneHost: e.target.value })} className={inputClass} />
        </Field>
        <Field label="UDP port">
          <input type="number" value={s.xplanePort} onChange={(e) => update({ xplanePort: Number(e.target.value) })} className={inputClass} />
        </Field>
      </div>
      <div className="grid grid-cols-[1fr_110px] gap-3">
        <Field label="MSFS on another PC (optional)" hint="Empty = MSFS on this PC. Otherwise the address of a SimConnect TCP server.">
          <input value={s.msfsHost} onChange={(e) => update({ msfsHost: e.target.value })} className={inputClass} placeholder="192.168.1.20" />
        </Field>
        <Field label="Port">
          <input type="number" value={s.msfsPort} onChange={(e) => update({ msfsPort: Number(e.target.value) })} className={inputClass} />
        </Field>
      </div>
      <div className="flex items-center gap-3">
        <Button onClick={() => void save()}>Save connection</Button>
        <Msg msg={msg} />
      </div>
    </div>
  );
}

function FlightStart() {
  const { askMissingAddons } = usePrefs();
  const [s, save] = useTrackerSettings();
  if (!s) return null;
  return (
    <>
      <Group title="Starting a flight" description="You can always start a flight yourself under Active flight.">
        <Row label="Start flights automatically" hint="When you start the engines or begin to taxi. Off: only the Start flight button starts one.">
          <Toggle checked={s.autoStart !== false} onChange={(v) => void save({ autoStart: v })} label="Start flights automatically" />
        </Row>
        {s.autoStart !== false && (
          <Row label="Start as soon as the simulator is connected" hint="The flight starts at the gate, cold and dark, so boarding time counts too. Off: it waits for the engines or taxiing.">
            <Toggle checked={s.startOnConnect === true} onChange={(v) => void save({ startOnConnect: v })} label="Start as soon as the simulator is connected" />
          </Row>
        )}
      </Group>
      <Group title="Add-ons for a flight" description="Kronos Flight switches on the aircraft and sceneries of your flight by itself, and off again when the simulator closes.">
        <Row label="Ask when an add-on is missing" hint="Before a start, when you do not have the aircraft or a scenery of your flight plan. Off: Kronos Flight goes on without it and tells you.">
          <Toggle checked={askMissingAddons} onChange={(v) => setPref("askMissingAddons", v)} label="Ask when an add-on is missing" />
        </Row>
      </Group>
      <Group title="During and after a flight" description="What happens when the flight is over or the simulator goes away.">
        <Row label="End flights automatically at the gate" hint="Once you are parked after landing, with the parking brake set or the engines off. Off: you end it yourself.">
          <Toggle checked={s.autoEnd !== false} onChange={(v) => void save({ autoEnd: v })} label="End flights automatically at the gate" />
        </Row>
        <Row label="End the flight when the aircraft is moved" hint="Moving the aircraft to another place (slew, teleport or loading another flight) ends the flight where it was.">
          <Toggle checked={s.endOnTeleport !== false} onChange={(v) => void save({ endOnTeleport: v })} label="End the flight when the aircraft is moved" />
        </Row>
        <Row label="Pause the flight when the simulator closes" hint={`After a crash or a restart, load the same flight again within ${s.resumeMinutes || 15} minutes and it carries on. Off: closing the simulator ends the flight.`}>
          <Toggle checked={s.pauseOnDisconnect !== false} onChange={(v) => void save({ pauseOnDisconnect: v })} label="Pause the flight when the simulator closes" />
        </Row>
        <Row
          label="Keep the flight when Kronos Flight closes"
          hint="After a crash, a restart or an update: open Kronos Flight again within this time and the flight carries on, with the missed time counted. Later than that, it ends where it was last tracked."
        >
          <Segmented
            label="Keep the flight when Kronos Flight closes"
            value={String(s.resumeMinutes ?? 15)}
            onChange={(v) => void save({ resumeMinutes: Number(v) })}
            options={[["0", "Off"], ["5", "5 min"], ["10", "10 min"], ["15", "15 min"]]}
          />
        </Row>
        <Row
          label="Delete unfinished flights automatically"
          hint="A flight that ends before you have landed is deleted from your logbook, also when the simulator crashed and you did not come back in time. This cannot be undone. Flights already in your logbook stay."
        >
          <Toggle checked={s.deleteUnfinished === true} onChange={(v) => void save({ deleteUnfinished: v })} label="Delete unfinished flights automatically" />
        </Row>
      </Group>
    </>
  );
}

function Screenshots() {
  const [s, save] = useTrackerSettings();
  const [folders, setFolders] = useState<ScreenshotFolder[]>([]);
  const refresh = async () => setFolders(await tracker.screenshotFolders());
  useEffect(() => {
    void refresh();
  }, [s]);
  if (!s) return null;
  const addFolder = async () => {
    const picked = await openDialog({ directory: true, multiple: false, title: "Folder with simulator screenshots" });
    if (typeof picked !== "string" || s.screenshotFolders.includes(picked)) return;
    await save({ screenshotFolders: [...s.screenshotFolders, picked] });
  };
  return (
    <Group title="Screenshots" description="Screenshots you take during a flight can be added to it, pinned where you took them. Nothing is uploaded without asking.">
      <Row label="Offer screenshots taken during a flight">
        <Toggle checked={s.screenshotDetection} onChange={(v) => void save({ screenshotDetection: v })} label="Offer screenshots taken during a flight" />
      </Row>
      {s.screenshotDetection && (
        <div className="space-y-2 py-3">
          <ul className="text-[12px]">
            {folders.length === 0 && <li className="py-2 text-muted">No screenshot folders found on this PC yet. Add the folder your simulator saves to.</li>}
            {folders.map((f) => (
              <li key={f.path} className="flex items-center justify-between gap-2 py-2 [&+&]:border-t [&+&]:border-hair">
                <span className="selectable min-w-0 truncate" title={f.path}>
                  {f.path}
                </span>
                {f.custom ? (
                  <button onClick={() => void save({ screenshotFolders: s.screenshotFolders.filter((p) => p !== f.path) })} className="shrink-0 rounded-sm px-2 py-0.5 text-muted hover:bg-panel-3 hover:text-text">
                    Remove
                  </button>
                ) : (
                  <span className="shrink-0 text-muted">found automatically</span>
                )}
              </li>
            ))}
          </ul>
          <Button variant="secondary" onClick={() => void addFolder()}>
            Add folder…
          </Button>
        </div>
      )}
    </Group>
  );
}

export function SimulatorPane() {
  if (!hasTracker) {
    return (
      <Group title="Simulator">
        <div className="space-y-3 py-3 text-body text-muted">
          <p>Flights are recorded by the Kronos Flight desktop app on the PC you fly on. Its simulator and screenshot settings are there.</p>
          <a href={DOWNLOAD_URL} className="display inline-flex h-9 items-center rounded-md bg-accent px-4 text-[13px] text-accent-ink hover:bg-accent-strong">
            Download the desktop app
          </a>
        </div>
      </Group>
    );
  }
  return (
    <div className="space-y-6">
      <Group title="Simulator connection">
        <Connection />
        <ConnectionSettings />
      </Group>
      <FlightStart />
      <Screenshots />
    </div>
  );
}
