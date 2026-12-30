import type { FlightWithPilot } from "../../lib/types";
import { vsUnit, vsValue } from "../../lib/units";

const W = 1200;
const H = 250;
const FROM = 120;
const TO = 1130;
const HARDEST = 700;
const xOf = (fpm: number) => FROM + (Math.min(HARDEST, Math.abs(fpm)) / HARDEST) * (TO - FROM);

/** A runway with the rubber of every landing on it: the softest near the threshold, longer and darker the harder. */
export function Touchdowns({ landings, softest }: { landings: FlightWithPilot[]; softest?: FlightWithPilot }) {
  const best = softest ? xOf(softest.landing_rate_fpm!) : 0;
  return (
    <svg viewBox={`0 0 ${W} ${H + 44}`} className="touchdowns" role="img" aria-label={`${landings.length} landings on a runway, from soft to hard`}>
      <rect width={W} height={H} rx="3" className="td-runway" />
      <path d={`M0 7h${W}M0 ${H - 7}h${W}`} className="td-edge" />
      {Array.from({ length: 8 }, (_, i) => (
        <rect key={i} x="22" y={24 + i * 26 + (i > 3 ? 8 : 0)} width="70" height="13" className="td-paint" />
      ))}
      <path d={`M${FROM + 20} ${H / 2}H${TO}`} className="td-centre" />
      {/* The softest last, on top. */}
      {[...landings.filter((f) => f !== softest), ...(softest ? [softest] : [])].map((f, i) => {
        const fpm = Math.abs(f.landing_rate_fpm!);
        const hard = Math.min(1, fpm / HARDEST);
        // Beside each other and not on top, always at the same place for a flight.
        const off = (((i * 61) % 97) / 97 - 0.5) * 62;
        const x = xOf(fpm);
        const mine = f === softest;
        return (
          <g key={f.id} className={mine ? "td-best" : "td-mark"} strokeWidth={mine ? 8 : 4 + hard * 3} opacity={mine ? 1 : 0.28 + hard * 0.5}>
            <path d={`M${x} ${H / 2 - 48 + off * 0.8}h${14 + hard * 34}M${x} ${H / 2 + 48 + off * 0.8}h${14 + hard * 34}`} />
          </g>
        );
      })}
      {softest && <path d={`M${best} ${H}v12`} className="td-pointer" />}
      {[0, 100, 200, 300, 400, 500, 600, 700].map((n) => (
        <text key={n} x={xOf(n)} y={H + 32} className="td-scale">
          {n ? vsValue(-n) : `0 ${vsUnit()}`}
          {n === HARDEST ? "+" : ""}
        </text>
      ))}
    </svg>
  );
}
