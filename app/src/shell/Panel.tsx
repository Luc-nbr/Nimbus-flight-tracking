import { useState, type ReactNode } from "react";
import { ChevronUp, CloseIcon } from "../components/icons";

/**
 * Floating card over the map: a graphite body with rounded corners, a quiet
 * header and the content as tiles below it. With a `hero` (a banner image) the
 * header text sits over its faded top, and its faded bottom runs under the data.
 */
export function Panel({
  title,
  eyebrow,
  subtitle,
  onClose,
  actions,
  children,
  hero,
  width = "w-[384px]",
  className = "",
  titleClassName = "",
}: {
  title: ReactNode;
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
  const over = Boolean(hero);
  const icon = over
    ? "icon-pop pointer-events-auto flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-black/35 text-white/85 backdrop-blur-sm hover:bg-black/55 hover:text-white"
    : "icon-pop flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted hover:bg-panel-3 hover:text-text";
  const header = (
    <header className={`flex items-start gap-1 px-4 pb-3 pt-4 ${over ? "pointer-events-none absolute inset-x-0 top-0 z-20 [text-shadow:0_1px_10px_rgb(0_0_0/0.7)]" : ""}`}>
      <div className="min-w-0 flex-1">
        {eyebrow && <div className={`label mb-1 ${over ? "!text-white/80" : ""}`}>{eyebrow}</div>}
        <h2 className={`display truncate leading-tight ${over ? "text-[24px]" : "text-h3"} ${titleClassName}`}>{title}</h2>
        {subtitle && <div className={`mt-1 text-body leading-snug ${over ? "pointer-events-auto text-white/85" : "text-muted"}`}>{subtitle}</div>}
      </div>
      {actions && <div className={`flex items-center gap-1 ${over ? "pointer-events-auto [&_a]:bg-black/35 [&_a]:text-white/85 [&_a]:backdrop-blur-sm" : ""}`}>{actions}</div>}
      <button onClick={() => setOpen((o) => !o)} className={icon} aria-label={open ? "Collapse" : "Expand"}>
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
    <section
      className={`panel-enter pointer-events-auto flex max-h-full flex-col overflow-hidden rounded-2xl border border-hair bg-panel/95 shadow-[0_16px_48px_rgb(0_0_0/0.5)] backdrop-blur-md ${width} max-md:!w-full ${className}`}
    >
      {over ? (
        // The banner's faded lower part runs under the first data (negative margin), so it fades into it.
        <div className="relative shrink-0 [--hero-overlap:56px]" style={{ marginBottom: open ? "calc(-1 * var(--hero-overlap))" : undefined }}>
          {hero}
          {header}
        </div>
      ) : (
        header
      )}
      {open && <div className={`body-enter scroll-thin relative z-10 min-h-0 flex-1 overflow-y-auto px-3 pb-3 ${over ? "pt-1" : ""}`}>{children}</div>}
    </section>
  );
}

/**
 * Positions panels in the top-left corner of the chart. On a phone they span
 * the width as a sheet, leaving the top of the map visible.
 */
export function PanelStack({ children }: { children: ReactNode }) {
  return (
    <div className="pointer-events-none absolute bottom-4 left-4 top-4 z-10 flex flex-col gap-3 max-md:bottom-2 max-md:left-2 max-md:right-2 max-md:top-[30%] max-md:gap-2">
      {children}
    </div>
  );
}
