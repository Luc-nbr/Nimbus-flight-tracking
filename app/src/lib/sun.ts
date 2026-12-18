/**
 * Where the sun stands, for the day/night shading on the map. Low-precision
 * solar position (about 0.01°, the Astronomical Almanac's formula), plenty
 * for a terminator drawn on a world map.
 */

const RAD = Math.PI / 180;

/** The point where the sun is straight overhead at `ms` (Unix ms, UTC): latitude = declination. */
export function subsolarPoint(ms: number): { lat: number; lon: number } {
  const d = ms / 86_400_000 + 2440587.5 - 2451545.0; // days since J2000.0
  const g = (357.529 + 0.98560028 * d) * RAD; // mean anomaly
  const q = 280.459 + 0.98564736 * d; // mean longitude
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD; // ecliptic longitude
  const e = (23.439 - 0.00000036 * d) * RAD; // obliquity
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) / RAD;
  const dec = Math.asin(Math.sin(e) * Math.sin(L)) / RAD;
  const gmst = 280.46061837 + 360.98564736629 * d;
  let lon = (ra - gmst) % 360;
  if (lon < -180) lon += 360;
  if (lon > 180) lon -= 360;
  return { lat: dec, lon };
}

/** The sun's altitude above the horizon (degrees) at a place, given the subsolar point. */
export function sunAltitude(lat: number, lon: number, sun: { lat: number; lon: number }): number {
  const s = Math.sin(lat * RAD) * Math.sin(sun.lat * RAD) + Math.cos(lat * RAD) * Math.cos(sun.lat * RAD) * Math.cos((lon - sun.lon) * RAD);
  return Math.asin(Math.max(-1, Math.min(1, s))) / RAD;
}

/** The terminator (sun on the horizon) as [lon, lat] points from -180° to 180°. */
export function terminator(sun: { lat: number; lon: number }, step = 1): [number, number][] {
  // At an equinox the terminator runs through the poles; keep tan() away from zero.
  const dec = Math.abs(sun.lat) < 1e-3 ? (sun.lat < 0 ? -1e-3 : 1e-3) : sun.lat;
  const out: [number, number][] = [];
  for (let lon = -180; lon <= 180; lon += step) {
    out.push([lon, Math.atan(-Math.cos((lon - sun.lon) * RAD) / Math.tan(dec * RAD)) / RAD]);
  }
  return out;
}
