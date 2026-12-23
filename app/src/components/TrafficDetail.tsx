import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Flag } from "./Flag";
import { RouteProgress, cityOf, countryOf } from "./FlightBits";
import { PhasePill } from "./ui";
import { formatDuration, pilotName, timeAgo } from "../lib/format";
import { openLink } from "../lib/links";
import type { TrafficTarget } from "../lib/networks";
import { useAirports, useLiveTraffic, type Airport } from "../lib/queries";
import { fmtAlt, fmtClock, fmtDist, fmtSpeed, fmtVs } from "../lib/units";
import { RoutesLayer } from "../map/layers";
import { Panel } from "../shell/Panel";

const SOURCE_NAME: Record<TrafficTarget["source"], string> = { vatsim: "VATSIM", ivao: "IVAO", ai: "Sim AI traffic" };

function nmBetween(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) {
  const r = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * r;
  const dLon = (b.longitude - a.longitude) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.sqrt(h));
}

/** "FL350", "F350", "35000", "A045" → feet. */
function cruiseFt(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = /^(?:FL|F)(\d{2,3})$/i.exec(s.trim());
  if (m) return Number(m[1]) * 100;
  const a = /^A(\d{2,3})$/i.exec(s.trim());
  if (a) return Number(a[1]) * 100;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const hhmmLabel = (s: string | null | undefined) => (s && /^\d{3,4}$/.test(s) ? `${s.padStart(4, "0").slice(0, 2)}:${s.padStart(4, "0").slice(2)}` : null);
const hhmmMinutes = (s: string | null | undefined) => (s && /^\d{3,4}$/.test(s) ? Number(s.padStart(4, "0").slice(0, 2)) * 60 + Number(s.padStart(4, "0").slice(2)) : null);

/** Where the aircraft is between its airports: distance flown and to go, and an arrival estimate at the current speed. */
function useProgress(lat: number | null, lon: number | null, gs: number | null, from: string | null, to: string | null) {
  const { data: airports } = useAirports([from, to]);
  const a = from ? airports?.get(from) : undefined;
  const b = to ? airports?.get(to) : undefined;
  if (!a || !b || lat == null || lon == null) return { airports, total: null, toGo: null, progress: null, eta: null };
  const total = nmBetween(a, b);
  const toGo = nmBetween({ latitude: lat, longitude: lon }, b);
  const progress = total > 0 ? Math.min(1, Math.max(0, 1 - toGo / total)) : null;
  const eta = gs && gs > 60 ? Date.now() + (toGo / gs) * 3600_000 : null;
  return { airports, total, toGo, progress, eta };
}

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="tile px-3 py-2.5">
      <div className="label">{label}</div>
      <div className="tabular mt-0.5 truncate text-body text-text">{value}</div>
      {hint && <div className="mt-0.5 truncate text-[11px] text-muted">{hint}</div>}
    </div>
  );
}

function Endpoint({ code, airports, align }: { code: string | null; airports: Map<string, Airport> | undefined; align: "left" | "right" }) {
  const country = countryOf(code, airports);
  const body = (
    <>
      <div className={`code text-h2 leading-none ${code ? "text-text" : "text-muted"}`}>{code ?? "····"}</div>
      <div className={`mt-1 flex items-center gap-1.5 text-[12px] text-muted ${align === "right" ? "justify-end" : ""}`}>
        {country && <Flag code={country} />}
        <span className="truncate">{cityOf(code, airports) || (code ? "" : "No flight plan")}</span>
      </div>
    </>
  );
  return code ? (
    <Link to={`/airports/${code}`} className={`min-w-0 hover:opacity-80 ${align === "right" ? "text-right" : ""}`}>
      {body}
    </Link>
  ) : (
    <div className={align === "right" ? "text-right" : ""}>{body}</div>
  );
}

