import { useQuery } from "@tanstack/react-query";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useMemo, useState } from "react";
import { legStates, simbriefUrl, useRoster } from "../lib/roster";
import { Link, useNavigate } from "react-router";
import { Flag } from "./Flag";
import { Button } from "./ui";
import { useAuth } from "../lib/auth";
import { useAirports, usePilotFlights, type Airport } from "../lib/queries";
import { DOWNLOAD_URL, supabase } from "../lib/supabase";
import { hasTracker, tracker, type FlightPlan, type TrackerStatus } from "../lib/tracker";
import { fmtDist } from "../lib/units";
import { useTrackerSettings } from "../pages/settings/controls";
import { PlanProcedures } from "./PlanProcedures";
import { FlightPapers } from "./FlightPapers";
import { NotActiveNotice } from "./PlannedFlight";
import { clock } from "./BlockTimes";
import { getPrefs } from "../lib/prefs";
import { ManualPlan } from "../pages/ManualPlan";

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

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2.5">
      <span className="shrink-0 text-[12px] text-muted">{label}</span>
      <span className="min-w-0 truncate text-right text-body text-text">{children}</span>
    </div>
  );
}

function PlanSummary({ plan, airports }: { plan: FlightPlan; airports: Map<string, Airport> | undefined }) {
  const to = airports?.get(plan.destination);
  return (
    <>
      <Row label="Destination">
        <span className="inline-flex items-center gap-1.5">
          {to?.iso_country && <Flag code={to.iso_country} />}
          <span className="code">{plan.destination}</span>
          {to?.municipality && <span className="text-muted">{to.municipality}</span>}
        </span>
      </Row>
      {(plan.flightNumber || plan.callsign) && (
        <Row label="Callsign">
          <span className="code text-highlight">{plan.callsign ?? plan.flightNumber}</span>
          {plan.flightNumber && plan.callsign && plan.flightNumber !== plan.callsign && <span className="text-muted"> · {plan.flightNumber}</span>}
        </Row>
      )}
      {(plan.schedOut || plan.schedIn) && (
        <Row label="Block times">
          <span className="tabular">
            {clock(plan.schedOut ? plan.schedOut * 1000 : null, getPrefs().time)} → {clock(plan.schedIn ? plan.schedIn * 1000 : null, getPrefs().time)}
          </span>
          <span className="text-muted"> {getPrefs().time === "utc" ? "UTC" : "local"}</span>
        </Row>
      )}
      {plan.distanceNm != null && (
        <Row label="Distance">
          {fmtDist(plan.distanceNm)}
          {plan.cruiseAltitudeFt ? <span className="text-muted"> · FL{Math.round(plan.cruiseAltitudeFt / 100)}</span> : null}
        </Row>
      )}
      {(plan.sid || plan.star || plan.originRunway || plan.destinationRunway) && (
        <div className="px-3 py-2.5">
          <PlanProcedures plan={plan} />
        </div>
      )}
    </>
  );
}

