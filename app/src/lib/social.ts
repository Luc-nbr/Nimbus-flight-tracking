import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LIST_COLUMNS, PILOT } from "./queries";
import { supabase } from "./supabase";
import type { FlightWithPilot } from "./types";

export interface MiniProfile {
  id: string;
  username: string;
  display_name: string | null;
}

export interface Friendship {
  requester_id: string;
  addressee_id: string;
  status: "pending" | "accepted";
  created_at: string;
  requester: MiniProfile | null;
  addressee: MiniProfile | null;
}

export interface Team {
  id: string;
  name: string;
  description: string | null;
  invite_code: string;
  created_by: string;
  created_at: string;
}

export interface TeamMember {
  team_id: string;
  user_id: string;
  role: "owner" | "member";
  joined_at: string;
  profile: MiniProfile | null;
}

export interface LeaderRow {
  user_id: string;
  username: string;
  display_name: string | null;
  flights: number;
  flight_minutes: number;
  distance_nm: number;
  avg_landing_rate_fpm: number | null;
  best_landing_rate_fpm: number | null;
}

const PROFILE = "id, username, display_name";

async function run<T>(p: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(error.message);
  return data as T;
}

/** All friendships and requests of the signed-in pilot. */
export function useFriendships(me: string | undefined) {
  return useQuery({
    queryKey: ["friendships", me],
    enabled: Boolean(me),
    queryFn: () =>
      (run as (q: unknown) => Promise<Friendship[]>)(
        supabase
          .from("friendships")
          .select(`requester_id, addressee_id, status, created_at, requester:profiles!friendships_requester_id_fkey(${PROFILE}), addressee:profiles!friendships_addressee_id_fkey(${PROFILE})`)
          .order("created_at", { ascending: false }),
      ) as Promise<Friendship[]>,
  });
}

/** The other pilot in a friendship. */
export const otherPilot = (f: Friendship, me: string) => (f.requester_id === me ? f.addressee : f.requester);

export type FriendState = "none" | "sent" | "received" | "friends";
export function friendState(list: Friendship[] | undefined, me: string | undefined, other: string): FriendState {
  const f = list?.find((x) => (x.requester_id === me && x.addressee_id === other) || (x.addressee_id === me && x.requester_id === other));
  if (!f) return "none";
  if (f.status === "accepted") return "friends";
  return f.requester_id === me ? "sent" : "received";
}

export function useSocialActions() {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["friendships"] });
    void qc.invalidateQueries({ queryKey: ["teams"] });
    void qc.invalidateQueries({ queryKey: ["team"] });
    void qc.invalidateQueries({ queryKey: ["leaderboard"] });
  };
  return {
    requestFriend: async (other: string) => {
      await run(supabase.from("friendships").insert({ addressee_id: other }));
      refresh();
    },
    acceptFriend: async (requester: string, me: string) => {
      await run(supabase.from("friendships").update({ status: "accepted" }).eq("requester_id", requester).eq("addressee_id", me));
      refresh();
    },
    /** Decline, cancel or unfriend. */
    removeFriend: async (me: string, other: string) => {
      await run(supabase.from("friendships").delete().or(`and(requester_id.eq.${me},addressee_id.eq.${other}),and(requester_id.eq.${other},addressee_id.eq.${me})`));
      refresh();
    },
    createTeam: async (name: string, description: string) => {
      const t = (await run(supabase.rpc("create_team", { team_name: name, team_description: description || null }))) as Team;
      refresh();
      return t;
    },
    joinTeam: async (code: string) => {
      const t = (await run(supabase.rpc("join_team", { code }))) as Team;
      refresh();
      return t;
    },
    leaveTeam: async (teamId: string, userId: string) => {
      await run(supabase.from("team_members").delete().eq("team_id", teamId).eq("user_id", userId));
      refresh();
    },
  };
}

/** Teams the signed-in pilot belongs to (RLS shows members only their own teams). */
export function useMyTeams(me: string | undefined) {
  return useQuery({
    queryKey: ["teams", me],
    enabled: Boolean(me),
    queryFn: async () => {
      const teams = (await run(supabase.from("teams").select("*").order("created_at"))) as Team[];
      const members = (await run(supabase.from("team_members").select("team_id, user_id, role").in("team_id", teams.map((t) => t.id)))) as Pick<
        TeamMember,
        "team_id" | "user_id" | "role"
      >[];
      return teams.map((t) => ({ ...t, members: members.filter((m) => m.team_id === t.id).length, role: members.find((m) => m.team_id === t.id && m.user_id === me)?.role }));
    },
  });
}

export function useTeam(id: string | undefined) {
  return useQuery({
    queryKey: ["team", id],
    enabled: Boolean(id),
    queryFn: async () => {
      const team = (await run(supabase.from("teams").select("*").eq("id", id!).maybeSingle())) as Team | null;
      if (!team) return null;
      const members = (await run(
        supabase.from("team_members").select(`team_id, user_id, role, joined_at, profile:profiles(${PROFILE})`).eq("team_id", id!).order("joined_at"),
      )) as unknown as TeamMember[];
      return { team, members };
    },
  });
}

/** Recent flights of a set of pilots (team mates or friends), newest first. */
export function useFlightsOf(key: string, userIds: string[]) {
  return useQuery({
    queryKey: ["flights-of", key, userIds.join(",")],
    enabled: userIds.length > 0,
    queryFn: () =>
      run(supabase.from("flights").select(`${LIST_COLUMNS}, ${PILOT}`).in("user_id", userIds).order("started_at", { ascending: false }).limit(150)) as unknown as Promise<FlightWithPilot[]>,
  });
}

export type Period = "all" | "month" | "week";
const sinceOf = (p: Period) =>
  p === "all" ? null : new Date(Date.now() - (p === "month" ? 30 : 7) * 86_400_000).toISOString();

export function useLeaderboard(scope: "friends" | "team", teamId: string | null, period: Period, enabled = true) {
  return useQuery({
    queryKey: ["leaderboard", scope, teamId, period],
    enabled,
    queryFn: () => run(supabase.rpc("leaderboard", { scope, team_id: teamId, since: sinceOf(period) })) as Promise<LeaderRow[]>,
  });
}
