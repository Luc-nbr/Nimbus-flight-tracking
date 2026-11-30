import { useQuery } from "@tanstack/react-query";
import { supabase } from "./supabase";
import type { Position } from "./types";

export const MEDIA_BUCKET = "flight-media";

export interface FlightMedia {
  id: string;
  flight_id: string;
  user_id: string;
  storage_path: string;
  caption: string | null;
  taken_at: string | null;
  latitude: number | null;
  longitude: number | null;
  altitude_ft: number | null;
  width: number | null;
  height: number | null;
  url?: string;
}

/** Screenshots of a flight with short-lived signed URLs (the bucket is private). */
export function useFlightMedia(flightId: string | undefined) {
  return useQuery({
    queryKey: ["media", flightId],
    enabled: Boolean(flightId),
    queryFn: async () => {
      const { data, error } = await supabase.from("flight_media").select("*").eq("flight_id", flightId!).order("taken_at", { nullsFirst: false });
      if (error) throw error;
      const rows = (data ?? []) as FlightMedia[];
      if (!rows.length) return rows;
      const { data: signed } = await supabase.storage.from(MEDIA_BUCKET).createSignedUrls(rows.map((r) => r.storage_path), 3600);
      const urls = new Map((signed ?? []).map((s) => [s.path, s.signedUrl]));
      return rows.map((r) => ({ ...r, url: urls.get(r.storage_path) ?? undefined }));
    },
    staleTime: 30 * 60_000,
  });
}

/** Downscale to at most 2560 px and re-encode as WebP (screenshots are often 5-15 MB PNGs). */
export async function compressImage(file: File, maxSide = 2560, quality = 0.86): Promise<{ blob: Blob; width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode image"))), "image/webp", quality),
  );
  return { blob, width, height };
}

/**
 * Where on the track a screenshot was taken: the recorded position closest in
 * time to the file's timestamp, if that falls within the flight.
 */
export function placeOnTrack(takenAt: number, positions: Position[], toleranceMs = 5 * 60_000): Position | null {
  if (!positions.length) return null;
  let best: Position | null = null;
  let bestDiff = Infinity;
  for (const p of positions) {
    const d = Math.abs(new Date(p.recorded_at).getTime() - takenAt);
    if (d < bestDiff) {
      bestDiff = d;
      best = p;
    }
  }
  return bestDiff <= toleranceMs ? best : null;
}

export async function uploadScreenshot(args: { file: File; flightId: string; userId: string; positions: Position[] }) {
  const { file, flightId, userId, positions } = args;
  if (!file.type.startsWith("image/")) throw new Error(`${file.name} is not an image`);
  const { blob, width, height } = await compressImage(file);
  const path = `${userId}/${flightId}/${crypto.randomUUID()}.webp`;
  const { error: upErr } = await supabase.storage.from(MEDIA_BUCKET).upload(path, blob, { contentType: "image/webp", upsert: false });
  if (upErr) throw new Error(upErr.message);
  const takenAt = file.lastModified || Date.now();
  const at = placeOnTrack(takenAt, positions);
  const { error } = await supabase.from("flight_media").insert({
    flight_id: flightId,
    storage_path: path,
    taken_at: new Date(takenAt).toISOString(),
    latitude: at?.latitude ?? null,
    longitude: at?.longitude ?? null,
    altitude_ft: at?.altitude_ft ?? null,
    width,
    height,
  });
  if (error) {
    await supabase.storage.from(MEDIA_BUCKET).remove([path]);
    throw new Error(error.message);
  }
}

/** Show this screenshot above the flight (or none: back to the aircraft photo). */
export async function setFlightBanner(flightId: string, mediaId: string | null) {
  const { error } = await supabase.from("flights").update({ banner_media_id: mediaId }).eq("id", flightId);
  if (error) throw new Error(error.message);
}

export async function deleteScreenshot(m: FlightMedia) {
  await supabase.storage.from(MEDIA_BUCKET).remove([m.storage_path]);
  const { error } = await supabase.from("flight_media").delete().eq("id", m.id);
  if (error) throw new Error(error.message);
}
