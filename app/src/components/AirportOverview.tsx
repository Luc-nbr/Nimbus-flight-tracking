import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useMetar, type FlightCategory } from "../lib/metar";
import { PILOT, type Airport } from "../lib/queries";
import { supabase } from "../lib/supabase";
import { hasTracker } from "../lib/tracker";
import { SceneryCard } from "./Scenery";

type Pilot = { username: string | null; display_name: string | null; avatar_url: string | null } | null;
type Row = { user_id: string; started_at: string; pilot: Pilot };

const CATEGORY_CLASS: Record<FlightCategory, string> = {
  VFR: "bg-good/15 text-good",
  MVFR: "bg-accent/15 text-accent",
  IFR: "bg-bad/15 text-bad",
  LIFR: "bg-bad/25 text-bad",
};

const country = (() => {
  try {
    const en = new Intl.DisplayNames(["en"], { type: "region" });
    return (code: string | null | undefined) => (code ? (en.of(code) ?? code) : null);
  } catch {
    return (code: string | null | undefined) => code ?? null;
  }
})();

/** Kronos Flight flights from or to an airport: this month's top pilots, and counts for this week and today. */
function useAirportActivity(code: string, me: string | undefined) {
  return useQuery({
    queryKey: ["airport-activity", code],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const now = new Date();
      const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
      const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
      const weekStart = now.getTime() - 7 * 86_400_000;
      const since = new Date(Math.min(monthStart, weekStart)).toISOString();
      const { data, error } = await supabase
        .from("flights")
        .select(`user_id, started_at, ${PILOT}`)
        .or(`departure_icao.eq.${code},arrival_icao.eq.${code}`)
        .gte("started_at", since)
        .order("started_at", { ascending: false })
        .limit(5000);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as unknown as Row[];
      const at = (r: Row) => new Date(r.started_at).getTime();
      const top = new Map<string, { pilot: Pilot; n: number }>();
      for (const r of rows) {
        if (at(r) < monthStart) continue;
        const t = top.get(r.user_id) ?? { pilot: r.pilot, n: 0 };
        t.n++;
        top.set(r.user_id, t);
      }
      return {
        top: [...top.entries()].map(([id, t]) => ({ id, ...t })).sort((a, b) => b.n - a.n).slice(0, 10),
        week: rows.filter((r) => at(r) >= weekStart).length,
        today: rows.filter((r) => at(r) >= dayStart).length,
      };
    },
    select: (d) => ({ ...d, mine: d.top.findIndex((t) => t.id === me) }),
  });
}

function Stat({ value, label }: { value: number | string; label: string }) {
  return (
    <div className="min-w-0 flex-1 rounded-md bg-panel-3 px-3 py-2">
      <div className="code text-h3 text-text">{value}</div>
      <div className="text-[11px] text-muted">{label}</div>
    </div>
  );
}

/**
 * The airport at a glance: weather now, country, the pilot's own count and
 * this month's top Kronos Flight pilots here, and how busy it is.
 */
export function AirportOverview({ code, airport, myCount, me, rank }: { code: string; airport: Airport | undefined; myCount: number; me: string | undefined; rank?: ReactNode }) {
  const metar = useMetar(code);
  const m = metar.data;
  const act = useAirportActivity(code, me);
  const place = [airport?.municipality, country(airport?.iso_country)].filter(Boolean).join(", ");

  return (
    <div className="space-y-3 pt-3">
      <div className="tile px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="label">Weather now</div>
            {m ? (
              <div className="tabular mt-0.5 text-body text-text">
                {[m.qnhHpa != null && `${m.qnhHpa} hPa`, m.tempC != null && `${m.tempC}°C`, m.wind].filter(Boolean).join(" · ") || "No details in the METAR"}
              </div>
            ) : (
              <div className="mt-0.5 text-body text-muted">{!hasTracker ? "In the desktop app" : metar.isLoading ? "Loading…" : "No METAR for this airport"}</div>
            )}
          </div>
          {m?.category && <span className={`rounded-md px-2 py-1 text-[12px] font-semibold ${CATEGORY_CLASS[m.category]}`}>{m.category}</span>}
        </div>
        {m?.raw && <div className="selectable tabular mt-2 rounded-md bg-panel-2 px-2.5 py-1.5 text-[11px] leading-relaxed text-muted">{m.raw}</div>}
        {place && <div className="mt-2 text-[12px] text-muted">{place}</div>}
      </div>

      <SceneryCard code={code} />

      {rank}

      <div className="flex gap-2">
        <Stat value={myCount} label="Your flights" />
        <Stat value={act.data?.week ?? "–"} label="Flights this week" />
        <Stat value={act.data?.today ?? "–"} label="Flights today" />
      </div>

      <div className="tile px-4 py-3">
        <div className="label mb-2">Top pilots this month</div>
        {act.isLoading ? (
          <div className="text-[12px] text-muted">Loading…</div>
        ) : !act.data?.top.length ? (
          <div className="text-[12px] text-muted">Nobody flew from or to {code} this month yet. Be the first.</div>
        ) : (
          <ol className="space-y-0.5">
            {act.data.top.map((t, i) => {
              const name = t.pilot?.display_name || t.pilot?.username || "Pilot";
              const first = i === 0;
              return (
                <li key={t.id}>
                  <Link
                    to={t.pilot?.username ? `/pilots/${t.pilot.username}` : "#"}
                    className={`flex items-center gap-2.5 rounded-md px-2 ${first ? "border border-accent/60 bg-accent/15 py-2" : "py-1 hover:bg-panel-3"} ${t.id === me ? "text-accent" : "text-text"}`}
                  >
                    <span className="tabular w-5 text-right text-[12px] text-muted">{i + 1}</span>
                    {first &&
                      (t.pilot?.avatar_url ? (
                        <img src={t.pilot.avatar_url} alt="" className="h-7 w-7 rounded-full object-cover" />
                      ) : (
                        <span className="grid h-7 w-7 place-items-center rounded-full bg-accent text-[12px] font-semibold text-accent-ink">{name.slice(0, 1).toUpperCase()}</span>
                      ))}
                    <span className={`min-w-0 flex-1 truncate ${first ? "text-body font-semibold" : "text-body"}`}>{name}</span>
                    <span className="tabular text-[12px] text-muted">
                      {t.n} {t.n === 1 ? "flight" : "flights"}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}
