import { useQuery } from "@tanstack/react-query";
import { supabase } from "./supabase";

export interface Carrier {
  iata: string;
  name: string;
}

export interface AirportRoute {
  dest_iata: string;
  dest_icao: string | null;
  km: number | null;
  minutes: number | null;
  carriers: Carrier[];
  updated_at: string;
}

/** Every passenger route from an airport (public.routes, refreshed weekly on the server). */
export function useAirportRoutes(icao: string | undefined) {
  return useQuery({
    queryKey: ["routes", icao],
    enabled: Boolean(icao),
    staleTime: 6 * 3600_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("routes")
        .select("dest_iata, dest_icao, km, minutes, carriers, updated_at")
        .eq("origin_icao", icao!)
        .order("minutes", { ascending: true, nullsFirst: false })
        .limit(1000);
      if (error) throw new Error(error.message);
      return (data ?? []) as AirportRoute[];
    },
  });
}

/** Airlines at an airport, by number of routes. */
export function carriersByRoutes(routes: AirportRoute[]): (Carrier & { routes: number })[] {
  const count = new Map<string, Carrier & { routes: number }>();
  for (const r of routes) {
    for (const c of r.carriers) {
      const key = c.iata || c.name;
      const e = count.get(key) ?? { ...c, routes: 0 };
      e.routes++;
      count.set(key, e);
    }
  }
  return [...count.values()].sort((a, b) => b.routes - a.routes || a.name.localeCompare(b.name));
}
