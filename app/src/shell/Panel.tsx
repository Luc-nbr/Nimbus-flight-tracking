import { useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { ChevronUp, CloseIcon } from "../components/icons";
import { placeOf, usePlaces } from "./places";

/**
 * Floating card over the map: the heading, and the content below it. With
 * `place` the heading names the other screens of this place beside its own
 * ("Logbook  Statistics"), so no menu is needed. With a `hero` (a banner image)
 * the heading sits over its faded top, and its faded bottom runs under the data.
 */
export function Panel({
  title,
  place = false,
  eyebrow,
  subtitle,
  onClose,
  actions,
  children,
  hero,
  width = "w-[400px]",
  className = "",
  titleClassName = "",
}: {
  title: ReactNode;
  place?: boolean;
  /** Only what is going on ("Live", "Paused"): the heading says the rest. */
  eyebrow?: ReactNode;
  subtitle?: ReactNode;
  onClose?: () => void;
  actions?: ReactNode;
  children?: ReactNode;
  hero?: ReactNode;
  width?: string;
  className?: string;
  titleClassName?: string;
}) {
  const [open, setOpen] = useState(true);
  // A change of screen moves the panels itself (styles.css): then they do not slide in as well.
  const [enter] = useState(() => (document.documentElement.dataset.change ? "" : "panel-enter"));
  const { pathname } = useLocation();
  const { places } = usePlaces();
  const screens = place ? (placeOf(pathname, places)?.screens ?? []) : [];
  const over = Boolean(hero);
  const icon = over
    ? "press pointer-events-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/35 text-white/85 backdrop-blur-sm hover:bg-black/55 hover:text-white"
    : "press flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-panel-3 hover:text-text";
  const header = (
    <header
      className={`flex items-start gap-1 px-5 pb-3 pt-5 ${over ? "pointer-events-none absolute inset-x-0 top-0 z-20 [text-shadow:0_1px_10px_rgb(0_0_0/0.7)]" : ""}`}
    >
      <div className="min-w-0 flex-1">
        {eyebrow && <div className={`label mb-1 ${over ? "!text-white/80" : ""}`}>{eyebrow}</div>}
        {screens.length > 1 ? (
          <nav className="panel-places" aria-label="Screens here">
            {screens.map((s) =>
              s.to === pathname ? (
                <h2 key={s.to} aria-current="page">
                  {s.label}
                </h2>
              ) : (
                <Link key={s.to} to={s.to}>
                  {s.label}
                </Link>
              ),
            )}
          </nav>
        ) : (
          <h2 className={`panel-title truncate ${titleClassName}`}>{title}</h2>
        )}
        {subtitle && <div className={`mt-1.5 text-body leading-snug ${over ? "pointer-events-auto text-white/85" : "text-muted"}`}>{subtitle}</div>}
      </div>
      {actions && <div className={`flex items-center gap-1 ${over ? "pointer-events-auto [&_a]:bg-black/35 [&_a]:text-white/85 [&_a]:backdrop-blur-sm" : ""}`}>{actions}</div>}
      <button
        onClick={() => setOpen((o) => !o)}
        className={`${icon} ${open ? "opacity-0 focus-visible:opacity-100 group-hover/panel:opacity-100 max-md:opacity-100" : ""}`}
        aria-label={open ? "Collapse" : "Expand"}
        title={open ? "Fold this panel away" : "Show this panel"}
      >
        <span className={`grid transition-[rotate] duration-200 ease-out ${open ? "" : "rotate-180"}`}>
          <ChevronUp width={16} height={16} />
        </span>
      </button>
      {onClose && (
        <button onClick={onClose} className={icon} aria-label="Close">
          <CloseIcon width={14} height={14} />
        </button>
      )}
    </header>
  );
  return (
    <section className={`${enter} group/panel lift pointer-events-auto flex max-h-full flex-col overflow-hidden rounded-2xl bg-panel ${width} max-md:!w-full ${className}`}>
      {over ? (
        // The banner's faded lower part runs under the first data (negative margin), so it fades into it.
        <div className="relative shrink-0 [--hero-overlap:56px]" style={{ marginBottom: open ? "calc(-1 * var(--hero-overlap))" : undefined }}>
          {hero}
          {header}
        </div>
      ) : (
        header
      )}
      {open && <div className="body-enter scroll-thin relative z-10 min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-1">{children}</div>}
    </section>
  );
}

/**
 * Positions panels in the top-left corner of the chart. On a phone they span
 * the width as a sheet, leaving the top of the map visible.
 */
export function PanelStack({ children, beside = false }: { children: ReactNode; /** Next to the sheet of the web version. */ beside?: boolean }) {
  return (
    <div className={`panel-stack ${beside ? "is-beside" : ""} pointer-events-none absolute bottom-4 left-4 top-4 z-10 flex flex-col gap-3 max-md:bottom-2 max-md:left-2 max-md:right-2 max-md:top-[30%] max-md:gap-2`}>
      {children}
    </div>
  );
}
