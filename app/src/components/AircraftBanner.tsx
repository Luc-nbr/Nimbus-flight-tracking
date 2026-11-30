import { openUrl } from "@tauri-apps/plugin-opener";
import { formatTimeUtc } from "../lib/format";
import type { FlightMedia } from "../lib/media";
import { useAircraftPhoto } from "../lib/photos";
import { hasTracker } from "../lib/tracker";

const open = (url: string) => (hasTracker ? void openUrl(url) : window.open(url, "_blank", "noopener"));

function Overlay({ registration, aircraft, airline }: { registration: string | null | undefined; aircraft?: string | null; airline?: string | null }) {
  if (!registration && !aircraft) return null;
  return (
    <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-gradient-to-t from-black/75 via-black/30 to-transparent px-3 pb-2.5 pt-10 text-left">
      <span className="min-w-0">
        {registration && <span className="code block text-h3 text-white">{registration.toUpperCase()}</span>}
        {(aircraft || airline) && <span className="block truncate text-[12px] text-white/80">{[airline, aircraft].filter(Boolean).join(" · ")}</span>}
      </span>
    </span>
  );
}

/**
 * The flight's banner: the screenshot the pilot picked for it, otherwise a
 * real photo of this registration from Planespotters.net (photographer
 * credited and linked). Nothing is shown when there is neither.
 */
export function AircraftBanner({
  registration,
  aircraft,
  airline,
  screenshot,
  pilot,
  onOpenScreenshot,
}: {
  registration: string | null | undefined;
  aircraft?: string | null;
  airline?: string | null;
  /** The screenshot chosen as banner, if any. */
  screenshot?: FlightMedia | null;
  pilot?: string | null;
  onOpenScreenshot?: (id: string) => void;
}) {
  const own = screenshot?.url ? screenshot : null;
  const { data: photo } = useAircraftPhoto(own ? null : registration);

  if (own) {
    return (
      <figure className="overflow-hidden rounded-xl bg-panel-2">
        <button onClick={() => onOpenScreenshot?.(own.id)} className="relative block w-full" title="Open screenshot">
          <img src={own.url} alt={own.caption ?? "Flight screenshot"} className="block aspect-[16/9] w-full object-cover" />
          <Overlay registration={registration} aircraft={aircraft} airline={airline} />
        </button>
        <figcaption className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px] text-muted">
          <span className="truncate">Screenshot{pilot ? ` by ${pilot}` : ""}</span>
          {own.taken_at && <span className="tabular shrink-0">{formatTimeUtc(own.taken_at)}</span>}
        </figcaption>
      </figure>
    );
  }

  if (!photo) return null;
  return (
    <figure className="overflow-hidden rounded-xl bg-panel-2">
      <button onClick={() => open(photo.link)} className="group relative block w-full" title="Open on Planespotters.net">
        <img
          src={photo.src}
          alt={`${registration}${aircraft ? `, ${aircraft}` : ""}`}
          width={photo.width}
          height={photo.height}
          className="block w-full"
          style={{ aspectRatio: `${photo.width} / ${photo.height}` }}
          loading="lazy"
          referrerPolicy="no-referrer"
        />
        <Overlay registration={registration} aircraft={aircraft} airline={airline} />
      </button>
      <figcaption className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px] text-muted">
        <span className="truncate">Photo © {photo.photographer}</span>
        <button onClick={() => open(photo.link)} className="shrink-0 hover:text-text">
          Planespotters.net ↗
        </button>
      </figcaption>
    </figure>
  );
}
