import { useMemo, useState } from "react";
import { Link } from "react-router";
import { formatDuration } from "../lib/format";
import { useLeaderboard, type LeaderRow, type Period } from "../lib/social";
import { Empty, LandingRate, Spinner } from "./ui";
import { fmtDist, vsValue } from "../lib/units";

type Metric = "hours" | "distance" | "flights" | "landing";

const METRICS: [Metric, string][] = [
  ["hours", "Hours"],
  ["distance", "Distance"],
  ["flights", "Flights"],
  ["landing", "Landing"],
];
const PERIODS: [Period, string][] = [
  ["all", "All time"],
  ["month", "30 days"],
  ["week", "7 days"],
];

function sortRows(rows: LeaderRow[], m: Metric): LeaderRow[] {
  const list = m === "landing" ? rows.filter((r) => r.avg_landing_rate_fpm !== null) : [...rows];
  const key = (r: LeaderRow) =>
    m === "hours" ? r.flight_minutes : m === "distance" ? r.distance_nm : m === "flights" ? r.flights : (r.avg_landing_rate_fpm ?? -Infinity); // closer to 0 is softer
  return list.sort((a, b) => key(b) - key(a) || a.username.localeCompare(b.username));
}

const MEDAL = ["bg-highlight text-[#1a1206]", "bg-[#c9ccd3] text-[#14161a]", "bg-[#c98b5a] text-[#1a0f06]"];

/**
 * Who flew the most hours, distance or flights, or landed the softest
 * (average touchdown rate measured by the tracker), among friends or a team.
 */
export function Leaderboard({ scope, teamId = null, me }: { scope: "friends" | "team"; teamId?: string | null; me: string | undefined }) {
  const [metric, setMetric] = useState<Metric>("hours");
  const [period, setPeriod] = useState<Period>("all");
  const { data, isLoading, error } = useLeaderboard(scope, teamId, period, scope === "friends" || Boolean(teamId));
  const rows = useMemo(() => sortRows(data ?? [], metric), [data, metric]);

  return (
    <div className="space-y-2">
      <div className="flex gap-1 rounded-xl bg-panel-2 p-1" role="tablist" aria-label="Leaderboard">
        {METRICS.map(([m, label]) => (
          <button
            key={m}
            role="tab"
            aria-selected={metric === m}
            onClick={() => setMetric(m)}
            className={`flex-1 rounded-lg px-2 py-1.5 text-[12px] ${metric === m ? "bg-panel-3 text-text" : "text-muted hover:text-text"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex gap-1 px-1">
        {PERIODS.map(([p, label]) => (
          <button
            key={p}
            onClick={() => setPeriod(p)}
            aria-pressed={period === p}
            className={`rounded-full px-2.5 py-0.5 text-[12px] ${period === p ? "bg-panel-3 text-text" : "text-muted hover:text-text"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {isLoading ? (
        <Spinner />
      ) : error ? (
        <Empty title="Leaderboard unavailable">{(error as Error).message}</Empty>
      ) : rows.length === 0 ? (
        <Empty title="No landings yet">Complete a flight to get on the board.</Empty>
      ) : (
        <ol className="tile px-2 py-1">
          {rows.map((r, i) => (
            <li key={r.user_id} className={`flex items-center gap-3 rounded-lg px-2 py-2 [&+&]:mt-0.5 ${r.user_id === me ? "bg-accent/10" : ""}`}>
              <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[12px] font-semibold ${MEDAL[i] ?? "bg-panel-3 text-muted"}`}>{i + 1}</span>
              <Link to={`/pilots/${r.username}`} className="min-w-0 flex-1 truncate text-body hover:text-accent">
                {r.display_name || r.username}
                {r.user_id === me && <span className="ml-1.5 text-[12px] text-muted">you</span>}
              </Link>
              <span className="tabular shrink-0 text-body">
                {metric === "hours" ? (
                  formatDuration(r.flight_minutes)
                ) : metric === "distance" ? (
                  `${fmtDist(r.distance_nm)}`
                ) : metric === "flights" ? (
                  r.flights
                ) : (
                  <span className="flex items-baseline gap-2">
                    <LandingRate fpm={r.avg_landing_rate_fpm} />
                    <span className="text-[11px] text-muted">best {r.best_landing_rate_fpm != null ? vsValue(r.best_landing_rate_fpm) : "-"}</span>
                  </span>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
      {metric === "landing" && <p className="px-1 text-[12px] text-muted">Average touchdown rate in ft/min, measured from the simulator on every landing. Closer to 0 is softer.</p>}
    </div>
  );
}
