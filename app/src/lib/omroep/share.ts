// Shared cabin announcements (Supabase table shared_sounds, bucket cabin-sounds):
// share a sound from the cabin PA library, find other pilots' sounds, and add
// them to your own library.

import { invoke } from "@tauri-apps/api/core";
import { supabase } from "../supabase";
import { keepSound, soundById } from "./store";

export const SHARE_BUCKET = "cabin-sounds";
export const MAX_BYTES = 10 * 1024 * 1024;

export interface SharedSound {
  id: string;
  user_id: string;
  title: string;
  description: string | null;
  phase: string | null;
  language: string | null;
  airline: string | null;
  duration_s: number | null;
  size_bytes: number | null;
  storage_path: string;
  downloads: number;
  created_at: string;
  pilot: { username: string | null; display_name: string | null } | null;
}

export const LANGUAGES: [string, string][] = [
  ["en", "English"],
  ["nl", "Dutch"],
  ["de", "German"],
  ["fr", "French"],
  ["es", "Spanish"],
  ["it", "Italian"],
  ["pt", "Portuguese"],
  ["other", "Other"],
];

export const MIME: Record<string, string> = {
  wav: "audio/wav",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/opus",
  webm: "audio/webm",
  m4a: "audio/mp4",
  flac: "audio/flac",
};

export const extOf = (path: string) => (path.split(".").pop() ?? "").toLowerCase();

export type ShareSort = "new" | "popular";

/** Shared sounds, newest or most downloaded first, filtered by words, phase and language. */
export async function listShared(opts: { query?: string; phase?: string; language?: string; sort?: ShareSort; mine?: string }): Promise<SharedSound[]> {
  let q = supabase
    .from("shared_sounds")
    .select("*, pilot:profiles!shared_sounds_user_id_fkey(username, display_name)")
    .order(opts.sort === "popular" ? "downloads" : "created_at", { ascending: false })
    .limit(200);
  if (opts.phase) q = q.eq("phase", opts.phase);
  if (opts.language) q = q.eq("language", opts.language);
  if (opts.mine) q = q.eq("user_id", opts.mine);
  const term = opts.query?.trim().replace(/[%,()]/g, " ");
  if (term) q = q.or(`title.ilike.%${term}%,description.ilike.%${term}%,airline.ilike.%${term}%`);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as SharedSound[];
}

/** Share a sound from your cabin PA library. */
export async function shareSound(
  userId: string,
  soundId: string,
  meta: { title: string; description: string; phase: string; language: string; airline: string },
): Promise<void> {
  const s = soundById(soundId);
  if (!s) throw new Error("This sound is no longer in your library.");
  const data = await invoke<ArrayBuffer | number[]>("omroep_read_sound", { file: s.file });
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data);
  if (bytes.length > MAX_BYTES) throw new Error("This sound is larger than 10 MB. Trim it in the studio first.");
  const ext = extOf(s.file);
  const path = `${userId}/${crypto.randomUUID()}.${ext}`;
  const up = await supabase.storage.from(SHARE_BUCKET).upload(path, bytes, { contentType: MIME[ext] ?? "application/octet-stream", upsert: false });
  if (up.error) throw new Error(up.error.message);
  const { error } = await supabase.from("shared_sounds").insert({
    user_id: userId,
    title: meta.title.trim().slice(0, 80) || s.name,
    description: meta.description.trim().slice(0, 500) || null,
    phase: meta.phase || null,
    language: meta.language || null,
    airline: meta.airline.trim().toUpperCase().slice(0, 8) || null,
    duration_s: s.duration ?? null,
    size_bytes: bytes.length,
    storage_path: path,
  });
  if (error) {
    await supabase.storage.from(SHARE_BUCKET).remove([path]);
    throw new Error(error.message);
  }
}

/** The file's public address. */
export const sharedUrl = (s: Pick<SharedSound, "storage_path">) => supabase.storage.from(SHARE_BUCKET).getPublicUrl(s.storage_path).data.publicUrl;

/** The file's bytes. */
export async function sharedBytes(s: SharedSound): Promise<Uint8Array> {
  const res = await fetch(sharedUrl(s));
  if (!res.ok) throw new Error(`Download failed (${res.status}).`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Add a shared sound to your library (and assign it to a phase); counts the download. */
export async function addShared(s: SharedSound, phaseId: string) {
  const bytes = await sharedBytes(s);
  const kept = await keepSound(bytes, extOf(s.storage_path), s.title, phaseId);
  if (kept) void supabase.rpc("count_shared_sound_download", { sound_id: s.id });
  return kept;
}

/** Take your own shared sound offline again. */
export async function unshare(s: SharedSound) {
  const { error } = await supabase.from("shared_sounds").delete().eq("id", s.id);
  if (error) throw new Error(error.message);
  await supabase.storage.from(SHARE_BUCKET).remove([s.storage_path]);
}
