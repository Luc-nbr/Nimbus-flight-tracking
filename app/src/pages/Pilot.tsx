import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { FlightCard } from "../components/FlightCard";
import { StatsGrid } from "../components/StatsGrid";
import { Button, Empty, Spinner } from "../components/ui";
import { askConfirm } from "../components/ConfirmDialog";
import { useAuth } from "../lib/auth";
import { formatDate } from "../lib/format";
import { useAirports, useFollowCounts, useFollowing, usePilotFlights, usePilotStats, useProfileByName } from "../lib/queries";
import { supabase } from "../lib/supabase";
import { RoutesLayer } from "../map/layers";
import { friendState, useFriendships, useSocialActions } from "../lib/social";
import { Panel, PanelStack } from "../shell/Panel";
import { openLink } from "../lib/links";

/** Add friend / Requested / Accept / Friends, depending on where the two pilots stand. */
function FriendButton({ other }: { other: string }) {
  const { session } = useAuth();
  const me = session?.user.id;
  const { data: list } = useFriendships(me);
  const actions = useSocialActions();
  const [busy, setBusy] = useState(false);
  const state = friendState(list, me, other);
  const run = (f: () => Promise<void>) => {
    setBusy(true);
    void f().finally(() => setBusy(false));
  };
  if (!me) return null;
  if (state === "friends")
    return (
      <Button variant="secondary" disabled={busy} onClick={() => void askConfirm({ title: "Remove this friend?", confirm: "Remove", danger: true }).then((ok) => ok && run(() => actions.removeFriend(me, other)))}>
        Friends ✓
      </Button>
    );
  if (state === "sent")
    return (
      <Button variant="secondary" disabled={busy} onClick={() => run(() => actions.removeFriend(me, other))}>
        Requested · cancel
      </Button>
    );
  if (state === "received")
    return (
      <Button disabled={busy} onClick={() => run(() => actions.acceptFriend(other, me))}>
        Accept friend
      </Button>
    );
  return (
    <Button disabled={busy} onClick={() => run(() => actions.requestFriend(other))}>
      Add friend
    </Button>
  );
}

export function Pilot() {
  const { username } = useParams();
  const { session } = useAuth();
  const qc = useQueryClient();
  const { data: pilot, isLoading } = useProfileByName(username);
  const { data: flights = [] } = usePilotFlights(pilot?.id);
  const { data: stats } = usePilotStats(pilot?.id);
  const { data: counts } = useFollowCounts(pilot?.id);
  const { data: following } = useFollowing(session?.user.id);
  const { data: airports } = useAirports(flights.flatMap((f) => [f.departure_icao, f.arrival_icao ?? f.planned_arrival_icao]));
  const routes = useMemo(
    () => flights.filter((f) => f.status === "completed" && f.departure_icao && f.arrival_icao).map((f) => ({ from: f.departure_icao!, to: f.arrival_icao!, flightId: f.id })),
    [flights],
  );

  if (isLoading)
    return (
      <PanelStack>
        <Panel title="Pilot">
          <Spinner />
        </Panel>
      </PanelStack>
    );
  if (!pilot)
    return (
      <PanelStack>
        <Panel title="Pilot not found">
          <Empty title="This pilot does not exist or has a private profile." />
        </Panel>
      </PanelStack>
    );

  const me = session?.user.id === pilot.id;
  const isFollowing = following?.includes(pilot.id) ?? false;
  const toggleFollow = async () => {
    if (!session) return;
    if (isFollowing) await supabase.from("follows").delete().eq("follower_id", session.user.id).eq("followee_id", pilot.id);
    else await supabase.from("follows").insert({ follower_id: session.user.id, followee_id: pilot.id });
    void qc.invalidateQueries({ queryKey: ["following"] });
    void qc.invalidateQueries({ queryKey: ["follow-counts", pilot.id] });
  };

  return (
    <>
      <RoutesLayer key={pilot.id} routes={routes} airports={airports} />
      <PanelStack>
        <Panel eyebrow="Pilot" title={pilot.display_name || pilot.username} subtitle={`@${pilot.username} · flying since ${formatDate(pilot.created_at)}`} className="min-h-0">
          <div className="space-y-4 p-4">
            {pilot.bio && <p className="selectable text-body leading-relaxed">{pilot.bio}</p>}
            {(pilot.vatsim_cid || pilot.ivao_vid) && (
              <div className="flex flex-wrap gap-2">
                {pilot.vatsim_cid && <NetworkBadge name="VATSIM" id={pilot.vatsim_cid} url={`https://stats.vatsim.net/stats/${pilot.vatsim_cid}`} color="#38bdf8" />}
                {pilot.ivao_vid && <NetworkBadge name="IVAO" id={pilot.ivao_vid} url={`https://www.ivao.aero/Member.aspx?Id=${pilot.ivao_vid}`} color="#a78bfa" />}
              </div>
            )}
            <div className="flex items-center justify-between text-micro text-muted">
              <span>
                <b className="text-text">{counts?.followers ?? 0}</b> {counts?.followers === 1 ? "follower" : "followers"} · <b className="text-text">{counts?.following ?? 0}</b> following
                {pilot.home_airport && ` · based at ${pilot.home_airport}`}
              </span>
              {me ? (
                <Link to="/settings/account" className="text-accent hover:underline">
                  Edit profile
                </Link>
              ) : (
                <span className="flex gap-2">
                  <FriendButton other={pilot.id} />
                  <Button variant="secondary" onClick={() => void toggleFollow()}>
                    {isFollowing ? "Following" : "Follow"}
                  </Button>
                </span>
              )}
            </div>
            <StatsGrid stats={stats} />
          </div>
          <div className="space-y-2 px-3 pb-3">
            <div className="px-1 text-body text-text">Recent flights</div>
            {flights.length === 0 && <Empty title="No public flights yet" />}
            {flights.slice(0, 30).map((f) => (
              <FlightCard key={f.id} flight={f} airports={airports} />
            ))}
          </div>
        </Panel>
      </PanelStack>
    </>
  );
}

/** The pilot's online-network ID, linking to their statistics there. */
function NetworkBadge({ name, id, url, color }: { name: string; id: string; url: string; color: string }) {
  return (
    <button
      onClick={() => openLink(url)}
      className="inline-flex items-center gap-1.5 rounded-sm border border-edge bg-panel-2 px-2.5 py-1 text-[12px] hover:border-hair-strong"
      title={`${name} statistics`}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} aria-hidden />
      <span className="font-medium">{name}</span>
      <span className="tabular text-muted">{id}</span>
    </button>
  );
}
