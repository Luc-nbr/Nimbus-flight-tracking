import { useEffect, useState } from "react";

/**
 * While a screen is looked up: a take-off run at dusk, seen from the cockpit,
 * with what is being fetched in words. How it looks is in index.html, because
 * the app itself starts with the same runway. Short waits show nothing. In a
 * small window it is a light that runs along a line (styles.css).
 */
export function Loading({ what }: { what: string }) {
  return (
    <div className="loading" role="status">
      <Runway />
      <p>{what}</p>
    </div>
  );
}

export const Runway = () => (
  <div className="runway" aria-hidden>
    <div className="runway-ground">
      <div className="runway-strip">
        <i />
      </div>
    </div>
    <b />
  </div>
);

/** The runway the app starts on (index.html): lift off once there is something to see. */
export function useLiftOff(ready: boolean) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    // Whatever happens, the app itself comes into sight.
    const t = setTimeout(() => setLate(true), 9000);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    const start = document.getElementById("start");
    if (!start || !(ready || late)) return;
    // A moment on the runway, also when everything is there at once: a flash of it is only restless.
    const leave = setTimeout(() => start.classList.add("is-leaving"), Math.max(0, 1100 - performance.now()));
    const gone = setTimeout(() => start.remove(), Math.max(0, 1100 - performance.now()) + 900);
    return () => {
      clearTimeout(leave);
      clearTimeout(gone);
    };
  }, [ready, late]);
}
