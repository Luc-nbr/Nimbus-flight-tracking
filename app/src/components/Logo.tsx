/**
 * The Kronos Flight mark: a heading-bug chevron climbing over a horizon line, the
 * moment of rotation. Drawn on a 32 grid with 2.5 strokes so it holds up at 16px.
 */
export function Logo({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true" fill="none">
      <path d="M3 23.5h26" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="square" />
      <path d="M8.5 18.5 16 8l7.5 10.5" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="square" strokeLinejoin="miter" />
      <path d="M13 18.5h6" stroke="var(--foreground)" strokeWidth="2.5" strokeLinecap="square" opacity="0.55" />
    </svg>
  );
}

export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <span className={`display whitespace-nowrap text-[15px] uppercase tracking-[0.24em] ${className}`}>
      Kronos<span className="ml-[0.45em] font-normal text-muted">Flight</span>
    </span>
  );
}
