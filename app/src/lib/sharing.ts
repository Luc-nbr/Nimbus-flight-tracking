import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { supabase } from "./supabase";
import type { Profile } from "./types";

/**
 * Whether other pilots see your flights: yes, no, or null when you have not
 * chosen yet (then they do not). The server keeps to it, for the community,
 * the live map, your profile and shared links alike.
 */
export function useSharing() {
  const { profile } = useAuth();
  const qc = useQueryClient();
  /** False with a server that does not know the choice yet: nothing to ask. */
  const known = profile?.share_flights !== undefined;
  const answer = profile?.share_flights ?? null;
  /** Saves the choice; the message when that did not work. */
  const choose = async (share: boolean): Promise<string | null> => {
    if (!profile) return "Sign in first.";
    const { error } = await supabase.from("profiles").update({ share_flights: share }).eq("id", profile.id);
    if (error) return "Your choice could not be saved. Check your internet connection and try again.";
    qc.setQueryData<Profile>(["profile", profile.id], (p) => p && { ...p, share_flights: share });
    void qc.invalidateQueries({ queryKey: ["community"] });
    return null;
  };
  return { known, answer, choose, /** Others can open your public flights. */ shares: !known || answer === true };
}
