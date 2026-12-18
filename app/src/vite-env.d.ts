/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string;
  readonly VITE_SUPABASE_ANON_KEY: string;
  readonly VITE_WEB_URL?: string;
  /** MapTiler key for sharp satellite imagery when zoomed in (optional). */
  readonly VITE_MAPTILER_KEY?: string;
}

/** The app version from package.json (same as tauri.conf.json). */
declare const __APP_VERSION__: string;
