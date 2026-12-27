import { useQuery } from "@tanstack/react-query";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useMemo, useState } from "react";
import { legStates, simbriefUrl, useRoster } from "../lib/roster";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Flag } from "./Flag";
import { BackIcon, CloseIcon, LogbookIcon, PlaneSolid, RosterIcon, RouteIcon } from "./icons";
import { Action, Button } from "./ui";
import { useAuth } from "../lib/auth";
import { useAirports, usePilotFlights, type Airport } from "../lib/queries";
import { DOWNLOAD_URL, supabase } from "../lib/supabase";
import { hasTracker, tracker, type FlightPlan, type TrackerStatus } from "../lib/tracker";
import { fmtDist } from "../lib/units";
import { useTrackerSettings } from "../pages/settings/controls";
import { PlanProcedures } from "./PlanProcedures";
import { FlightPapers } from "./FlightPapers";
import { clock } from "./BlockTimes";
import { getPrefs } from "../lib/prefs";
import { ManualPlan } from "../pages/ManualPlan";
import { usePreparing } from "../lib/addons";

const openLink = (url: string) => (hasTracker ? void openUrl(url) : void window.open(url, "_blank"));
import { Panel } from "../shell/Panel";

/** Nautical miles between two points. */
function nm(aLat: number, aLon: number, bLat: number, bLon: number) {
  const r = Math.PI / 180;
  const h = Math.sin(((bLat - aLat) * r) / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLon - aLon) * r) / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.sqrt(h));
}

/** The airport the aircraft stands at (within 4 nm), from the airports table. */
function useNearestAirport(lat: number | null, lon: number | null) {
  // Rounded, so a taxiing aircraft does not query on every update.
  const key = lat != null && lon != null ? `${lat.toFixed(2)},${lon.toFixed(2)}` : null;
  return useQuery({
    queryKey: ["nearest-airport", key],
    enabled: key !== null,
    staleTime: Infinity,
    queryFn: async (): Promise<Airport | null> => {
      const d = 0.12;
      const { data } = await supabase
        .from("airports")
        .select("ident, name, type, latitude, longitude, municipality, iso_country, iata_code")
        .in("type", ["large_airport", "medium_airport", "small_airport"])
        .gte("latitude", lat! - d)
        .lte("latitude", lat! + d)
        .gte("longitude", lon! - d / Math.max(0.2, Math.cos((lat! * Math.PI) / 180)))
        .lte("longitude", lon! + d / Math.max(0.2, Math.cos((lat! * Math.PI) / 180)))
        .limit(50);
      let best: Airport | null = null;
      let bestNm = 4;
      for (const a of (data as Airport[] | null) ?? []) {
        const dist = nm(lat!, lon!, a.latitude, a.longitude);
        // Prefer the bigger field when two are about as close (a GA strip next to a hub).
        const score = dist - (a.type === "large_airport" ? 0.8 : a.type === "medium_airport" ? 0.4 : 0);
        if (score < bestNm) {
          bestNm = score;
          best = a;
        }
      }
      return best;
    },
  });
}

