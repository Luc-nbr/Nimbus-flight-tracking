import { useQuery } from "@tanstack/react-query";

/**
 * A real photo of an aircraft by registration, from Planespotters.net. Fetched
 * by the app itself (their API allows browser requests), shown unmodified with
 * the photographer's name and a link to the photo page, and remembered on this
 * computer for a week so the same registration is not asked for again.
 */
export interface AircraftPhoto {
  src: string;
  width: number;
  height: number;
  link: string;
  photographer: string;
}

const KEY = "nimbus.photos";
const HIT_MS = 7 * 86_400_000;
const MISS_MS = 86_400_000;

type Cached = Record<string, { at: number; photo: AircraftPhoto | null }>;
function readCache(): Cached {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Cached;
  } catch {
    return {};
  }
}
function writeCache(reg: string, photo: AircraftPhoto | null) {
  try {
    const all = readCache();
    all[reg] = { at: Date.now(), photo };
    const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
    for (const k of keys.slice(300)) delete all[k]; // keep the cache small
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* storage unavailable */
  }
}

/** Registration as Planespotters knows it (PH-BXA), or null when it cannot be one. */
export function normalizeRegistration(reg: string | null | undefined): string | null {
  const r = reg?.trim().toUpperCase().replace(/\s+/g, "") ?? "";
  return /^[A-Z0-9][A-Z0-9-]{2,9}$/.test(r) && /[A-Z]/.test(r) ? r : null;
}

/** The registration to look up: the filed one, else a sim tail number / ATC ID that looks like one (PH-BXA, D-ABYA). */
export function registrationOf(filed: string | null | undefined, atcId: string | null | undefined): string | null {
  return normalizeRegistration(filed) ?? (atcId && atcId.includes("-") ? normalizeRegistration(atcId) : null);
}

async function fetchPhoto(reg: string): Promise<AircraftPhoto | null> {
  const cached = readCache()[reg];
  if (cached && Date.now() - cached.at < (cached.photo ? HIT_MS : MISS_MS)) return cached.photo;
  const res = await fetch(`https://api.planespotters.net/pub/photos/reg/${encodeURIComponent(reg)}`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Planespotters ${res.status}`);
  const body = (await res.json()) as {
    photos?: { thumbnail_large?: { src: string; size: { width: number; height: number } }; link: string; photographer: string }[];
  };
  const p = body.photos?.find((x) => x.thumbnail_large?.src);
  const photo = p
    ? { src: p.thumbnail_large!.src, width: p.thumbnail_large!.size.width, height: p.thumbnail_large!.size.height, link: p.link, photographer: p.photographer }
    : null;
  writeCache(reg, photo);
  return photo;
}

export function useAircraftPhoto(registration: string | null | undefined) {
  const reg = normalizeRegistration(registration);
  return useQuery({
    queryKey: ["aircraft-photo", reg],
    enabled: Boolean(reg),
    staleTime: 86_400_000,
    retry: false,
    queryFn: () => fetchPhoto(reg!),
  });
}
