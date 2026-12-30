import { useMemo } from "react";
import { fmtDistShort } from "../../lib/units";
import { HEADINGS, homeMap, namedSpots, useLand } from "../../lib/homeMap";
import { cityOf, codeOf, type Recap } from "../../lib/recap";
import type { Airport } from "../../lib/queries";

const C = 500;
const R = 452;

/** Your flights as they leave your home airport. `draw`: line by line, in the order you flew them. */
export function RouteStar({ recap, places, draw = false, names = 7 }: { recap: Recap; places: Map<string, Airport> | undefined; draw?: boolean; names?: number }) {
  const land = useLand();
  const map = useMemo(() => homeMap(recap, places, C, C, R), [recap, places]);
  const ground = useMemo(() => (map && land ? (map.path(land) ?? undefined) : undefined), [map, land]);
  const drawn = useMemo(() => {
    if (!map) return null;
    const most = Math.max(1, ...map.routes.map((r) => r.flights));
    return map.routes.map((r) => ({ key: `${r.from}-${r.to}`, d: map.path(r.line) ?? "", width: 2 + 3.6 * Math.sqrt((r.flights - 1) / most) }));
  }, [map]);
  if (!map || !drawn) return null;
  const size = 21;
  return (
    <svg viewBox="0 0 1000 1000" className={`star ${draw ? "is-drawn" : ""}`} role="img" aria-label={`Your routes, seen from ${cityOf(map.home, map.home.ident)}`}>
      <circle cx={C} cy={C} r={R} className="star-sea" />
      <path d={ground} className="star-land" />
      {map.rings.map((r) => (
        <circle key={r.nm} cx={C} cy={C} r={r.r} className="star-ring" />
      ))}
      {HEADINGS.map((h) => (
        <g key={h.deg} transform={`rotate(${h.deg} ${C} ${C})`}>
          <path d={`M${C} ${C - R}v${h.name ? -14 : -7}`} className="star-tick" />
          {h.name && (
            <text x={C} y={C - R - 20} className="star-heading">
              {h.name}
            </text>
          )}
        </g>
      ))}
      <g className="star-routes">
        {drawn.map((r, i) => (
          <path key={r.key} d={r.d} pathLength={1} strokeWidth={r.width} style={draw ? { animationDelay: `${300 + (i / drawn.length) * 2600}ms` } : undefined} />
        ))}
      </g>
      {map.rings.map((r) => (
        <text key={r.nm} x={C + Math.sin((map.quiet * Math.PI) / 180) * r.r} y={C - Math.cos((map.quiet * Math.PI) / 180) * r.r + 5} className="star-distance">
          {fmtDistShort(r.nm)}
        </text>
      ))}
      {map.spots.map((s) => (
        <circle key={s.ident} cx={s.x} cy={s.y} r={s.airport === map.home ? 9 : 3.4} className={s.airport === map.home ? "star-home" : "star-spot"}>
          <title>{`${cityOf(s.airport, s.ident)} (${codeOf(s.airport, s.ident)}), ${s.visits} ${s.visits === 1 ? "flight" : "flights"}`}</title>
        </circle>
      ))}
      {namedSpots(map, names, size).map((s) => (
        <text key={s.ident} x={s.left ? s.x - 11 : s.x + 11} y={s.y + size * 0.36} textAnchor={s.left ? "end" : "start"} fontSize={size} className="star-name">
          {codeOf(s.airport, s.ident)}
        </text>
      ))}
    </svg>
  );
}