/**
 * The start screen, always with a Start flight button, simulator or not.
 * Start flight asks for the plan: a SimBrief plan, one by hand (ICAO codes and
 * an optional route), or none. With a simulator running the flight starts at
 * once; without one it is ready and starts as soon as the simulator is
 * running, with the aircraft (type and registration) shown here. Nothing is
 * attached without the pilot's choice (unless automatic attaching is on in
 * Settings → Connections).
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

  /** Attach the latest SimBrief plan; true when there was one. */
  const attachSimbrief = async (): Promise<boolean> => {
    if (!username) {
      navigate("/settings/connections");
      return false;
    }
    setSimbrief({ busy: true, message: null });
    try {
      const r = await tracker.importSimbrief(username);
      setSimbrief({ busy: false, message: r.plan ? null : "No flight plan found on SimBrief." });
      return Boolean(r.plan);
    } catch (e) {
      setSimbrief({ busy: false, message: String(e) });
      return false;
    }
  };

  // Start flight: first the plan (SimBrief, by hand, or none), then the flight
  // starts, at once with a simulator running, else as soon as one is.
  const [step, setStep] = useState<"idle" | "choose" | "hand">("idle");
  const [startError, setStartError] = useState<string | null>(null);
  const start = async () => {
    setStartError(null);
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
      <Panel title="Start a new flight" width="w-[440px]">
        <div className="space-y-3 px-1 pb-1 text-center">
          <p className="text-body text-text">Install Kronos Flight on your PC to start flights automatically from your simulator.</p>
          <Divider />
          <a href={DOWNLOAD_URL} className="press display flex h-10 items-center justify-center rounded-md bg-accent text-[13px] text-accent-ink hover:bg-accent-strong">
            Download the desktop app
          </a>
          <Button variant="secondary" className="h-10 w-full" onClick={() => navigate("/plan")}>
            Plan a flight
          </Button>
        </div>
      </Panel>
    );
  }

  return (
    <Panel eyebrow={connected ? <>Ready · {status?.simDescription}</> : "No simulator running yet"} title="Your next flight" width="w-[440px]">
      {/* The chosen plan is drawn with your aircraft (OwnshipLayer). */}
      <div className="space-y-3">
        {status?.lastFlight?.endedWhileAway && (
          <div role="status" className="tile border-warn/40 bg-warn/10 px-3 py-2.5 text-[12px]">
            <div className="font-medium text-warn">Your last flight has ended</div>
            <p className="mt-0.5 text-muted">
              Kronos Flight or the simulator was away for too long to carry it on, so it ends where it was last tracked.{" "}
              <Link to={`/flights/${status.lastFlight.id}`} className="text-accent hover:underline">
                View the flight
              </Link>
            </p>
          </div>
        )}
        <div className="tile divide-y divide-line">
          {connected ? (
            <>
              <div className="px-3 py-3">
                <div className="label">Aircraft</div>
                <div className="mt-1 truncate text-lead text-text">{aircraft?.title ?? "Loading your aircraft…"}</div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted">
                  {aircraft?.icao && (
                    <span>
                      Type <span className="code text-text">{aircraft.icao}</span>
                    </span>
                  )}
                  <span>
                    Registration <span className="code text-highlight">{aircraft?.callsign ?? "—"}</span>
                  </span>
                </div>
              </div>
              <Row label="Departure">
                {!onGround ? (
                  <span className="text-muted">Airborne</span>
                ) : here ? (
                  <span className="inline-flex items-center gap-1.5">
                    {here.iso_country && <Flag code={here.iso_country} />}
                    <span className="code">{here.ident}</span>
                    <span className="truncate text-muted">{here.municipality || here.name}</span>
                  </span>
                ) : (
                  <span className="text-muted">Finding your airport…</span>
                )}
              </Row>
            </>
          ) : (
            <div className="px-3 py-3">
              <div className="label">Aircraft</div>
              <div className="mt-1 text-body text-muted">Your aircraft and its registration show here once your simulator is running.</div>
            </div>
          )}
          {plan && (
            <>
              {!connected && (
                <Row label="Departure">
                  <span className="code">{plan.origin}</span>
                </Row>
              )}
              <PlanSummary plan={plan} airports={airports} />
            </>
          )}
        </div>

        {waiting ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2.5 rounded-xl bg-accent/10 px-3 py-3 text-body text-text">
              <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden>
                <span className="absolute inset-0 rounded-full bg-accent opacity-60 motion-safe:animate-ping" />
                <span className="relative h-2.5 w-2.5 rounded-full bg-accent" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="display block text-[14px]">Flight ready</span>
                <span className="block text-[12px] text-muted">
                  {connected ? "It starts as soon as the simulator sends data." : "It starts as soon as your simulator is running, with your aircraft and its registration."}
                </span>
              </span>
            </div>
            <Button variant="secondary" className="h-10 w-full" onClick={() => void cancel()}>
              Cancel flight
            </Button>
          </div>
        ) : step === "idle" ? (
          <>
            {plan && <NotActiveNotice origin={plan.origin} connected={connected} />}
            {plan && <FlightPapers compact />}
            <button
              onClick={() => setStep("choose")}
              className="press flex h-16 w-full items-center justify-center rounded-xl bg-accent px-4 text-accent-ink hover:bg-accent-strong"
            >
              <span className="text-center">
                <span className="display block text-[16px]">Start flight</span>
                <span className="block text-[12px] opacity-75">{plan ? `${plan.origin} → ${plan.destination}, or choose another plan` : "With a SimBrief plan, or plan it by hand"}</span>
              </span>
            </button>
            {plan && (
              <Button variant="secondary" className="h-10 w-full" onClick={() => void cancel()}>
                Cancel flight
              </Button>
            )}
            <AutoStart />
          </>
        ) : step === "choose" ? (
          <div className="space-y-2">
            <div className="label px-1">How do you want to fly?</div>
            {plan && (
              <Button className="h-11 w-full" onClick={() => void start()}>
                Start with {plan.origin} → {plan.destination}
              </Button>
            )}
            <button
              onClick={() => void attachSimbrief().then((ok) => { if (ok) void start(); })}
              disabled={simbrief.busy}
              className={`press flex h-16 w-full items-center justify-center rounded-xl px-4 disabled:opacity-60 ${plan ? "bg-panel-3 text-text hover:bg-panel-2" : "bg-accent text-accent-ink hover:bg-accent-strong"}`}
            >
              <span className="text-center">
                <span className="display block text-[15px]">{simbrief.busy ? "Loading your SimBrief plan…" : username ? (plan ? "Use my latest SimBrief plan" : "With my SimBrief plan") : "Connect SimBrief"}</span>
                <span className="block text-[12px] opacity-75">{username ? "Route, fuel and papers from SimBrief" : "Link your SimBrief account first"}</span>
              </span>
            </button>
            <Button variant="secondary" className="h-11 w-full" onClick={() => setStep("hand")}>
              Plan by hand: ICAO codes and route
            </Button>
            {rosterHere && (
              <button onClick={() => openLink(simbriefUrl(rosterHere))} className="w-full text-center text-[12px] text-accent-text hover:underline">
                Plan {rosterHere.flightNumber || `${rosterHere.dep} → ${rosterHere.arr}`} from your roster on SimBrief ↗
              </button>
            )}
            <div className="flex items-center justify-between px-1 pt-1 text-[12px]">
              <button onClick={() => setStep("idle")} className="text-muted hover:text-text">
                ← Back
              </button>
              {!plan && (
                <button onClick={() => void start()} className="text-muted hover:text-text">
                  Start without a plan
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="label px-1">Plan by hand</div>
            <ManualPlan compact initialOrigin={connected && onGround ? (here?.ident ?? "") : ""} actionLabel="Start flight" onPlan={() => {}} onUsed={() => void start()} />
            <button onClick={() => setStep("choose")} className="px-1 text-[12px] text-muted hover:text-text">
              ← Back
            </button>
          </div>
        )}
        {startError && <p className="px-1 text-[12px] text-bad">{startError}</p>}
        {simbrief.message && <p className="px-1 text-[12px] text-bad">{simbrief.message}</p>}
      </div>
    </Panel>
  );
}

/** Let the tracker start the flight by itself when the engines start or the aircraft moves (also in Settings → Simulator). */
function AutoStart() {
  const [settings, save] = useTrackerSettings();
  const auto = settings?.autoStart !== false;
  return (
    <div className="space-y-2">
      <label className="flex cursor-pointer items-center gap-2.5 rounded-xl bg-accent/10 px-3 py-2.5 text-[12px] text-text">
        <input type="checkbox" className="accent-[var(--color-accent)]" checked={auto} disabled={!settings} onChange={(e) => void save({ autoStart: e.target.checked })} />
        <span className="min-w-0 flex-1">{auto ? "Or let it start by itself when you start the engines or taxi" : "Start by itself when you start the engines or taxi"}</span>
        {auto && (
          <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden>
            <span className="absolute inset-0 rounded-full bg-accent opacity-60 motion-safe:animate-ping" />
            <span className="relative h-2.5 w-2.5 rounded-full bg-accent" />
          </span>
        )}
      </label>
    </div>
  );
}

function Divider() {
  return <div className="text-[12px] uppercase tracking-wide text-muted">or</div>;
}
