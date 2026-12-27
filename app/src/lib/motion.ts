import { flushSync } from "react-dom";
import { prefersReducedMotion } from "./prefs";

/**
 * Change the screen in one movement: the browser keeps a picture of how it was
 * and styles.css moves it away, by the name of the change
 * (html[data-change="…"]). Without motion, or where it is not known, the change
 * is simply made.
 */
export function change(name: string, make: () => void) {
  if (prefersReducedMotion() || !document.startViewTransition || document.hidden) return make();
  const root = document.documentElement;
  root.dataset.change = name;
  const t = document.startViewTransition(() => flushSync(make));
  void t.finished.finally(() => {
    if (root.dataset.change === name) delete root.dataset.change;
  });
}
