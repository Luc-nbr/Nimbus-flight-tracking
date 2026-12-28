import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { PACKS, packForPhase, printer, useLastPrintJob, usePrinterSettings, type PreparedSlips } from "../lib/printer";
import { SlipPaper } from "./SlipPaper";
import { hasTracker } from "../lib/tracker";
import { useTick } from "../lib/useTick";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function PrinterIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M4.5 6V2.5h7V6" />
      <rect x="2" y="6" width="12" height="5.5" rx="1" />
      <path d="M4.5 9.5h7v4h-7z" />
    </svg>
  );
}

/**
 * The SimBrief flight papers per phase of flight: preview them, print one or
 * print the whole phase on the receipt printer. `phase`: the flight's phase,
 * to mark the papers needed next.
 */
export function FlightPapers({ phase, compact = false }: { phase?: string | null; compact?: boolean }) {
  const [settings] = usePrinterSettings();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(!compact);
  const [preview, setPreview] = useState<{ request: string; title: string } | null>(null);
  const job = useLastPrintJob();
  useTick(5000); // "just printed" goes away by itself
  if (!hasTracker) return null;
  const next = packForPhase(phase);
  const ready = settings ? settings.connection !== "none" : false;

  const print = async (request: string) => {
    setBusy(request);
    setError(null);
    try {
      await printer.print(request);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  // A recent job from the Stream Deck or the automatic prints.
  const recent = job && Date.now() - job.at < 30_000 ? job : null;

  return (
    <section className={compact ? "part" : undefined}>
      <div className="flex items-center justify-between gap-3">
        <h3 className={compact ? undefined : "caps"}>Flight papers</h3>
        <button onClick={() => setAll((a) => !a)} aria-expanded={all} className="press h-9 rounded-full bg-panel-3 px-4 text-[13px] font-medium hover:bg-[var(--primary-hover)]">
          {all ? "Show less" : "Show all"}
        </button>
      </div>
      {compact && !all && <p className="label">For the {(PACKS.find((p) => p.id === next) ?? PACKS[0]).label.toLowerCase()}</p>}
      <ul className="mt-1 divide-y divide-hair">
        {PACKS.filter((pack) => all || pack.id === (next ?? PACKS[0].id)).map((pack) => (
          <li key={pack.id} className="flex items-center gap-3 py-2.5">
            {(all || !compact) && <span className={`w-[72px] shrink-0 text-[13px] ${pack.id === next ? "font-medium text-text" : "text-muted"}`}>{pack.label}</span>}
            <span className="flex min-w-0 flex-1 flex-wrap gap-2">
              {pack.docs.map((d) => (
                <button key={d.id} onClick={() => setPreview({ request: d.id, title: d.title })} title={`Look at the ${d.title.toLowerCase()}`} className="press h-10 rounded-xl bg-panel-3 px-3.5 text-[13px] font-medium hover:bg-[var(--primary-hover)]">
                  {d.short}
                </button>
              ))}
            </span>
            {ready && (
              <button
                onClick={() => void print(pack.id)}
                disabled={busy !== null}
                className="press inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-solid px-4 text-[13px] font-medium text-solid-ink hover:opacity-90 disabled:opacity-40"
              >
                <PrinterIcon className="h-4 w-4" />
                {busy === pack.id ? "Printing…" : "Print"}
              </button>
            )}
          </li>
        ))}
      </ul>
      {all && !ready && (
        <Link to="/settings/printer" className="press action mt-2">
          <span aria-hidden>
            <PrinterIcon className="h-[18px] w-[18px]" />
          </span>
          Print them on paper: set up a printer
        </Link>
      )}
      {(error || recent) && (
        <div className="pt-1.5 text-[12px]" role="status">
          {error ? (
            <span className="text-bad">{error}</span>
          ) : recent?.ok ? (
            <span className="text-good">
              Printed {recent.docs.join(", ").toLowerCase()}
              {recent.source === "streamdeck" ? " from the Stream Deck" : recent.source === "auto" ? " by itself" : ""}.
            </span>
          ) : (
            <span className="text-bad">{recent?.error}</span>
          )}
        </div>
      )}
      {preview && <SlipPreview request={preview.request} title={preview.title} ready={ready} onPrint={() => void print(preview.request)} onClose={() => setPreview(null)} />}
    </section>
  );
}

/** The slips as they come out of the printer: paper width, monospace, the logo dithered. */
function SlipPreview({ request, title, ready, onPrint, onClose }: { request: string; title: string; ready: boolean; onPrint: () => void; onClose: () => void }) {
  const [data, setData] = useState<PreparedSlips | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    printer
      .preview(request)
      .then((d) => live && setData(d))
      .catch((e) => live && setError(errText(e)));
    return () => {
      live = false;
    };
  }, [request]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div className="fade-enter fixed inset-0 z-50 flex flex-col items-center bg-bg/85 p-4" role="dialog" aria-modal="true" aria-label={`${title} preview`} onClick={onClose}>
      <div className="flex w-full max-w-[460px] items-center justify-between gap-2 pb-3" onClick={(e) => e.stopPropagation()}>
        <div>
          <div className="text-[12px] text-muted">Preview{data ? `, ${data.paperMm} mm` : ""}</div>
          <div className="display text-[15px] text-text">{title}</div>
        </div>
        <div className="flex gap-2">
          <button
            onClick={onPrint}
            disabled={!ready || !data}
            className="press inline-flex h-10 items-center gap-2 rounded-full bg-accent px-5 text-[13px] font-medium text-accent-ink hover:bg-accent-strong disabled:opacity-40"
          >
            <PrinterIcon /> Print
          </button>
          <button onClick={onClose} className="press h-10 rounded-full bg-panel-3 px-5 text-[13px] font-medium hover:bg-[var(--primary-hover)]">
            Close
          </button>
        </div>
      </div>
      <div className="min-h-0 w-full flex-1 overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        {!data && !error && <div className="pt-16 text-center text-[12px] text-muted">Getting your latest SimBrief plan…</div>}
        {error && <div className="mx-auto max-w-[420px] rounded-md border border-bad/30 bg-bad/10 p-3 text-[12px] text-bad">{error}</div>}
        {data && (
          <div className="flex flex-col items-center gap-4 pb-6">
            {data.receipts.map((r, i) => (
              <SlipPaper key={i} lines={r.lines} cols={data.cols} dots={data.dots} style={data.style} logo={data.logo} />
            ))}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
