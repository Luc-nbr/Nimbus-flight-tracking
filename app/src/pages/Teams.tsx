import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { FlightCard } from "../components/FlightCard";
import { Leaderboard } from "../components/Leaderboard";
import { Button, Empty, Spinner, inputClass } from "../components/ui";
import { askConfirm } from "../components/ConfirmDialog";
import { useAuth } from "../lib/auth";
import { useAirports } from "../lib/queries";
import { useFlightsOf, useMyTeams, useSocialActions, useTeam } from "../lib/social";
import { RoutesLayer } from "../map/layers";
import { Panel, PanelStack } from "../shell/Panel";

/** Your teams, and creating or joining one. */
export function Teams() {
  const { session } = useAuth();
  const me = session?.user.id;
  const navigate = useNavigate();
  const { data: teams, isLoading } = useMyTeams(me);
  const actions = useSocialActions();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const act = async (f: () => Promise<{ id: string }>) => {
    setError(null);
    setBusy(true);
    try {
      const t = await f();
      navigate(`/teams/${t.id}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <PanelStack>
      <Panel eyebrow="Community" title="Teams" subtitle="Fly together: team mates see each other's flights and compete on the team leaderboard." className="min-h-0">
        <div className="space-y-4">
          {isLoading ? (
            <Spinner />
          ) : teams?.length ? (
            <ul className="space-y-2">
              {teams.map((t) => (
                <li key={t.id}>
                  <Link to={`/teams/${t.id}`} className="flex items-center gap-3 rounded-xl bg-panel-2 px-4 py-3 hover:bg-panel-3">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent/15 text-body font-semibold text-accent">{t.name.slice(0, 2).toUpperCase()}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium">{t.name}</span>
                      <span className="block truncate text-[12px] text-muted">
                        {t.members} {t.members === 1 ? "member" : "members"}
                        {t.role === "owner" ? " · you own this team" : ""}
                      </span>
                    </span>
                    <span className="text-muted">→</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No team yet">Start a team and share its invite code, or join one with a code from a friend.</Empty>
          )}

          <div className="tile space-y-2 p-4">
            <div className="text-body font-medium">Start a team</div>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Team name" className={inputClass} />
            <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={280} placeholder="What is it about? (optional)" className={inputClass} />
            <Button disabled={busy || name.trim().length < 2} onClick={() => void act(() => actions.createTeam(name.trim(), description.trim()))}>
              Create team
            </Button>
          </div>

          <div className="tile space-y-2 p-4">
            <div className="text-body font-medium">Join a team</div>
            <div className="flex gap-2">
              <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={12} placeholder="Invite code" className={`${inputClass} tabular uppercase`} />
              <Button variant="secondary" disabled={busy || code.trim().length < 4} onClick={() => void act(() => actions.joinTeam(code.trim()))}>
                Join
              </Button>
            </div>
          </div>
          {error && (
            <p className="px-1 text-[12px] text-bad" role="alert">
              {error}
            </p>
          )}
        </div>
      </Panel>
    </PanelStack>
  );
}

/** One team: invite code, members, leaderboard and everyone's flights. */
export function TeamDetail() {
  const { id } = useParams();
  const { session } = useAuth();
  const me = session?.user.id;
  const navigate = useNavigate();
  const { data, isLoading } = useTeam(id);
  const actions = useSocialActions();
  const [tab, setTab] = useState<"board" | "flights" | "members">("board");
  const [copied, setCopied] = useState(false);
  const memberIds = useMemo(() => (data?.members ?? []).map((m) => m.user_id), [data]);
  const { data: flights, isLoading: loadingFlights } = useFlightsOf(`team-${id}`, tab === "flights" ? memberIds : []);
  const { data: airports } = useAirports((flights ?? []).flatMap((f) => [f.departure_icao, f.arrival_icao ?? f.planned_arrival_icao]));
  const routes = useMemo(
    () => (flights ?? []).filter((f) => f.departure_icao && f.arrival_icao).map((f) => ({ from: f.departure_icao!, to: f.arrival_icao!, flightId: f.id })),
    [flights],
  );

  if (isLoading) {
    return (
      <PanelStack>
        <Panel title="Team">
          <Spinner />
        </Panel>
      </PanelStack>
    );
  }
  if (!data) {
    return (
      <PanelStack>
        <Panel title="Team not found">
          <Empty title="This team does not exist or you are not a member." />
        </Panel>
      </PanelStack>
    );
  }
  const { team, members } = data;
  const owner = members.find((m) => m.user_id === me)?.role === "owner";

  return (
    <>
      {tab === "flights" && <RoutesLayer key={`team-${id}`} routes={routes} airports={airports} />}
      <PanelStack>
        <Panel eyebrow="Team" title={team.name} subtitle={team.description ?? `${members.length} ${members.length === 1 ? "member" : "members"}`} className="min-h-0">
          <div className="space-y-3">
            <div className="tile flex items-center justify-between gap-3 px-4 py-3">
              <div>
                <div className="label">Invite code</div>
                <div className="code selectable mt-0.5 text-h3 tracking-[0.12em]">{team.invite_code}</div>
              </div>
              <Button
                variant="secondary"
                onClick={() =>
                  void navigator.clipboard.writeText(team.invite_code).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  })
                }
              >
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>

            <div className="flex gap-1 rounded-xl bg-panel-2 p-1" role="tablist">
              {(
                [
                  ["board", "Leaderboard"],
                  ["flights", "Flights"],
                  ["members", `Members ${members.length}`],
                ] as const
              ).map(([t, label]) => (
                <button
                  key={t}
                  role="tab"
                  aria-selected={tab === t}
                  onClick={() => setTab(t)}
                  className={`flex-1 rounded-lg px-2 py-1.5 text-[12px] ${tab === t ? "bg-panel-3 text-text" : "text-muted hover:text-text"}`}
                >
                  {label}
                </button>
              ))}
            </div>

            {tab === "board" ? (
              <Leaderboard scope="team" teamId={team.id} me={me} />
            ) : tab === "flights" ? (
              loadingFlights ? (
                <Spinner />
              ) : flights?.length ? (
                <div className="space-y-2">
                  {flights.map((f) => (
                    <FlightCard key={f.id} flight={f} airports={airports} showPilot />
                  ))}
                </div>
              ) : (
                <Empty title="No flights yet">Flights of every team member show up here, private ones included.</Empty>
              )
            ) : (
              <ul className="tile px-3 py-1">
                {members.map((m) => (
                  <li key={m.user_id} className="flex items-center gap-3 py-2 [&+&]:border-t [&+&]:border-hair">
                    <Link to={`/pilots/${m.profile?.username ?? ""}`} className="min-w-0 flex-1 truncate text-body hover:text-accent">
                      {m.profile?.display_name || m.profile?.username || "Pilot"}
                    </Link>
                    {m.role === "owner" && <span className="rounded-sm bg-highlight/15 px-2 py-0.5 text-[11px] text-highlight">Owner</span>}
                    {owner && m.user_id !== me && (
                      <button onClick={() => void actions.leaveTeam(team.id, m.user_id)} className="rounded-sm px-2 py-0.5 text-[12px] text-muted hover:bg-panel-3 hover:text-bad">
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            <Button
              variant="danger"
              onClick={() => {
                if (!me) return;
                void askConfirm({ title: `Leave ${team.name}?`, message: "You can join again later if the team is open.", confirm: "Leave team", danger: true }).then(
                  (ok) => {
                    if (ok) void actions.leaveTeam(team.id, me).then(() => navigate("/teams"));
                  },
                );
              }}
            >
              Leave team
            </Button>
          </div>
        </Panel>
      </PanelStack>
    </>
  );
}
