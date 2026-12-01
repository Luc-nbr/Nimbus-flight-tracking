import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Button, inputClass } from "../../components/ui";
import { useAuth } from "../../lib/auth";
import { openLink } from "../../lib/links";
import { setLayer, useLayers } from "../../lib/networks";
import { setPref, usePrefs } from "../../lib/prefs";
import { supabase } from "../../lib/supabase";
import { hasTracker, tracker, useTrackerStatus, type FlightPlan } from "../../lib/tracker";
import { fmtDist } from "../../lib/units";
import { ConnectionCard, Msg, Row, StatusPill, Toggle } from "./controls";

type ProfileField = "simbrief_username" | "vatsim_cid" | "ivao_vid";

/** Save one profile field, with a message. */
export function useProfileField(field: ProfileField) {
  const { profile, refreshProfile } = useAuth();
  const qc = useQueryClient();
  const [value, setValue] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const stored = (profile?.[field] as string | null | undefined) ?? "";
  useEffect(() => setValue(stored), [stored]);
  const save = async (next: string, check?: (v: string) => string | null) => {
    if (!profile) return false;
    const v = next.trim();
    const problem = v && check ? check(v) : null;
    if (problem) {
      setMsg({ ok: false, text: problem });
      return false;
    }
    const { error } = await supabase
      .from("profiles")
      .update({ [field]: v || null })
      .eq("id", profile.id);
    if (error) {
      setMsg({ ok: false, text: error.message });
      return false;
    }
    setMsg({ ok: true, text: v ? "Saved." : "Disconnected." });
    refreshProfile();
    void qc.invalidateQueries({ queryKey: ["pilot"] });
    return true;
  };
  return { value, setValue, stored, save, msg, setMsg };
}

function SimBrief() {
  const f = useProfileField("simbrief_username");
  const p = usePrefs();
  const [plan, setPlan] = useState<FlightPlan | null | "none" | "error" | "loading">(null);
  const test = async (name: string) => {
    setPlan("loading");
    try {
      setPlan((await tracker.fetchSimbrief(name)) ?? "none");
    } catch {
      setPlan("error");
    }
  };
  return (
    <ConnectionCard
      name="SimBrief"
      mark="SB"
      color="#ff9f43"
      description="Flight plans from SimBrief (by Navigraph): route, schedule, cruise level and the expected top of climb and descent."
      status={f.stored ? <StatusPill tone="good">Connected as {f.stored}</StatusPill> : <StatusPill tone="muted">Not connected</StatusPill>}
    >
      <div className="flex gap-2">
        <input value={f.value} onChange={(e) => (f.setValue(e.target.value), f.setMsg(null))} className={inputClass} placeholder="SimBrief username or Pilot ID" aria-label="SimBrief username or Pilot ID" />
        <Button variant="secondary" disabled={f.value.trim() === f.stored} onClick={() =>
            void f.save(f.value).then((ok) => {
              if (ok && f.value.trim()) void test(f.value.trim());
            })
          }>
          Save
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
        {f.stored && (
          <button onClick={() => void test(f.stored)} className="text-accent hover:underline">
            Test connection
          </button>
        )}
        <Link to="/plan" className="text-accent hover:underline">
          Plan a flight
        </Link>
        <button onClick={() => openLink("https://dispatch.simbrief.com/options/new")} className="text-accent hover:underline">
          Open SimBrief ↗
        </button>
        {f.stored && (
          <button onClick={() => void f.save("").then(() => setPlan(null))} className="text-muted hover:text-text">
            Disconnect
          </button>
        )}
        <Msg msg={f.msg} />
      </div>
      {plan && (
        <p className="rounded-lg bg-panel-3 px-3 py-2 text-[12px] text-muted" role="status">
          {plan === "loading"
            ? "Asking SimBrief…"
            : plan === "none"
              ? "Connected, but SimBrief has no plan for this username yet."
              : plan === "error"
                ? "Could not reach SimBrief. Check the username and your internet connection."
                : (
                  <>
                    <span className="text-good">Connected.</span> Latest plan: <span className="text-text">{plan.origin} → {plan.destination}</span>
                    {plan.flightNumber ? ` · ${plan.flightNumber}` : ""}
                    {plan.distanceNm ? ` · ${fmtDist(plan.distanceNm)}` : ""}
                  </>
                )}
        </p>
      )}
      <Row label="Attach my latest plan automatically" hint="When a flight starts from the plan's departure airport (plans up to 36 hours old). You can always import a plan by hand.">
        <Toggle checked={p.simbriefAutoAttach} onChange={(v) => setPref("simbriefAutoAttach", v)} label="Attach my latest SimBrief plan automatically" />
      </Row>
    </ConnectionCard>
  );
}

function Navigraph() {
  const { profile } = useAuth();
  return (
    <ConnectionCard
      name="Navigraph"
      mark="NG"
      color="#7dd3fc"
      description={
        <>
          SimBrief is part of Navigraph, so your plans already come in through the SimBrief connection with your Navigraph username. Signing in to Navigraph itself (charts and
          navdata in Kronos Flight) is not available yet: it needs a Navigraph developer key.
        </>
      }
      status={profile?.simbrief_username ? <StatusPill tone="accent">Plans via SimBrief</StatusPill> : <StatusPill tone="muted">Not available yet</StatusPill>}
    >
      <div className="flex flex-wrap gap-x-4 text-[12px]">
        <button onClick={() => openLink("https://charts.navigraph.com")} className="text-accent hover:underline">
          Navigraph Charts ↗
        </button>
        <button onClick={() => openLink("https://navigraph.com/account")} className="text-accent hover:underline">
          Navigraph account ↗
        </button>
      </div>
    </ConnectionCard>
  );
}

