import { useEffect, useRef, useState } from "react";
import { closeBugReport, KINDS, makeReport, reportText, sendReport, useBugReportOpen, type Kind, type Report } from "../lib/bugReport";
import { appShell } from "../lib/appShell";
import { supabase } from "../lib/supabase";
import { hasTracker } from "../lib/tracker";
import { Button, inputClass } from "./ui";
import "./bugReport.css";

/** Say what is wrong and send it: the rest is gathered by itself. Outside everything that can crash. */
export function BugReportHost() {
  return useBugReportOpen() ? <BugReport /> : null;
}

function BugReport() {
  const [kind, setKind] = useState<Kind | null>(null);
  const [note, setNote] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [signedIn, setSignedIn] = useState(true);
  const [state, setState] = useState<"open" | "sending" | "sent">("open");
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    void makeReport().then(setReport, (e) => setProblem(`This could not be gathered: ${e}`));
    void supabase.auth.getSession().then(({ data }) => setSignedIn(Boolean(data.session)));
    box.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") return closeBugReport();
      if (e.key !== "Tab" || !box.current) return;
      const all = [...box.current.querySelectorAll<HTMLElement>("button:not(:disabled), textarea, summary, input")].filter((x) => x.offsetParent);
      const [first, last] = [all[0], all[all.length - 1]];
      const out = !box.current.contains(document.activeElement) || document.activeElement === box.current;
      if (e.shiftKey ? out || document.activeElement === first : out || document.activeElement === last) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      before?.focus?.();
    };
  }, []);

  const send = async () => {
    if (!kind || !report) return;
    setState("sending");
    setProblem(null);
    try {
      await sendReport(report, kind, note);
      setState("sent");
    } catch (e) {
      setState("open");
      setProblem((e as Error).message);
    }
  };
  const keep = async () => {
    if (!report) return;
    try {
      if (hasTracker) await appShell.saveReport(reportText({ ...report, log: "" }, kind, note));
      else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([reportText(report, kind, note)], { type: "text/plain" }));
        a.download = "kronos-flight-report.txt";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      }
    } catch (e) {
      setProblem(String(e));
    }
  };

  return (
    <div className="fade-enter fixed inset-0 z-[80] grid place-items-center bg-bg/70 p-4 backdrop-blur-sm max-sm:p-0" onMouseDown={(e) => e.target === e.currentTarget && state !== "sending" && closeBugReport()}>
      <div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="bug-title" className="pop-enter bug scroll-thin">
        {state === "sent" ? (
          <>
            <h2 id="bug-title">Your report is sent</h2>
            <p role="status">
              Thank you. If you talk to us about it, mention report <strong className="code selectable">{report!.id.slice(0, 8)}</strong>.
            </p>
            <div className="bug-end">
              <Button onClick={closeBugReport}>Close</Button>
            </div>
          </>
        ) : (
          <>
            <h2 id="bug-title">What is going wrong?</h2>
            <p>Choose what it is about. Everything needed to look into it goes along by itself.</p>
            <div className="bug-kinds" role="radiogroup" aria-labelledby="bug-title">
              {KINDS.map((k) => (
                <button key={k.id} type="button" role="radio" aria-checked={kind === k.id} className="press" onClick={() => setKind(k.id)}>
                  <strong>{k.label}</strong>
                  <small>{k.hint}</small>
                </button>
              ))}
            </div>
            <label className="block space-y-1.5">
              <span className="text-[14px]">
                What happened? <span className="text-muted">You can leave this empty.</span>
              </span>
              <textarea value={note} maxLength={2000} rows={2} onChange={(e) => setNote(e.target.value)} className={`${inputClass} resize-none`} />
            </label>
            <details className="bug-what">
              <summary>See what is sent</summary>
              <p>
                Your PC and graphics card, the version, your settings, your flight at this moment, the last errors and the log{hasTracker ? " of Kronos Flight" : " of this page"}. Passwords, sign-in keys and email addresses are left
                out. The makers of Kronos Flight read it, and it is deleted after 90 days.
              </p>
              <pre className="selectable scroll-thin" tabIndex={0}>{report ? `${report.details}\n\nThe end of the log\n${report.log.split("\n").slice(-200).join("\n")}` : "Gathering"}</pre>
              <Button variant="secondary" disabled={!report} onClick={() => void keep()}>
                Save all of it as a file
              </Button>
            </details>
            {!signedIn && <p className="text-warn">Sign in to send it. Without signing in you can save it as a file, under “See what is sent”.</p>}
            {problem && (
              <p role="alert" className="text-bad">
                {problem}
              </p>
            )}
            <div className="bug-end">
              <Button variant="ghost" disabled={state === "sending"} onClick={closeBugReport}>
                Cancel
              </Button>
              <Button disabled={!kind || !report || !signedIn || state === "sending"} onClick={() => void send()}>
                {state === "sending" ? "Sending" : "Send report"}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
