import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState, useSyncExternalStore } from "react";
import { hasTracker } from "./tracker";

/**
 * Receipt (POS) printer: the SimBrief paper slips per phase of flight
 * (nimbus_core::receipts). The desktop app builds and prints them; the
 * Stream Deck plugin prints through the same app.
 */

export type DocId = "ofp" | "loadsheet" | "dep-atis" | "takeoff" | "arr-atis" | "landing";
export type PackId = "preflight" | "departure" | "arrival";

export const PACKS: { id: PackId; label: string; docs: { id: DocId; short: string; title: string }[] }[] = [
  {
    id: "preflight",
    label: "Preflight",
    docs: [
      { id: "ofp", short: "OFP", title: "OFP summary" },
      { id: "loadsheet", short: "Loadsheet", title: "Loadsheet" },
    ],
  },
  {
    id: "departure",
    label: "Departure",
    docs: [
      { id: "dep-atis", short: "ATIS", title: "Departure ATIS" },
      { id: "takeoff", short: "Takeoff", title: "Takeoff performance" },
    ],
  },
  {
    id: "arrival",
    label: "Arrival",
    docs: [
      { id: "arr-atis", short: "ATIS", title: "Arrival ATIS" },
      { id: "landing", short: "Runways", title: "Runway analysis" },
    ],
  },
];

/** The pack the crew needs next in this phase (same rule as Pack::for_phase). */
export function packForPhase(phase: string | null | undefined): PackId {
  if (!phase || phase === "preflight") return "preflight";
  if (phase === "taxi_out" || phase === "takeoff") return "departure";
  return "arrival";
}

/** Every document, in printing order. */
export const DOCS: { id: DocId; short: string; title: string }[] = PACKS.flatMap((p) => p.docs.map((d) => ({ ...d, short: d.id === "dep-atis" ? "Dep ATIS" : d.id === "arr-atis" ? "Arr ATIS" : d.short })));

/** The moments something can print by itself: the start of the flight, then each phase. */
export const AUTO_MOMENTS: { id: string; label: string; hint: string }[] = [
  { id: "start", label: "Flight starts", hint: "As soon as the flight starts" },
  { id: "preflight", label: "Preflight", hint: "At the gate, before you move" },
  { id: "taxi_out", label: "Taxi out", hint: "When you start to taxi" },
  { id: "takeoff", label: "Takeoff", hint: "On the takeoff roll" },
  { id: "climb", label: "Climb", hint: "After takeoff" },
  { id: "cruise", label: "Cruise", hint: "At cruise altitude" },
  { id: "descent", label: "Descent", hint: "At top of descent" },
  { id: "approach", label: "Approach", hint: "On the approach" },
  { id: "landing", label: "Landing", hint: "At touchdown" },
  { id: "taxi_in", label: "Taxi in", hint: "Taxiing to the gate" },
  { id: "arrived", label: "Arrived", hint: "At the gate" },
];

/** What prints by itself at each moment, with the older three switches in the same form (PrinterSettings::auto_plan). */
export function autoPlan(s: PrinterSettings): Record<string, DocId[]> {
  if (s.autoDocs) return s.autoDocs;
  const out: Record<string, DocId[]> = {};
  if (s.autoPreflight) out.start = ["ofp", "loadsheet"];
  if (s.autoDeparture) out.taxi_out = ["dep-atis", "takeoff"];
  if (s.autoArrival) out.descent = ["arr-atis", "landing"];
  return out;
}

/** How the slips look (nimbus_core::receipts::style). */
export interface SlipStyle {
  font: "standard" | "compact";
  size: "normal" | "tall";
  bold: boolean;
  headings: "bar" | "double" | "underline" | "framed" | "plain";
  rules: "dashes" | "dots" | "equals" | "line" | "doubleLine";
  spacing: "compact" | "normal" | "relaxed";
  titles: "normal" | "large" | "huge";
  logo: "small" | "medium" | "large";
}

export type PresetId = "clear" | "airline" | "acars" | "large-print" | "bars" | "classic";

const BASE: SlipStyle = { font: "standard", size: "normal", bold: false, headings: "double", rules: "dashes", spacing: "normal", titles: "large", logo: "medium" };

/** Ready-made looks; the same as Preset::style in Rust. */
export const PRESETS: { id: PresetId; name: string; description: string; style: SlipStyle }[] = [
  { id: "clear", name: "Clear", description: "Bold letters and double-rule headings. Easiest to read.", style: { ...BASE, bold: true } },
  { id: "airline", name: "Airline", description: "Like a dispatch printout: framed headings, solid lines.", style: { ...BASE, headings: "framed", rules: "line" } },
  {
    id: "acars",
    name: "ACARS",
    description: "Like a cockpit printer: small font, 64 columns, compact.",
    style: { ...BASE, font: "compact", headings: "plain", spacing: "compact", titles: "normal", logo: "small" },
  },
  {
    id: "large-print",
    name: "Large print",
    description: "Tall bold letters, huge titles, lots of air.",
    style: { ...BASE, size: "tall", bold: true, headings: "underline", rules: "doubleLine", spacing: "relaxed", titles: "huge", logo: "large" },
  },
  { id: "bars", name: "Black bars", description: "Headings white on a black bar.", style: { ...BASE, headings: "bar" } },
  { id: "classic", name: "Classic", description: "Dotted rules, underlined headings, airy lines.", style: { ...BASE, headings: "underline", rules: "dots", spacing: "relaxed" } },
];

