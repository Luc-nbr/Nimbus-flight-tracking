import type { Session } from "@supabase/supabase-js";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from "./supabase";
import { printer } from "./printer";
import { tracker } from "./tracker";
import type { Profile } from "./types";
import { usePrefs } from "./prefs";

interface AuthValue {
  session: Session | null;
  loading: boolean;
  profile: Profile | null;
  refreshProfile: () => void;
  /** Signed in from a reset-password link: ask for a new password. */
  recovering: boolean;
  endRecovery: () => void;
}

const AuthContext = createContext<AuthValue>({ session: null, loading: true, profile: null, refreshProfile: () => {}, recovering: false, endRecovery: () => {} });

/**
 * Owns the Supabase session. Every new access token (sign-in, automatic
 * refresh) is handed to the Rust tracker so it uploads as this pilot.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [recovering, setRecovering] = useState(false);
  const qc = useQueryClient();

  useEffect(() => {
    const apply = (s: Session | null) => {
      setSession(s);
      setLoading(false);
      if (s) {
        void tracker.setSession({ url: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY, accessToken: s.access_token, userId: s.user.id });
      } else {
        void tracker.clearSession();
      }
    };
    void supabase.auth.getSession().then(({ data }) => apply(data.session));
    const { data } = supabase.auth.onAuthStateChange((event, s) => {
      apply(s);
      if (event === "PASSWORD_RECOVERY") setRecovering(true);
      if (!s) qc.clear();
    });
    return () => data.subscription.unsubscribe();
  }, [qc]);

  const userId = session?.user.id;
  const profileQuery = useQuery({
    queryKey: ["profile", userId],
    enabled: Boolean(userId),
    queryFn: async () => {
      const { data, error } = await supabase.from("profiles").select("*").eq("id", userId!).single();
      if (error) throw error;
      return data as Profile;
    },
  });

  // Keep the tracker's SimBrief user in sync with the profile.
  const autoAttach = usePrefs().simbriefAutoAttach;
  const simbrief = autoAttach ? (profileQuery.data?.simbrief_username ?? null) : null;
  useEffect(() => {
    if (!profileQuery.data) return;
    void tracker.getSettings().then((s) => {
      if (s && s.simbriefUsername !== simbrief) void tracker.saveSettings({ ...s, simbriefUsername: simbrief });
    });
  }, [profileQuery.data, simbrief]);
  // The printer always uses the linked SimBrief account (also with auto-attach off).
  const simbriefUser = profileQuery.data?.simbrief_username ?? null;
  useEffect(() => {
    if (profileQuery.data) void printer.setSimbrief(simbriefUser);
  }, [profileQuery.data, simbriefUser]);

  return (
    <AuthContext.Provider
      value={{ session, loading, profile: profileQuery.data ?? null, refreshProfile: () => void profileQuery.refetch(), recovering, endRecovery: () => setRecovering(false) }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