function SayIntentions() {
  const status = useTrackerStatus();
  const layers = useLayers();
  const si = status?.sayIntentions ?? null;
  return (
    <ConnectionCard
      name="SayIntentions.AI"
      mark="SI"
      color="#c4b5fd"
      description="AI air traffic control. When it runs on this PC, Kronos Flight finds it by itself and shows its AI traffic on the map."
      status={!hasTracker ? <StatusPill tone="muted">Desktop app</StatusPill> : si ? <StatusPill tone="good">Detected</StatusPill> : <StatusPill tone="muted">Not running</StatusPill>}
    >
      {si && (
        <dl className="grid grid-cols-3 gap-2 text-[12px] max-sm:grid-cols-1">
          {[
            ["Airport", si.currentAirport ?? "-"],
            ["AI traffic", si.trafficEnabled === null ? "-" : si.trafficEnabled ? `On${si.trafficDensity ? ` · ${si.trafficDensity}` : ""}` : "Off"],
            ["Radius", si.trafficRadiusNm != null ? fmtDist(si.trafficRadiusNm) : "-"],
          ].map(([k, v]) => (
            <div key={k} className="rounded-lg bg-panel-3 px-3 py-2">
              <dt className="text-muted">{k}</dt>
              <dd className="mt-0.5 text-text">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      <Row label="Show its traffic on the map" hint="Part of the simulator AI traffic layer.">
        <Toggle checked={layers.ai} onChange={(v) => setLayer("ai", v)} label="Show SayIntentions traffic" />
      </Row>
      <button onClick={() => openLink("https://www.sayintentions.ai")} className="text-[12px] text-accent hover:underline">
        sayintentions.ai ↗
      </button>
    </ConnectionCard>
  );
}

function Network({ kind }: { kind: "vatsim" | "ivao" }) {
  const vatsim = kind === "vatsim";
  const f = useProfileField(vatsim ? "vatsim_cid" : "ivao_vid");
  const layers = useLayers();
  const label = vatsim ? "VATSIM CID" : "IVAO VID";
  const check = (v: string) => (vatsim ? (/^\d{6,8}$/.test(v) ? null : "A VATSIM CID is 6 to 8 digits.") : /^\d{5,7}$/.test(v) ? null : "An IVAO VID is 5 to 7 digits.");
  const stats = vatsim ? `https://stats.vatsim.net/stats/${f.stored}` : `https://www.ivao.aero/Member.aspx?Id=${f.stored}`;
  return (
    <ConnectionCard
      name={vatsim ? "VATSIM" : "IVAO"}
      mark={vatsim ? "VA" : "IV"}
      color={vatsim ? "#38bdf8" : "#a78bfa"}
      description={vatsim ? "Online flying with real air traffic controllers. Your CID is shown on your profile, linked to your VATSIM statistics." : "Online flying with real air traffic controllers. Your VID is shown on your profile, linked to your IVAO page."}
      status={f.stored ? <StatusPill tone="good">{label} {f.stored}</StatusPill> : <StatusPill tone="muted">Not linked</StatusPill>}
    >
      <div className="flex gap-2">
        <input value={f.value} inputMode="numeric" onChange={(e) => (f.setValue(e.target.value), f.setMsg(null))} className={inputClass} placeholder={label} aria-label={label} />
        <Button variant="secondary" disabled={f.value.trim() === f.stored} onClick={() => void f.save(f.value, check)}>
          Save
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 text-[12px]">
        {f.stored && (
          <button onClick={() => openLink(stats)} className="text-accent hover:underline">
            Your {vatsim ? "statistics" : "IVAO page"} ↗
          </button>
        )}
        {f.stored && (
          <button onClick={() => void f.save("")} className="text-muted hover:text-text">
            Unlink
          </button>
        )}
        <Msg msg={f.msg} />
      </div>
      <Row label={`Show ${vatsim ? "VATSIM" : "IVAO"} traffic on the map`}>
        <Toggle checked={vatsim ? layers.vatsim : layers.ivao} onChange={(v) => setLayer(kind, v)} label={`Show ${vatsim ? "VATSIM" : "IVAO"} traffic`} />
      </Row>
    </ConnectionCard>
  );
}

function Planespotters() {
  const p = usePrefs();
  return (
    <ConnectionCard
      name="Planespotters.net"
      mark="PS"
      color="#fcd34d"
      description="Photos of the real aircraft with your registration, for flights without a screenshot as banner. Only the registration is sent, from this device."
      status={p.aircraftPhotos ? <StatusPill tone="good">On</StatusPill> : <StatusPill tone="muted">Off</StatusPill>}
    >
      <Row label="Show aircraft photos">
        <Toggle checked={p.aircraftPhotos} onChange={(v) => setPref("aircraftPhotos", v)} label="Show aircraft photos" />
      </Row>
    </ConnectionCard>
  );
}

export function ConnectionsPane() {
  return (
    <div className="space-y-3">
      <p className="px-1 text-[12px] leading-relaxed text-muted">Services Kronos Flight works with. Each one is optional.</p>
      <SimBrief />
      <Navigraph />
      <SayIntentions />
      <Network kind="vatsim" />
      <Network kind="ivao" />
      <Planespotters />
    </div>
  );
}
