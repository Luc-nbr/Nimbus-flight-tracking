import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { FlightCard } from "../components/FlightCard";
import { Empty, LandingRate, Spinner } from "../components/ui";
import { useAuth } from "../lib/auth";
import { pilotName } from "../lib/format";
import { LIST_COLUMNS, PILOT, useAirports, useFollowing } from "../lib/queries";
import { supabase } from "../lib/supabase";
import type { FlightWithPilot, Profile } from "../lib/types";
import { RoutesLayer } from "../map/layers";
import { Panel, PanelStack } from "../shell/Panel";

type Tab = "feed" | "recent" | "landings" | "pilots";

function useFlightList(tab: Tab, following: string[] | undefined, me: string | undefined) {
  return useQuery({
    queryKey: ["community", tab, following?.join(",")],
    enabled: tab !== "pilots" && (tab !== "feed" || Boolean(following)),
    queryFn: async () => {
      let q = supabase.from("flights").select(`${LIST_COLUMNS}, ${PILOT}`).limit(40);
      if (tab === "feed") q = q.in("user_id", [...(following ?? []), me!]).order("started_at", { ascending: false });
      if (tab === "recent") q = q.eq("status", "completed").order("ended_at", { ascending: false });
      if (tab === "landings")
        q = q
          .eq("status", "completed")
          .gte("ended_at", new Date(Date.now() - 30 * 86_400_000).toISOString())
          .lte("landing_rate_fpm", -20)
          .order("landing_rate_fpm", { ascending: false })
          .limit(20);
      const { data, error } = await q;
      if (error) throw error;
      return data as unknown as FlightWithPilot[];
    },
  });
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
    <div className="space-y-2 p-3">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a pilot…" className="h-9 w-full rounded-sm border border-line bg-panel-2 px-3 text-body focus:border-accent focus:outline-none" />
      {(data ?? []).map((p) => (
        <Link key={p.username} to={`/pilots/${p.username}`} className="flex items-center gap-3 rounded-sm bg-panel-2 px-3 py-2 hover:bg-panel-3">
          <span className="grid h-8 w-8 place-items-center rounded-full bg-panel-3 text-body font-semibold uppercase text-accent">{p.username[0]}</span>
          <span className="min-w-0">
            <span className="block truncate text-body">{p.display_name || p.username}</span>
            <span className="block text-micro text-muted">
              @{p.username}
              {p.home_airport ? ` · based at ${p.home_airport}` : ""}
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
  const [tab, setTab] = useState<Tab>("feed");
  const { data: following } = useFollowing(me);
  const { data: flights, isLoading } = useFlightList(tab, following, me);
  const { data: airports } = useAirports((flights ?? []).flatMap((f) => [f.departure_icao, f.arrival_icao ?? f.planned_arrival_icao]));
  const routes = useMemo(
    () => (flights ?? []).filter((f) => f.departure_icao && f.arrival_icao).map((f) => ({ from: f.departure_icao!, to: f.arrival_icao! })),
    [flights],
  );
  const tabs: [Tab, string][] = [
    ["feed", "Following"],
    ["recent", "Recent"],
    ["landings", "Best landings"],
    ["pilots", "Pilots"],
  ];

  return (
    <>
      {tab !== "pilots" && <RoutesLayer key={tab} routes={routes} airports={airports} />}
      <PanelStack>
        <Panel eyebrow="Network" title="Community" subtitle="Flights from pilots you follow, the latest arrivals and this month's smoothest landings." className="min-h-0">
          <div className="sticky top-0 z-10 flex gap-1 border-b border-line bg-panel/95 p-2 backdrop-blur">
            {tabs.map(([t, label]) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`flex-1 rounded-sm px-2 py-1.5 text-micro ${tab === t ? "bg-panel-3 text-text" : "text-muted hover:text-text"}`}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === "pilots" ? (
            <PilotSearch />
          ) : isLoading ? (
            <Spinner />
          ) : !flights?.length ? (
            <Empty title={tab === "feed" ? "Your feed is empty" : "Nothing here yet"}>
              {tab === "feed" && "Follow pilots from their profile to see their flights here."}
            </Empty>
          ) : tab === "landings" ? (
            <ol className="space-y-1 p-3">
              {flights.map((f, i) => (
                <li key={f.id}>
                  <Link to={`/flights/${f.id}`} className="flex items-center justify-between gap-2 rounded-sm bg-panel-2 px-3 py-2 hover:bg-panel-3">
                    <span className="min-w-0">
                      <span className="mr-2 text-muted">{i + 1}.</span>
                      <span className="text-body">{pilotName(f.pilot)}</span>
                      <span className="block truncate pl-5 text-micro text-muted">
                        {f.departure_icao} → {f.arrival_icao} · {f.aircraft_icao ?? "?"}
                      </span>
                    </span>
                    <LandingRate fpm={f.landing_rate_fpm} />
                  </Link>
                </li>
              ))}
            </ol>
          ) : (
            <div className="space-y-2 p-3">
              {flights.map((f) => (
                <FlightCard key={f.id} flight={f} airports={airports} showPilot />
              ))}
            </div>
          )}
        </Panel>
      </PanelStack>
    </>
  );
}
