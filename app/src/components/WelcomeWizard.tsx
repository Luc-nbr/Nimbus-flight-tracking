import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../lib/auth";
import { finishWelcome, isNewStep, useWelcome } from "../lib/onboarding";
import { useWhatsNew } from "../lib/whatsNew";
import { setPref, setPrefs, usePrefs, type Prefs } from "../lib/prefs";
import { useScenery } from "../lib/scenery";
import { useSharing } from "../lib/sharing";
import { hasTracker, tracker, useTrackerStatus, type FlightPlan, type ScreenshotFolder, type TrackerSettings } from "../lib/tracker";
import { fmtAlt, fmtClock, fmtDist, fmtSpeed, fmtVs, fmtWeight } from "../lib/units";
import { Segmented, StatusPill, Toggle, useTrackerSettings } from "../pages/settings/controls";
import { useProfileField } from "../pages/settings/ConnectionsPane";
import { AddonFolders } from "./AddonFolders";
import { PlaneSolid } from "./icons";
import { ImportLogbook } from "./ImportLogbook";
import { Logo } from "./Logo";
import { ScenerySite, ScenerySummary } from "./Scenery";
import { Button, inputClass } from "./ui";

type StepId = "welcome" | "view" | "sim" | "addons" | "scenery" | "simbrief" | "import" | "screenshots" | "units" | "look" | "motion" | "sharing" | "done";

const ALL: { id: StepId; title: string }[] = [
  { id: "welcome", title: "Welcome" },
  { id: "view", title: "View" },
  ...(hasTracker ? [{ id: "sim" as const, title: "Simulator" }, { id: "addons" as const, title: "Add-ons" }, { id: "scenery" as const, title: "Sceneries" }] : []),
  { id: "simbrief", title: "SimBrief" },
  { id: "import", title: "Your flights" },
  ...(hasTracker ? [{ id: "screenshots" as const, title: "Screenshots" }] : []),
  { id: "units", title: "Units and time" },
  { id: "look", title: "Appearance" },
  { id: "motion", title: "Animations" },
  { id: "sharing", title: "Sharing" },
  { id: "done", title: "Ready" },
];

/**
 * First-run setup: how much to see, simulator, where the add-ons are, sceneries, SimBrief, flights from another tracker, screenshot folders, units,
 * time, theme and animations (only the new step for pilots who did it before). Every step
 * saves straight away and can be skipped; everything is also in Settings.
 */
