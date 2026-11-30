import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button, Field, inputClass } from "../components/ui";
import { useAuth } from "../lib/auth";
import { supabase } from "../lib/supabase";
import { hasTracker, tracker, type TrackerSettings } from "../lib/tracker";
import { Panel, PanelStack } from "../shell/Panel";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 border-b border-line p-4 last:border-b-0">
      <h3 className="text-micro font-semibold uppercase tracking-wide text-muted">{title}</h3>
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
        <input type="checkbox" checked={form.is_public} onChange={(e) => setForm({ ...form, is_public: e.target.checked })} className="accent-[#22c55e]" />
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
        <p className="text-micro text-muted">Tracker settings are available in the Nimbus desktop app.</p>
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
        <input type="checkbox" checked={s.publicFlights} onChange={(e) => update({ publicFlights: e.target.checked })} className="accent-[#22c55e]" />
        New flights are public
      </label>
      <div className="flex items-center gap-3">
        <Button
          onClick={() =>
            void tracker.saveSettings(s).then(() => {
              setSaved(true);
            })
          }
        >
          Save simulator settings
        </Button>
        {saved && <span className="text-micro text-good">Saved.</span>}
      </div>
    </Section>
  );
}

export function Settings() {
  const { session } = useAuth();
  return (
    <PanelStack>
      <Panel eyebrow="Configuration" title="Settings" width="w-[460px]" className="min-h-0">
        <ProfileForm />
        <TrackerForm />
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
