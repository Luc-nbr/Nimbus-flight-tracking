// Other programs that start along with the simulator. The desktop side starts
// them (src-tauri/src/programs.rs); only its file dialog can add one.
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";

export type When = "simulator" | "connected" | "kronos";

export interface Program {
  id: number;
  name: string;
  path: string;
  /** Starts by itself. */
  on: boolean;
  when: When;
  /** Asked to close when the simulator closes. */
  close: boolean;
  args: string;
  exists: boolean;
  running: boolean;
  /** Windows may be asking for administrator rights. */
  starting: boolean;
  error: string | null;
}

interface Overview {
  programs: Program[];
  /** The simulator was open before Kronos Flight, so nothing starts with it this time. */
  simRanAlready: boolean;
}

/** The list, kept current while its page is open: programs start and close by themselves. */
export function usePrograms() {
  const [state, setState] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (command: string, args: Record<string, unknown> = {}) => {
    try {
      setState(await invoke<Overview>(command, args));
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);
  useEffect(() => {
    void run("programs_state");
    // Not through run: a look in between must not wipe the reason something failed.
    const t = setInterval(() => void invoke<Overview>("programs_state").then(setState, () => {}), 2000);
    return () => clearInterval(t);
  }, [run]);
  return {
    state,
    error,
    add: () => run("programs_add"),
    start: (id: number) => run("programs_start", { id }),
    remove: (id: number) => run("programs_remove", { id }),
    change: (p: Program, to: Partial<Pick<Program, "name" | "on" | "when" | "close" | "args">>) => {
      const { name, on, when, close, args } = { ...p, ...to };
      return run("programs_change", { id: p.id, to: { name, on, when, close, args } });
    },
  };
}
