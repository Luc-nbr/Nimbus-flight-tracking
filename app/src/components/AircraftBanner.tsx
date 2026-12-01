import { openUrl } from "@tauri-apps/plugin-opener";
import type { FlightMedia } from "../lib/media";
import { useAircraftPhoto } from "../lib/photos";
import { hasTracker } from "../lib/tracker";
import { usePrefs } from "../lib/prefs";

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
  const photosOn = usePrefs().aircraftPhotos;
  const { data: photo } = useAircraftPhoto(own || !photosOn ? null : registration);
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

/**
 * Strong fade at the top, where the header text sits over the image (mostly
 * sky), the aircraft in the clear middle, and a long eased fade at the bottom
 * under the panel's first data, so there is no edge where the banner ends.
 */
const FADE =
  "linear-gradient(to bottom, rgb(0 0 0 / 0.08) 0%, rgb(0 0 0 / 0.22) 12%, rgb(0 0 0 / 0.5) 24%, rgb(0 0 0 / 0.82) 34%, #000 42%, #000 64%, rgb(0 0 0 / 0.84) 71%, rgb(0 0 0 / 0.6) 78%, rgb(0 0 0 / 0.36) 85%, rgb(0 0 0 / 0.16) 92%, rgb(0 0 0 / 0.05) 97%, transparent 100%)";

/**
 * The banner as the top of a panel, edge to edge. It is never cropped left or
 * right (at least 3:2, wider when the image is wider), so a side-on aircraft
 * keeps its nose and tail in view; a 3:2 photo is not cropped at all.
 */
/** Who made the banner image, linked to the photo page for Planespotters photos. */
export function BannerCredit({ banner }: { banner: Banner }) {
  return banner.link ? (
    <button onClick={() => openExternal(banner.link!)} className="pointer-events-auto block max-w-full truncate text-[10px] text-white/55 hover:text-white">
      {banner.credit} ↗
    </button>
  ) : (
    <span className="block max-w-full truncate text-[10px] text-white/55">{banner.credit}</span>
  );
}

export function BannerHero({ banner, onOpen }: { banner: Banner; onOpen?: () => void }) {
  const creditPos = "absolute bottom-[calc(var(--hero-overlap,0px)+4px)] right-3 z-10 max-w-[75%] [text-shadow:0_1px_6px_rgb(0_0_0/0.8)]";
  const aspect = Math.max(3 / 2, banner.aspect);
  const click = banner.link ? () => openExternal(banner.link!) : onOpen;
  return (
    <div className="relative w-full overflow-hidden rounded-t-2xl" style={{ aspectRatio: String(aspect) }}>
      <button onClick={click} className="absolute inset-0 block h-full w-full cursor-pointer" title={banner.link ? "Open on Planespotters.net" : "Open screenshot"} tabIndex={-1}>
        <img
          src={banner.src}
          alt={banner.alt}
          className="h-full w-full object-cover"
          style={{ objectPosition: "center 50%", maskImage: FADE, WebkitMaskImage: FADE }}
          referrerPolicy="no-referrer"
          draggable={false}
        />
      </button>
      <div className={creditPos}>
        <BannerCredit banner={banner} />
      </div>
    </div>
  );
}
