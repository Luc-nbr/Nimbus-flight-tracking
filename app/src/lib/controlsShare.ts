// Controls of other pilots (Supabase table shared_controls): what the buttons of
// one aircraft do. Paths of sound files stay on the pilot's own computer.
import { ALL, KEYBOARD, type Action, type Binding, type Profile, type Show } from "./controls";
import { supabase } from "./supabase";

export interface SharedControls {
  id: string;
  user_id: string;
  title: string;
  aircraft: string | null;
  devices: { key: string; name: string }[];
  content: { bindings: Binding[]; shows?: Show[] };
  downloads: number;
  created_at: string;
  pilot: { username: string | null; display_name: string | null } | null;
}

const isSound = (a: Action) => a.type === "sound";

/** Without what only works on the computer it was made on. */
export function withoutSounds<T extends { bindings: Binding[] }>(p: T): T {
  const clean = (b: Binding): Binding[] => {
    if (isSound(b.action)) return [];
    return [b.action.type === "steps" ? { ...b, action: { ...b.action, steps: b.action.steps.filter((s) => !isSound(s.action)) } } : b];
  };
  return { ...p, bindings: p.bindings.flatMap(clean) };
}

/** What a pilot should know about before using it. */
export function carries(profiles: { bindings: Binding[] }[]) {
  const all = profiles.flatMap((p) => p.bindings).flatMap((b) => (b.action.type === "steps" ? b.action.steps.map((s) => s.action) : [b.action]));
  return { scripts: all.filter((a) => a.type === "script").length, keys: all.filter((a) => a.type === "keys").length };
}

export async function listControls(): Promise<SharedControls[]> {
  const { data, error } = await supabase
    .from("shared_controls")
    .select("*, pilot:profiles!shared_controls_user_id_fkey(username, display_name)")
    .order("downloads", { ascending: false })
    .limit(100);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as SharedControls[];
}

export async function shareControls(userId: string, title: string, profile: Profile) {
  const { bindings } = withoutSounds(profile);
  const devices = [...new Map(bindings.filter((b) => b.device !== KEYBOARD).map((b) => [b.device, { key: b.device, name: b.deviceName }])).values()];
  const { error } = await supabase.from("shared_controls").insert({
    user_id: userId,
    title: title.trim().slice(0, 80),
    aircraft: profile.id === ALL ? null : profile.name.slice(0, 80),
    devices,
    content: { bindings, shows: profile.shows ?? [] },
  });
  if (error) throw new Error(error.message);
}

export async function removeControls(id: string) {
  const { error } = await supabase.from("shared_controls").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

export const addCounted = (id: string) => void supabase.rpc("count_shared_controls_download", { controls_id: id }).then(() => {});
