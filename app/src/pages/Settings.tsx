import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button, Field, inputClass } from "../components/ui";
import { useAuth } from "../lib/auth";
import { supabase } from "../lib/supabase";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ACCENT_PRESETS, DEFAULT_ACCENT, hexToRgb, rgbToHex, setAccent, useAccent, type Rgb } from "../lib/accent";
import { hasTracker, tracker, type ScreenshotFolder, type TrackerSettings } from "../lib/tracker";
import { Panel, PanelStack } from "../shell/Panel";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 border-b border-line p-4 last:border-b-0">
      <h3 className="text-body text-text">{title}</h3>
      {children}
    </section>
  );
}

function ProfileForm() {
  const { profile, refreshProfile } = useAuth();
  const qc = useQueryClient();
  const [form, setForm] = useState({ username: "", display_name: "", bio: "", home_airport: "", simbrief_username: "", is_public: true });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (profile)
      setForm({
        username: profile.username,
        display_name: profile.display_name ?? "",
        bio: profile.bio ?? "",
        home_airport: profile.home_airport ?? "",
        simbrief_username: profile.simbrief_username ?? "",
        is_public: profile.is_public,
      });
  }, [profile]);
  if (!profile) return null;

  const save = async () => {
    const username = form.username.trim().toLowerCase();
    if (!/^[a-z0-9_]{3,24}$/.test(username)) return setMsg({ ok: false, text: "Usernames are 3-24 characters: letters, numbers and _." });
    const home = form.home_airport.trim().toUpperCase();
    if (home && !/^[A-Z0-9]{3,7}$/.test(home)) return setMsg({ ok: false, text: "Home airport must be an ICAO code like EHAM." });
    const { error } = await supabase
      .from("profiles")
      .update({
        username,
        display_name: form.display_name.trim() || null,
        bio: form.bio.trim() || null,
        home_airport: home || null,
        simbrief_username: form.simbrief_username.trim() || null,
        is_public: form.is_public,
      })
      .eq("id", profile.id);
    if (error) return setMsg({ ok: false, text: error.code === "23505" ? "That username is taken." : error.message });
    setMsg({ ok: true, text: "Saved." });
    refreshProfile();
    void qc.invalidateQueries({ queryKey: ["pilot"] });
  };

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  return (
    <Section title="Profile">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Username">
          <input value={form.username} onChange={set("username")} className={inputClass} />
        </Field>
        <Field label="Display name">
          <input value={form.display_name} onChange={set("display_name")} className={inputClass} maxLength={60} />
        </Field>
        <Field label="Home airport">
          <input value={form.home_airport} onChange={set("home_airport")} className={inputClass} placeholder="EHAM" />
        </Field>
        <Field label="SimBrief username">
          <input value={form.simbrief_username} onChange={set("simbrief_username")} className={inputClass} />
        </Field>
      </div>
      <Field label="About you">
        <textarea value={form.bio} onChange={set("bio")} rows={3} maxLength={500} className={inputClass} />
      </Field>
      <label className="flex items-center gap-2 text-body">
        <input type="checkbox" checked={form.is_public} onChange={(e) => setForm({ ...form, is_public: e.target.checked })} className="accent-[var(--accent)]" />
        Public profile (others can see your profile, flights and live position)
      </label>
      <div className="flex items-center gap-3">
        <Button onClick={() => void save()}>Save profile</Button>
        {msg && <span className={`text-micro ${msg.ok ? "text-good" : "text-bad"}`}>{msg.text}</span>}
      </div>
    </Section>
  );
}

