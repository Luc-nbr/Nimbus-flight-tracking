import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../lib/auth";
import { COMPANION_URL, supabase } from "../lib/supabase";
import { Button, Field, inputClass } from "./ui";

type Msg = { ok: boolean; text: string } | null;

function Note({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <p className={`rounded-md px-3 py-2 text-[12px] ${msg.ok ? "bg-good/10 text-good" : "bg-bad/10 text-bad"}`} role={msg.ok ? "status" : "alert"}>
      {msg.text}
    </p>
  );
}

/** Opened from a reset-password email: choose a new password. */
export function PasswordRecoveryDialog() {
  const { recovering, endRecovery } = useAuth();
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  if (!recovering) return null;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 8) return setMsg({ ok: false, text: "Use a password of at least 8 characters." });
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (error) return setMsg({ ok: false, text: error.message });
    endRecovery();
  };
  return (
    <div className="absolute inset-0 z-50 grid place-items-center bg-bg/70 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Choose a new password">
      <form onSubmit={(e) => void save(e)} className="w-full max-w-sm space-y-3 rounded-2xl border border-line bg-panel p-6 shadow-2xl">
        <h2 className="text-h3 font-semibold">Choose a new password</h2>
        <p className="text-body text-muted">You opened a reset link. Pick a new password for your account.</p>
        <Field label="New password">
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} autoComplete="new-password" autoFocus required />
        </Field>
        <Note msg={msg} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={endRecovery}>
            Later
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save password"}
          </Button>
        </div>
      </form>
    </div>
  );
}

/** Email, password, sign out and deleting the account, for the settings page. */
export function AccountSection() {
  const { session, profile } = useAuth();
  const [open, setOpen] = useState<"email" | "password" | "delete" | null>(null);
  // Accounts made with Google or Discord have no password until they set one.
  const hasPassword = (session?.user.identities ?? []).some((i) => i.provider === "email");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);

  const toggle = (which: typeof open) => {
    setMsg(null);
    setOpen(open === which ? null : which);
  };

  const changeEmail = async () => {
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ email: email.trim() }, { emailRedirectTo: COMPANION_URL });
    setBusy(false);
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text: `Confirm the change with the links we sent to your old and new address.` });
  };

  const changePassword = async () => {
    if (password.length < 8) return setMsg({ ok: false, text: "Use a password of at least 8 characters." });
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (!error) setPassword("");
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text: "Password changed." });
  };

  const deleteAccount = async () => {
    if (!session || !profile || confirm.trim().toLowerCase() !== profile.username) return;
    setBusy(true);
    // Screenshot files first (the database rows go with the account).
    const { data: media } = await supabase.from("flight_media").select("storage_path").eq("user_id", session.user.id);
    const paths = (media ?? []).map((m: { storage_path: string }) => m.storage_path);
    for (let i = 0; i < paths.length; i += 100) await supabase.storage.from("flight-media").remove(paths.slice(i, i + 100));
    const { error } = await supabase.rpc("delete_my_account");
    setBusy(false);
    if (error) return setMsg({ ok: false, text: error.message });
    await supabase.auth.signOut();
  };

  const link = (which: typeof open, label: string) => (
    <button onClick={() => toggle(which)} className={`text-[12px] hover:underline ${which === "delete" ? "text-bad" : "text-accent"}`} aria-expanded={open === which}>
      {label}
    </button>
  );

  return (
    <div className="space-y-3">
      <p className="text-body">
        Signed in as <span className="selectable font-medium">{session?.user.email}</span>
      </p>
      <SignInMethods />
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {link("email", "Change email")}
        {link("password", hasPassword ? "Change password" : "Set a password")}
        {link("delete", "Delete account")}
      </div>
      {open === "email" && (
        <div className="space-y-2">
          <Field label="New email address">
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} autoComplete="email" />
          </Field>
          <Button variant="secondary" disabled={busy || !email.includes("@")} onClick={() => void changeEmail()}>
            Send confirmation
          </Button>
        </div>
      )}
      {open === "password" && (
        <div className="space-y-2">
          <Field label="New password" hint="At least 8 characters.">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} autoComplete="new-password" />
          </Field>
          <Button variant="secondary" disabled={busy || !password} onClick={() => void changePassword()}>
            Save password
          </Button>
        </div>
      )}
      {open === "delete" && profile && (
        <div className="space-y-2 rounded-xl bg-bad/[0.06] p-3">
          <p className="text-[12px] text-text">
            This removes your profile, all your flights, screenshots, friends, team memberships and the teams you created, for good. Type <span className="font-mono">{profile.username}</span> to
            confirm.
          </p>
          <input value={confirm} onChange={(e) => setConfirm(e.target.value)} className={inputClass} aria-label="Your pilot name" />
          <Button variant="danger" disabled={busy || confirm.trim().toLowerCase() !== profile.username} onClick={() => void deleteAccount()}>
            {busy ? "Deleting…" : "Delete my account"}
          </Button>
        </div>
      )}
      <Note msg={msg} />
      <Button variant="secondary" onClick={() => void supabase.auth.signOut()}>
        Sign out
      </Button>
    </div>
  );
}