/** The planned flight as it will be on your screen in the air: from, to, and the figures that matter. */
function PlanSummary({ plan, airports }: { plan: FlightPlan; airports: Map<string, Airport> | undefined }) {
  const end = (icao: string, right = false) => {
    const a = airports?.get(icao);
    return (
      <span className={`min-w-0 ${right ? "text-right" : ""}`}>
        <span className="code block text-[34px]">{icao}</span>
        <span className={`mt-1 flex items-center gap-1.5 text-[12px] text-muted ${right ? "justify-end" : ""}`}>
          {a?.iso_country && <Flag code={a.iso_country} />}
          <span className="truncate">{a?.municipality || a?.name || ""}</span>
        </span>
      </span>
    );
  };
  const zone = getPrefs().time;
  const facts = [
    ["Flight", plan.flightNumber || plan.callsign],
    [`Off blocks`, plan.schedOut ? `${clock(plan.schedOut * 1000, zone)} ${zone === "utc" ? "UTC" : ""}` : null],
    ["Distance", plan.distanceNm != null ? fmtDist(plan.distanceNm) : null],
    ["Cruise", plan.cruiseAltitudeFt ? `FL${Math.round(plan.cruiseAltitudeFt / 100)}` : null],
  ].filter((f): f is [string, string] => Boolean(f[1]));
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-[auto_1fr_auto] items-start gap-3">
        {end(plan.origin)}
        <span className="flight-way mt-[17px] !w-full" style={{ "--flown": 0 } as React.CSSProperties} />
        {end(plan.destination, true)}
      </div>
      {facts.length > 0 && (
        <dl className="cells" style={{ gridTemplateColumns: `repeat(${facts.length}, auto)` }}>
          {facts.map(([k, v]) => (
            <div key={k} className="stat">
              <dt className="label">{k}</dt>
              <dd className="tabular truncate text-body">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {(plan.sid || plan.star || plan.originRunway || plan.destinationRunway) && <PlanProcedures plan={plan} />}
    </div>
  );
}

/**
 * The start screen asks one thing at a time. Without a plan: where are you
 * flying (SimBrief, by hand, or without). With one: the flight, and one button
 * that goes on. With a flight open in the simulator it starts at once;
 * otherwise the pilot chooses the aircraft and the stand (pages/Fly), and
 * Kronos Flight starts MSFS with them. Nothing is attached without the pilot's
 * choice (unless automatic attaching is on in the settings).
 */
export function StartFlightPanel({ status }: { status: TrackerStatus | null }) {
  const navigate = useNavigate();
  const { profile } = useAuth();
  const username = profile?.simbrief_username ?? null;
  const sample = status?.sample ?? null;
  const connected = Boolean(status?.sim);
  const onGround = sample?.onGround ?? true;
  const { data: here } = useNearestAirport(connected && onGround ? (sample?.latitude ?? null) : null, connected && onGround ? (sample?.longitude ?? null) : null);
  const [simbrief, setSimbrief] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });

  /** Attach the latest SimBrief plan. */
  const attachSimbrief = async () => {
    if (!username) return navigate("/settings/connections");
    setSimbrief({ busy: true, message: null });
    try {
      const r = await tracker.importSimbrief(username);
      setSimbrief({ busy: false, message: r.plan ? null : "There is no flight plan on SimBrief yet. Make one there first." });
      if (r.plan) setStep("idle");
    } catch (e) {
      setSimbrief({ busy: false, message: String(e) });
    }
  };

  // From the menu in the title bar: get the plan at once.
  const [params, setParams] = useSearchParams();
  const asked = params.has("plan") && Boolean(profile);
  useEffect(() => {
    if (!asked) return;
    setParams({}, { replace: true });
    void attachSimbrief();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);

  // In the menu of MSFS there is no airport nearby: then no flight is open.
  const preparing = usePreparing();
  const flightOpen = connected && (status?.sim !== "msfs" || !onGround || Boolean(here));
  const [step, setStep] = useState<"idle" | "choose" | "hand">("idle");
  const [startError, setStartError] = useState<string | null>(null);
  const [settings] = useTrackerSettings();
  const start = async () => {
    setStartError(null);
    if (!flightOpen) return navigate("/fly");
    try {
      await tracker.startFlight();
      setStep("idle");
    } catch (e) {
      setStartError(String(e));
    }
  };
  const waiting = Boolean(status?.startWaiting);
  // Cancel the flight before it started: no waiting for the simulator, and no plan kept for it.
  const cancel = async () => {
    setStartError(null);
    setStep("idle");
    try {
      await tracker.cancelStart();
    } catch (e) {
      setStartError(String(e));
    }
  };

  // The plan for this flight: only one the pilot chose (SimBrief or by hand).
  const plan = status?.armedPlan ?? null;
  // The next flight in your roster, if you have one.
  const roster = useRoster();
  const { session } = useAuth();
  const { data: flights } = usePilotFlights(session?.user.id);
  const nextLeg = useMemo(() => (roster ? legStates(roster.legs, flights ?? []).next : null), [roster, flights]);
  const rosterHere = nextLeg && (!here || nextLeg.dep === here.ident) ? nextLeg : null;
  const { data: airports } = useAirports([plan?.origin, plan?.destination, nextLeg?.dep, nextLeg?.arr]);
  const aircraft = status?.aircraft;

  if (!hasTracker) {
    return (
      <Panel place title="Fly" width="w-[420px]">
        <p className="text-body text-muted">Kronos Flight on your PC starts and records your flights. Here you follow them.</p>
        <div className="mt-4 flex gap-2">
          <a href={DOWNLOAD_URL} className="press flex h-10 flex-1 items-center justify-center rounded-full bg-accent px-5 text-[13px] font-medium text-accent-ink hover:bg-accent-strong">
            Download for Windows
          </a>
          <Button variant="secondary" onClick={() => navigate("/plan")}>
            Plan a flight
          </Button>
        </div>
      </Panel>
    );
  }

  const choosing = step === "choose" || (step === "idle" && !plan);
  return (
    <Panel place title="Fly" width="w-[420px]">
      {/* The chosen plan is drawn with your aircraft (OwnshipLayer). */}
      <div className="space-y-5">
        {status?.lastFlight?.endedWhileAway && (
          <div role="status" className="rounded-xl bg-warn/10 px-4 py-3 text-[12px]">
            <div className="font-medium text-warn">Your last flight has ended</div>
            <p className="mt-0.5 text-muted">
              Kronos Flight or the simulator was away for too long to carry it on, so it ends where it was last tracked.{" "}
              <Link to={`/flights/${status.lastFlight.id}`} className="text-accent hover:underline">
                View the flight
              </Link>
            </p>
          </div>
        )}
        {connected && (
          <div>
            <div className="truncate text-lead">{aircraft?.title ?? "Loading your aircraft…"}</div>
            <div className="mt-0.5 truncate text-[12px] text-muted">
              {[aircraft?.callsign, !onGround ? "in the air" : here ? `at ${here.ident}, ${here.municipality || here.name}` : "in the menu of the simulator"].filter(Boolean).join(", ")}
            </div>
          </div>
        )}

        {step === "hand" ? (
          <>
            <ManualPlan compact initialOrigin={connected && onGround ? (here?.ident ?? "") : ""} actionLabel="Use this plan" onPlan={() => {}} onUsed={() => setStep("idle")} />
            <div className="actions">
              <Action wide icon={<BackIcon />} onClick={() => setStep("choose")}>Back</Action>
            </div>
          </>
        ) : status?.unrecorded && connected && !preparing ? (
          <>
            <div>
              <h3 className="display text-[22px] leading-tight">Free flight</h3>
              <p className="mt-1.5 text-body leading-relaxed text-muted">This flight is not in your logbook. You can still have it recorded from here.</p>
            </div>
            <Big onClick={() => void start()}>Record this flight</Big>
          </>
        ) : choosing && !waiting && !preparing ? (
          <>
            <div>
              <h3 className="display text-[22px] leading-tight">Where are you flying?</h3>
              <p className="mt-1.5 text-body leading-relaxed text-muted">
                {flightOpen ? "Pick your plan, then start the flight." : "Pick your plan, then your aircraft and gate. Kronos Flight starts MSFS with everything ready."}
              </p>
            </div>
            <div className="space-y-2">
              <Big onClick={() => void attachSimbrief()} disabled={simbrief.busy}>
                {simbrief.busy ? "Loading your plan…" : username ? "Use my SimBrief plan" : "Connect SimBrief"}
              </Big>
              <Button variant="secondary" className="!h-12 w-full" onClick={() => setStep("hand")}>
                Plan it by hand
              </Button>
              {!flightOpen && (
                <>
                  <Button variant="secondary" className="!h-12 w-full" onClick={() => navigate("/fly?free")}>
                    Free flight
                  </Button>
                  <p className="pt-1 text-[12px] leading-relaxed text-muted">Free flight needs no plan: choose an aircraft and a gate, and MSFS opens with them.</p>
                </>
              )}
            </div>
            <div className="actions empty:hidden">
              {step === "choose" && plan && <Action wide icon={<BackIcon />} onClick={() => setStep("idle")}>{`Keep ${plan.origin} to ${plan.destination}`}</Action>}
              {rosterHere && (
                <Action wide icon={<RosterIcon />} onClick={() => openLink(simbriefUrl(rosterHere))}>
                  {`Plan ${rosterHere.dep} to ${rosterHere.arr} from your roster on SimBrief ↗`}
                </Action>
              )}
              {!plan && flightOpen && <Action wide icon={<PlaneSolid width={20} height={20} />} onClick={() => void start()}>Fly without a plan</Action>}
            </div>
          </>
        ) : (
          <>
            {plan && <PlanSummary plan={plan} airports={airports} />}
            {preparing ? (
              <Link to="/fly" className="press start-button">
                {preparing.step === "ready" ? "Your flight is ready" : preparing.step === "failed" ? "Your flight is not ready" : "Your flight is being prepared"}
              </Link>
            ) : waiting ? (
              <p role="status" className="text-body leading-relaxed text-muted">
                <span className="text-text">Ready. </span>
                {connected ? "Your flight starts as soon as the simulator sends data." : "Your flight starts as soon as your simulator is running."}
              </p>
            ) : (
              <Big onClick={() => void start()}>{flightOpen ? "Start flight" : "Choose aircraft and gate"}</Big>
            )}
            {!preparing && !waiting && connected && settings?.autoStart !== false && <p className="text-[12px] text-muted">Or start the engines: the flight then starts by itself.</p>}
            {plan && <FlightPapers compact />}
            {!preparing && (
              <div className="actions">
                {plan && !waiting && <Action icon={<LogbookIcon />} onClick={() => navigate("/plan")}>Show the whole plan</Action>}
                {!waiting && <Action icon={<RouteIcon />} onClick={() => setStep("choose")}>Use another plan</Action>}
                {!waiting && !flightOpen && <Action icon={<PlaneSolid width={20} height={20} />} onClick={() => navigate("/fly?free")}>Free flight instead</Action>}
                <Action danger wide={waiting || flightOpen} icon={<CloseIcon />} onClick={() => void cancel()}>Cancel flight</Action>
              </div>
            )}
          </>
        )}
        {(startError || simbrief.message) && (
          <p role="alert" className="text-[12px] text-bad">
            {startError ?? simbrief.message}
          </p>
        )}
      </div>
    </Panel>
  );
}

function Big({ children, onClick, disabled }: { children: React.ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button onClick={onClick} disabled={disabled} className="press start-button">
      {children}
    </button>
  );
}
