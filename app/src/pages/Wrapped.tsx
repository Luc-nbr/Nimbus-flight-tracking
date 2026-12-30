import "@fontsource-variable/lexend";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Loading } from "../components/Loading";
import { CloseIcon } from "../components/icons";
import { RouteStar } from "../components/recap/RouteStar";
import { Touchdowns } from "../components/recap/Touchdowns";
import { POSTER, drawPoster } from "../components/recap/poster";
import { countryName } from "../components/Flag";
import { useAuth } from "../lib/auth";
import { formatDate, formatNumber, pilotName } from "../lib/format";
import { geoOrthographic, geoPath } from "d3-geo";
import { useLand } from "../lib/homeMap";
import { prefersReducedMotion } from "../lib/prefs";
import { useAirports, usePilotFlights } from "../lib/queries";
import { bearing, cityOf, codeOf, inPeriod, isNow, monthName, parsePeriod, periodKey, periodName, recap, type Period, type Recap } from "../lib/recap";
import { tracker } from "../lib/tracker";
import type { Airport } from "../lib/queries";
import { fmtDist, fmtVs } from "../lib/units";
import "./wrapped.css";

const EARTH_NM = 21_639;
const many = (n: number, one: string, more = `${one}s`) => `${formatNumber(n)} ${n === 1 ? one : more}`;
/** As it reads in a sentence: the Netherlands, the United States. */
const inCountry = (code: string) => countryName(code).replace(/^(?=Netherlands|United |Philippines|Maldives|Bahamas|Gambia|Seychelles|.* Islands$)/, "the ");
type Places = Map<string, Airport> | undefined;

/** The distance as a thread around the Earth: one turn for every time around. */
function Coil({ nm, home }: { nm: number; home: Airport | undefined }) {
  const land = useLand();
  const laps = nm / EARTH_NM;
  const globe = useMemo(() => {
    const p = geoOrthographic().rotate([-(home?.longitude ?? 0), -20]).clipAngle(90).scale(230).translate([500, 500]);
    return land ? (geoPath(p)(land) ?? undefined) : undefined;
  }, [land, home]);
  const thread = useMemo(() => {
    const gap = Math.min(30, 205 / Math.max(1, laps));
    const steps = Math.max(12, Math.ceil(laps * 90));
    return Array.from({ length: steps + 1 }, (_, i) => {
      const turn = (i / steps) * laps;
      const r = 252 + turn * gap;
      const a = turn * 2 * Math.PI;
      return `${i ? "L" : "M"}${(500 + Math.sin(a) * r).toFixed(1)} ${(500 - Math.cos(a) * r).toFixed(1)}`;
    }).join("");
  }, [laps]);
  return (
    <svg viewBox="0 0 1000 1000" className="coil" aria-hidden>
      <circle cx="500" cy="500" r="230" className="coil-sea" />
      <path d={globe} className="coil-land" />
      <path d={thread} pathLength={1} className="coil-thread" strokeWidth={Math.min(13, 120 / Math.max(1, laps))} />
    </svg>
  );
}

/** Your airports as the signs along a taxiway: where you are based on black, the others on yellow with the way to go. */
function Signs({ recap: r, places }: { recap: Recap; places: Places }) {
  const home = r.home ? places?.get(r.home) : undefined;
  const others = r.airports.filter(([i]) => i !== r.home).slice(0, 7);
  return (
    <div className="signs">
      {r.home && (
        <div className="sign is-here">
          <b>{codeOf(home, r.home)}</b>
          <span>{many(r.airports.find(([i]) => i === r.home)?.[1] ?? 0, "flight")}</span>
        </div>
      )}
      {others.map(([ident, n], i) => {
        const a = places?.get(ident);
        return (
          <Link to={`/airports/${ident}`} key={ident} className="sign" style={{ "--size": 1 - i * 0.07 } as CSSProperties}>
            {home && a && (
              <svg viewBox="0 0 24 24" aria-hidden style={{ rotate: `${bearing(home, a)}deg` }}>
                <path d="M12 22V4M4.5 11.5 12 4l7.5 7.5" />
              </svg>
            )}
            <b>{codeOf(a, ident)}</b>
            <span>
              {cityOf(a, ident)}, {many(n, "flight")}
            </span>
          </Link>
        );
      })}
    </div>
  );
}

