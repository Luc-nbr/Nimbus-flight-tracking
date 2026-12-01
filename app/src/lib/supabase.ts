import { createClient } from "@supabase/supabase-js";
import { isTauri } from "@tauri-apps/api/core";

export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
export const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
export const configured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

/** The website; the web companion (this app in a browser) lives under /app/. */
export const WEB_URL = (import.meta.env.VITE_WEB_URL || "https://kronosflight.nl").replace(/\/$/, "");
export const COMPANION_URL = `${WEB_URL}/app/`;
export const DOWNLOAD_URL = `${WEB_URL}/download/`;

/**
 * One client for the whole app; the session lives in the webview's storage.
 * In the browser, links from emails (confirm, reset password) arrive with the
 * session in the URL and are picked up here.
 */
export const supabase = createClient(SUPABASE_URL || "http://localhost", SUPABASE_ANON_KEY || "missing", {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: !isTauri() },
});