function TrackerForm() {
  const [s, setS] = useState<TrackerSettings | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    void tracker.getSettings().then(setS);
  }, []);
  if (!hasTracker) {
    return (
      <Section title="Simulator">
        <p className="text-micro text-muted">Tracker settings are available in the Kronos Flight desktop app.</p>
      </Section>
    );
  }
  if (!s) return null;
  const update = (patch: Partial<TrackerSettings>) => {
    setS({ ...s, ...patch });
    setSaved(false);
  };
  return (
    <Section title="Simulator">
      <Field label="Track flights from">
        <select value={s.sim} onChange={(e) => update({ sim: e.target.value as TrackerSettings["sim"] })} className={inputClass}>
          <option value="auto">Automatic (MSFS and X-Plane)</option>
          <option value="msfs">Microsoft Flight Simulator only</option>
          <option value="xplane">X-Plane only</option>
          <option value="off">Off</option>
        </select>
      </Field>
      <div className="grid grid-cols-[1fr_110px] gap-3">
        <Field label="X-Plane address" hint="Leave as 127.0.0.1 when X-Plane runs on this PC.">
          <input value={s.xplaneHost} onChange={(e) => update({ xplaneHost: e.target.value })} className={inputClass} />
        </Field>
        <Field label="UDP port">
          <input type="number" value={s.xplanePort} onChange={(e) => update({ xplanePort: Number(e.target.value) })} className={inputClass} />
        </Field>
      </div>
      <div className="grid grid-cols-[1fr_110px] gap-3">
        <Field label="MSFS on another PC (optional)" hint="Empty = MSFS on this PC. Otherwise the IP of a SimConnect TCP server.">
          <input value={s.msfsHost} onChange={(e) => update({ msfsHost: e.target.value })} className={inputClass} placeholder="192.168.1.20" />
        </Field>
        <Field label="Port">
          <input type="number" value={s.msfsPort} onChange={(e) => update({ msfsPort: Number(e.target.value) })} className={inputClass} />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-body">
        <input type="checkbox" checked={s.publicFlights} onChange={(e) => update({ publicFlights: e.target.checked })} className="accent-[var(--accent)]" />
        New flights are public
      </label>
      <div className="flex items-center gap-3">
        <Button
          onClick={() =>
            void (async () => {
              // Screenshot options are saved on their own (below); keep the stored ones.
              const fresh = await tracker.getSettings();
              await tracker.saveSettings({ ...s, screenshotDetection: fresh?.screenshotDetection ?? true, screenshotFolders: fresh?.screenshotFolders ?? [] });
              setSaved(true);
            })()
          }
        >
          Save simulator settings
        </Button>
        {saved && <span className="text-micro text-good">Saved.</span>}
      </div>
    </Section>
  );
}

