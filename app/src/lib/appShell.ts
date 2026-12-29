import { invoke } from "./log";
import { useEffect, useState } from "react";
import { hasTracker } from "./tracker";

/** How the desktop window behaves on this PC (src-tauri/src/shell.rs). */
export interface AppSettings {
  /** The close button hides the window to the tray; tracking carries on. */
  closeToTray: boolean;
  /** Start Kronos Flight in the tray when you sign in to Windows. */
  startAtLogin: boolean;
  /** Claude may set up the controls (Controls page). */
  claude: boolean;
}

export const appShell = {
  settings: () => invoke<AppSettings>("app_settings"),
  save: (settings: AppSettings) => invoke<void>("app_save_settings", { settings }),
  openLog: () => invoke<void>("open_log_file"),
  /** Everything needed to look into a problem, in one file. False when cancelled. */
  saveReport: (details: string) => invoke<boolean>("save_log_report", { details }),
};

/** The window settings and a saver; null in the browser or while loading. */
export function useAppSettings(): [AppSettings | null, (patch: Partial<AppSettings>) => Promise<string | null>] {
  const [s, setS] = useState<AppSettings | null>(null);
  useEffect(() => {
    if (hasTracker) void appShell.settings().then(setS).catch(() => setS(null));
  }, []);
  const save = async (patch: Partial<AppSettings>) => {
    if (!s) return null;
    const next = { ...s, ...patch };
    try {
      await appShell.save(next);
      setS(next);
      return null;
    } catch (e) {
      return String(e);
    }
  };
  return [s, save];
}