function RouteCard({ from, to, progress }: { from: string | null; to: string | null; progress: ReturnType<typeof useProgress> }) {
  return (
    <div className="tile px-4 py-3">
      <div className="flex items-center gap-3">
        <Endpoint code={from} airports={progress.airports} align="left" />
        <RouteProgress progress={progress.progress ?? 0} className="mx-1" />
        <Endpoint code={to} airports={progress.airports} align="right" />
      </div>
      {progress.total != null && (
        <div className="tabular mt-2.5 flex justify-between text-[12px] text-muted">
          <span>{fmtDist(progress.total - (progress.toGo ?? 0) > 0 ? progress.total - (progress.toGo ?? 0) : 0)} flown</span>
          <span>{progress.eta ? `ETA ${fmtClock(progress.eta)}` : ""}</span>
          <span>{fmtDist(progress.toGo)} to go</span>
        </div>
      )}
    </div>
  );
}

/** A VATSIM, IVAO or simulator AI aircraft: position, flight plan, route and pilot. */
export function NetworkPanel({ t, onClose }: { t: TrafficTarget; onClose: () => void }) {
  const d = t.details ?? {};
  const [showRemarks, setShowRemarks] = useState(false);
  const progress = useProgress(t.latitude, t.longitude, t.groundSpeedKt, t.departure, t.arrival);
  const routes = useMemo(() => (t.departure && t.arrival ? [{ from: t.departure, to: t.arrival }] : []), [t.departure, t.arrival]);
  const cruise = cruiseFt(d.cruise);
  const onGround = d.onGround ?? t.groundSpeedKt < 40;
  const status = d.state ?? (onGround ? "On the ground" : cruise && Math.abs(t.altitudeFt - cruise) < 600 ? "Cruise" : "Airborne");
  const eet = hhmmMinutes(d.enroute);
  const profile = t.source === "vatsim" && d.memberId ? `https://stats.vatsim.net/stats/${d.memberId}` : t.source === "ivao" && d.memberId ? `https://www.ivao.aero/Member.aspx?Id=${d.memberId}` : null;

  return (
    <>
      {t.departure && t.arrival && <RoutesLayer id="traffic-route" key={`${t.departure}-${t.arrival}`} routes={routes} airports={progress.airports} highlight={{ from: t.departure, to: t.arrival }} fit={false} />}
      <Panel eyebrow={`Traffic · ${SOURCE_NAME[t.source]}`} title={t.callsign} subtitle={[t.aircraft, d.flightRules].filter(Boolean).join(" · ") || undefined} onClose={onClose} className="min-h-0">
        <div className="space-y-3 pt-1">
          <div className="flex items-center justify-between gap-2 px-1 text-body">
            <span className="min-w-0 truncate text-text">{t.pilotName ?? (d.memberId ? `${SOURCE_NAME[t.source]} ${d.memberId}` : SOURCE_NAME[t.source])}</span>
            <span className={`shrink-0 rounded-sm px-2.5 py-0.5 text-[11px] font-medium ${onGround ? "bg-panel-3 text-muted" : "bg-accent/15 text-accent"}`}>{status}</span>
          </div>

          <RouteCard from={t.departure} to={t.arrival} progress={progress} />

          <div className="grid grid-cols-3 gap-2">
            <Tile label="Altitude" value={fmtAlt(t.altitudeFt)} hint={cruise ? `filed ${fmtAlt(cruise)}` : undefined} />
            <Tile label="Ground speed" value={fmtSpeed(t.groundSpeedKt)} hint={d.cruiseTas ? `filed ${d.cruiseTas}${/^\d+$/.test(d.cruiseTas) ? " kt" : ""}` : undefined} />
            <Tile label="Heading" value={`${String(Math.round(t.headingDeg) % 360).padStart(3, "0")}°`} />
            <Tile label="Aircraft" value={t.aircraft ?? "-"} hint={d.aircraftFull && d.aircraftFull !== t.aircraft ? d.aircraftFull : undefined} />
            <Tile label="Squawk" value={d.squawk ?? "-"} />
            <Tile label="Alternate" value={d.alternate ?? "-"} />
          </div>

          {(d.depTime || eet != null || d.online) && (
            <div className="grid grid-cols-3 gap-2">
              <Tile label="Filed departure" value={hhmmLabel(d.depTime) ? `${hhmmLabel(d.depTime)}Z` : "-"} />
              <Tile label="Time en route" value={eet != null ? formatDuration(eet) : "-"} />
              <Tile label="Online" value={d.online ? timeAgo(d.online).replace(" ago", "") : "-"} hint={d.simulator ?? d.server ?? undefined} />
            </div>
          )}

          {d.route && (
            <div>
              <div className="label mb-1 px-1">Filed route</div>
              <p className="selectable tabular max-h-28 overflow-y-auto rounded-lg bg-panel-2 px-3 py-2 text-[12px] leading-relaxed text-text scroll-thin">{d.route}</p>
            </div>
          )}

          {d.remarks && (
            <div>
              <button onClick={() => setShowRemarks((s) => !s)} className="label px-1 hover:text-text" aria-expanded={showRemarks}>
                Remarks {showRemarks ? "▴" : "▾"}
              </button>
              {showRemarks && <p className="body-enter selectable mt-1 rounded-lg bg-panel-2 px-3 py-2 text-[12px] leading-relaxed text-muted">{d.remarks}</p>}
            </div>
          )}

          {profile && (
            <button onClick={() => openLink(profile)} className="w-full rounded-lg py-2 text-center text-body text-accent hover:bg-panel-2">
              {t.source === "vatsim" ? "VATSIM statistics" : "IVAO member page"} ↗
            </button>
          )}
        </div>
      </Panel>
    </>
  );
}

