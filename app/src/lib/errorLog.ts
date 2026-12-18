import { invoke, isTauri } from "@tauri-apps/api/core";

/**
 * The last frontend errors, kept on this device (localStorage) and in the
 * desktop app's log file (command app_log_error), so a crash
 * that froze the window can still be read after a restart: from the console
 * (`kronosErrors()`) or the crash screen's "Copy details".
 */
export interface RecordedError {
  time: string;
  where: string;
  message: string;
  stack: string;
}

const KEY = "kronos.errors";
const KEEP = 10;

export function recordedErrors(): RecordedError[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? (list as RecordedError[]) : [];
  } catch {
    return [];
  }
}

let lastKey = "";

export function recordError(where: string, error: unknown, extra = "") {
  const e = error instanceof Error ? error : new Error(String(error));
  const key = `${where}|${e.message}`;
  if (key === lastKey) return; // the same error over and over (a render loop): keep one
  lastKey = key;
  const entry: RecordedError = {
    time: new Date().toISOString(),
    where,
    message: e.message.slice(0, 500),
    stack: `${e.stack ?? ""}${extra ? `\n${extra}` : ""}`.slice(0, 3000),
  };
  try {
    localStorage.setItem(KEY, JSON.stringify([...recordedErrors(), entry].slice(-KEEP)));
  } catch {
    /* storage full or unavailable */
  }
  // Also into the desktop app's log file (Settings → open log), a limited number per session.
  if (isTauri() && sentToLog < LOG_MAX) {
    sentToLog++;
    const at = (e.stack ?? "").split("\n").find((l) => l.trim().startsWith("at "))?.trim() ?? "";
    const component = extra.split("\n").find((l) => l.trim())?.trim() ?? "";
    void invoke("app_log_error", { message: [`${where}: ${entry.message}`, at, component].filter(Boolean).join(" | ") }).catch(() => {});
  }
}

let sentToLog = 0;
const LOG_MAX = 20;

/** The errors as plain text, for a bug report. */
export function errorReport(): string {
  return recordedErrors()
    .map((r) => `${r.time}  ${r.where}: ${r.message}\n${r.stack}`)
    .join("\n\n");
}

if (typeof window !== "undefined") {
  window.addEventListener("error", (e) => recordError("window", e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => recordError("promise", e.reason));
  (window as unknown as { kronosErrors?: () => string }).kronosErrors = errorReport;
}
