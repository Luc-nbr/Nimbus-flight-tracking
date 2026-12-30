import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { FlightFeed, LIVE_MS, worthShowing } from "../components/FlightFeed";
import { ShareChoice } from "../components/ShareChoice";
import { Empty, LandingRate, Spinner, inputClass } from "../components/ui";
import { useAuth } from "../lib/auth";
import { useAddressed } from "../lib/useAddressed";
import { pilotName } from "../lib/format";
import { LIST_COLUMNS, PILOT, useFollowing } from "../lib/queries";
import { supabase } from "../lib/supabase";
import type { FlightWithPilot, Profile } from "../lib/types";
import { Leaderboard } from "../components/Leaderboard";
import { Button } from "../components/ui";
import { askConfirm } from "../components/ConfirmDialog";
import { otherPilot, useFriendships, useSocialActions, type Friendship } from "../lib/social";
import { Segmented } from "./settings/controls";
import { Page } from "../shell/Page";

type Tab = "feed" | "friends" | "recent" | "landings" | "pilots";
/** Four subjects; the flights are of the pilots you know, or of everyone. */
const TABS: [string, Tab[]][] = [
  ["Flights", ["feed", "recent"]],
  ["Best landings", ["landings"]],
  ["Friends", ["friends"]],
  ["Find a pilot", ["pilots"]],
];

/** The flights of the pilots you know (yours are in your logbook) or of everyone: who flies now, and what they finished. */
function useFeed(tab: Tab, following: string[] | undefined) {
  return useQuery({
    queryKey: ["community", tab, following?.join(",")],
    enabled: tab === "recent" || (tab === "feed" && Boolean(following)),
    refetchInterval: 60_000,
    queryFn: async () => {
      if (tab === "feed" && !following!.length) return [];
      const list = () => {
        const q = supabase.from("flights").select(`${LIST_COLUMNS}, ${PILOT}`);
        return tab === "feed" ? q.in("user_id", following!) : q;
      };
      const [live, done] = await Promise.all([
        list().eq("status", "active").gte("last_update_at", new Date(Date.now() - LIVE_MS).toISOString()).order("started_at", { ascending: false }).limit(20),
        list()
          .eq("status", "completed")
          .not("departure_icao", "is", null)
          .not("arrival_icao", "is", null)
          .gte("distance_nm", 10)
          .order("ended_at", { ascending: false, nullsFirst: false })
          .limit(60),
      ]);
      if (live.error ?? done.error) throw live.error ?? done.error;
      return ([...live.data!, ...done.data!] as unknown as FlightWithPilot[]).filter((f) => worthShowing(f));
    },
  });
}

function useLandings(on: boolean) {
  return useQuery({
    queryKey: ["community", "landings"],
    enabled: on,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("flights")
        .select(`${LIST_COLUMNS}, ${PILOT}`)
        .eq("status", "completed")
        .gte("ended_at", new Date(Date.now() - 30 * 86_400_000).toISOString())
        .lte("landing_rate_fpm", -20)
        .order("landing_rate_fpm", { ascending: false })
        .limit(20);
      if (error) throw error;
      return data as unknown as FlightWithPilot[];
    },
  });
}

