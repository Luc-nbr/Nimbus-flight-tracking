import { useSyncExternalStore } from "react";
import { errorReport } from "./errorLog";
import { invoke, log, recentLog, withoutSecrets } from "./log";
import { supabase } from "./supabase";
import { hasTracker, tracker } from "./tracker";

/**
 * A bug report: the pilot only says what kind of problem it is. What is needed
 * to look into it (this PC, the settings, the state of the flight, the last
 * errors and the log) is gathered here. Passwords, sign-in keys, email
 * addresses and the name of the Windows account are left out.
 */

export const KINDS = [
  { id: "map", label: "The map", hint: "White, black, slow or wrong" },
  { id: "flight", label: "My flight", hint: "Not starting, times, landing" },
  { id: "simulator", label: "The simulator", hint: "Not starting or not found" },
  { id: "addons", label: "Aircraft and sceneries", hint: "Missing, or not switched on" },
  { id: "cabin", label: "Cabin or printer", hint: "Announcements, music, papers" },
  { id: "account", label: "Account and sync", hint: "Signing in, logbook, companion" },
  { id: "crash", label: "It froze or closed", hint: "Or a screen stayed empty" },
  { id: "other", label: "Something else", hint: "Or something looks odd" },
] as const;
export type Kind = (typeof KINDS)[number]["id"];

export interface Report {
  id: string;
  details: string;
  log: string;
}

/** The graphics card, as the map gets to see it. */
function graphics(): string {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return "no WebGL 2";
    const more = gl.getExtension("WEBGL_debug_renderer_info");
    const name = String(gl.getParameter(more ? more.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const size = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return `${name}, textures up to ${size}`;
  } catch (e) {
    return `unknown (${e})`;
  }
}

/** Settings that are kept in this window; never the session. */
function kept(): string {
  const out: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!;
    if (!/^(kronos|nimbus)\./.test(key) || /^kronos\.(errors|preload\.)|^nimbus\.photos/.test(key)) continue;
    const value = localStorage.getItem(key) ?? "";
    out.push(`${key} = ${value.length > 600 ? `(${value.length} characters)` : value}`);
  }
  return out.sort().join("\n");
}

async function gather(): Promise<string> {
  const [status, settings] = await Promise.all([tracker.status().catch(() => null), tracker.getSettings().catch(() => null)]);
  const f = status?.flight;
  const parts: [string, unknown][] = [
    ["Kronos Flight", `${__APP_VERSION__}, ${hasTracker ? "desktop app" : "companion"}`],
    ["Time", `${new Date().toISOString()}, ${Intl.DateTimeFormat().resolvedOptions().timeZone}`],
    ["Screen", `${location.hash.split("?")[0] || "#/"}, window ${innerWidth} × ${innerHeight} at ${devicePixelRatio}x, display ${screen.width} × ${screen.height}`],
    ["Browser", navigator.userAgent],
    ["Graphics", graphics()],
    ["Online", navigator.onLine],
  ];
  if (status) {
    parts.push(["Simulator", status.simDescription ?? "not connected"], ["Aircraft", JSON.stringify(status.aircraft)], ["Uploads waiting", status.pendingUploads], ["Signed in", status.signedIn]);
    if (f) parts.push(["Flight", JSON.stringify({ id: f.id, from: f.departure, to: f.arrival, plan: f.plan && [f.plan.origin, f.plan.destination], pausedAt: f.pausedAt, restored: f.restored, ...f.summary })]);
    parts.push(["Sample", JSON.stringify(status.sample)]);
  }
  // Who the pilot is on SimBrief is not needed.
  if (settings) parts.push(["Settings", JSON.stringify({ ...settings, simbriefUsername: settings.simbriefUsername ? "(set)" : null })]);
  const head = parts.map(([name, value]) => `${name}: ${value}`).join("\n");
  return `${head}\n\nKept in this window\n${kept()}\n\nLast errors\n${errorReport() || "None"}`;
}

export async function makeReport(): Promise<Report> {
  const details = withoutSecrets(await gather());
  const id = crypto.randomUUID();
  if (hasTracker) {
    try {
      const all = await invoke<{ details: string; log: string }>("bug_report", { details });
      return { id, details: all.details.slice(0, 40_000), log: all.log };
    } catch (e) {
      log("warn", "report", `The log could not be read: ${e}`);
    }
  }
  return { id, details: details.slice(0, 40_000), log: recentLog() };
}

async function pack(text: string): Promise<string> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/** At most this much of it, in the database too. */
const PACKED_MAX = 2_000_000;

export async function sendReport(report: Report, kind: Kind, note: string): Promise<void> {
  let text = report.log;
  let packed = await pack(text);
  // A log that hardly packs: the end of it says the most.
  while (packed.length > PACKED_MAX) packed = await pack((text = text.slice(text.length >> 1)));
  const { error } = await supabase.from("bug_reports").insert({
    id: report.id,
    kind,
    note: note.trim().slice(0, 2000) || null,
    app_version: __APP_VERSION__,
    platform: hasTracker ? "desktop" : "web",
    details: report.details,
    log_gz: packed,
  });
  // The first try arrived after all.
  if (error && error.code !== "23505") {
    log("warn", "report", `Not sent: ${error.message}`);
    throw new Error(/too many/.test(error.message) ? "You sent a lot of reports today. Try again tomorrow." : "The report did not get through. Check your connection and try again.");
  }
}

/** All of it as a text, to keep or to send another way. */
export const reportText = (r: Report, kind: Kind | null, note: string) =>
  `${KINDS.find((k) => k.id === kind)?.label ?? "No kind chosen"}\n${note.trim()}\n\n${r.details}\n\nLog\n${r.log}`;

let open = false;
const subs = new Set<() => void>();
const set = (on: boolean) => {
  open = on;
  subs.forEach((f) => f());
};
export const openBugReport = () => set(true);
export const closeBugReport = () => set(false);
export const useBugReportOpen = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => open,
  );
