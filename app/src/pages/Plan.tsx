import { openUrl } from "@tauri-apps/plugin-opener";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { Button, Empty, Field, Spinner, Stat, inputClass } from "../components/ui";
import { useAuth } from "../lib/auth";
import { useAirports } from "../lib/queries";
import { supabase } from "../lib/supabase";
import { hasTracker, tracker, useTrackerStatus, type FlightPlan, type PlanImport } from "../lib/tracker";
import { PlanRouteLayer, RoutesLayer } from "../map/layers";
import { FlightPapers } from "../components/FlightPapers";
import { NotActiveNotice, PlannedFlight } from "../components/PlannedFlight";
import { Panel, PanelStack } from "../shell/Panel";
import { fmtDist } from "../lib/units";
import { ManualPlan } from "./ManualPlan";
import { Segmented } from "./settings/controls";

const NEW_PLAN_URL = "https://dispatch.simbrief.com/options/new";

export function Plan() {
  const { profile, refreshProfile } = useAuth();
  const qc = useQueryClient();
  const [username, setUsername] = useState(profile?.simbrief_username ?? "");
  const [plan, setPlan] = useState<FlightPlan | null>(null);
  // SimBrief or by hand: the pilot's choice (Next flight opens the one they picked).
  const [params, setParams] = useSearchParams();
  const byHand = params.get("by") === "hand";
  const [handPlan, setHandPlan] = useState<FlightPlan | null>(null);
  const shown = byHand ? handPlan : plan;
  const [state, setState] = useState<"idle" | "loading" | "none" | "error">("idle");
  const { data: airports } = useAirports([shown?.origin, shown?.destination]);
  const status = useTrackerStatus();
  const flying = Boolean(status?.flight);
  const armed = status?.armedPlan ?? null;
  const [imported, setImported] = useState<{ result: PlanImport | null; error: string | null; busy: boolean }>({ result: null, error: null, busy: false });

  /** Fetch the latest plan again and hand it to the tracker. */
  const importPlan = async () => {
    const name = username.trim() || profile?.simbrief_username;
    if (!name) return;
    setImported({ result: null, error: null, busy: true });
    try {
      const r = await tracker.importSimbrief(name);
      if (r.plan) setPlan(r.plan);
      setImported({ result: r.result, error: r.plan ? null : "No flight plan found on SimBrief.", busy: false });
    } catch (e) {
      setImported({ result: null, error: String(e), busy: false });
    }
  };

  const load = async (name: string) => {
    if (!name) return;
    setState("loading");
    try {
      const p = await tracker.fetchSimbrief(name);
      setPlan(p);
      setState(p ? "idle" : "none");
    } catch {
      setState("error");
    }
  };

  useEffect(() => {
    if (profile?.simbrief_username) {
      setUsername(profile.simbrief_username);
      void load(profile.simbrief_username);
    }
    // load once for the saved user
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.simbrief_username]);

  const saveUser = async () => {
    if (!profile) return;
    await supabase.from("profiles").update({ simbrief_username: username.trim() || null }).eq("id", profile.id);
    refreshProfile();
    void qc.invalidateQueries({ queryKey: ["profile"] });
    void load(username.trim());
  };

  const openNew = () => (hasTracker ? void openUrl(NEW_PLAN_URL) : window.open(NEW_PLAN_URL, "_blank"));

  return (
    <>
      <PlanRouteLayer plan={shown} />
      {/* The airports; the route itself is the plan's (every waypoint), not a straight arc. */}
      {shown && <RoutesLayer routes={[{ from: shown.origin, to: shown.destination }]} airports={airports} highlight={{ from: shown.origin, to: shown.destination }} arcs={false} />}
      <PanelStack>
        <Panel eyebrow="Dispatch" title="Plan a flight" subtitle="Plan with SimBrief, or by hand. Kronos Flight uses the plan for the route, the schedule and the phase bar.">
          <div className="px-4 pt-3">
            <Segmented
              label="How to plan"
              value={byHand ? "hand" : "simbrief"}
              onChange={(v) => setParams(v === "hand" ? { by: "hand" } : {}, { replace: true })}
              options={[
                ["simbrief", "SimBrief"],
                ["hand", "By hand"],
              ]}
            />
          </div>
          {byHand ? (
            <ManualPlan onPlan={setHandPlan} />
          ) : (
          <div className="space-y-4 p-4">
            <Field label="SimBrief username" hint="Your SimBrief (Navigraph) username, saved to your profile.">
              <div className="flex gap-2">
                <input value={username} onChange={(e) => setUsername(e.target.value)} className={inputClass} placeholder="e.g. skyhawk_luc" />
                <Button variant="secondary" onClick={() => void saveUser()} disabled={!username.trim()}>
                  Load
                </Button>
              </div>
            </Field>
            <Button className="w-full" onClick={openNew}>
              Create a new plan on SimBrief
            </Button>

            {state === "loading" && <Spinner />}
            {state === "none" && <Empty title="No flight plan found">Generate a plan on SimBrief, then press Load.</Empty>}
            {state === "error" && <Empty title="Could not reach SimBrief">Check your internet connection and try again.</Empty>}

            {plan && state === "idle" && (
              <div className="space-y-3">
                <PlannedFlight
                  plan={plan}
                  airports={airports}
                  notice={hasTracker && !flying ? <NotActiveNotice origin={plan.origin} connected={Boolean(status?.sim)} /> : null}
                />
                <div className="tile grid grid-cols-3 gap-2 px-3 py-2.5">
                  <Stat label="Cruise" value={plan.cruiseAltitudeFt ? `FL${Math.round(plan.cruiseAltitudeFt / 100)}` : "-"} />
                  <Stat label="Top of climb" value={plan.tocNm != null ? `${fmtDist(plan.tocNm)}` : "-"} />
                  <Stat label="Top of descent" value={plan.todNm != null ? `${fmtDist(plan.todNm)}` : "-"} />
                </div>
                <FlightPapers phase={status?.flight?.summary?.phase} />
                {hasTracker ? (
                  <div className="space-y-2">
                    <Button className="w-full" disabled={imported.busy} onClick={() => void importPlan()}>
                      {imported.busy ? "Importing…" : flying ? "Attach to current flight" : "Use for my next flight"}
                    </Button>
                    {imported.error && (
                      <p className="text-micro text-bad" role="alert">
                        {imported.error}
                      </p>
                    )}
                    {imported.result === "attached" && <p className="text-micro text-good">Attached to the flight in progress.</p>}
                    {!flying && armed && imported.result !== "attached" && (
                      <p className="text-micro text-muted">
                        <span className="text-good">Ready</span> · {armed.origin} → {armed.destination} is used for your next flight. Load your aircraft
                        at {armed.origin} and start the engines.
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="text-micro text-muted">
                    Load your aircraft at {plan.origin} and start the engines: the flight starts automatically and this plan is
                    attached (callsign, registration, route and schedule for early/late).
                  </p>
                )}
              </div>
            )}
          </div>
          )}
        </Panel>
      </PanelStack>
    </>
  );
}