export function WelcomeWizard() {
  const mode = useWelcome();
  const open = mode !== "closed";
  // After an update to a big release: first what is new, then the questions about it.
  const announcing = useWhatsNew();
  const sharing = useSharing();
  // Sharing is a choice of the account: not again on another device.
  const steps = ALL.filter((s) => (mode !== "new" || isNewStep(s.id)) && (s.id !== "sharing" || (sharing.known && (mode !== "new" || sharing.answer === null))));
  const { profile } = useAuth();
  const [i, setI] = useState(0);
  const [dir, setDir] = useState<"next" | "back">("next");
  // A step can save something before the wizard moves on (false = stay).
  const beforeNext = useRef<(() => Promise<boolean>) | null>(null);
  const setBeforeNext = (fn: (() => Promise<boolean>) | null) => (beforeNext.current = fn);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setI(0);
  }, [open]);
  // Nothing new to ask after all: already answered elsewhere, or a server that cannot keep the answer yet.
  const nothing = mode === "new" && Boolean(profile) && !steps.length;
  useEffect(() => {
    if (nothing) finishWelcome(sharing.known);
  }, [nothing, sharing.known]);
  // Wait for the pilot name dialog of a new account first.
  if (!open || announcing || !profile || profile.needs_setup || !steps.length) return null;

  const step = steps[Math.min(i, steps.length - 1)];
  const last = i >= steps.length - 1;
  const go = (to: number) => {
    setDir(to > i ? "next" : "back");
    beforeNext.current = null;
    setI(to);
  };
  const next = async () => {
    if (beforeNext.current) {
      setBusy(true);
      const ok = await beforeNext.current();
      setBusy(false);
      if (!ok) return;
    }
    if (last) finishWelcome();
    else go(i + 1);
  };

  return (
    <div className="fade-enter absolute inset-0 z-50 grid place-items-center bg-bg/70 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Set up Kronos Flight">
      <div className="pop-enter flex max-h-full w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-line bg-panel">
        <header className="flex items-center gap-3 px-6 pt-5">
          {mode === "new" && <span className="gold-pill">New in Kronos Flight</span>}
          <ol className={steps.length === 1 ? "hidden" : "flex flex-1 gap-1.5"} aria-label="Steps">
            {steps.map((s, n) => (
              <li key={s.id} className="h-1 flex-1 overflow-hidden rounded-full bg-panel-3" aria-current={n === i ? "step" : undefined} title={s.title}>
                <span className="block h-full rounded-full bg-accent transition-[width] duration-300 ease-out" style={{ width: n <= i ? "100%" : "0%" }} />
              </li>
            ))}
          </ol>
          {!last && (
            <button onClick={() => finishWelcome()} className="press shrink-0 rounded-sm px-2.5 py-1 text-[12px] text-muted hover:bg-panel-3 hover:text-text">
              Skip setup
            </button>
          )}
        </header>

        <div key={step.id} className={`scroll-thin min-h-[360px] flex-1 overflow-y-auto px-6 pb-2 pt-5 ${dir === "next" ? "step-next" : "step-back"}`}>
          {step.id === "welcome" && <Welcome name={profile.display_name || profile.username} />}
          {step.id === "view" && <ViewStep />}
          {step.id === "sim" && <SimStep />}
          {step.id === "addons" && <AddonsStep />}
          {step.id === "scenery" && <SceneryStep />}
          {step.id === "simbrief" && <SimBriefStep setBeforeNext={setBeforeNext} />}
          {step.id === "import" && <ImportStep />}
          {step.id === "screenshots" && <ScreenshotsStep />}
          {step.id === "units" && <UnitsStep />}
          {step.id === "look" && <LookStep />}
          {step.id === "motion" && <MotionStep />}
          {step.id === "sharing" && <SharingStep setBeforeNext={setBeforeNext} />}
          {step.id === "done" && <Done />}
        </div>

        <footer className="flex items-center gap-2 border-t border-hair px-6 py-4">
          <span className="text-[12px] text-muted">
            {steps.length === 1 ? `Later in Settings, under ${{ addons: "Simulator", scenery: "Simulator", import: "App and data", sharing: "Account" }[step.id as string] ?? "Display"}` : `${i + 1} of ${steps.length}, ${step.title}`}
          </span>
          <div className="ml-auto flex gap-2">
            {i > 0 && (!last || mode === "new") && (
              <Button variant="ghost" onClick={() => go(i - 1)} disabled={busy}>
                Back
              </Button>
            )}
            <Button onClick={() => void next()} disabled={busy}>
              {busy ? "Saving…" : last ? (mode === "new" ? "Done" : "Open the map") : i === 0 && mode === "full" ? "Get started" : "Next"}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
}

function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-5">
      <h2 className="display text-h3 leading-tight">{title}</h2>
      {children && <p className="mt-1.5 text-body leading-relaxed text-muted">{children}</p>}
    </div>
  );
}