/** Requests to answer, requests you sent, your friends and the friends leaderboard. */
function Friends({ me }: { me: string }) {
  const { data: list, isLoading } = useFriendships(me);
  const actions = useSocialActions();
  const incoming = (list ?? []).filter((f) => f.status === "pending" && f.addressee_id === me);
  const sent = (list ?? []).filter((f) => f.status === "pending" && f.requester_id === me);
  const friends = (list ?? []).filter((f) => f.status === "accepted");
  const row = "flex items-center gap-3 py-2 [&+&]:border-t [&+&]:border-hair";
  const name = (f: Friendship) => {
    const p = otherPilot(f, me);
    return (
      <Link to={`/pilots/${p?.username ?? ""}`} className="min-w-0 flex-1 truncate text-body hover:text-accent">
        {p?.display_name || p?.username || "Pilot"}
      </Link>
    );
  };
  if (isLoading) return <Spinner />;
  return (
    <div className="space-y-4">
      {incoming.length > 0 && (
        <div>
          <div className="mb-2 text-body font-medium">Friend requests</div>
          <ul className="tile px-3 py-1">
            {incoming.map((f) => (
              <li key={f.requester_id} className={row}>
                {name(f)}
                <Button className="!h-7 !px-3" onClick={() => void actions.acceptFriend(f.requester_id, me)}>
                  Accept
                </Button>
                <Button variant="ghost" className="!h-7 !px-2" onClick={() => void actions.removeFriend(me, f.requester_id)}>
                  Decline
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <div className="mb-2 text-body font-medium">Leaderboard</div>
        <Leaderboard scope="friends" me={me} />
      </div>
      <div>
        <div className="mb-2 flex items-baseline justify-between">
          <span className="text-body font-medium">Friends {friends.length > 0 ? friends.length : ""}</span>
          <span className="text-[12px] text-muted">Add friends from their pilot page</span>
        </div>
        {friends.length === 0 ? (
          <p className="tile px-4 py-3 text-[12px] text-muted">No friends yet. Find pilots under Pilots and send them a friend request.</p>
        ) : (
          <ul className="tile px-3 py-1">
            {friends.map((f) => (
              <li key={`${f.requester_id}-${f.addressee_id}`} className={row}>
                {name(f)}
                <button
                  onClick={() =>
                    void askConfirm({ title: "Remove this friend?", confirm: "Remove", danger: true }).then((ok) => {
                      if (ok) void actions.removeFriend(me, otherPilot(f, me)?.id ?? "");
                    })
                  }
                  className="rounded-sm px-2 py-0.5 text-[12px] text-muted hover:bg-panel-3 hover:text-bad"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {sent.length > 0 && (
        <div>
          <div className="mb-2 text-body font-medium">Waiting for an answer</div>
          <ul className="tile px-3 py-1">
            {sent.map((f) => (
              <li key={f.addressee_id} className={row}>
                {name(f)}
                <button onClick={() => void actions.removeFriend(me, f.addressee_id)} className="rounded-sm px-2 py-0.5 text-[12px] text-muted hover:bg-panel-3 hover:text-text">
                  Cancel
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function PilotSearch() {
  const [q, setQ] = useState("");
  const { data } = useQuery({
    queryKey: ["pilot-search", q],
    queryFn: async () => {
      let req = supabase.from("profiles").select("username, display_name, home_airport, created_at").order("created_at", { ascending: false }).limit(30);
      if (q.trim()) req = req.ilike("username", `%${q.trim().replace(/[%,]/g, "")}%`);
      return ((await req).data ?? []) as Profile[];
    },
  });
  return (
    <div>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name of a pilot" aria-label="Find a pilot" className={`${inputClass} mb-2`} />
      {(data ?? []).map((p) => (
        <Link key={p.username} to={`/pilots/${p.username}`} className="ledger">
          <span className="min-w-0">
            <span className="block truncate text-body">{p.display_name || p.username}</span>
            <span className="block text-[12px] text-muted">
              @{p.username}
              {p.home_airport ? `, based at ${p.home_airport}` : ""}
            </span>
          </span>
        </Link>
      ))}
    </div>
  );
}

export function Community() {
  const { session } = useAuth();
  const me = session?.user.id;
  const [tab, setTab] = useAddressed<Tab>("tab", ["feed", "friends", "recent", "landings", "pilots"]);
  const { data: followed } = useFollowing(me);
  const { data: friendships } = useFriendships(me);
  const pending = useFriendships(me).data?.filter((f) => f.status === "pending" && f.addressee_id === me).length ?? 0;
  // The feed shows pilots you follow and your friends.
  const following = useMemo(() => {
    if (!followed) return undefined;
    const friends = (friendships ?? []).filter((f) => f.status === "accepted").map((f) => (f.requester_id === me ? f.addressee_id : f.requester_id));
    return [...new Set([...followed, ...friends])];
  }, [followed, friendships, me]);
  const feed = useFeed(tab, following);
  const landings = useLandings(tab === "landings");
  const { data: flights, isPending, isError } = tab === "landings" ? landings : feed;

  return (
    <>
      <Page place title="Community">
        <div className="page-bar flex flex-wrap items-center gap-4">
          <div role="tablist" aria-label="Community" className="flex">
            {TABS.map(([label, of]) => (
              <button key={label} role="tab" aria-selected={of.includes(tab)} onClick={() => setTab(of[0])} className="flex-1 whitespace-nowrap">
                {label}
                {of[0] === "friends" && pending > 0 && ` ${pending}`}
              </button>
            ))}
          </div>
          {(tab === "feed" || tab === "recent") && <Segmented label="Whose flights" value={tab} onChange={setTab} options={[["feed", "Pilots I know"], ["recent", "Everyone"]]} />}
        </div>
        <div className="max-w-[760px]">
          <ShareChoice />
        </div>
        {tab === "friends" && me ? (
          <div className="max-w-[760px] pt-3">
            <Friends me={me} />
          </div>
        ) : tab === "pilots" ? (
          <div className="max-w-[760px]">
            <PilotSearch />
          </div>
        ) : isPending ? (
          <Spinner />
        ) : isError && !flights ? (
          <Empty title="The flights could not be loaded">Check your internet connection. Kronos Flight tries again by itself.</Empty>
        ) : !flights?.length ? (
          <div className="max-w-[760px]">
            <Empty title={tab === "feed" ? "No flights of pilots you know yet" : "Nothing here yet"}>
              {tab === "feed" && "Add friends or follow pilots from their profile. You see the flights they share here."}
            </Empty>
          </div>
        ) : tab === "landings" ? (
          <ol className="page-columns is-ranked">
            {flights.map((f, i) => (
              <li key={f.id}>
                <Link to={`/flights/${f.id}`} className="ledger justify-between">
                  <span className="min-w-0">
                    <span className="tabular mr-2 inline-block w-5 text-muted">{i + 1}</span>
                    <span className="text-body">{pilotName(f.pilot)}</span>
                    <span className="block truncate pl-7 text-[12px] text-muted">
                      {[f.departure_icao && f.arrival_icao ? `${f.departure_icao} to ${f.arrival_icao}` : f.departure_icao ? `From ${f.departure_icao}` : f.arrival_icao ? `To ${f.arrival_icao}` : "", f.aircraft_icao].filter(Boolean).join(", ") || "Route not known"}
                    </span>
                  </span>
                  <LandingRate fpm={f.landing_rate_fpm} />
                </Link>
              </li>
            ))}
          </ol>
        ) : (
          <FlightFeed key={tab} flights={flights} />
        )}
      </Page>
    </>
  );
}
