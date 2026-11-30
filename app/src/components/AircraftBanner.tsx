import { openUrl } from "@tauri-apps/plugin-opener";
import { useAircraftPhoto } from "../lib/photos";
import { hasTracker } from "../lib/tracker";

const open = (url: string) => (hasTracker ? void openUrl(url) : window.open(url, "_blank", "noopener"));

/**
 * The aircraft as it really looks: a photo of this registration from
 * Planespotters.net, with the registration and type over it and the
 * photographer credited below. Nothing is shown when there is no photo.
 */
export function AircraftBanner({ registration, aircraft, airline }: { registration: string | null | undefined; aircraft?: string | null; airline?: string | null }) {
  const { data: photo } = useAircraftPhoto(registration);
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
        <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-gradient-to-t from-black/75 via-black/30 to-transparent px-3 pb-2.5 pt-10 text-left">
          <span className="min-w-0">
            <span className="code block text-h3 text-white">{registration?.toUpperCase()}</span>
            {(aircraft || airline) && <span className="block truncate text-[12px] text-white/80">{[airline, aircraft].filter(Boolean).join(" · ")}</span>}
          </span>
        </span>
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