/** Every type as large as the time you spent in it. */
function Fleet({ recap: r }: { recap: Recap }) {
  const top = r.types.slice(0, 6);
  const most = top[0]?.minutes || 1;
  const sizes = top.map((t) => Math.max(0.2, Math.sqrt(t.minutes / most)));
  return (
    <ul className="fleet" style={{ "--sum": sizes.reduce((s, n) => s + n, 0) } as CSSProperties}>
      {top.map((t, i) => (
        <li key={t.type} style={{ "--size": sizes[i] } as CSSProperties}>
          <b>{t.type}</b>
          <span>
            {many(Math.round(t.minutes / 60), "hour")}, {many(t.flights, "flight")}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Poster({ recap: r, places, period, pilot }: { recap: Recap; places: Places; period: Period; pilot: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (canvas.current) void drawPoster(canvas.current, r, places, period, pilot);
  }, [r, places, period, pilot]);
  const save = async () => {
    const blob = await new Promise<Blob | null>((done) => canvas.current!.toBlob(done, "image/png"));
    try {
      const path = blob && (await tracker.savePicture(`kronos-flight-${periodKey(period)}.png`, blob));
      setNote(path ? `Saved as ${path}` : null);
    } catch (e) {
      setNote(`The picture could not be saved. ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return {
    picture: <canvas ref={canvas} width={POSTER.width} height={POSTER.height} className="poster" role="img" aria-label={`Poster of ${periodName(period)}`} />,
    action: (
      <>
        <button className="wrap-button is-solid press" onClick={() => void save()}>
          Save picture
        </button>
        {note && (
          <p className="wrap-note" role="status">
            {note}
          </p>
        )}
      </>
    ),
  };
}

function LastScene(p: { recap: Recap; places: Places; period: Period; pilot: string }) {
  const { picture, action } = Poster(p);
  return (
    <>
      <div className="wrap-text">
        <h2>Keep {p.period.month ? monthName(p.period.month) : p.period.year}</h2>
        <p>Your {p.period.month ? "month" : "year"} on one poster, to save or send to someone.</p>
        {action}
      </div>
      <div className="wrap-picture">{picture}</div>
    </>
  );
}

interface Scene {
  id: string;
  /** What it is about, for the button to it. */
  name: string;
  body: ReactNode;
}

function scenesOf(r: Recap, places: Places, period: Period, pilot: string, draw: boolean): Scene[] {
  const span = period.month ? "month" : "year";
  const home = r.home ? places?.get(r.home) : undefined;
  const laps = r.nm / EARTH_NM;
  const longest = r.longest;
  const abroad = r.countries.length;
  const text = (title: ReactNode, ...lines: (ReactNode | false | null | undefined)[]) => (
    <div className="wrap-text">
      <h2>{title}</h2>
      {lines.filter(Boolean).map((l, i) => (
        <p key={i}>{l}</p>
      ))}
    </div>
  );
  const out: Scene[] = [
    {
      id: "routes",
      name: "Routes",
      body: (
        <>
          <div className="wrap-text">
            <h1 className="wrap-plate" style={{ "--letters": period.month ? monthName(period.month).length : 4 } as CSSProperties}>{period.month ? monthName(period.month) : period.year}</h1>
            <p className="wrap-lead">
              {many(r.flights.length, "flight")} and {many(Math.round(r.minutes / 60), "hour")} in the air{isNow(period) ? " so far" : ""}.
            </p>
            {home && <p>The map is seen from {cityOf(home, home.ident)}: every line from there leaves in its true direction.</p>}
          </div>
          <div className="wrap-picture">
            <RouteStar recap={r} places={places} draw={draw} names={9} />
          </div>
        </>
      ),
    },
  ];
  if (r.nm >= 1)
    out.push({
      id: "distance",
      name: "Distance",
      body: (
        <>
          {text(
            fmtDist(r.nm),
            laps >= 1 ? `That goes around the Earth ${laps.toFixed(1)} times.` : `That is ${Math.max(1, Math.round(laps * 100))}% of the way around the Earth.`,
            longest?.departure_icao && longest.arrival_icao && (
              <>
                Your longest flight went from {cityOf(places?.get(longest.departure_icao), longest.departure_icao)} to {cityOf(places?.get(longest.arrival_icao), longest.arrival_icao)}, {fmtDist(longest.distance_nm)}.
              </>
            ),
          )}
          <div className="wrap-picture">
            <Coil nm={r.nm} home={home} />
          </div>
        </>
      ),
    });
  if (r.airports.length > 1)
    out.push({
      id: "airports",
      name: "Airports",
      body: (
        <>
          {text(
            many(r.airports.length, "airport"),
            abroad > 1 ? `In ${many(abroad, "country", "countries")}, most often in ${inCountry(r.countries[0]![0])}.` : abroad === 1 && `All in ${inCountry(r.countries[0]![0])}.`,
            r.firstTimes > 0 && r.firstTimes < r.airports.length && `You had never been to ${formatNumber(r.firstTimes)} of them before.`,
          )}
          <div className="wrap-picture">
            <Signs recap={r} places={places} />
          </div>
        </>
      ),
    });
  if (r.types.length)
    out.push({
      id: "aircraft",
      name: "Aircraft",
      body: (
        <>
          {text(
            r.types.length === 1 ? `Only the ${r.types[0]!.type}` : many(r.types.length, "aircraft type"),
            r.types.length === 1 ? `You flew nothing else this ${span}.` : `You spent ${Math.round((r.types[0]!.minutes / Math.max(1, r.types.reduce((s, t) => s + t.minutes, 0))) * 100)}% of your time in the ${r.types[0]!.type}.`,
          )}
          <div className="wrap-picture">
            <Fleet recap={r} />
          </div>
        </>
      ),
    });
  if (r.softest)
    out.push({
      id: "landings",
      name: "Landings",
      body: (
        <>
          {text(
            fmtVs(r.softest.landing_rate_fpm),
            <>
              Your softest landing: {r.softest.arrival_icao ? cityOf(places?.get(r.softest.arrival_icao), r.softest.arrival_icao) : "somewhere"} on {formatDate(r.softest.landing_at ?? r.softest.started_at)}
              {r.softest.aircraft_icao ? `, in the ${r.softest.aircraft_icao}` : ""}.
            </>,
            r.landings.length > 1 && `All ${formatNumber(r.landings.length)} landings left their rubber here. On average you came down at ${fmtVs(r.averageFpm)}.`,
          )}
          <div className="wrap-picture is-wide">
            <Touchdowns landings={r.landings} softest={r.softest} />
          </div>
        </>
      ),
    });
  out.push({ id: "poster", name: "Poster", body: <LastScene recap={r} places={places} period={period} pilot={pilot} /> });
  return out;
}

/**
 * A year or a month of flying, told in six pictures. The colours are those of
 * an airport: its signs, the blue lights of the taxiways, grass and asphalt.
 */
export function Wrapped() {
  const { period: key } = useParams();
  const { session, profile } = useAuth();
  const { data: flights, isLoading } = usePilotFlights(session?.user.id);
  const navigate = useNavigate();
  const period = useMemo(() => parsePeriod(key), [key]);
  const { mine, before } = useMemo(() => {
    const done = (flights ?? []).filter((f) => f.status === "completed");
    const mine = period ? done.filter((f) => inPeriod(f.started_at, period)) : [];
    const first = mine.reduce((a, f) => (f.started_at < a ? f.started_at : a), "9999");
    return { mine, before: done.filter((f) => f.started_at < first) };
  }, [flights, period]);
  const { data: places, isLoading: finding } = useAirports(mine.flatMap((f) => [f.departure_icao, f.arrival_icao]));
  const r = useMemo(() => recap(mine, places, before), [mine, places, before]);
  const still = prefersReducedMotion();
  const scenes = useMemo(() => (period && mine.length ? scenesOf(r, places, period, profile ? pilotName(profile) : "", !still) : []), [r, places, period, mine.length, profile, still]);
  const [i, setI] = useState(0);
  const [back, setBack] = useState(false);
  const go = useCallback(
    (to: number) => {
      if (to < 0 || to >= scenes.length || to === i) return;
      setBack(to < i);
      setI(to);
    },
    [i, scenes.length],
  );
  const close = useCallback(() => navigate("/stats"), [navigate]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || (e.target as Element).closest?.("input, [role=dialog], .app-bar")) return;
      if (e.key === "ArrowRight") go(i + 1);
      else if (e.key === "ArrowLeft") go(i - 1);
      else if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, i, close]);

  const scene = scenes[Math.min(i, scenes.length - 1)];
  if (!scene || finding)
    return (
      <section className="page wrapped is-routes">
        <button onClick={close} className="wrap-close press" aria-label="Close" title="To your statistics">
          <CloseIcon width={17} height={17} />
        </button>
        <div className="wrap-scene">
          {isLoading || finding ? (
            <Loading what="Looking up your flights" />
          ) : (
            <div className="wrap-text">
              <h2>{period ? `No flights in ${periodName(period)}` : "This period does not exist"}</h2>
              <p>Choose a year or a month with flights in your statistics.</p>
              <button className="wrap-button is-solid press" onClick={close}>
                To your statistics
              </button>
            </div>
          )}
        </div>
      </section>
    );
  const last = i === scenes.length - 1;
  return (
    <section className={`page wrapped is-${scene.id}`} aria-label={`${periodName(period!)} wrapped`}>
      <button onClick={close} className="wrap-close press" aria-label="Close" title="To your statistics">
        <CloseIcon width={17} height={17} />
      </button>
      <div key={scene.id} className={`wrap-scene ${back ? "is-back" : ""}`}>
        {scene.body}
      </div>
      <nav className="wrap-bar" aria-label="Parts">
        <ol>
          {scenes.map((s, n) => (
            <li key={s.id}>
              <button onClick={() => go(n)} aria-current={n === i ? "step" : undefined}>
                {s.name}
              </button>
            </li>
          ))}
        </ol>
        <div>
          <button className="wrap-button press" onClick={() => go(i - 1)} disabled={i === 0}>
            Back
          </button>
          <button className="wrap-button is-solid press" onClick={() => (last ? close() : go(i + 1))}>
            {last ? "Done" : "Next"}
          </button>
        </div>
      </nav>
    </section>
  );
}