/** Accent colour: a picker, R/G/B values and a few presets. Applied at once, remembered on this computer. */
function AppearanceForm() {
  const accent = useAccent();
  const rgb = hexToRgb(accent) ?? [255, 107, 61];
  const setChannel = (i: number, v: number) => {
    const next = [...rgb] as Rgb;
    next[i] = Number.isFinite(v) ? Math.max(0, Math.min(255, v)) : 0;
    setAccent(rgbToHex(next));
  };
  return (
    <Section title="Appearance">
      <div className="flex items-center gap-3">
        <label className="relative h-10 w-10 shrink-0 cursor-pointer overflow-hidden rounded-full ring-2 ring-white/10" title="Pick a colour">
          <span className="absolute inset-0" style={{ background: accent }} />
          <input type="color" value={accent} onChange={(e) => setAccent(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" aria-label="Accent colour" />
        </label>
        <div className="grid flex-1 grid-cols-3 gap-2">
          {(["R", "G", "B"] as const).map((c, i) => (
            <label key={c} className="flex items-center gap-2 rounded-md bg-panel-3 px-2.5 py-1.5">
              <span className="text-[12px] text-muted">{c}</span>
              <input
                type="number"
                min={0}
                max={255}
                value={rgb[i]}
                onChange={(e) => setChannel(i, Number(e.target.value))}
                className="tabular w-full min-w-0 bg-transparent text-body text-text focus:outline-none"
                aria-label={`${c} (0-255)`}
              />
            </label>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {ACCENT_PRESETS.map((p) => (
          <button
            key={p}
            onClick={() => setAccent(p)}
            className={`h-6 w-6 rounded-full ${p === accent ? "ring-2 ring-white ring-offset-2 ring-offset-[var(--card)]" : "ring-1 ring-white/10"}`}
            style={{ background: p }}
            aria-label={`Use ${p}`}
            aria-pressed={p === accent}
          />
        ))}
        {accent !== DEFAULT_ACCENT && (
          <button onClick={() => setAccent(DEFAULT_ACCENT)} className="ml-auto rounded-full px-2.5 py-1 text-[12px] text-muted hover:bg-panel-3 hover:text-text">
            Reset
          </button>
        )}
      </div>
      <div className="flex items-center gap-3">
        <Button>Example button</Button>
        <span className="tabular text-[12px] text-muted">
          {accent.toUpperCase()} · rgb({rgb.join(", ")})
        </span>
      </div>
    </Section>
  );
}

/** Screenshot detection: on/off and the folders searched. Changes are saved at once. */
function ScreenshotForm() {
  const [s, setS] = useState<TrackerSettings | null>(null);
  const [folders, setFolders] = useState<ScreenshotFolder[]>([]);
  const refresh = async () => {
    setS(await tracker.getSettings());
    setFolders(await tracker.screenshotFolders());
  };
  useEffect(() => {
    void refresh();
  }, []);
  if (!hasTracker || !s) return null;

  const save = async (patch: Pick<Partial<TrackerSettings>, "screenshotDetection" | "screenshotFolders">) => {
    const fresh = (await tracker.getSettings()) ?? s;
    await tracker.saveSettings({ ...fresh, ...patch });
    await refresh();
  };
  const addFolder = async () => {
    const picked = await openDialog({ directory: true, multiple: false, title: "Folder with simulator screenshots" });
    if (typeof picked !== "string" || s.screenshotFolders.includes(picked)) return;
    await save({ screenshotFolders: [...s.screenshotFolders, picked] });
  };

  return (
    <Section title="Screenshots">
      <label className="flex items-start gap-2 text-body">
        <input
          type="checkbox"
          checked={s.screenshotDetection}
          onChange={(e) => void save({ screenshotDetection: e.target.checked })}
          className="mt-0.5 accent-[var(--accent)]"
        />
        <span>
          Offer screenshots taken during a flight
          <span className="block text-[12px] text-muted">Kronos Flight asks before anything is uploaded.</span>
        </span>
      </label>
      {s.screenshotDetection && (
        <>
          <ul className="tile px-3 py-1 text-[12px]">
            {folders.length === 0 && <li className="py-2 text-muted">No screenshot folders found on this PC yet. Add the folder your simulator saves to.</li>}
            {folders.map((f) => (
              <li key={f.path} className="flex items-center justify-between gap-2 py-2 [&+&]:border-t [&+&]:border-white/[0.06]">
                <span className="selectable min-w-0 truncate" title={f.path}>
                  {f.path}
                </span>
                {f.custom ? (
                  <button
                    onClick={() => void save({ screenshotFolders: s.screenshotFolders.filter((p) => p !== f.path) })}
                    className="shrink-0 rounded-full px-2 py-0.5 text-muted hover:bg-panel-3 hover:text-text"
                  >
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
        </>
      )}
    </Section>
  );
}

export function Settings() {
  const { session } = useAuth();
  return (
    <PanelStack>
      <Panel eyebrow="Configuration" title="Settings" width="w-[460px]" className="min-h-0">
        <ProfileForm />
        <AppearanceForm />
        <TrackerForm />
        <ScreenshotForm />
        <Section title="Account">
          <p className="text-body">
            Signed in as <span className="selectable font-medium">{session?.user.email}</span>
          </p>
          <Button variant="secondary" onClick={() => void supabase.auth.signOut()}>
            Sign out
          </Button>
        </Section>
      </Panel>
    </PanelStack>
  );
}
