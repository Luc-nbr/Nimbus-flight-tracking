import { openUrl } from "@tauri-apps/plugin-opener";
import type { FlightMedia } from "../lib/media";
import { useAircraftPhoto } from "../lib/photos";
import { hasTracker } from "../lib/tracker";

const openExternal = (url: string) => (hasTracker ? void openUrl(url) : window.open(url, "_blank", "noopener"));

export interface Banner {
  src: string;
  /** Width / height of the image. */
  aspect: number;
  credit: string;
  /** Planespotters photo page, or none for the pilot's own screenshot. */
  link: string | null;
  kind: "screenshot" | "photo";
  alt: string;
}

/**
 * The flight's banner image: the screenshot the pilot picked, otherwise a photo
 * of this registration from Planespotters.net. Null when there is neither.
 */
export function useFlightBanner({
  registration,
  aircraft,
  screenshot,
  pilot,
}: {
  registration: string | null | undefined;
  aircraft?: string | null;
  screenshot?: FlightMedia | null;
  pilot?: string | null;
}): Banner | null {
  const own = screenshot?.url ? screenshot : null;
  const { data: photo } = useAircraftPhoto(own ? null : registration);
  if (own) {
    return {
      src: own.url!,
      aspect: own.width && own.height ? own.width / own.height : 16 / 9,
      credit: `Screenshot${pilot ? ` by ${pilot}` : ""}`,
      link: null,
      kind: "screenshot",
      alt: own.caption ?? "Flight screenshot",
    };
  }
  if (!photo) return null;
  return {
    src: photo.src,
    aspect: photo.width / photo.height,
    credit: `Photo © ${photo.photographer} · Planespotters.net`,
    link: photo.link,
    kind: "photo",
    alt: `${registration ?? ""}${aircraft ? `, ${aircraft}` : ""}`,
  };
}

/** Soft fade into the panel at the top, and again at the bottom where the header text sits. */
const FADE = "linear-gradient(to bottom, transparent 0%, rgb(0 0 0 / 0.5) 14%, #000 34%, #000 64%, rgb(0 0 0 / 0.45) 84%, transparent 100%)";

/**
 * The banner as the top of a panel, edge to edge. It is never cropped left or
 * right (at least 16:9, wider when the image is wider), so a side-on aircraft
 * keeps its nose and tail in view; only a little of the sky above and the
 * ground below can fall off.
 */
export function BannerHero({ banner, onOpen }: { banner: Banner; onOpen?: () => void }) {
  const aspect = Math.max(16 / 9, banner.aspect);
  const click = banner.link ? () => openExternal(banner.link!) : onOpen;
  return (
    <div className="relative w-full overflow-hidden rounded-t-2xl" style={{ aspectRatio: String(aspect) }}>
      <button onClick={click} className="absolute inset-0 block h-full w-full cursor-pointer" title={banner.link ? "Open on Planespotters.net" : "Open screenshot"} tabIndex={-1}>
        <img
          src={banner.src}
          alt={banner.alt}
          className="h-full w-full object-cover"
          style={{ objectPosition: "center 55%", maskImage: FADE, WebkitMaskImage: FADE }}
          referrerPolicy="no-referrer"
          draggable={false}
        />
      </button>
      {banner.link ? (
        <button
          onClick={() => openExternal(banner.link!)}
          className="absolute right-3 top-2.5 max-w-[70%] truncate rounded-full bg-black/35 px-2 py-0.5 text-[10.5px] text-white/80 backdrop-blur-sm hover:text-white"
        >
          {banner.credit} ↗
        </button>
      ) : (
        <span className="absolute right-3 top-2.5 max-w-[70%] truncate rounded-full bg-black/35 px-2 py-0.5 text-[10.5px] text-white/80 backdrop-blur-sm">{banner.credit}</span>
      )}
    </div>
  );
}
