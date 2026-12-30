import { formatDuration, formatNumber } from "../lib/format";
import type { PilotStats } from "../lib/types";
import { LandingRate, Stat } from "./ui";
import { fmtDist } from "../lib/units";

export function StatsGrid({ stats }: { stats: PilotStats | undefined }) {
  if (!stats) return null;
  return (
    <div>
      <div className="cells grid-cols-2">
        <Stat big label="Time in the air" value={formatDuration(stats.flight_minutes)} />
        <Stat big label="Distance" value={fmtDist(stats.distance_nm)} />
      </div>
      <div className="cells grid-cols-4 !border-t-0">
        <Stat label="Flights" value={formatNumber(stats.flights)} />
        <Stat label="Airports" value={formatNumber(stats.airports_visited)} />
        <Stat label="Landing" value={<LandingRate fpm={stats.avg_landing_rate_fpm} unit={false} />} />
        <Stat label="Best" value={<LandingRate fpm={stats.best_landing_rate_fpm || null} unit={false} />} />
      </div>
    </div>
  );
}
