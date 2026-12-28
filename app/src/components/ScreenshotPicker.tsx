import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { addScreenshotsToFlight, markHandled, screenshotFile, screenshotKey } from "../lib/screenshots";
import type { FoundScreenshot } from "../lib/tracker";
import { CheckIcon } from "./icons";
import { Button } from "./ui";

/** Made once for each screenshot: a screenshot is easily 15 MB, its small picture 15 kB. */
const small = new Map<string, Promise<string | null>>();
let queue: Promise<unknown> = Promise.resolve();

function smallPicture(s: FoundScreenshot): Promise<string | null> {
  const key = screenshotKey(s);
  let made = small.get(key);
  if (!made) {
    // One after the other: a whole flight of them at once would fill the memory.
    made = queue.then(async () => {
      try {
        const image = await createImageBitmap(await screenshotFile(s), { resizeWidth: 360, resizeQuality: "medium" });
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = [image.width, image.height];
        canvas.getContext("2d")!.drawImage(image, 0, 0);
        image.close();
        return canvas.toDataURL("image/jpeg", 0.8);
      } catch {
        // Not readable, or still being written: another try the next time it is shown.
        small.delete(key);
        return null;
      }
    });
    queue = made;
    small.set(key, made);
  }
  return made;
}

function Picture({ shot, chosen, disabled, onToggle }: { shot: FoundScreenshot; chosen: boolean; disabled: boolean; onToggle: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void smallPicture(shot).then((u) => alive && setUrl(u));
    return () => {
      alive = false;
    };
  }, [shot]);
  const time = new Date(shot.modifiedMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <button type="button" className="shot press" aria-pressed={chosen} disabled={disabled} onClick={onToggle} aria-label={`Screenshot of ${time}`} title={shot.name}>
      {url && <img src={url} alt="" draggable={false} />}
      <span aria-hidden>{chosen && <CheckIcon width={16} height={16} strokeWidth={2.6} />}</span>
    </button>
  );
}

/**
 * New screenshots of a flight: tap the ones to add, or add them all. The ones
 * left out are not offered again; they stay on this PC.
 */
export function ScreenshotPicker({ found, flightId, userId, onAdded }: { found: FoundScreenshot[]; flightId: string; userId: string; onAdded?: (count: number) => void }) {
  const qc = useQueryClient();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const picked = found.filter((s) => chosen.has(screenshotKey(s)));
  const n = found.length;

  const toggle = (key: string) =>
    setChosen((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const add = async () => {
    setError(null);
    const list = picked.length ? picked : found;
    const all = found.map(screenshotKey);
    const r = await addScreenshotsToFlight(list, flightId, userId, (i, total) => setBusy(`Adding ${i} of ${total}…`));
    setBusy(null);
    if (r.error) setError(r.error);
    // All added: what was left out has had its turn.
    else markHandled(flightId, all);
    if (r.added) {
      void qc.invalidateQueries({ queryKey: ["media", flightId] });
      onAdded?.(r.added);
    }
  };

  return (
    <div>
      <div className="shots scroll-thin" role="group" aria-label="Choose screenshots">
        {found.map((s) => {
          const key = screenshotKey(s);
          return <Picture key={key} shot={s} chosen={chosen.has(key)} disabled={Boolean(busy)} onToggle={() => toggle(key)} />;
        })}
      </div>
      <p className="mt-2.5 text-[12px] text-muted" role="status">
        {busy ?? (n === 1 ? "Add it to your flight?" : !picked.length ? "Tap the ones you want, or add them all." : picked.length < n ? "The others stay on your PC." : "All of them.")}
      </p>
      {error && (
        <p className="mt-1.5 text-[12px] text-bad" role="alert">
          {error}
        </p>
      )}
      <div className="mt-3 flex items-center justify-end gap-2">
        <Button variant="ghost" disabled={Boolean(busy)} onClick={() => markHandled(flightId, found.map(screenshotKey))}>
          {n === 1 ? "Don't add" : "Add none"}
        </Button>
        <Button disabled={Boolean(busy)} onClick={() => void add()}>
          {n === 1 ? "Add it" : picked.length && picked.length < n ? `Add ${picked.length} of ${n}` : `Add all ${n}`}
        </Button>
      </div>
    </div>
  );
}
