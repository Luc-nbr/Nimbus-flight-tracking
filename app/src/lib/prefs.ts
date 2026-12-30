import { useSyncExternalStore } from "react";

/**
 * Display preferences, remembered on this device (like the accent colour and
 * the map layers). Changing one re-renders the app, so formatters that read
 * getPrefs() pick it up everywhere.
 */
export interface Prefs {
  /** Only what every flight needs, or every function in sight. */
  view: "simple" | "extended";
  altitude: "ft" | "m";
  distance: "nm" | "km" | "mi";
  speed: "kt" | "kmh" | "mph";
  weight: "kg" | "lb";
  /** Vertical speed and landing rate. */
  vspeed: "fpm" | "ms";
  /** Clock and times: UTC (Zulu) or this device's time zone. */
  time: "utc" | "local";
  /** Follow the aircraft with the camera when a flight is in progress. */
  chaseCam: boolean;
  /** Fetch aircraft photos from Planespotters.net for flights without a banner. */
  aircraftPhotos: boolean;
  /** Light or dark surfaces, or follow the operating system. */
  theme: "dark" | "light" | "system";
  /** Fewer animations (also follows the system setting). */
  reduceMotion: boolean;
  /** Attach the latest SimBrief plan automatically when a flight starts from its departure. */
  simbriefAutoAttach: boolean;
  /** End a flight with one click instead of holding the button. */
  endWithClick: boolean;
  /** Install new versions without asking, when not flying (desktop app). */
  autoUpdate: boolean;
  /** Opacity of the wall under the 3D flight path, 0 (only the line) to 1 (solid). */
  pathWallOpacity: number;
  /** Airports with a scenery on this PC in gold on the map (desktop app). */
  goldAirports: boolean;
  /** Before a start: ask when an add-on for the flight is not on this PC. */
  askMissingAddons: boolean;
  /** The website that "Find scenery" opens; "{icao}" stands for the airport's code. */
  scenerySite: string;
}

export const DEFAULT_PREFS: Prefs = {
  view: "simple",
  altitude: "ft",
  distance: "nm",
  speed: "kt",
  weight: "kg",
  vspeed: "fpm",
  time: "utc",
  chaseCam: false,
  theme: "light",
  aircraftPhotos: true,
  reduceMotion: false,
  simbriefAutoAttach: false,
  endWithClick: false,
  autoUpdate: false,
  pathWallOpacity: 0.5,
  goldAirports: true,
  askMissingAddons: true,
  scenerySite: "https://flightsim.to/search?q={icao}",
};

const KEY = "kronos.prefs";

const RESTYLE_KEY = "kronos.restyle.theme";
const PLAN_CHOICE_KEY = "kronos.planChoice";
const ASK_UPDATE_KEY = "kronos.askUpdate";

function load(): Prefs {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Prefs>;
    // The light-first restyle (December 2026): switch to the light theme once; the pilot can switch back.
    if (localStorage.getItem(RESTYLE_KEY) !== "1") {
      localStorage.setItem(RESTYLE_KEY, "1");
      if (stored.theme === "dark") {
        stored.theme = "light";
        localStorage.setItem(KEY, JSON.stringify(stored));
      }
    }
    // Choose your plan yourself (December 2026): SimBrief is attached only when
    // the pilot picks it, unless they switch automatic attaching back on.
    if (localStorage.getItem(PLAN_CHOICE_KEY) !== "1") {
      localStorage.setItem(PLAN_CHOICE_KEY, "1");
      if (stored.simbriefAutoAttach) {
        stored.simbriefAutoAttach = false;
        localStorage.setItem(KEY, JSON.stringify(stored));
      }
    }
    // Ask before installing an update (December 2026): was automatic for
    // everyone; pilots who prefer that can switch it back on.
    if (localStorage.getItem(ASK_UPDATE_KEY) !== "1") {
      localStorage.setItem(ASK_UPDATE_KEY, "1");
      if (stored.autoUpdate) {
        stored.autoUpdate = false;
        localStorage.setItem(KEY, JSON.stringify(stored));
      }
    }
    return { ...DEFAULT_PREFS, ...stored };
  } catch {
    return DEFAULT_PREFS;
  }
}

let prefs = load();
const subs = new Set<() => void>();

const systemLight = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: light)") : null;

/** The theme in use: the pilot's choice, or the system's for "system". */
export function resolvedTheme(p: Prefs = prefs): "dark" | "light" {
  return p.theme === "system" ? (systemLight?.matches ? "light" : "dark") : p.theme;
}

function applyDom() {
  document.documentElement.classList.toggle("reduce-motion", prefs.reduceMotion);
  document.documentElement.dataset.theme = resolvedTheme();
}
applyDom();
systemLight?.addEventListener("change", () => {
  if (prefs.theme === "system") save();
});

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* storage unavailable: keep in memory */
  }
  applyDom();
  subs.forEach((f) => f());
}

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]) {
  prefs = { ...prefs, [key]: value };
  save();
}

export function setPrefs(next: Partial<Prefs>) {
  prefs = { ...prefs, ...next };
  save();
}

export function resetPrefs() {
  prefs = DEFAULT_PREFS;
  save();
}

export const getPrefs = () => prefs;

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => prefs,
  );
}

/** The extended view: everything in sight. */
export const useExtended = () => usePrefs().view === "extended";

/** Asked for in the app or in Windows. CSS follows by itself; this is for the maps. */
export const prefersReducedMotion = () => prefs.reduceMotion || matchMedia("(prefers-reduced-motion: reduce)").matches;
