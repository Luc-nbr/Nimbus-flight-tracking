import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { StatsGrid } from "../components/StatsGrid";
import { Button, Empty } from "../components/ui";
import { useAuth } from "../lib/auth";
import { SIM_LABEL, flightMinutes, formatNumber } from "../lib/format";
import { useAirports, usePilotFlights, usePilotStats } from "../lib/queries";
import { tracker } from "../lib/tracker";
import type { FlightWithPilot } from "../lib/types";
import { RoutesLayer } from "../map/layers";
import { Panel, PanelStack } from "../shell/Panel";

const tooltip = { contentStyle: { background: "#1b2336", border: "1px solid #2a3448", borderRadius: 2, fontSize: 12 }, cursor: { fill: "#252a35" } };

function top<T extends string>(values: (T | null)[], n = 5) {
  const m = new Map<T, number>();
  for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

const CSV_COLUMNS: (keyof FlightWithPilot)[] = [
  "started_at", "block_off_at", "takeoff_at", "landing_at", "block_on_at", "status", "sim", "callsign", "flight_number", "registration",
  "aircraft_icao", "aircraft_title", "departure_icao", "arrival_icao", "distance_nm", "max_altitude_ft", "landing_rate_fpm", "landing_g", "bounces", "id",
];
const cell = (v: unknown) => {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function Stats() {
  const { session } = useAuth();
  const { data: flights = [] } = usePilotFlights(session?.user.id);
  const { data: stats } = usePilotStats(session?.user.id);
  const done = useMemo(() => flights.filter((f) => f.status === "completed"), [flights]);
  const { data: airports } = useAirports(done.flatMap((f) => [f.departure_icao, f.arrival_icao]));
  const [saved, setSaved] = useState<string | null>(null);

  const months = useMemo(() => {
    const out: { month: string; hours: number; flights: number }[] = [];
    const now = new Date();
    for (let i = 11; i >= 0; i--) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      out.push({ month: d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" }), hours: 0, flights: 0 });
    }
    for (const f of done) {
      const d = new Date(f.started_at);
      const idx = 11 - ((now.getUTCFullYear() - d.getUTCFullYear()) * 12 + now.getUTCMonth() - d.getUTCMonth());
      if (idx < 0 || idx > 11) continue;
      out[idx].flights += 1;
      out[idx].hours += (flightMinutes(f) ?? 0) / 60;
    }
    return out.map((m) => ({ ...m, hours: Math.round(m.hours * 10) / 10 }));
  }, [done]);

  const landings = useMemo(() => {
    const buckets = [
      { label: "<60", max: 60 },
      { label: "60-180", max: 180 },
      { label: "180-300", max: 300 },
      { label: "300-600", max: 600 },
      { label: "600+", max: Infinity },
    ].map((b) => ({ ...b, count: 0 }));
    for (const f of done) {
      if (f.landing_rate_fpm === null) continue;
      buckets.find((b) => Math.abs(f.landing_rate_fpm!) < b.max)!.count++;
    }
    return buckets;
  }, [done]);

  const routes = useMemo(() => done.filter((f) => f.departure_icao && f.arrival_icao).map((f) => ({ from: f.departure_icao!, to: f.arrival_icao! })), [done]);

  const exportCsv = async () => {
    const csv = [CSV_COLUMNS.join(","), ...flights.map((f) => CSV_COLUMNS.map((c) => cell(f[c])).join(","))].join("\n");
    const path = await tracker.saveTextFile(`nimbus-logbook-${new Date().toISOString().slice(0, 10)}.csv`, csv);
    setSaved(path);
  };

  return (
    <>
      <RoutesLayer routes={routes} airports={airports} />
      <PanelStack>
        <Panel
          eyebrow="Pilot record"
          title="Statistics"
          subtitle="Everything you have flown with Nimbus."
          width="w-[460px]"
          className="min-h-0"
          actions={
            <Button variant="ghost" onClick={() => void exportCsv()} disabled={!flights.length}>
              Export CSV
            </Button>
          }
        >
          {saved && <div className="mx-4 mt-3 rounded-sm bg-good/10 px-3 py-2 text-micro text-good">Saved {saved}</div>}
          {!done.length ? (
            <Empty title="No completed flights yet">Your statistics appear after your first flight.</Empty>
          ) : (
            <div className="space-y-5 p-4">
              <StatsGrid stats={stats} />
              <section>
                <h3 className="mb-2 text-micro font-medium uppercase tracking-wide text-muted">Hours per month</h3>
                <div className="h-40">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={months} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                      <CartesianGrid stroke="#2a3448" strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="month" stroke="#94a3b8" fontSize={10} />
                      <YAxis stroke="#94a3b8" fontSize={10} />
                      <Tooltip {...tooltip} formatter={(v) => [`${v} h`, "Block time"]} />
                      <Bar dataKey="hours" fill="#22c55e" radius={0} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </section>
              <section>
                <h3 className="mb-2 text-micro font-medium uppercase tracking-wide text-muted">Landing rates (fpm)</h3>
                <div className="h-32">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={landings} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                      <CartesianGrid stroke="#2a3448" strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="label" stroke="#94a3b8" fontSize={10} />
                      <YAxis stroke="#94a3b8" fontSize={10} allowDecimals={false} />
                      <Tooltip {...tooltip} formatter={(v) => [v, "Landings"]} />
                      <Bar dataKey="count" fill="#f8fafc" radius={0} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </section>
              <div className="grid grid-cols-2 gap-4 text-body">
                <section>
                  <h3 className="mb-2 text-micro font-medium uppercase tracking-wide text-muted">Top aircraft</h3>
                  {top(done.map((f) => f.aircraft_icao ?? f.aircraft_title)).map(([k, n]) => (
                    <div key={k} className="flex justify-between py-0.5">
                      <span className="truncate">{k}</span>
                      <span className="tabular text-muted">{n}</span>
                    </div>
                  ))}
                </section>
                <section>
                  <h3 className="mb-2 text-micro font-medium uppercase tracking-wide text-muted">Top airports</h3>
                  {top(done.flatMap((f) => [f.departure_icao, f.arrival_icao])).map(([k, n]) => (
                    <div key={k} className="flex justify-between py-0.5">
                      <span>{k}</span>
                      <span className="tabular text-muted">{n}</span>
                    </div>
                  ))}
                </section>
              </div>
              <section className="text-body">
                <h3 className="mb-2 text-micro font-medium uppercase tracking-wide text-muted">Simulators</h3>
                {top(done.map((f) => f.sim)).map(([k, n]) => (
                  <div key={k} className="flex justify-between py-0.5">
                    <span>{SIM_LABEL[k] ?? k}</span>
                    <span className="tabular text-muted">{formatNumber(n)} flights</span>
                  </div>
                ))}
              </section>
            </div>
          )}
        </Panel>
      </PanelStack>
    </>
  );
}