/** Another Kronos Flight pilot: live position, route progress, phase. */
export function TrafficPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const { data } = useLiveTraffic();
  const f = data?.find((x) => x.id === id);
  const progress = useProgress(f?.latitude ?? null, f?.longitude ?? null, f?.ground_speed_kt ?? null, f?.departure_icao ?? null, f?.planned_arrival_icao ?? null);
  if (!f) return null;
  return (
    <Panel eyebrow="Traffic · Kronos Flight" title={f.callsign || f.flight_number || pilotName(f.pilot)} subtitle={[f.flight_number && f.callsign ? f.flight_number : null, f.aircraft_icao].filter(Boolean).join(" · ") || undefined} onClose={onClose} className="min-h-0">
      <div className="space-y-3 pt-1">
        <div className="flex items-center justify-between px-1 text-body">
          {f.pilot ? (
            <Link to={`/pilots/${f.pilot.username}`} className="text-accent hover:underline">
              {pilotName(f.pilot)}
            </Link>
          ) : (
            <span />
          )}
          <PhasePill phase={f.phase} live />
        </div>
        <RouteCard from={f.departure_icao} to={f.planned_arrival_icao} progress={progress} />
        <div className="grid grid-cols-3 gap-2">
          <Tile label="Altitude" value={fmtAlt(f.altitude_ft)} />
          <Tile label="Ground speed" value={fmtSpeed(f.ground_speed_kt)} />
          <Tile label="Vertical speed" value={fmtVs(f.vertical_speed_fpm)} />
          <Tile label="Heading" value={f.heading_deg != null ? `${String(Math.round(f.heading_deg) % 360).padStart(3, "0")}°` : "-"} />
          <Tile label="Aircraft" value={f.aircraft_icao ?? "-"} />
          <Tile label="Updated" value={timeAgo(f.last_update_at)} />
        </div>
        <Link to={`/flights/${f.id}`} className="block rounded-lg py-2 text-center text-body text-accent hover:bg-panel-2">
          Open flight →
        </Link>
      </div>
    </Panel>
  );
}
