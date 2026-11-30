import { useState, type ReactNode } from "react";
import { ChevronUp, CloseIcon } from "../components/icons";

/**
 * Floating card over the map: a graphite body with rounded corners, a quiet
 * header and the content as tiles below it.
 */
export function Panel({
  title,
  eyebrow,
  subtitle,
  onClose,
  actions,
  children,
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
  width?: string;
  className?: string;
  titleClassName?: string;
}) {
  const [open, setOpen] = useState(true);
  const icon = "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted hover:bg-panel-3 hover:text-text";
  return (
    <section
      className={`pointer-events-auto flex max-h-full flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-panel/95 shadow-[0_16px_48px_rgb(0_0_0/0.5)] backdrop-blur-md ${width} ${className}`}
    >
      <header className="flex items-start gap-1 px-4 pb-3 pt-4">
        <div className="min-w-0 flex-1">
          {eyebrow && <div className="label mb-1">{eyebrow}</div>}
          <h2 className={`display truncate text-h3 leading-tight ${titleClassName}`}>{title}</h2>
          {subtitle && <div className="mt-1 text-body leading-snug text-muted">{subtitle}</div>}
        </div>
        {actions && <div className="flex items-center gap-1">{actions}</div>}
        <button onClick={() => setOpen((o) => !o)} className={icon} aria-label={open ? "Collapse" : "Expand"}>
          <ChevronUp width={16} height={16} className={open ? "" : "rotate-180"} />
        </button>
        {onClose && (
          <button onClick={onClose} className={icon} aria-label="Close">
            <CloseIcon width={14} height={14} />
          </button>
        )}
      </header>
      {open && <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 pb-3">{children}</div>}
    </section>
  );
}

/** Positions panels in the top-left corner of the chart. */
export function PanelStack({ children }: { children: ReactNode }) {
  return <div className="pointer-events-none absolute bottom-4 left-4 top-4 z-10 flex flex-col gap-3">{children}</div>;
}