/**
 * First sign-in with Google or Discord: the profile got a pilot name from the
 * provider; let the pilot keep or change it once.
 */
export function PilotNameDialog() {
  const { profile, refreshProfile } = useAuth();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (profile?.needs_setup) setName(profile.username);
  }, [profile?.needs_setup, profile?.username]);
  if (!profile?.needs_setup) return null;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const wanted = name.trim().toLowerCase();
    if (!/^[a-z0-9_]{3,24}$/.test(wanted)) return setMsg({ ok: false, text: "Pilot names are 3-24 characters: letters, numbers and _." });
    setBusy(true);
    if (wanted !== profile.username) {
      const { data: free } = await supabase.rpc("username_available", { name: wanted });
      if (free === false) {
        setBusy(false);
        return setMsg({ ok: false, text: `The name "${wanted}" is taken.` });
      }
    }
    const { error } = await supabase.from("profiles").update({ username: wanted, needs_setup: false }).eq("id", profile.id);
    setBusy(false);
    if (error) return setMsg({ ok: false, text: error.code === "23505" ? `The name "${wanted}" is taken.` : error.message });
    refreshProfile();
    void qc.invalidateQueries({ queryKey: ["pilot"] });
  };

  return (
    <div className="fade-enter absolute inset-0 z-50 grid place-items-center bg-bg/70 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Choose your pilot name">
      <form onSubmit={(e) => void save(e)} className="pop-enter w-full max-w-sm space-y-3 rounded-2xl border border-line bg-panel p-6 shadow-2xl">
        {profile.avatar_url && <img src={profile.avatar_url} alt="" className="h-12 w-12 rounded-full object-cover" referrerPolicy="no-referrer" />}
        <h2 className="text-h3 font-semibold">Welcome{profile.display_name ? `, ${profile.display_name}` : ""}</h2>
        <p className="text-body text-muted">Choose your pilot name. Other pilots see it on the live map, in the community and on your profile. You can change it later in Settings.</p>
        <Field label="Pilot name" hint="3-24 characters: letters, numbers and _.">
          <input value={name} onChange={(e) => (setName(e.target.value), setMsg(null))} className={inputClass} autoFocus autoComplete="username" />
        </Field>
        <Note msg={msg} />
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? "Saving…" : "Continue"}
        </Button>
      </form>
    </div>
  );
}

const PROVIDER_LABEL: Record<string, string> = { email: "Email and password", google: "Google", discord: "Discord" };

/** How this account can sign in (email/password, Google, Discord). */
export function SignInMethods() {
  const { session } = useAuth();
  const ids = session?.user.identities ?? [];
  const providers = Array.from(new Set(ids.map((i) => i.provider)));
  if (!providers.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-[12px]">
      <span className="text-muted">Sign in with</span>
      {providers.map((p) => (
        <span key={p} className="rounded-full bg-panel-3 px-2.5 py-0.5 text-text">
          {PROVIDER_LABEL[p] ?? p}
        </span>
      ))}
    </div>
  );
}
