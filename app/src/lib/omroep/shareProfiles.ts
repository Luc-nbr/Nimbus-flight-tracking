// Shared cabin PA profiles (Supabase table shared_profiles, files in the bucket
// cabin-sounds): share a complete profile, find other pilots' profiles and load
// one with all its sounds.

import { invoke } from "@tauri-apps/api/core";
import { supabase } from "../supabase";
import type { Fx } from "./engine";
import { PHASES, TIME_SLOTS, defaultPhaseConfig, type PhaseConfig, type TimeSlot } from "./phases";
import { pickTuning, record, within, type Tuning } from "./presets";
import { completeness, type PaProfile } from "./profiles";
import { MAX_BYTES, MIME, SHARE_BUCKET, extOf, type ShareSort } from "./share";
import { ALLOWED_EXT, addSound, bundleFx, installProfile, removeSounds, soundById, type Sound } from "./store";

const MAX_TOTAL = 100 * 1024 * 1024;
const MAX_SOUNDS = 200;
const PARALLEL = 3;

interface SharedPhase {
  enabled: boolean;
  delay: number;
  chime: boolean;
  mode: PhaseConfig["mode"];
  /** Positions in the list of sounds. */
  sounds: number[];
  times?: Partial<Record<TimeSlot, number>>;
}

/** What a shared profile holds (the column `data`). */
export interface ProfileData {
  v: 1;
  phases: Record<string, SharedPhase>;
  fx: Partial<Tuning> & { preset: string; presetLabel?: string; chime: string; chimeSound?: number; chimeVolume: number };
  sounds: { file: string; name: string; duration?: number }[];
}

export interface SharedProfile {
  id: string;
  user_id: string;
  name: string;
  description: string | null;
  airline: string | null;
  airline_name: string | null;
  aircraft: string[];
  language: string | null;
  sounds: number;
  size_bytes: number;
  folder: string;
  downloads: number;
  created_at: string;
  pilot: { username: string | null; display_name: string | null } | null;
}

const COLUMNS = "id, user_id, name, description, airline, airline_name, aircraft, language, sounds, size_bytes, folder, downloads, created_at, pilot:profiles!shared_profiles_user_id_fkey(username, display_name)";

/** Run `work` over a list, a few at a time; starts nothing new after a failure, and fails once the rest is done. */
async function inParallel<T>(list: T[], work: (item: T, i: number) => Promise<void>) {
  let next = 0;
  let failed = false;
  const runs = await Promise.allSettled(
    Array.from({ length: Math.min(PARALLEL, list.length) }, async () => {
      while (next < list.length && !failed) {
        const i = next++;
        try {
          await work(list[i], i);
        } catch (e) {
          failed = true;
          throw e;
        }
      }
    }),
  );
  const bad = runs.find((r) => r.status === "rejected");
  if (bad) throw bad.reason;
}

/** Shared profiles, filtered by words, aircraft and language. */
export async function listProfiles(opts: { query?: string; aircraft?: string; language?: string; sort?: ShareSort; mine?: string }): Promise<SharedProfile[]> {
  let q = supabase
    .from("shared_profiles")
    .select(COLUMNS)
    .order(opts.sort === "popular" ? "downloads" : "created_at", { ascending: false })
    .limit(200);
  if (opts.aircraft) q = q.contains("aircraft", [opts.aircraft]);
  if (opts.language) q = q.eq("language", opts.language);
  if (opts.mine) q = q.eq("user_id", opts.mine);
  const term = opts.query?.trim().replace(/[%,()]/g, " ");
  if (term) q = q.or(`name.ilike.%${term}%,description.ilike.%${term}%,airline.ilike.%${term}%,airline_name.ilike.%${term}%`);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as SharedProfile[];
}

