/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string;
  readonly VITE_SUPABASE_ANON_KEY: string;
  readonly VITE_WEB_URL?: string;
}

/** The app version from package.json (same as tauri.conf.json). */
declare const __APP_VERSION__: string;
