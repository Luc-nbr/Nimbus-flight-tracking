import { invoke as tauriInvoke, isTauri, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core";

/**
 * What the window does, for the log file of the desktop app (src-tauri/logfile.rs,
 * which also takes tokens and email addresses out): the screens you open, the
 * buttons you press, every command to the tracker, the network and all that
 * goes wrong. In a browser the last lines are kept in memory only
 * (`kronosLog()` in the console).
 */
export type Level = "error" | "warn" | "info" | "debug";
interface Entry {
  time: number;
  level: Level;
  area: string;
  message: string;
}

const FLUSH_MS = 1000;
/** The same line again within this time is counted, not written. */
const REPEAT_MS = 60_000;
/** No more lines than this in a flush: something that goes round and round must not fill the disk. */
const FLUSH_MAX = 60;
const RECENT = 500;

const desktop = isTauri();
let waiting: Entry[] = [];
let skipped = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const recent: Entry[] = [];
const seen = new Map<string, { since: number; again: number; entry: Entry }>();

function put(entry: Entry) {
  recent.push(entry);
  if (recent.length > RECENT) recent.shift();
  if (!desktop) return;
  if (waiting.length >= FLUSH_MAX && entry.level !== "error") skipped++;
  else waiting.push(entry);
  // What goes wrong is written at once: the window may be gone in a second.
  if (entry.level === "error") flush();
  else timer ??= setTimeout(flush, FLUSH_MS);
}

function flush() {
  clearTimeout(timer);
  timer = undefined;
  if (skipped) waiting.push({ time: Date.now(), level: "warn", area: "log", message: `${skipped} more lines were left out here.` });
  skipped = 0;
  const entries = waiting;
  waiting = [];
  if (entries.length) void tauriInvoke("app_log", { entries }).catch(() => {});
}

export function log(level: Level, area: string, message: string) {
  const now = Date.now();
  const key = `${level}|${area}|${message}`;
  const last = seen.get(key);
  if (last && now - last.since < REPEAT_MS) {
    last.again++;
    return;
  }
  if (last?.again) put({ ...last.entry, time: now, message: `(${last.again} more times) ${message}`.slice(0, 4000) });
  const entry = { time: now, level, area, message: message.slice(0, 4000) };
  if (!last?.again) put(entry);
  seen.set(key, { since: now, again: 0, entry });
}

// Lines that came again but stopped: how often, afterwards.
if (typeof window !== "undefined") {
  setInterval(() => {
    const now = Date.now();
    for (const [key, s] of seen) {
      if (now - s.since < REPEAT_MS) continue;
      seen.delete(key);
      if (s.again) put({ ...s.entry, time: now, message: `(${s.again} more times) ${s.entry.message}`.slice(0, 4000) });
    }
  }, REPEAT_MS);
}

/** The last lines of this window, without what lets somebody in or says who they are (in the desktop app logfile.rs does that). */
export function recentLog(): string {
  return withoutSecrets(recent.map((e) => `${new Date(e.time).toISOString()}  ${e.level.toUpperCase().padEnd(5)}  ${e.area}  ${e.message}`).join("\n"));
}

export const withoutSecrets = (text: string) => text.replace(/\b(eyJ|sb_secret)[\w.-]{14,}/g, "[token]").replace(/[\w.+%-]+@[\w-]+(\.[\w-]+)+/g, "[email]");

/** Anything that was thrown or logged, as text. */
export function describe(e: unknown): string {
  if (e instanceof Error) return e.stack?.includes(e.message) ? e.stack : `${e.name}: ${e.message}\n${e.stack ?? ""}`;
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e)?.slice(0, 1000) ?? String(e);
  } catch {
    return String(e);
  }
}

// ---------------------------------------------------------------------------
// Commands to the desktop app

/** Asked again and again: only written when they fail. */
const OFTEN = /^(tracker_status|window_quiet|set_session|addons_state|programs_state|scenery_state|printer_preview|airport_winds|find_screenshots|read_screenshot|\w+_image|flight_places|omroep_(publish_state|phase|joy_devices|read_sound)|controls_(state|stage|test|inputs|values|look|press|sync|sound|ports|panels|functions))$/;