/** Share a complete profile: every sound it uses, when they play, and the PA sound. */
export async function shareProfile(userId: string, p: PaProfile, meta: { description: string; language: string }, onProgress: (done: number, total: number) => void) {
  if (!completeness(p).complete) throw new Error("Give every announcement that is on a sound first.");
  const sounds: Sound[] = [];
  const at = (id: string) => {
    const i = sounds.findIndex((s) => s.id === id);
    if (i >= 0) return i;
    const s = soundById(id);
    if (!s) throw new Error("A sound of this profile is no longer in your library.");
    return sounds.push(s) - 1;
  };
  const phases: ProfileData["phases"] = {};
  for (const { id } of PHASES) {
    const pc = p.phases[id];
    const times: SharedPhase["times"] = {};
    for (const t of TIME_SLOTS) if (pc.times?.[t.id]) times[t.id] = at(pc.times[t.id]!);
    phases[id] = { enabled: pc.enabled, delay: pc.delay, chime: pc.chime, mode: pc.mode, sounds: pc.sounds.map(at), ...(Object.keys(times).length ? { times } : {}) };
  }
  const { preset, label } = bundleFx(p.fx);
  const ownChime = p.fx.chime.startsWith("sound:");
  const fx: ProfileData["fx"] = { ...pickTuning(p.fx), preset, chime: ownChime ? "dingdong" : p.fx.chime, chimeVolume: p.fx.chimeVolume };
  if (label) fx.presetLabel = label;
  if (ownChime) fx.chimeSound = at(p.fx.chime.slice(6));
  if (sounds.length > MAX_SOUNDS) throw new Error(`A shared profile can hold ${MAX_SOUNDS} sounds.`);

  const folder = `${userId}/${crypto.randomUUID()}`;
  const files = sounds.map((s, i) => `${i}.${extOf(s.file)}`);
  const bucket = supabase.storage.from(SHARE_BUCKET);
  const uploaded: string[] = [];
  let size = 0;
  let done = 0;
  onProgress(0, sounds.length);
  try {
    await inParallel(sounds, async (s, i) => {
      const raw = await invoke<ArrayBuffer | number[]>("omroep_read_sound", { file: s.file });
      const bytes = new Uint8Array(raw as ArrayBuffer);
      if (bytes.length > MAX_BYTES) throw new Error(`“${s.name}” is larger than 10 MB. Trim it in the studio first.`);
      size += bytes.length;
      if (size > MAX_TOTAL) throw new Error("The sounds of this profile are larger than 100 MB together. Use shorter or MP3 files.");
      const path = `${folder}/${files[i]}`;
      const up = await bucket.upload(path, bytes, { contentType: MIME[extOf(s.file)] ?? "application/octet-stream", upsert: false });
      if (up.error) throw new Error(up.error.message);
      uploaded.push(path);
      onProgress(++done, sounds.length);
    });
    const data: ProfileData = { v: 1, phases, fx, sounds: sounds.map((s, i) => ({ file: files[i], name: s.name.slice(0, 120), duration: s.duration })) };
    const { error } = await supabase.from("shared_profiles").insert({
      user_id: userId,
      name: p.name.trim().slice(0, 80),
      description: meta.description.trim().slice(0, 500) || null,
      airline: p.airline || null,
      airline_name: p.airlineName || null,
      aircraft: p.types,
      language: meta.language || null,
      sounds: sounds.length,
      size_bytes: size,
      folder,
      data,
    });
    if (error) throw new Error(error.message);
  } catch (e) {
    if (uploaded.length) await bucket.remove(uploaded).catch(() => undefined);
    throw e;
  }
}

const int = (v: unknown, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < max ? v : null);
const word = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** A shared profile's contents, checked: another pilot made them. */
async function profileData(s: Pick<SharedProfile, "id">): Promise<ProfileData> {
  const { data, error } = await supabase.from("shared_profiles").select("data").eq("id", s.id).single();
  if (error) throw new Error(error.message);
  const d = record((data as { data: unknown }).data);
  const sounds = (Array.isArray(d.sounds) ? d.sounds : []).slice(0, MAX_SOUNDS).map((v) => {
    const x = record(v);
    const file = word(x.file, 20);
    if (!/^\d{1,3}\.[a-z0-9]{2,5}$/.test(file) || !ALLOWED_EXT.includes(extOf(file))) throw new Error("This profile is damaged.");
    return { file, name: word(x.name, 120) || "Announcement", duration: typeof x.duration === "number" ? x.duration : undefined };
  });
  if (d.v !== 1 || !sounds.length) throw new Error("This profile needs a newer version of Kronos Flight.");
  const raw = record(d.phases);
  const phases: ProfileData["phases"] = {};
  for (const { id } of PHASES) {
    const def = defaultPhaseConfig(id);
    const x = record(raw[id]);
    const times: SharedPhase["times"] = {};
    for (const t of TIME_SLOTS) {
      const i = int(record(x.times)[t.id], sounds.length);
      if (i !== null) times[t.id] = i;
    }
    phases[id] = {
      enabled: typeof x.enabled === "boolean" ? x.enabled : def.enabled,
      delay: Math.round(within(x.delay, 0, 600, def.delay)),
      chime: typeof x.chime === "boolean" ? x.chime : def.chime,
      mode: (["random", "sequence", "all"] as const).find((m) => m === x.mode) ?? def.mode,
      sounds: (Array.isArray(x.sounds) ? x.sounds : []).map((v) => int(v, sounds.length)).filter((v): v is number => v !== null),
      times,
    };
  }
  const f = record(d.fx);
  const chimeSound = int(f.chimeSound, sounds.length);
  return {
    v: 1,
    sounds,
    phases,
    fx: { ...(f as Partial<Tuning>), preset: word(f.preset, 40), presetLabel: word(f.presetLabel, 60) || undefined, chime: word(f.chime, 40), chimeVolume: within(f.chimeVolume, 0, 1, 0.7), ...(chimeSound !== null ? { chimeSound } : { chimeSound: undefined }) },
  };
}

