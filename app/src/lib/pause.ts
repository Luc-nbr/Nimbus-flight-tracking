import { useEffect, useRef, useState } from "react";
import { supabase } from "./supabase";
import { hasTracker, tracker, useTrackerStatus, type CurrentFlight, type FlightSummary } from "./tracker";

/**
 * Pausing the simulator, and flying on. The desktop app does it itself. The
 * companion leaves an order in the database, which the desktop app on your PC
 * hears at once. Only what the simulator really did shows as paused.
 */

/** How long the flight took so far, in ms, without the pauses. */
export function flownMs(s: FlightSummary, until = Date.now()): number {
  const pausing = s.pauseStartedAt && !s.blockOnAt ? Math.max(0, until - s.pauseStartedAt) : 0;
  return Math.max(0, until - (s.blockOffAt ?? s.startedAt) - (s.pausedMs ?? 0) - pausing);
}

/** After this long without the simulator doing it, something is wrong. */
const PATIENCE_MS = 12_000;

export function usePause(flight: CurrentFlight) {
  const since = flight.summary?.pauseStartedAt ?? null;
  const paused = since !== null;
  /** What was asked for, until the simulator did it. */
  const [asked, setAsked] = useState<boolean | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const now = useRef(paused);
  now.current = paused;

  useEffect(() => {
    setAsked(null);
    setProblem(null);
  }, [paused, flight.id]);
  useEffect(() => {
    if (asked === null) return;
    const t = setTimeout(() => {
      setAsked(null);
      setProblem(
        !asked
          ? "The simulator is still paused. If its menu is open, close it there."
          : hasTracker
            ? "The simulator did not pause."
            : "Your PC did not answer. Check that Kronos Flight is running there and up to date.",
      );
    }, PATIENCE_MS);
    return () => clearTimeout(t);
  }, [asked]);

  const set = async (on: boolean) => {
    setProblem(null);
    setAsked(on);
    try {
      if (hasTracker) await tracker.setPaused(on);
      else {
        const { error } = await supabase.from("remote_commands").upsert({ flight_id: flight.id, action: on ? "pause" : "resume" }, { onConflict: "user_id" });
        if (error) throw new Error("That did not reach your PC. Check your connection and try again.");
      }
    } catch (e) {
      if (now.current === on) return;
      setAsked(null);
      setProblem(typeof e === "string" ? e : (e as Error).message);
    }
  };
  return { paused, since, asked, problem, toggle: () => void set(!paused) };
}

/** On the PC: do what the companion asks, for as long as you are signed in. Once, in the shell. */
export function useRemotePause(userId: string | undefined) {
  const flight = useTrackerStatus()?.flight?.id ?? null;
  const current = useRef(flight);
  current.current = flight;
  useEffect(() => {
    if (!hasTracker || !userId) return;
    const channel = supabase
      .channel(`remote-${crypto.randomUUID()}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "remote_commands", filter: `user_id=eq.${userId}` }, (e) => {
        const order = e.new as { flight_id?: string; action?: string };
        // Another PC, or a flight that is over.
        if (!order.flight_id || order.flight_id !== current.current) return;
        if (order.action !== "pause" && order.action !== "resume") return;
        tracker.setPaused(order.action === "pause").catch((why) => console.warn(`Asked from the companion to ${order.action}: ${why}`));
      })
      .subscribe();
    return () => void supabase.removeChannel(channel);
  }, [userId]);
}
