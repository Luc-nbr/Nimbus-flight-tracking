import { useId } from "react";

/** Cloud outline and aircraft of the Kronos Flight mark (64 grid), shared with the icons in brand/. */
export const CLOUD_PATH = "M20 47 A9 9 0 0 1 20.04 29 A12 12 0 0 1 43.75 25.58 A9.5 9.5 0 0 1 45 47 Z";
export const PLANE_PATH = "M21.5 11.2 14 9.2 9.6 2.5H7.8l2.4 6.3-5 .1-1.8-2.2H2l1.2 4.3L2 15.3h1.4l1.8-2.2 5 .1-2.4 6.3h1.8l4.4-6.7 7.5-2c.6-.2.6-1.4 0-1.6z";
export const PLANE_TRANSFORM = "translate(21 25) scale(1.05) rotate(-18 12 9)";

/**
 * The Kronos Flight mark: a cloud in blue to cyan with an aircraft cut out of it,
 * climbing to the right. A fixed brand colour, not the pilot's accent.
 */
export function Logo({ className = "h-7 w-7" }: { className?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox="8 9 48 48" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={`kf-g-${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#60a5fa" />
          <stop offset="1" stopColor="#22d3ee" />
        </linearGradient>
        <mask id={`kf-m-${id}`}>
          <rect x="0" y="0" width="64" height="64" fill="#fff" />
          <path d={PLANE_PATH} transform={PLANE_TRANSFORM} fill="#000" />
        </mask>
      </defs>
      <path d={CLOUD_PATH} fill={`url(#kf-g-${id})`} mask={`url(#kf-m-${id})`} />
    </svg>
  );
}

export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <span className={`display whitespace-nowrap text-[15px] uppercase tracking-[0.1em] ${className}`}>
      Kronos<span className="ml-[0.45em] font-normal text-muted">Flight</span>
    </span>
  );
}