/** What plays when, for a look inside before loading. */
export interface ProfileSound {
  phase: string;
  /** "Morning" for a sound of a part of the day. */
  slot: string | null;
  name: string;
  duration?: number;
  file: string;
}

export async function profileSounds(s: SharedProfile): Promise<ProfileSound[]> {
  const d = await profileData(s);
  const out: ProfileSound[] = [];
  for (const { id, name } of PHASES) {
    for (const i of d.phases[id].sounds) out.push({ phase: name, slot: null, ...d.sounds[i] });
    for (const t of TIME_SLOTS) if (d.phases[id].times?.[t.id] !== undefined) out.push({ phase: name, slot: t.label, ...d.sounds[d.phases[id].times![t.id]!] });
  }
  return out;
}

/** The bytes of one file of a shared profile. */
export async function profileFile(s: Pick<SharedProfile, "folder">, file: string): Promise<Uint8Array> {
  const res = await fetch(supabase.storage.from(SHARE_BUCKET).getPublicUrl(`${s.folder}/${file}`).data.publicUrl);
  if (!res.ok) throw new Error(`Download failed (${res.status}).`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new Error("A sound of this profile is too large.");
  return bytes;
}

/** Download a shared profile with every sound and start using it. All or nothing: a failure leaves the library as it was. */
export async function loadShared(s: SharedProfile, onProgress: (done: number, total: number) => void) {
  const d = await profileData(s);
  const id = `p${Date.now().toString(36)}`;
  const added: (Sound | undefined)[] = d.sounds.map(() => undefined);
  let done = 0;
  onProgress(0, d.sounds.length);
  try {
    await inParallel(d.sounds, async (x, i) => {
      const sound = await addSound(await profileFile(s, x.file), extOf(x.file), x.name, id);
      if (!sound) throw new Error(`“${x.name}” could not be added.`);
      added[i] = sound;
      onProgress(++done, d.sounds.length);
    });
  } catch (e) {
    await removeSounds(added.filter((x): x is Sound => Boolean(x)).map((x) => x.id));
    throw e;
  }
  const phases: Record<string, PhaseConfig> = {};
  for (const p of PHASES) {
    const { sounds, times, ...rest } = d.phases[p.id];
    phases[p.id] = { ...defaultPhaseConfig(p.id), ...rest, sounds: sounds.map((i) => added[i]!.id), times: Object.fromEntries(Object.entries(times ?? {}).map(([t, i]) => [t, added[i]!.id])) };
  }
  const { presetLabel, chimeSound, ...fx } = d.fx;
  installProfile(
    {
      id,
      name: s.name,
      airline: (s.airline ?? "").toUpperCase(),
      airlineName: s.airline_name ?? "",
      types: (s.aircraft ?? []).map((t) => t.slice(0, 12)),
      phases,
      fx: { ...fx, chime: chimeSound !== undefined ? `sound:${added[chimeSound]!.id}` : fx.chime } as Fx,
      sharedId: s.id,
    },
    presetLabel,
  );
  void supabase.rpc("count_shared_profile_download", { profile_id: s.id }).then(() => undefined);
}

/** Take your own shared profile offline again. */
export async function unshareProfile(s: SharedProfile) {
  const files = await profileData(s).then((d) => d.sounds.map((x) => x.file)).catch(() => []);
  const { error } = await supabase.from("shared_profiles").delete().eq("id", s.id);
  if (error) throw new Error(error.message);
  if (files.length) await supabase.storage.from(SHARE_BUCKET).remove(files.map((f) => `${s.folder}/${f}`));
}
