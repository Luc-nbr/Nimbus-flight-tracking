import { useState } from "react";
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
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {link("email", "Change email")}
        {link("password", "Change password")}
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
