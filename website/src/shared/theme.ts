import { useSyncExternalStore } from "react";

/**
 * The site's theme: the visitor's choice (light or dark) or their system's
 * setting. The choice is kept in localStorage; an inline script in each
 * page's <head> applies it before the first paint, so there is no flash.
 * One shared store, so the menu button and the footer choice stay in step.
 */
export type ThemeChoice = "system" | "light" | "dark";
const KEY = "kronos.site-theme";
const media = () => window.matchMedia("(prefers-color-scheme: light)");

function read(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

const resolve = (c: ThemeChoice): "light" | "dark" => (c === "system" ? (media().matches ? "light" : "dark") : c);

let state = { choice: read(), theme: "dark" as "light" | "dark" };
const subs = new Set<() => void>();

function apply() {
  state = { choice: state.choice, theme: resolve(state.choice) };
  document.documentElement.dataset.theme = state.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", state.theme === "light" ? "#f5f7fb" : "#0b0b0d");
  subs.forEach((f) => f());
}

if (typeof window !== "undefined") {
  apply();
  media().addEventListener("change", () => state.choice === "system" && apply());
}

function set(c: ThemeChoice) {
  try {
    if (c === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, c);
  } catch {
    /* private mode: this page only */
  }
  state = { ...state, choice: c };
  apply();
}

export function useTheme(): [ThemeChoice, "light" | "dark", (c: ThemeChoice) => void] {
  const s = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => state,
  );
  return [s.choice, s.theme, set];
}