/** A large radio option: title, explanation, selected state. */
function Choice({ selected, onClick, title, hint, aside }: { selected: boolean; onClick: () => void; title: string; hint?: ReactNode; aside?: ReactNode }) {
  return (
    <button
      role="radio"
      aria-checked={selected}
      onClick={onClick}
      className={`press flex w-full items-center gap-3 rounded-xl border px-4 py-3 text-left ${selected ? "border-accent bg-accent/10" : "border-hair bg-panel-2 hover:border-hair-strong"}`}
    >
      <span className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border-2 ${selected ? "border-accent" : "border-hair-strong"}`} aria-hidden>
        {selected && <span className="pop-enter h-1.5 w-1.5 rounded-full bg-accent" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-body font-medium text-text">{title}</span>
        {hint && <span className="mt-0.5 block text-[12px] leading-relaxed text-muted">{hint}</span>}
      </span>
      {aside}
    </button>
  );
}

function SettingRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5 max-sm:flex-col max-sm:items-start">
      <span className="text-body text-text">{label}</span>
      {children}
    </div>
  );
}

function Welcome({ name }: { name: string }) {
  return (
    <div className="flex flex-col items-center pt-6 text-center">
      <Logo className="pop-enter h-20 w-20" />
      <h2 className="display mt-5 text-h2 leading-tight">Welcome, {name}</h2>
      <p className="mt-3 max-w-sm text-body leading-relaxed text-muted">
        {hasTracker
          ? "Kronos Flight records your flights from MSFS and X-Plane on its own. Let's set it up in a minute: your simulator, your sceneries, SimBrief, screenshots and how you like your numbers."
          : "Let's set up the web companion in a minute: SimBrief, your units and how the app looks. Flights are recorded by the desktop app on the PC you fly on."}
      </p>
      <p className="mt-3 text-[12px] text-muted">Every step is optional and can be changed later in Settings.</p>
    </div>
  );
}

/** The title bar and a page, as much on it as the view has. */
const Sketch = ({ rows, bar }: { rows: number[]; bar: number }) => (
  <svg viewBox="0 0 88 56" width="88" height="56" className="shrink-0" aria-hidden>
    <rect width="88" height="56" rx="6" fill="var(--hair)" />
    <rect width="88" height="9" rx="3" fill="var(--foreground)" opacity="0.8" />
    {Array.from({ length: bar }, (_, i) => (
      <rect key={i} x={7 + i * 13} y="3.5" width="9" height="2" rx="1" fill="var(--card)" />
    ))}
    {rows.flatMap((n, y) =>
      Array.from({ length: n }, (_, i) => <rect key={`${y} ${i}`} x={7 + (i * 74) / n} y={15 + (y * 38) / rows.length} width={74 / n - 4} height={38 / rows.length - 4} rx="1.5" fill={y === 0 && i === 0 ? "var(--accent)" : "var(--foreground)"} opacity={y === 0 && i === 0 ? 1 : 0.22} />),
    )}
  </svg>
);

function ViewStep() {
  const { view } = usePrefs();
  return (
    <>
      <Heading title="How much do you want to see?">You can switch at any time, behind the gear at the top.</Heading>
      <div className="space-y-2" role="radiogroup" aria-label="View">
        <Choice selected={view === "simple"} onClick={() => setPref("view", "simple")} title="Simple" hint="Only what you need for a flight, as easy as it gets. Kronos Flight chooses the details for you." aside={<Sketch bar={3} rows={[1, 2]} />} />
        <Choice selected={view === "extended"} onClick={() => setPref("view", "extended")} title="Extended" hint="Every function in sight: a logbook you can sort by column, more statistics, direct links in the menus and all settings." aside={<Sketch bar={5} rows={[3, 4, 4, 4]} />} />
      </div>
    </>
  );
}

function SimStep() {
  const [s, save] = useTrackerSettings();
  const status = useTrackerStatus();
  const options: [TrackerSettings["sim"], string, string][] = [
    ["auto", "Automatic", "Finds MSFS 2020 / 2024 and X-Plane 11 / 12 by itself. The best choice if you fly both."],
    ["msfs", "Microsoft Flight Simulator", "Only connect to MSFS 2020 or 2024."],
    ["xplane", "X-Plane", "Only connect to X-Plane 11 or 12."],
  ];
  return (
    <>
      <Heading title="Which simulator do you fly?">Kronos Flight connects as soon as the simulator runs. No plugins or add-ons needed.</Heading>
      <div className="space-y-2" role="radiogroup" aria-label="Simulator">
        {options.map(([v, title, hint]) => (
          <Choice key={v} selected={s?.sim === v} onClick={() => void save({ sim: v })} title={title} hint={hint} />
        ))}
      </div>
      <div className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-panel-2 px-4 py-3">
        <span className="text-[12px] text-muted">{status?.sim ? `Connected to ${status.simDescription ?? status.sim}` : "Start your simulator whenever you like; Kronos Flight waits for it."}</span>
        {status?.sim ? <StatusPill tone="good">Connected</StatusPill> : <StatusPill tone="muted">Waiting</StatusPill>}
      </div>
    </>
  );
}

function AddonsStep() {
  return (
    <>
      <Heading title="Where are your add-ons?">Your extra aircraft, sceneries and tools for Microsoft Flight Simulator. Kronos Flight looks only in the folders below.</Heading>
      <AddonFolders />
    </>
  );
}

function SceneryStep() {
  const p = usePrefs();
  return (
    <>
      <Heading title="Your sceneries, in gold">
        Airports you have a scenery for get a gold marker on the map, and their page shows what you have.
      </Heading>
      <ScenerySummary />
      <div className="label mb-1.5 mt-4">Website to find more: search for EHAM there and paste the address</div>
      <ScenerySite />
      <div className="mt-4 flex items-center justify-between gap-4 rounded-xl bg-panel-2 px-4 py-3">
        <span className="text-body text-text">Show these airports in gold on the map</span>
        <Toggle checked={p.goldAirports} onChange={(v) => setPref("goldAirports", v)} label="Show these airports in gold on the map" />
      </div>
    </>
  );
}

function SimBriefStep({ setBeforeNext }: { setBeforeNext: (f: (() => Promise<boolean>) | null) => void }) {
  const f = useProfileField("simbrief_username");
  const p = usePrefs();
  const [plan, setPlan] = useState<FlightPlan | null | "none" | "error" | "loading">(null);
  const value = f.value.trim();

  // Save a changed name when the pilot moves on.
  useEffect(() => {
    setBeforeNext(value === f.stored ? null : () => f.save(value));
  }, [value, f.stored]);

  const test = async () => {
    setPlan("loading");
    try {
      setPlan((await tracker.fetchSimbrief(value)) ?? "none");
    } catch {
      setPlan("error");
    }
  };

  return (
    <>
      <Heading title="Connect SimBrief">
        Kronos Flight reads your latest SimBrief plan: route, schedule, cruise level and the expected top of climb and descent. You see if you are early or late during the flight.
      </Heading>
      <label className="block space-y-1.5">
        <span className="label block">SimBrief username or Pilot ID</span>
        <div className="flex gap-2">
          <input value={f.value} onChange={(e) => (f.setValue(e.target.value), f.setMsg(null), setPlan(null))} className={inputClass} placeholder="e.g. jdoe or 123456" autoFocus />
          <Button variant="secondary" disabled={!value || plan === "loading"} onClick={() => void test()}>
            Test
          </Button>
        </div>
        <span className="block text-micro text-muted">Your Navigraph username, or the Pilot ID under Account settings on simbrief.com. Leave it empty to skip.</span>
      </label>
      {(plan || f.msg) && (
        <p className="pop-enter mt-3 rounded-lg bg-panel-2 px-3 py-2 text-[12px] text-muted" role="status">
          {f.msg && !f.msg.ok
            ? <span className="text-bad">{f.msg.text}</span>
            : plan === "loading"
              ? "Asking SimBrief…"
              : plan === "none"
                ? "SimBrief has no plan for this name yet. That's fine: it is used as soon as you make one."
                : plan === "error"
                  ? "Could not reach SimBrief. Check the name and your internet connection."
                  : plan && (
                      <>
                        <span className="text-good">Found it.</span> Latest plan: <span className="text-text">{plan.origin} to {plan.destination}</span>
                        {plan.flightNumber ? `, ${plan.flightNumber}` : ""}
                      </>
                    )}
        </p>
      )}
      <div className="mt-4 flex items-center justify-between gap-4 rounded-xl bg-panel-2 px-4 py-3">
        <span>
          <span className="block text-body text-text">Attach my latest plan automatically</span>
          <span className="mt-0.5 block text-[12px] text-muted">When a flight starts at the plan's departure airport.</span>
        </span>
        <Toggle checked={p.simbriefAutoAttach} onChange={(v) => setPref("simbriefAutoAttach", v)} label="Attach my latest SimBrief plan automatically" />
      </div>
    </>
  );
}

function ImportStep() {
  return (
    <>
      <Heading title="Bring your flights along">
        Did you fly with another flight tracker? Add those flights to your logbook, so your hours, airports and routes go on where you were. Nothing changes in the other tracker.
      </Heading>
      <ImportLogbook />
    </>
  );
}

function ScreenshotsStep() {
  const [s, save] = useTrackerSettings();
  const [folders, setFolders] = useState<ScreenshotFolder[] | null>(null);
  useEffect(() => {
    void tracker.screenshotFolders().then(setFolders);
  }, [s]);
  if (!s) return null;
  const add = async () => {
    const picked = await openDialog({ directory: true, multiple: false, title: "Folder with simulator screenshots" });
    if (typeof picked === "string" && !s.screenshotFolders.includes(picked)) await save({ screenshotFolders: [...s.screenshotFolders, picked] });
  };
  return (
    <>
      <Heading title="Screenshots from your flights">
        Screenshots you take during a flight can be added to it with one click, pinned on the map where you took them. Nothing is uploaded without asking.
      </Heading>
      <div className="flex items-center justify-between gap-4 rounded-xl bg-panel-2 px-4 py-3">
        <span className="text-body text-text">Offer screenshots taken during a flight</span>
        <Toggle checked={s.screenshotDetection} onChange={(v) => void save({ screenshotDetection: v })} label="Offer screenshots taken during a flight" />
      </div>
      {s.screenshotDetection && (
        <div className="body-enter mt-4">
          <div className="label mb-1.5">Folders Kronos Flight looks in</div>
          <ul className="rounded-xl border border-hair text-[12px]">
            {folders === null ? (
              <li className="px-4 py-3 text-muted">Looking for screenshot folders…</li>
            ) : folders.length === 0 ? (
              <li className="px-4 py-3 text-muted">No screenshot folders found yet. Add the folder your simulator or capture tool (Xbox Game Bar, Steam, NVIDIA) saves to.</li>
            ) : (
              folders.map((f) => (
                <li key={f.path} className="flex items-center justify-between gap-2 px-4 py-2.5 [&+&]:border-t [&+&]:border-hair">
                  <span className="selectable min-w-0 truncate text-text" title={f.path}>
                    {f.path}
                  </span>
                  {f.custom ? (
                    <button onClick={() => void save({ screenshotFolders: s.screenshotFolders.filter((p) => p !== f.path) })} className="press shrink-0 rounded-sm px-2 py-0.5 text-muted hover:bg-panel-3 hover:text-text">
                      Remove
                    </button>
                  ) : (
                    <span className="shrink-0 text-muted">found automatically</span>
                  )}
                </li>
              ))
            )}
          </ul>
          <Button variant="secondary" className="mt-3" onClick={() => void add()}>
            Add folder…
          </Button>
        </div>
      )}
    </>
  );
}

const PRESETS: { id: string; title: string; hint: string; prefs: Partial<Prefs> }[] = [
  { id: "aviation", title: "Aviation", hint: "Feet, knots, nautical miles, ft/min. Like the cockpit.", prefs: { altitude: "ft", distance: "nm", speed: "kt", vspeed: "fpm", weight: "kg" } },
  { id: "metric", title: "Metric", hint: "Metres, km/h, kilometres, m/s.", prefs: { altitude: "m", distance: "km", speed: "kmh", vspeed: "ms", weight: "kg" } },
  { id: "imperial", title: "Imperial", hint: "Feet, mph, miles, ft/min, pounds.", prefs: { altitude: "ft", distance: "mi", speed: "mph", vspeed: "fpm", weight: "lb" } },
];

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function UnitsStep() {
  const p = usePrefs();
  const now = useNow();
  const [custom, setCustom] = useState(false);
  const preset = PRESETS.find((x) => Object.entries(x.prefs).every(([k, v]) => p[k as keyof Prefs] === v));
  return (
    <>
      <Heading title="Units and time">How altitudes, speeds and times are shown everywhere in the app.</Heading>
      <div className="grid grid-cols-3 gap-2 max-sm:grid-cols-1" role="radiogroup" aria-label="Units">
        {PRESETS.map((x) => (
          <button
            key={x.id}
            role="radio"
            aria-checked={preset?.id === x.id}
            onClick={() => setPrefs(x.prefs)}
            className={`press rounded-xl border px-3 py-3 text-left ${preset?.id === x.id ? "border-accent bg-accent/10" : "border-hair bg-panel-2 hover:border-hair-strong"}`}
          >
            <span className="block text-body font-medium text-text">{x.title}</span>
            <span className="mt-0.5 block text-[11px] leading-snug text-muted">{x.hint}</span>
          </button>
        ))}
      </div>
      <p className="mt-3 rounded-lg bg-panel-2 px-3 py-2 text-[12px] text-muted">
        Example: <span className="tabular text-text">{fmtAlt(37000)}, {fmtSpeed(452)}, {fmtDist(790)}, {fmtVs(-142)}, {fmtWeight(3150)}</span>
      </p>
      <button onClick={() => setCustom((c) => !c)} className="mt-2 text-[12px] text-accent hover:underline" aria-expanded={custom || !preset}>
        {custom || !preset ? "Hide individual units" : "Choose each unit"}
      </button>
      {(custom || !preset) && (
        <div className="body-enter mt-1 divide-y divide-hair">
          <SettingRow label="Altitude">
            <Segmented label="Altitude" value={p.altitude} onChange={(v) => setPref("altitude", v)} options={[["ft", "Feet"], ["m", "Metres"]]} />
          </SettingRow>
          <SettingRow label="Distance">
            <Segmented label="Distance" value={p.distance} onChange={(v) => setPref("distance", v)} options={[["nm", "nm"], ["km", "km"], ["mi", "mi"]]} />
          </SettingRow>
          <SettingRow label="Speed">
            <Segmented label="Speed" value={p.speed} onChange={(v) => setPref("speed", v)} options={[["kt", "kt"], ["kmh", "km/h"], ["mph", "mph"]]} />
          </SettingRow>
          <SettingRow label="Vertical speed">
            <Segmented label="Vertical speed" value={p.vspeed} onChange={(v) => setPref("vspeed", v)} options={[["fpm", "ft/min"], ["ms", "m/s"]]} />
          </SettingRow>
          <SettingRow label="Weight">
            <Segmented label="Weight" value={p.weight} onChange={(v) => setPref("weight", v)} options={[["kg", "kg"], ["lb", "lb"]]} />
          </SettingRow>
        </div>
      )}
      <div className="mt-5 label mb-1.5">Times</div>
      <div className="space-y-2" role="radiogroup" aria-label="Time zone">
        <Choice selected={p.time === "utc"} onClick={() => setPref("time", "utc")} title="UTC (Zulu)" hint="Like flight plans, ATC and SimBrief." aside={p.time === "utc" && <span className="tabular text-[12px] text-muted">{fmtClock(now)}</span>} />
        <Choice selected={p.time === "local"} onClick={() => setPref("time", "local")} title="Local time" hint="This PC's time zone." aside={p.time === "local" && <span className="tabular text-[12px] text-muted">{fmtClock(now)}</span>} />
      </div>
    </>
  );
}

function LookStep() {
  const p = usePrefs();
  return (
    <>
      <Heading title="How should it look?">The accent colour and more are in Settings, under Display.</Heading>
      <div className="space-y-2" role="radiogroup" aria-label="Theme">
        <Choice selected={p.theme === "dark"} onClick={() => setPref("theme", "dark")} title="Dark" hint="Easy on the eyes next to a simulator, day or night." />
        <Choice selected={p.theme === "light"} onClick={() => setPref("theme", "light")} title="Light" hint="Light surfaces over the same map." />
        <Choice selected={p.theme === "system"} onClick={() => setPref("theme", "system")} title="Follow Windows" hint="Switches with your system's light or dark mode." />
      </div>
    </>
  );
}

function MotionStep() {
  const p = usePrefs();
  const asked = matchMedia("(prefers-reduced-motion: reduce)").matches;
  return (
    <>
      <Heading title="Do you want animations?">Screens that move into each other, routes that draw themselves, a camera that flies to your airport.</Heading>
      {/* How it looks with this choice. */}
      <div key={String(p.reduceMotion)} className="motion-demo" aria-hidden>
        <span className="code">AMS</span>
        <span className="flight-way" style={{ "--flown": 1 } as React.CSSProperties}>
          <PlaneSolid width={26} height={26} />
        </span>
        <span className="code">JFK</span>
      </div>
      <div className="space-y-2" role="radiogroup" aria-label="Animations">
        <Choice selected={!p.reduceMotion} onClick={() => setPref("reduceMotion", false)} title="With animations" hint="The app as it is meant to be." />
        <Choice selected={p.reduceMotion} onClick={() => setPref("reduceMotion", true)} title="Without animations" hint="Everything changes at once. Calmer, and lighter for an older PC." />
      </div>
      <p className="mt-3 text-[12px] text-muted">{asked ? "Windows asks for less motion now, so animations stay off until you change that in Windows." : "You can change this later in Settings, under Display."}</p>
    </>
  );
}

function SharingStep({ setBeforeNext }: { setBeforeNext: (f: (() => Promise<boolean>) | null) => void }) {
  const { answer, choose } = useSharing();
  const [pick, setPick] = useState(answer);
  const [msg, setMsg] = useState<string | null>(null);
  const failed = useRef(false);
  useEffect(() => {
    setBeforeNext(async () => {
      if (pick === null) return setMsg("Choose one of the two."), false;
      // Could not be saved a moment ago: go on, the community asks again.
      if (pick === answer || failed.current) return true;
      const error = await choose(pick);
      if (!error) return true;
      failed.current = true;
      setMsg("Your choice could not be saved. Go on for now; your flights stay as they were, and the community asks you again.");
      return false;
    });
  }, [pick, answer]);
  const take = (share: boolean) => {
    failed.current = false;
    setMsg(null);
    setPick(share);
  };
  return (
    <>
      <Heading title="Share your flights with other pilots?">It is up to you. Nobody else sees your flights until you say yes.</Heading>
      <div className="space-y-2" role="radiogroup" aria-label="Share your flights">
        <Choice selected={pick === true} onClick={() => take(true)} title="Yes, share my flights" hint="Pilots see them in the community, live on the map and on your profile. You can keep any flight private." />
        <Choice selected={pick === false} onClick={() => take(false)} title="No, keep them private" hint="Only you see them, and the members of teams you join." />
      </div>
      {msg && (
        <p className="pop-enter mt-3 text-[13px] text-bad" role="alert">
          {msg}
        </p>
      )}
    </>
  );
}

function Done() {
  const { profile } = useAuth();
  const sharing = useSharing();
  const p = usePrefs();
  const [s] = useTrackerSettings();
  const { airports: { size: airports }, communityOnly, folders } = useScenery();
  const library = folders.find((f) => f.kind === "library" && !f.off);
  const sim = { auto: "MSFS and X-Plane, automatically", msfs: "Microsoft Flight Simulator", xplane: "X-Plane", off: "Off" }[s?.sim ?? "auto"];
  const rows: [string, string][] = [
    ...(hasTracker ? ([["Simulator", sim]] as [string, string][]) : []),
    ...(hasTracker ? ([["Add-ons", communityOnly ? "Community folder only" : (library?.path ?? "Not set up")]] as [string, string][]) : []),
    ...(hasTracker ? ([["Sceneries", airports ? `${airports} ${airports === 1 ? "airport" : "airports"} in gold` : "None found yet"]] as [string, string][]) : []),
    ["SimBrief", profile?.simbrief_username || "Not connected"],
    ...(hasTracker && s ? ([["Screenshots", s.screenshotDetection ? "Offered after flights" : "Off"]] as [string, string][]) : []),
    ["Units", `${fmtAlt(37000)}, ${fmtSpeed(452)}, ${fmtDist(790)}`],
    ["Times", p.time === "utc" ? "UTC (Zulu)" : "Local time"],
    ["View", p.view === "simple" ? "Simple" : "Extended"],
    ["Theme", { dark: "Dark", light: "Light", system: "Follows Windows" }[p.theme]],
    ["Animations", p.reduceMotion ? "Off" : "On"],
    ...(sharing.known ? ([["Flights", sharing.answer ? "Shared with other pilots" : "Private"]] as [string, string][]) : []),
  ];
  return (
    <>
      <Heading title="You're ready to fly">
        {hasTracker ? "Start your simulator and take off: Kronos Flight records the flight by itself, from gate to gate." : "Your settings are saved. Install the desktop app on the PC you fly on to record flights."}
      </Heading>
      <dl className="divide-y divide-hair rounded-xl border border-hair">
        {rows.map(([k, v], n) => (
          <div key={k} className="pop-enter flex items-center justify-between gap-4 px-4 py-2.5" style={{ animationDelay: `${n * 35}ms` }}>
            <dt className="text-[12px] text-muted">{k}</dt>
            <dd className="min-w-0 truncate text-right text-body text-text" title={v}>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-[12px] text-muted">Run this setup again any time from Settings, under App and data.</p>
    </>
  );
}
