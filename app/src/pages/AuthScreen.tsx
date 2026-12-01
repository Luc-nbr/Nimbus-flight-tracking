import { useState } from "react";
import { Logo } from "../components/Logo";
import { Button, Field, inputClass } from "../components/ui";
import { configured, supabase } from "../lib/supabase";

/** Sign in / sign up, shown over the (blurred) world map. */
export function AuthScreen() {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [username, setUsername] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === "login") {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) setError(error.message === "Invalid login credentials" ? "Wrong email or password." : error.message);
        return;
      }
      const name = username.trim().toLowerCase();
      if (!/^[a-z0-9_]{3,24}$/.test(name)) return setError("Pilot names are 3-24 characters: letters, numbers and _.");
      if (password.length < 8) return setError("Use a password of at least 8 characters.");
      const { data: free } = await supabase.rpc("username_available", { name });
      if (free === false) return setError(`The name "${name}" is taken.`);
      const { data, error } = await supabase.auth.signUp({ email: email.trim(), password, options: { data: { username: name } } });
      if (error) return setError(error.message);
      if (!data.session) setMessage(`We sent a confirmation link to ${email}. Open it, then sign in here.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="absolute inset-0 z-40 grid place-items-center bg-bg/70 backdrop-blur-sm">
      <div className="w-full max-w-sm rounded-sm border border-line bg-panel p-6 shadow-2xl">
        <div className="mb-5 text-center">
          <Logo className="mx-auto h-11 w-11" />
          <h1 className="mt-3 text-h3 font-semibold">{mode === "login" ? "Welcome back, captain" : "Create your pilot account"}</h1>
          <p className="mt-1 text-body text-muted">Free flight tracking for MSFS and X-Plane. No premium tier.</p>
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
        ) : (
          <form onSubmit={(e) => void submit(e)} className="space-y-3">
            {mode === "signup" && (
              <Field label="Pilot name" hint="Shown on the live map and your profile.">
                <input value={username} onChange={(e) => setUsername(e.target.value)} className={inputClass} placeholder="skyhawk_luc" autoComplete="username" required />
              </Field>
            )}
            <Field label="Email">
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} autoComplete="email" required />
            </Field>
            <Field label="Password">
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={inputClass}
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                required
              />
            </Field>
            {error && <p className="rounded-sm bg-bad/10 px-3 py-2 text-body text-bad">{error}</p>}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? "One moment…" : mode === "login" ? "Sign in" : "Create free account"}
            </Button>
            <p className="text-center text-body text-muted">
              {mode === "login" ? "New to Kronos Flight? " : "Already have an account? "}
              <button type="button" onClick={() => (setError(null), setMode(mode === "login" ? "signup" : "login"))} className="text-accent hover:underline">
                {mode === "login" ? "Create an account" : "Sign in"}
              </button>
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
