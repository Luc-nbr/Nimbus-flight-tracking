import { createClient } from "@supabase/supabase-js";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";
import { COMPANION_URL, SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from "./supabase";
import { hasTracker } from "./tracker";

export type Provider = "google" | "discord";
export const PROVIDER_NAME: Record<Provider, string> = { google: "Google", discord: "Discord" };

/** Which providers the server has switched on (Supabase's public auth settings). */
export function useProviders(): Record<Provider, boolean> | null {
  const [on, setOn] = useState<Record<Provider, boolean> | null>(null);
  useEffect(() => {
    fetch(`${SUPABASE_URL}/auth/v1/settings`, { headers: { apikey: SUPABASE_ANON_KEY } })
      .then((r) => r.json())
      .then((s: { external?: Record<string, boolean> }) => setOn({ google: Boolean(s.external?.google), discord: Boolean(s.external?.discord) }))
      .catch(() => setOn({ google: false, discord: false }));
  }, []);
  return on;
}

/**
 * Sign in with Google or Discord. In the browser the page goes to the
 * provider and comes back to the web companion signed in. In the desktop app
 * the provider opens in the system browser (Google does not allow sign-in in
 * an app's own window) and returns the code to a local listener (see
 * src-tauri/src/oauth.rs); the code is exchanged here and the session handed
 * to the app's client. Resolves once signed in (desktop) or when leaving the page (web).
 */
export async function signInWithProvider(provider: Provider): Promise<void> {
  if (!hasTracker) {
    const { error } = await supabase.auth.signInWithOAuth({ provider, options: { redirectTo: COMPANION_URL } });
    if (error) throw error;
    return;
  }

  const port = await invoke<number>("oauth_start");
  // A short-lived client just for this sign-in: PKCE (the code comes back to
  // 127.0.0.1, tokens never pass through the browser's address bar), kept in memory.
  const pkce = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { flowType: "pkce", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "kronos-oauth" },
  });
  const { data, error } = await pkce.auth.signInWithOAuth({
    provider,
    options: { redirectTo: `http://127.0.0.1:${port}/auth/callback`, skipBrowserRedirect: true },
  });
  if (error || !data.url) throw error ?? new Error("Could not start the sign-in.");
  await openUrl(data.url);

  const params = new URLSearchParams(await invoke<string>("oauth_finish"));
  const failure = params.get("error_description") ?? params.get("error");
  if (failure) throw new Error(failure.replace(/\+/g, " "));
  const code = params.get("code");
  if (!code) throw new Error("The sign-in did not return a code. Try again.");
  const { data: exchanged, error: exchangeError } = await pkce.auth.exchangeCodeForSession(code);
  if (exchangeError || !exchanged.session) throw exchangeError ?? new Error("Could not finish the sign-in.");
  const { error: setError } = await supabase.auth.setSession({ access_token: exchanged.session.access_token, refresh_token: exchanged.session.refresh_token });
  if (setError) throw setError;
}
