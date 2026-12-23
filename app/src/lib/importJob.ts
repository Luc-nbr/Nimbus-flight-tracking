import { useSyncExternalStore } from "react";
import type { ImportResult } from "./dataio";

/**
 * The import that is running, kept for the whole app: a few hundred flights
 * take minutes, and the pilot may open another screen meanwhile.
 */
export interface ImportJob {
  running: boolean;
  stopping: boolean;
  text: string;
  /** 0-1 once the flights are counted. */
  done: number | null;
  result: ImportResult | null;
  error: string | null;
}

const IDLE: ImportJob = { running: false, stopping: false, text: "", done: null, result: null, error: null };
let job = IDLE;
let abort: AbortController | null = null;
const subs = new Set<() => void>();
const set = (patch: Partial<ImportJob>) => {
  job = { ...job, ...patch };
  subs.forEach((f) => f());
};

export type ImportProgress = (text: string, done?: number) => void;

export async function runImportJob(work: (progress: ImportProgress, signal: AbortSignal) => Promise<ImportResult>) {
  if (job.running) return;
  abort = new AbortController();
  set({ ...IDLE, running: true, text: "Checking your logbook…" });
  try {
    const result = await work((text, done) => set({ text, done: done ?? null }), abort.signal);
    set({ running: false, stopping: false, result });
  } catch (e) {
    set({ running: false, stopping: false, error: `Import failed: ${e instanceof Error ? e.message : String(e)}` });
  }
}

/** Finishes the flights being written, then stops; importing the file again continues from there. */
export function stopImport() {
  abort?.abort();
  set({ stopping: true });
}

export const clearImport = () => !job.running && set(IDLE);

export function useImportJob(): ImportJob {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => job,
  );
}
