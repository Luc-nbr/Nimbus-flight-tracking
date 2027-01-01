import { usePause } from "../lib/pause";
import { formatRemaining } from "../lib/schedule";
import type { CurrentFlight } from "../lib/tracker";

/** Pause the simulator where it is, and fly on when you want: on your PC and from the companion. */
export function PauseButton({ flight }: { flight: CurrentFlight }) {
  const { paused, since, asked, problem, toggle } = usePause(flight);
  const minutes = since ? (Date.now() - since) / 60_000 : 0;
  const more =
    asked !== null
      ? "Asking your simulator"
      : paused
        ? `Paused ${minutes < 1 ? "just now" : `for ${formatRemaining(minutes)}`}, flight time stands still`
        : "Your aircraft stays where it is";
  return (
    <div>
      <button type="button" className="press pause-button" data-paused={paused || undefined} aria-busy={asked !== null} disabled={asked !== null} onClick={toggle}>
        <span aria-hidden className="pause-mark">
          <i />
          <i />
        </span>
        <span>
          <strong>{paused ? "Resume the flight" : "Active pause"}</strong>
          <small>{more}</small>
        </span>
      </button>
      {problem && (
        <p role="alert" className="mt-2 px-1 text-[13px] text-warn">
          {problem}
        </p>
      )}
    </div>
  );
}
