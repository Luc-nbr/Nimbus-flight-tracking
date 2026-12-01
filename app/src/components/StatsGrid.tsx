import { formatDuration, formatNumber } from "../lib/format";
import type { PilotStats } from "../lib/types";
import { LandingRate, Stat } from "./ui";
import { fmtDist } from "../lib/units";

export function StatsGrid({ stats }: { stats: PilotStats | undefined }) {
  if (!stats) return null;
  return (
    <div className="grid grid-cols-2 gap-2">
      <Stat label="Flights" value={formatNumber(stats.flights)} />
      <Stat label="Block time" value={formatDuration(stats.flight_minutes)} />
      <Stat label="Distance" value={`${fmtDist(stats.distance_nm)}`} hint={`Longest ${fmtDist(stats.longest_flight_nm)}`} />
      <Stat label="Airports" value={formatNumber(stats.airports_visited)} hint={`${formatNumber(stats.aircraft_types)} aircraft types`} />
      <Stat label="Avg landing" value={<LandingRate fpm={stats.avg_landing_rate_fpm} />} />
      <Stat label="Best landing" value={<LandingRate fpm={stats.best_landing_rate_fpm} />} />
    </div>
  );
}
