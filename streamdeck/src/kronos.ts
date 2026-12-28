import { request } from "node:http";

/** The Kronos Flight desktop app's local API (127.0.0.1 only). */
const PORT = 47815;

export interface KronosStatus {
  ok: boolean;
  flying: boolean;
  phase: string | null;
  nextPack: "preflight" | "departure" | "arrival";
  sim: string | null;
  plan: { origin: string; destination: string; callsign: string | null; flightNumber: string | null } | null;
  printer: { ready: boolean; paperMm: number };
  simbrief: boolean;
}

export class KronosError extends Error {
  constructor(
    message: string,
    /** Short text for a key. */
    readonly short: string,
  ) {
    super(message);
  }
}

/** Call the app. Node's http module, so no browser-style headers are sent. */
function call<T>(method: "GET" | "POST", path: string, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: PORT, method, path, headers: { "Content-Length": 0 }, timeout: timeoutMs }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (body += c));
      res.on("end", () => {
        let json: { ok?: boolean; error?: string } & Record<string, unknown>;
        try {
          json = JSON.parse(body);
        } catch {
          return reject(new KronosError("Kronos Flight sent an unexpected answer.", "ERROR"));
        }
        if (res.statusCode === 200 && json.ok !== false) return resolve(json as T);
        const message = json.error ?? `Kronos Flight answered ${res.statusCode}.`;
        reject(new KronosError(message, shortError(res.statusCode ?? 0, message)));
      });
    });
    req.on("timeout", () => req.destroy(new KronosError("Kronos Flight did not answer in time.", "NO ANSWER")));
    req.on("error", (e) => reject(e instanceof KronosError ? e : new KronosError("Kronos Flight is not running.", "OPEN APP")));
    req.end();
  });
}

function shortError(status: number, message: string): string {
  const m = message.toLowerCase();
  if (m.includes("cabin pa is starting")) return "PA STARTING";
  if (m.includes("cabin pa")) return "NO PA";
  if (status === 503) return "TURNED OFF";
  if (m.includes("receipt printer") || m.includes("printer \"") || m.includes("does not answer") || m.includes("connect to the printer")) return "NO PRINTER";
  if (m.includes("connect simbrief")) return "NO SIMBRIEF";
  if (m.includes("no flight plan")) return "NO PLAN";
  if (m.includes("simbrief")) return "SIMBRIEF?";
  if (m.includes("simulator") || m.includes("aircraft")) return "NO SIM";
  if (m.includes("unknown announcement")) return "NO PHASE";
  return "FAILED";
}

export const kronos = {
  status: () => call<KronosStatus>("GET", "/v1/status", 2_000),
  /** A document, a pack, "all" or "phase". Waits for SimBrief, the weather and the printer. */
  print: (what: string) => call<{ printed: string[]; flight: string }>("POST", `/v1/print/${encodeURIComponent(what)}`, 45_000),
  reloadSimbrief: () => call<{ plan: { origin: string; destination: string; callsign: string | null } }>("POST", "/v1/simbrief/reload", 20_000),
  startFlight: () => call<object>("POST", "/v1/flight/start", 10_000),
  /** A key of the pilot's own; what it does is chosen on the Controls page. */
  press: (name: string, down: boolean) => call<object>("POST", `/v1/controls/press/${encodeURIComponent(name)}/${down ? "down" : "up"}`, 2_000),
  turn: (name: string, clicks: number) => call<object>("POST", `/v1/controls/turn/${encodeURIComponent(name)}/${clicks}`, 2_000),
  /** A text with values of the aircraft in it: "{altitude} ft". */
  text: (text: string) => call<{ text: string }>("GET", `/v1/controls/text/${encodeURIComponent(text)}`, 2_000),
  paState: () => call<PaState>("GET", "/v1/pa", 2_000),
  /** ptt-down, ptt-up, record, replay, music, mute, stop, chime, reset, play/<phase>, volume/<percent> or music-volume/<percent>. */
  pa: (action: string) => call<object>("POST", `/v1/pa/${action.split("/").map(encodeURIComponent).join("/")}`, 3_000),
};

export interface PaState {
  /** The phase that is playing, "" for another sound, null when quiet. */
  playing: string | null;
  /** Boarding music on or off; null without any, missing in older versions of the app. */
  music?: boolean | null;
  /** Percent, 0 to 150; missing in older versions of the app. */
  volume?: number;
  musicVolume?: number;
  muted?: boolean;
  recording: "rec" | "ptt" | null;
  recordingSince: number | null;
  /** Length of the last recording in seconds, null when there is none. */
  take: number | null;
  phases: { id: string; name: string; sounds: number; enabled: boolean; fired: boolean }[];
}

/** Status for keys that show it: one poll for all of them, only while one is visible. */
type Listener = (s: KronosStatus | null) => void;
const listeners = new Set<Listener>();
let timer: NodeJS.Timeout | null = null;
let last: KronosStatus | null = null;

async function poll() {
  try {
    last = await kronos.status();
  } catch {
    last = null;
  }
  listeners.forEach((l) => l(last));
}

export function watchStatus(listener: Listener): () => void {
  listeners.add(listener);
  if (!timer) {
    void poll();
    timer = setInterval(() => void poll(), 3_000);
  } else {
    listener(last);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** Poll now (after an action changed something). */
export const refreshStatus = () => void poll();

/** The cabin PA's state for its keys: polled every second while one is visible. */
type PaListener = (s: PaState | null, error: KronosError | null) => void;
const paListeners = new Set<PaListener>();
let paTimer: NodeJS.Timeout | null = null;
let paLast: PaState | null = null;
let paError: KronosError | null = null;

async function pollPa() {
  try {
    paLast = await kronos.paState();
    paError = null;
  } catch (e) {
    paLast = null;
    paError = e instanceof KronosError ? e : new KronosError(String(e), "FAILED");
  }
  paListeners.forEach((l) => l(paLast, paError));
}

export function watchPa(listener: PaListener): () => void {
  paListeners.add(listener);
  if (!paTimer) {
    void pollPa();
    paTimer = setInterval(() => void pollPa(), 1_000);
  } else {
    listener(paLast, paError);
  }
  return () => {
    paListeners.delete(listener);
    if (paListeners.size === 0 && paTimer) {
      clearInterval(paTimer);
      paTimer = null;
    }
  };
}

/** Poll the PA now (after a key changed something). */
export const refreshPa = () => setTimeout(() => void pollPa(), 150);
