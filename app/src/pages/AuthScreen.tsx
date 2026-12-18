import { useEffect, useState } from "react";
import { Logo } from "../components/Logo";
import { Button, Field, inputClass } from "../components/ui";
import { COMPANION_URL, DOWNLOAD_URL, configured, supabase } from "../lib/supabase";
import { hasTracker } from "../lib/tracker";
import { PROVIDER_NAME, signInWithProvider, useProviders, type Provider } from "../lib/oauth";

/** Sign in / sign up, shown over the (blurred) world map. */
export function AuthScreen() {
  const [mode, setMode] = useState<"login" | "signup" | "forgot" | "verify">("login");
  const [code, setCode] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // "Send a new code" waits a minute between emails.
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  /** Show the code entry for this address (after sign-up, or when it is not confirmed yet). */
  const toVerify = (note: string | null = null) => {
    setCode("");
    setMode("verify");
    setCooldown(60);
    setError(note);
  };

  const resend = async () => {
    setError(null);
    const { error } = await supabase.auth.resend({ type: "signup", email: email.trim(), options: { emailRedirectTo: COMPANION_URL } });
    if (error) return setError(error.message);
    setCooldown(60);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === "forgot") {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: COMPANION_URL });
        if (error) return setError(error.message);
        setMessage(`If ${email.trim()} has an account, a link to choose a new password is on its way.`);
        return;
      }
      if (mode === "verify") {
        const token = code.replace(/\D/g, "");
        if (token.length < 6) return setError("Enter the 6-digit code from the email.");
        // On success Supabase signs the pilot in; the app takes over from here.
        const { error } = await supabase.auth.verifyOtp({ email: email.trim(), token, type: "signup" });
        if (error) setError(/expired|invalid/i.test(error.message) ? "That code is wrong or has expired. Check the latest email, or send a new code." : error.message);
        return;
      }
      if (mode === "login") {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error && /not confirmed/i.test(error.message)) {
          await supabase.auth.resend({ type: "signup", email: email.trim(), options: { emailRedirectTo: COMPANION_URL } });
          return toVerify();
        }
        if (error) setError(error.message === "Invalid login credentials" ? "Wrong email or password." : error.message);
        return;
      }
      const name = username.trim().toLowerCase();
      if (!/^[a-z0-9_]{3,24}$/.test(name)) return setError("Pilot names are 3-24 characters: letters, numbers and _.");
      if (password.length < 8) return setError("Use a password of at least 8 characters.");
      const { data: free } = await supabase.rpc("username_available", { name });
      if (free === false) return setError(`The name "${name}" is taken.`);
      const { data, error } = await supabase.auth.signUp({ email: email.trim(), password, options: { data: { username: name }, emailRedirectTo: COMPANION_URL } });
      if (error) return setError(error.message);
      if (!data.session) toVerify();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="absolute inset-0 z-40 grid place-items-center bg-bg/70 backdrop-blur-sm">
      <div className="w-full max-w-sm rounded-sm border border-line bg-panel p-6">
        <div className="mb-5 text-center">
          <Logo className="mx-auto h-11 w-11" />
          <h1 className="mt-3 text-h3 font-semibold">
            {mode === "login" ? "Welcome back, captain" : mode === "signup" ? "Create your pilot account" : mode === "verify" ? "Check your email" : "Reset your password"}
          </h1>
          <p className="mt-1 text-body text-muted">
            {mode === "verify" ? (
              <>
                We sent an email to <span className="text-text">{email.trim()}</span>. Enter the 6-digit code, or open the link in it.
              </>
            ) : (
              "Free flight tracking for MSFS and X-Plane. No premium tier."
            )}
          </p>
        </div>
        {!configured ? (
          <p className="rounded-sm bg-bad/10 p-3 text-body text-bad">
            No server configured. Copy app/.env.example to app/.env and fill in your Supabase URL and anon key, then rebuild.
          </p>
        ) : message ? (
          <div className="space-y-4">
            <p className="rounded-sm bg-good/10 p-3 text-body text-good">{message}</p>
            <Button className="w-full" onClick={() => (setMessage(null), setMode("login"))}>
              Go to sign in
            </Button>
          </div>
        ) : mode === "verify" ? (
          <form onSubmit={(e) => void submit(e)} className="space-y-3">
            <Field label="Confirmation code">
              <input
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                className={`${inputClass} text-center font-mono text-[22px] tracking-[0.5em]`}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
                aria-label="6-digit confirmation code"
                autoFocus
                required
              />
            </Field>
            {error && <p className="rounded-sm bg-bad/10 px-3 py-2 text-body text-bad">{error}</p>}
            <Button type="submit" className="w-full" disabled={busy || code.length < 6}>
              {busy ? "One moment…" : "Confirm and sign in"}
            </Button>
            <p className="text-center text-body text-muted">
              No email? Check your spam folder, or{" "}
              <button type="button" onClick={() => void resend()} disabled={cooldown > 0} className="text-accent hover:underline disabled:text-muted disabled:no-underline">
                {cooldown > 0 ? `send a new code in ${cooldown}s` : "send a new code"}
              </button>
              .
            </p>
            <p className="text-center text-body text-muted">
              <button type="button" onClick={() => (setError(null), setMode("login"))} className="text-accent hover:underline">
                Back to sign in
              </button>
            </p>
          </form>
        ) : (
          <>
          {mode !== "forgot" && <ProviderButtons onError={setError} />}
          <form onSubmit={(e) => void submit(e)} className="space-y-3">
            {mode === "signup" && (
              <Field label="Pilot name" hint="Shown on the live map and your profile.">
                <input value={username} onChange={(e) => setUsername(e.target.value)} className={inputClass} placeholder="skyhawk_luc" autoComplete="username" required />
              </Field>
            )}
            <Field label="Email">
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} autoComplete="email" required />
            </Field>
            {mode !== "forgot" && (
            <Field
              label="Password"
              hint={
                mode === "login" ? (
                  <button type="button" onClick={() => (setError(null), setMode("forgot"))} className="text-accent hover:underline">
                    Forgot your password?
                  </button>
                ) : undefined
              }
            >
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={inputClass}
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                required
              />
            </Field>
            )}
            {error && <p className="rounded-sm bg-bad/10 px-3 py-2 text-body text-bad">{error}</p>}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? "One moment…" : mode === "login" ? "Sign in" : mode === "signup" ? "Create free account" : "Send reset link"}
            </Button>
            <p className="text-center text-body text-muted">
              {mode === "login" ? "New to Kronos Flight? " : mode === "signup" ? "Already have an account? " : "Remembered it? "}
              <button type="button" onClick={() => (setError(null), setMode(mode === "login" ? "signup" : "login"))} className="text-accent hover:underline">
                {mode === "login" ? "Create an account" : "Sign in"}
              </button>
            </p>
            {!hasTracker && (
              <p className="text-center text-[12px] text-muted">
                Tracking flights needs the desktop app.{" "}
                <a href={DOWNLOAD_URL} className="text-accent hover:underline">
                  Download Kronos Flight
                </a>
              </p>
            )}
          </form>
          </>
        )}
      </div>
    </div>
  );
}