/** Tauri's invoke, with a line in the log: what was asked, how long it took and why it failed. Never with what. */
export async function invoke<T>(command: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  const start = performance.now();
  try {
    const out = await tauriInvoke<T>(command, args, options);
    const ms = Math.round(performance.now() - start);
    if (!OFTEN.test(command) || ms > 3000) log("info", "command", `${command}, ${ms} ms`);
    return out;
  } catch (e) {
    log("warn", "command", `${command} failed: ${describe(e)}`);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Everything else in the window

/** Address without what is behind the question mark: that can hold names and keys. */
const place = (url: string) => {
  try {
    const u = new URL(url, location.href);
    return `${u.host}${u.pathname}`;
  } catch {
    return "?";
  }
};
const MAP_HOSTS = /openfreemap|eox\.at|maptiler|elevation-tiles/;
const SLOW_MS = 4000;

function watchNetwork() {
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    // Tauri's own way to the desktop app, and files of the app itself.
    if (!/^https?:/.test(url) || /ipc\.localhost|asset\.localhost|tauri\.localhost/.test(url)) return real(input, init);
    // A map tile has its place in its address: per kind, not each its own line.
    const where = MAP_HOSTS.test(url) ? `map tiles of ${place(url).split("/")[0]}` : place(url);
    const start = performance.now();
    try {
      const res = await real(input, init);
      const ms = Math.round(performance.now() - start);
      // 404: no such tile, photo or logo. Known and dealt with.
      if (!res.ok && res.status !== 404) log("warn", "network", `${method} ${where}: ${res.status}`);
      else if (ms > SLOW_MS) log("warn", "network", `${method} ${where} was slow (over ${SLOW_MS / 1000} s)`);
      else if (method !== "GET" && method !== "HEAD") log("info", "network", `${method} ${where}: ${res.status}`);
      return res;
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") log("warn", "network", `${method} ${where} failed: ${(e as Error)?.message ?? e}`);
      throw e;
    }
  };
  window.addEventListener("offline", () => log("warn", "network", "This PC is offline."));
  window.addEventListener("online", () => log("info", "network", "This PC is online again."));
}

function watchConsole() {
  for (const level of ["error", "warn"] as const) {
    const real = console[level].bind(console);
    console[level] = (...parts: unknown[]) => {
      real(...parts);
      log(level, "console", parts.map(describe).join(" "));
    };
  }
}

function watchPilot() {
  let screen = "";
  const at = () => {
    const now = location.hash.replace(/^#/, "").split("?")[0] || "/";
    // Not a screen but the answer of a sign-in: never written down.
    if (!now.startsWith("/")) return;
    if (now !== screen) log("info", "screen", (screen = now));
  };
  at();
  window.addEventListener("hashchange", at);
  // Going to a screen from the code of the app does not fire hashchange.
  const push = history.pushState.bind(history);
  history.pushState = (...a) => (push(...a), at());
  const replace = history.replaceState.bind(history);
  history.replaceState = (...a) => (replace(...a), at());
  // Which button: never what was typed.
  window.addEventListener(
    "click",
    (e) => {
      const el = (e.target as Element | null)?.closest?.("button, a, summary, [role=button], [role=switch], [role=tab], [role=option], select, input[type=checkbox], input[type=radio]");
      if (!el) return;
      const name = el.getAttribute("aria-label") || el.closest("label")?.textContent || el.textContent || el.getAttribute("title") || el.tagName.toLowerCase();
      log("info", "click", `"${name.replace(/\s+/g, " ").trim().slice(0, 60)}"`);
    },
    true,
  );
}

function watchHealth() {
  const gb = (b: number) => `${Math.round(b / 1048576)} MB`;
  setInterval(() => {
    const m = (performance as unknown as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
    if (m) log("debug", "window", `Memory of the window: ${gb(m.usedJSHeapSize)} of at most ${gb(m.jsHeapSizeLimit)}.`);
  }, 5 * 60_000);
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    if (now - last > 4000 && !document.hidden) log("warn", "window", `The window stood still for ${((now - last - 1000) / 1000).toFixed(1)} s.`);
    last = now;
  }, 1000);
  document.addEventListener("visibilitychange", () => log("debug", "window", document.hidden ? "Not in sight." : "In sight."));
  window.addEventListener("pagehide", flush);
}

if (typeof window !== "undefined") {
  watchConsole();
  watchNetwork();
  watchPilot();
  watchHealth();
  log("info", "window", `Window opened, ${window.innerWidth} × ${window.innerHeight} at ${window.devicePixelRatio}x, ${navigator.language}.`);
  (window as unknown as { kronosLog?: () => string }).kronosLog = () => recent.map((e) => `${new Date(e.time).toISOString()}  ${e.level}  ${e.area}  ${e.message}`).join("\n");
}
