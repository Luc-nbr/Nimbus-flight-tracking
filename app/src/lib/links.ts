import { openUrl } from "@tauri-apps/plugin-opener";
import { hasTracker } from "./tracker";

/** Open a web page: the system browser in the desktop app, a new tab on the web. */
export function openLink(url: string) {
  if (hasTracker) void openUrl(url);
  else window.open(url, "_blank", "noopener");
}