const GoogleMark = () => (
  <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
    <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
    <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
    <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
    <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
  </svg>
);

const DiscordMark = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden fill="currentColor">
    <path d="M20.3 4.4A19.8 19.8 0 0 0 15.4 3l-.6 1.3a18.3 18.3 0 0 0-5.5 0L8.7 3a19.7 19.7 0 0 0-4.9 1.5C.6 9.2-.2 13.8.2 18.3a19.9 19.9 0 0 0 6 3l1.3-2a12.9 12.9 0 0 1-2-1l.5-.4a14.2 14.2 0 0 0 12.1 0l.5.4c-.6.4-1.3.7-2 1l1.3 2a19.8 19.8 0 0 0 6-3c.5-5.2-.8-9.7-3.6-13.9zM8.5 15.5c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4zm7 0c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4z" />
  </svg>
);

/** "Continue with Google / Discord", and a divider to the email form. */
function ProviderButtons({ onError }: { onError: (e: string | null) => void }) {
  const enabled = useProviders();
  const [busy, setBusy] = useState<Provider | null>(null);
  const go = async (p: Provider) => {
    onError(null);
    if (enabled && !enabled[p]) return onError(`Signing in with ${PROVIDER_NAME[p]} is not set up on the server yet.`);
    setBusy(p);
    try {
      await signInWithProvider(p);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const base = "flex h-10 w-full items-center justify-center gap-2.5 rounded-md text-body font-medium transition-colors disabled:opacity-60";
  // Only providers switched on in Supabase get a button (both while the settings load).
  const shown = (p: Provider) => !enabled || enabled[p];
  if (enabled && !enabled.google && !enabled.discord) return null;
  return (
    <div className="space-y-2">
      {shown("google") && (
        <button type="button" onClick={() => void go("google")} disabled={Boolean(busy)} className={`${base} bg-white text-[#1f1f1f] hover:bg-[#f2f2f2]`}>
          <GoogleMark /> {busy === "google" ? (hasTracker ? "Continue in your browser…" : "One moment…") : "Continue with Google"}
        </button>
      )}
      {shown("discord") && (
        <button type="button" onClick={() => void go("discord")} disabled={Boolean(busy)} className={`${base} bg-[#5865F2] text-white hover:bg-[#4752c4]`}>
          <DiscordMark /> {busy === "discord" ? (hasTracker ? "Continue in your browser…" : "One moment…") : "Continue with Discord"}
        </button>
      )}
      {busy && hasTracker && <p className="text-center text-[12px] text-muted">Finish signing in in the browser window that opened, then come back here.</p>}
      <div className="flex items-center gap-3 py-1 text-[12px] text-muted" aria-hidden>
        <span className="h-px flex-1 bg-hair-strong" />
        or with email
        <span className="h-px flex-1 bg-hair-strong" />
      </div>
    </div>
  );
}
