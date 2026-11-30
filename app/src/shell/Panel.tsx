import { useState, type ReactNode } from "react";
import { ChevronUp, CloseIcon } from "../components/icons";

/**
 * Floating glass panel over the map (backdrop blur separates it from the
 * chart), with an accent top edge like the active strip in a strip board.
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
}: {
  title: ReactNode;
  eyebrow?: ReactNode;
  subtitle?: ReactNode;
  onClose?: () => void;
  actions?: ReactNode;
  children?: ReactNode;
  width?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section
      className={`pointer-events-auto flex max-h-full flex-col overflow-hidden rounded-sm border border-edge/60 border-t-2 border-t-accent bg-panel/85 shadow-[0_12px_40px_rgb(0_0_0/0.45)] backdrop-blur-md ${width} ${className}`}
    >
      <header className="flex items-stretch border-b border-line">
        {onClose && (
          <button onClick={onClose} className="border-r border-line px-3 text-muted hover:text-text" aria-label="Close">
            <CloseIcon width={15} height={15} />
          </button>
        )}
        <div className="min-w-0 flex-1 px-4 py-3">
          {eyebrow && <div className="label mb-0.5">{eyebrow}</div>}
          <h2 className="display truncate text-h3 uppercase leading-tight">{title}</h2>
          {subtitle && <div className="mt-1 text-body leading-snug text-muted">{subtitle}</div>}
        </div>
        {actions && <div className="flex items-center border-l border-line px-2">{actions}</div>}
        <button
          onClick={() => setOpen((o) => !o)}
          className="border-l border-line px-3 text-muted hover:text-text"
          aria-label={open ? "Collapse" : "Expand"}
        >
          <ChevronUp width={16} height={16} className={open ? "" : "rotate-180"} />
        </button>
      </header>
      {open && <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">{children}</div>}
    </section>
  );
}

/** Positions panels in the top-left corner of the chart. */
export function PanelStack({ children }: { children: ReactNode }) {
  return <div className="pointer-events-none absolute bottom-4 left-4 top-4 z-10 flex flex-col gap-3">{children}</div>;
}
