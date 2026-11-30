import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { deleteScreenshot, uploadScreenshot, useFlightMedia, type FlightMedia } from "../lib/media";
import { formatNumber, formatTimeUtc } from "../lib/format";
import type { Position } from "../lib/types";
import { CloseIcon } from "./icons";
import { Button, SectionTitle } from "./ui";

/** Screenshots of a flight: upload (owner), thumbnail grid and a keyboard-friendly lightbox. */
export function MediaGallery({
  flightId,
  userId,
  isOwner,
  positions,
  openId,
  onOpen,
}: {
  flightId: string;
  userId: string;
  isOwner: boolean;
  positions: Position[];
  openId: string | null;
  onOpen: (id: string | null) => void;
}) {
  const { data: media = [] } = useFlightMedia(flightId);
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setError(null);
    const list = [...files];
    for (let i = 0; i < list.length; i++) {
      setBusy(`Uploading ${i + 1} of ${list.length}…`);
      try {
        await uploadScreenshot({ file: list[i], flightId, userId, positions });
      } catch (e) {
        setError(`${list[i].name}: ${(e as Error).message}`);
      }
    }
    setBusy(null);
    void qc.invalidateQueries({ queryKey: ["media", flightId] });
  };

  if (!isOwner && media.length === 0) return null;
  const index = media.findIndex((m) => m.id === openId);

  return (
    <div className="border-t border-line p-4">
      <SectionTitle
        aside={
          isOwner && (
            <>
              <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => void upload(e.target.files)} />
              <Button variant="secondary" className="!h-7 !px-2.5" onClick={() => input.current?.click()} disabled={Boolean(busy)}>
                {busy ?? "Add screenshots"}
              </Button>
            </>
          )
        }
      >
        Screenshots · {media.length}
      </SectionTitle>
      {error && (
        <p className="mb-2 text-micro text-bad" role="alert">
          {error}
        </p>
      )}
      {media.length === 0 ? (
        <p className="text-micro text-muted">Add screenshots from this flight; they are pinned on the map where you took them.</p>
      ) : (
        <ul className="grid grid-cols-3 gap-1.5">
          {media.map((m) => (
            <li key={m.id}>
              <button
                onClick={() => onOpen(m.id)}
                className="block aspect-video w-full cursor-pointer overflow-hidden rounded-sm border border-line bg-panel-2 hover:border-accent"
                aria-label={`Open screenshot${m.caption ? `: ${m.caption}` : ""}`}
              >
                {m.url && <img src={m.url} alt={m.caption ?? "Flight screenshot"} loading="lazy" className="h-full w-full object-cover" />}
              </button>
            </li>
          ))}
        </ul>
      )}
      {index >= 0 && (
        <Lightbox
          media={media}
          index={index}
          isOwner={isOwner}
          onIndex={(i) => onOpen(media[i].id)}
          onClose={() => onOpen(null)}
          onDeleted={() => {
            onOpen(null);
            void qc.invalidateQueries({ queryKey: ["media", flightId] });
          }}
        />
      )}
    </div>
  );
}

function Lightbox({
  media,
  index,
  isOwner,
  onIndex,
  onClose,
  onDeleted,
}: {
  media: FlightMedia[];
  index: number;
  isOwner: boolean;
  onIndex: (i: number) => void;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const m = media[index];
  const step = useCallback((d: number) => onIndex((index + d + media.length) % media.length), [index, media.length, onIndex]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") step(1);
      if (e.key === "ArrowLeft") step(-1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose, step]);

  // Portal to <body>: the glass panels' backdrop-filter would otherwise trap a fixed overlay.
  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col bg-[#0b1222]/95 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Screenshot viewer">
      <div className="flex items-center justify-between border-b border-line px-4 py-2">
        <span className="label">
          {index + 1} / {media.length}
          {m.taken_at && ` · ${formatTimeUtc(m.taken_at)}`}
          {m.altitude_ft !== null && ` · ${formatNumber(m.altitude_ft)} ft`}
        </span>
        <div className="flex items-center gap-2">
          {isOwner && (
            <Button
              variant="danger"
              className="!h-7"
              onClick={() => {
                if (window.confirm("Delete this screenshot?")) void deleteScreenshot(m).then(onDeleted);
              }}
            >
              Delete
            </Button>
          )}
          <button onClick={onClose} className="grid h-9 w-9 cursor-pointer place-items-center text-muted hover:text-text" aria-label="Close viewer">
            <CloseIcon />
          </button>
        </div>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-6">
        {m.url && <img src={m.url} alt={m.caption ?? "Flight screenshot"} className="max-h-full max-w-full object-contain" />}
        {media.length > 1 && (
          <>
            <button onClick={() => step(-1)} className="absolute left-4 grid h-11 w-11 cursor-pointer place-items-center rounded-sm border border-edge/60 bg-panel/80 text-h3" aria-label="Previous screenshot">
              ‹
            </button>
            <button onClick={() => step(1)} className="absolute right-4 grid h-11 w-11 cursor-pointer place-items-center rounded-sm border border-edge/60 bg-panel/80 text-h3" aria-label="Next screenshot">
              ›
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
