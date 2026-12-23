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
    <section className="tile overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-hair px-3 py-2">
        <div className="flex items-center gap-2 text-text">
          <PrinterIcon />
          <span className="text-[12px] font-medium">Flight papers</span>
        </div>
        {!ready && (
          <Link to="/settings/printer" className="text-[11px] text-accent hover:text-accent-strong">
            Set up a printer
          </Link>
        )}
      </div>
      <ul className="divide-y divide-hair">
        {PACKS.map((pack) => {
          const isNext = pack.id === next;
          return (
            <li key={pack.id} className={`flex items-center gap-2 px-3 ${compact ? "py-1.5" : "py-2"} ${isNext ? "bg-accent/[0.06]" : ""}`}>
              <div className={`${compact ? "w-[68px]" : "w-[78px]"} shrink-0`}>
                <div className={`text-[11px] font-medium ${isNext ? "text-accent" : "text-muted"}`}>{pack.label}</div>
                {isNext && !compact && <div className="text-[10px] text-muted">needed next</div>}
              </div>
              <div className="flex min-w-0 flex-1 flex-wrap gap-1">
                {pack.docs.map((d) => (
                  <span key={d.id} className="inline-flex overflow-hidden rounded-sm border border-edge bg-panel-2 text-[11px]">
                    <button
                      onClick={() => setPreview({ request: d.id, title: d.title })}
                      title={`Preview the ${d.title.toLowerCase()}`}
                      className="px-2 py-0.5 text-text hover:bg-panel-3"
                    >
                      {d.short}
                    </button>
                    <button
                      onClick={() => void print(d.id)}
                      disabled={!ready || busy !== null}
                      title={ready ? `Print the ${d.title.toLowerCase()}` : "Set up a printer first"}
                      aria-label={`Print the ${d.title.toLowerCase()}`}
                      className="border-l border-edge px-1.5 text-muted hover:bg-panel-3 hover:text-text disabled:opacity-40"
                    >
                      {busy === d.id ? <span className="block h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" /> : <PrinterIcon className="h-3 w-3" />}
                    </button>
                  </span>
                ))}
              </div>
              <button
                onClick={() => void print(pack.id)}
                disabled={!ready || busy !== null}
                className={`shrink-0 rounded-sm px-2 py-0.5 text-[11px] disabled:opacity-40 ${
                  isNext ? "bg-accent text-accent-ink hover:bg-accent-strong" : "border border-edge text-muted hover:bg-panel-3 hover:text-text"
                }`}
              >
                {busy === pack.id ? "Printing…" : "Print"}
              </button>
            </li>
          );
        })}
      </ul>
      {(error || recent) && (
        <div className="border-t border-hair px-3 py-1.5 text-[11px]" role="status">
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
          <div className="text-[11px] uppercase tracking-wider text-muted">Preview{data ? ` · ${data.paperMm} mm` : ""}</div>
          <div className="display text-[15px] text-text">{title}</div>
        </div>
        <div className="flex gap-2">
          <button
            onClick={onPrint}
            disabled={!ready || !data}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-[12px] text-accent-ink hover:bg-accent-strong disabled:opacity-40"
          >
            <PrinterIcon /> Print
          </button>
          <button onClick={onClose} className="h-8 rounded-md border border-edge px-3 text-[12px] text-muted hover:bg-panel-3 hover:text-text">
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
