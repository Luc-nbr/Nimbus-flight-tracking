import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { Link, useParams } from "react-router";
import { FlightCard } from "../components/FlightCard";
import { StatsGrid } from "../components/StatsGrid";
import { Button, Empty, Spinner } from "../components/ui";
import { useAuth } from "../lib/auth";
import { formatDate } from "../lib/format";
import { useAirports, useFollowCounts, useFollowing, usePilotFlights, usePilotStats, useProfileByName } from "../lib/queries";
import { supabase } from "../lib/supabase";
import { RoutesLayer } from "../map/layers";
import { Panel, PanelStack } from "../shell/Panel";

export function Pilot() {
  const { username } = useParams();
  const { session } = useAuth();
  const qc = useQueryClient();
  const { data: pilot, isLoading } = useProfileByName(username);
  const { data: flights = [] } = usePilotFlights(pilot?.id);
  const { data: stats } = usePilotStats(pilot?.id);
  const { data: counts } = useFollowCounts(pilot?.id);
  const { data: following } = useFollowing(session?.user.id);
  const { data: airports } = useAirports(flights.flatMap((f) => [f.departure_icao, f.arrival_icao]));
  const routes = useMemo(
    () => flights.filter((f) => f.status === "completed" && f.departure_icao && f.arrival_icao).map((f) => ({ from: f.departure_icao!, to: f.arrival_icao! })),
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
            <div className="flex items-center justify-between text-micro text-muted">
              <span>
                <b className="text-text">{counts?.followers ?? 0}</b> {counts?.followers === 1 ? "follower" : "followers"} · <b className="text-text">{counts?.following ?? 0}</b> following
                {pilot.home_airport && ` · based at ${pilot.home_airport}`}
              </span>
              {me ? (
                <Link to="/settings" className="text-accent hover:underline">
                  Edit profile
                </Link>
              ) : (
                <Button variant={isFollowing ? "secondary" : "primary"} onClick={() => void toggleFollow()}>
                  {isFollowing ? "Following" : "Follow"}
                </Button>
              )}
            </div>
            <StatsGrid stats={stats} />
          </div>
          <div className="space-y-2 px-3 pb-3">
            <div className="px-1 text-micro font-medium uppercase tracking-wide text-muted">Recent flights</div>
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
