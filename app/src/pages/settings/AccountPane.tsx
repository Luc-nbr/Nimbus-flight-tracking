import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AccountSection } from "../../components/Account";
import { Button, Field, inputClass } from "../../components/ui";
import { useAuth } from "../../lib/auth";
import { supabase } from "../../lib/supabase";
import { Group, Msg, Row, Toggle } from "./controls";

export function AccountPane() {
  const { profile, refreshProfile } = useAuth();
  const qc = useQueryClient();
  const [form, setForm] = useState({ username: "", display_name: "", bio: "", home_airport: "", is_public: true });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (profile)
      setForm({
        username: profile.username,
        display_name: profile.display_name ?? "",
        bio: profile.bio ?? "",
        home_airport: profile.home_airport ?? "",
        is_public: profile.is_public,
      });
  }, [profile]);
  if (!profile) return null;

  const save = async () => {
    const username = form.username.trim().toLowerCase();
    if (!/^[a-z0-9_]{3,24}$/.test(username)) return setMsg({ ok: false, text: "Pilot names are 3-24 characters: letters, numbers and _." });
    const home = form.home_airport.trim().toUpperCase();
    if (home && !/^[A-Z0-9]{3,7}$/.test(home)) return setMsg({ ok: false, text: "Home airport must be an ICAO code like EHAM." });
    const { error } = await supabase
      .from("profiles")
      .update({ username, display_name: form.display_name.trim() || null, bio: form.bio.trim() || null, home_airport: home || null, is_public: form.is_public })
      .eq("id", profile.id);
    if (error) return setMsg({ ok: false, text: error.code === "23505" ? "That pilot name is taken." : error.message });
    setMsg({ ok: true, text: "Saved." });
    refreshProfile();
    void qc.invalidateQueries({ queryKey: ["pilot"] });
  };
  const set = (k: "username" | "display_name" | "bio" | "home_airport") => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [k]: e.target.value });

  return (
    <div className="space-y-6">
      <Group title="Profile" description="How other pilots see you on the map, in the community and on your profile.">
        <div className="grid grid-cols-2 gap-3 py-3 max-sm:grid-cols-1">
          <Field label="Pilot name">
            <input value={form.username} onChange={set("username")} className={inputClass} autoComplete="username" />
          </Field>
          <Field label="Display name">
            <input value={form.display_name} onChange={set("display_name")} className={inputClass} maxLength={60} />
          </Field>
          <Field label="Home airport">
            <input value={form.home_airport} onChange={set("home_airport")} className={inputClass} placeholder="EHAM" />
          </Field>
        </div>
        <div className="py-3">
          <Field label="About you">
            <textarea value={form.bio} onChange={set("bio")} rows={3} maxLength={500} className={inputClass} />
          </Field>
        </div>
        <Row label="Public profile" hint="Others can see your profile, your public flights and your live position.">
          <Toggle checked={form.is_public} onChange={(v) => setForm({ ...form, is_public: v })} label="Public profile" />
        </Row>
        <div className="flex items-center gap-3 py-3">
          <Button onClick={() => void save()}>Save profile</Button>
          <Msg msg={msg} />
        </div>
      </Group>

      <Group title="Sign-in and security">
        <div className="py-3">
          <AccountSection />
        </div>
      </Group>
    </div>
  );
}
