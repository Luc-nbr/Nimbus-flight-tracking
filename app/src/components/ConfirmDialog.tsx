import { useEffect, useRef, useSyncExternalStore } from "react";
import { Button, inputClass } from "./ui";

/**
 * The app's own questions and notices, in place of the system's grey
 * confirm/prompt boxes: `await askConfirm({...})` gives true or false,
 * `showText({...})` shows text to copy. <ConfirmHost /> draws them.
 */

type Ask = {
  title: string;
  message?: string;
  /** Text of the confirm button, e.g. "Delete". */
  confirm?: string;
  cancel?: string;
  /** Red confirm button, for removing things. */
  danger?: boolean;
  /** Show this text, selected, to copy (no question: only Close). */
  text?: string;
};
type Open = Ask & { resolve: (ok: boolean) => void };

let current: Open | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function askConfirm(ask: Ask): Promise<boolean> {
  current?.resolve(false);
  return new Promise((resolve) => {
    current = { ...ask, resolve };
    emit();
  });
}

export function showText(title: string, text: string, message?: string): Promise<void> {
  return askConfirm({ title, text, message }).then(() => undefined);
}

function close(ok: boolean) {
  const c = current;
  current = null;
  emit();
  c?.resolve(ok);
}

export function ConfirmHost() {
  const ask = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => current,
  );
  const confirmRef = useRef<HTMLButtonElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!ask) return;
    if (ask.text != null) textRef.current?.select();
    else confirmRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close(false);
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [ask]);

  if (!ask) return null;
  const textOnly = ask.text != null;
  return (
    <div
      className="fade-enter fixed inset-0 z-[70] grid place-items-center bg-bg/70 p-4 backdrop-blur-sm"
      role="alertdialog"
      aria-modal="true"
      aria-label={ask.title}
      onMouseDown={(e) => e.target === e.currentTarget && close(false)}
    >
      <div className="pop-enter w-full max-w-sm space-y-4 rounded-2xl border border-line bg-panel p-6">
        <div className="space-y-1.5">
          <h2 className="text-h3 font-semibold">{ask.title}</h2>
          {ask.message && <p className="text-body text-muted">{ask.message}</p>}
        </div>
        {textOnly && <textarea ref={textRef} readOnly value={ask.text} className={`${inputClass} code min-h-[96px] resize-none text-[12px]`} />}
        <div className="flex justify-end gap-2">
          {textOnly ? (
            <Button onClick={() => close(true)}>Close</Button>
          ) : (
            <>
              <Button variant="ghost" onClick={() => close(false)}>
                {ask.cancel ?? "Cancel"}
              </Button>
              <Button ref={confirmRef} variant={ask.danger ? "danger" : "primary"} onClick={() => close(true)}>
                {ask.confirm ?? "OK"}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