/** The preset this style matches, or "custom". */
export function presetOf(style: SlipStyle): PresetId | "custom" {
  const same = (a: SlipStyle, b: SlipStyle) => (Object.keys(a) as (keyof SlipStyle)[]).every((k) => a[k] === b[k]);
  return PRESETS.find((p) => same(p.style, style))?.id ?? "custom";
}

/** Characters per line for a style and paper (SlipStyle::cols). */
export const colsFor = (style: SlipStyle, paperMm: number) => (style.font === "compact" ? (paperMm <= 58 ? 42 : 64) : paperMm <= 58 ? 32 : 48);

export interface PrinterSettings {
  connection: "none" | "windows" | "network";
  printerName: string;
  address: string;
  paperMm: 80 | 58;
  cut: boolean;
  logo: boolean;
  onlineLogos: boolean;
  autoPreflight: boolean;
  autoDeparture: boolean;
  autoArrival: boolean;
  /** What prints by itself per moment ("start" or a phase id): document ids. Null: from the three switches above. */
  autoDocs?: Record<string, DocId[]> | null;
  apiEnabled: boolean;
  simbriefUsername: string | null;
  style: SlipStyle;
  stylePreset: PresetId | "custom";
}

export type SlipLine =
  | { kind: "logo"; fallback: string }
  | { kind: "big"; text: string }
  | { kind: "center"; text: string; bold: boolean }
  | { kind: "heading"; text: string }
  | { kind: "text"; text: string; bold: boolean }
  | { kind: "rule" }
  | { kind: "space" };

export interface Slip {
  kind: DocId;
  title: string;
  lines: SlipLine[];
}

/** 1-bit logo: rows packed MSB first, base64. */
export interface SlipBitmap {
  width: number;
  height: number;
  data: string;
}

export interface PreparedSlips {
  receipts: Slip[];
  logo: SlipBitmap | null;
  cols: number;
  paperMm: number;
  /** Printable width in dots: 576 (80 mm) or 384 (58 mm). */
  dots: number;
  style: SlipStyle;
  flight: string;
}

export interface PrintJob {
  ok: boolean;
  /** "app", "streamdeck" or "auto". */
  source: string;
  docs: string[];
  flight?: string;
  error?: string;
  at: number;
}

export const STREAMDECK_PORT = 47815;

const need = () => {
  if (!hasTracker) throw new Error("Printing needs the Kronos Flight desktop app.");
};

export const printer = {
  settings: () => (hasTracker ? invoke<PrinterSettings>("printer_settings") : Promise.resolve(null)),
  save: (settings: PrinterSettings) => invoke<void>("printer_save_settings", { settings }),
  setSimbrief: (username: string | null) => (hasTracker ? invoke<void>("printer_set_simbrief", { username }) : Promise.resolve()),
  list: () => (hasTracker ? invoke<{ printers: string[]; default: string | null }>("printer_list") : Promise.resolve({ printers: [], default: null })),
  /** `request`: a document, a pack, "all" or "phase". */
  preview: (request: string) => {
    need();
    return invoke<PreparedSlips>("printer_preview", { request });
  },
  print: (request: string) => {
    need();
    return invoke<string[]>("printer_print", { request });
  },
  test: () => invoke<void>("printer_test"),
  /** The sample flight (KLM1001 Amsterdam - London) in a style, for the style preview. */
  sample: (request: string, style: SlipStyle, paperMm: number) => invoke<PreparedSlips>("printer_sample", { request, style, paperMm }),
  /** Print the sample flight in the saved style. */
  printSample: (request: string) => invoke<void>("printer_print_sample", { request }),
  openLogos: () => invoke<void>("printer_open_logos"),
  installStreamDeck: () => invoke<void>("streamdeck_install"),
};

// The latest print job, from this window, the Stream Deck or the automatic prints.
let lastJob: PrintJob | null = null;
const subs = new Set<() => void>();
if (hasTracker) {
  void listen<Omit<PrintJob, "at">>("printer://job", (e) => {
    lastJob = { ...e.payload, at: Date.now() };
    subs.forEach((f) => f());
  });
}

export function useLastPrintJob(): PrintJob | null {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => lastJob,
  );
}

// Settings, shared by every component that shows them.
let current: PrinterSettings | null = null;
const settingsSubs = new Set<() => void>();
const setCurrent = (s: PrinterSettings | null) => {
  current = s;
  settingsSubs.forEach((f) => f());
};

/** The printer settings and a function that saves a change straight away. */
export function usePrinterSettings(): [PrinterSettings | null, (patch: Partial<PrinterSettings>) => Promise<void>] {
  const s = useSyncExternalStore(
    (f) => {
      settingsSubs.add(f);
      return () => settingsSubs.delete(f);
    },
    () => current,
  );
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!hasTracker || asked) return;
    setAsked(true);
    void printer.settings().then(setCurrent);
  }, [asked]);
  const save = async (patch: Partial<PrinterSettings>) => {
    const fresh = (await printer.settings()) ?? current;
    if (!fresh) return;
    const next = { ...fresh, ...patch };
    await printer.save(next);
    setCurrent(next);
  };
  return [s, save];
}
