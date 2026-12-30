import { useState } from "react";
import { useSharing } from "../lib/sharing";
import { Button } from "./ui";

/** Asks who has not chosen yet whether other pilots may see their flights. Gone after the answer. */
export function ShareChoice() {
  const { known, answer, choose } = useSharing();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!known || answer !== null) return null;
  const pick = async (share: boolean) => {
    setBusy(true);
    setError(await choose(share));
    setBusy(false);
  };
  return (
    <section className="tile mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-4 p-5" aria-label="Share your flights">
      <div className="min-w-0 flex-1 basis-64">
        <h2 className="text-lead font-medium">Share your flights with other pilots?</h2>
        <p className="mt-1 text-body leading-relaxed text-muted">Here and live on the map. Until you choose, they stay private.</p>
        {error && (
          <p className="mt-2 text-[13px] text-bad" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => void pick(true)}>
          Yes, share
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => void pick(false)}>
          No, keep private
        </Button>
      </div>
    </section>
  );
}
