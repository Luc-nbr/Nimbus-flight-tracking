import type { Map as MlMap } from "maplibre-gl";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { clock, localZoneName } from "../components/BlockTimes";
import { Drum } from "../components/Drum";
import { FlightCard } from "../components/FlightCard";
import { FlightProfile } from "../components/FlightProfile";
import { cityOf, shortCode } from "../components/FlightBits";
import { ChevronUp, LogbookIcon, PlaneSolid, RouteIcon, ShareIcon } from "../components/icons";
import { PauseButton } from "../components/PauseButton";
import { PlanProcedures } from "../components/PlanProcedures";
import { showText } from "../components/ConfirmDialog";
import { Action, LandingRate, Spinner } from "../components/ui";
import { useAuth } from "../lib/auth";
import { stopFlyAlong, useFlyAlongState } from "../lib/flyAlong";
import { PHASE_LABEL, formatDuration } from "../lib/format";
import { contactAt, lastSeen, useLiveKnown, type Contact } from "../lib/liveFlight";
import { useLayers } from "../lib/networks";
import { flownMs } from "../lib/pause";
import { registrationOf } from "../lib/photos";
import { getPrefs, setPref } from "../lib/prefs";
import { useAirports, useEvents, useFlight, usePilotFlights } from "../lib/queries";
import { legStates, useRoster } from "../lib/roster";
import { SCHEDULE_COLOR, flightTimes, formatDiff, formatRemaining } from "../lib/schedule";
import { useSharing } from "../lib/sharing";
import { COMPANION_URL, DOWNLOAD_URL } from "../lib/supabase";
import type { CurrentFlight, TrackerStatus } from "../lib/tracker";
import type { FlightEvent } from "../lib/types";
import { fmtAlt, fmtDist, fmtSpeed, fmtVs } from "../lib/units";
import { useMapInstance } from "../map/MapProvider";
import { frameRoute, RoutesLayer } from "../map/layers";
import { backToGround } from "../map/useFlyAlong";
import { Sheet, sheetHeight } from "../shell/Sheet";

/** Text in the colour of the schedule: darker on a light card, so that it can be read. */
const readable = (color: string) => `color-mix(in srgb, ${color}, #000 var(--status-shade))`;
const inMinutes = (nm: number, kt: number | null | undefined) => (kt && kt > 60 ? (nm / kt) * 60 : null);
const level = (ft: number) => (getPrefs().altitude === "ft" && ft >= 10_000 ? `FL${Math.round(ft / 1000) * 10}` : fmtAlt(ft));

/** What the flight is doing, in one sentence, and what comes next. */
function saying(f: CurrentFlight, from: string, to: string, arrival: number | null): { now: string; next: string | null } {
  const [s, x, plan] = [f.summary!, f.sample, f.plan];
  const at = (words: string, place: string, bare: string) => (place ? `${words} ${place}` : bare);
  const until = (nm: number | null | undefined) => {
    const m = nm != null && nm > s.distanceNm ? inMinutes(nm - s.distanceNm, x?.groundSpeedKt) : null;
    return m === null ? null : formatRemaining(Math.max(1, m));
  };
  const lands = arrival ? `At the gate in ${formatRemaining((arrival - Date.now()) / 60_000)}` : null;
  const down = until(plan?.todNm);
  if (s.pauseStartedAt) return { now: s.takeoffAt && !s.landingAt && x ? `Paused at ${level(x.altitudeFt)}` : "Paused", next: `Since ${clock(s.pauseStartedAt, getPrefs().time)}` };
  switch (s.phase) {
    case "preflight":
      return { now: at("Getting ready in", from, "Getting ready"), next: plan?.schedOut ? `Planned to leave at ${clock(plan.schedOut * 1000, getPrefs().time)}` : null };
    case "taxi_out":
      return { now: at("Taxiing out in", from, "Taxiing out"), next: at("On its way to", to, "") || null };
    case "takeoff":
      return { now: at("Taking off from", from, "Taking off"), next: at("On its way to", to, "") || null };
    case "climb": {
      const up = until(plan?.tocNm);
      return { now: plan?.cruiseAltitudeFt ? `Climbing to ${level(plan.cruiseAltitudeFt)}` : "Climbing", next: up ? `At cruise altitude in ${up}` : lands };
    }
    case "cruise":
      return { now: x ? `Cruising at ${level(x.altitudeFt)}` : "Cruising", next: down ? `Descent in ${down}` : lands };
    case "descent":
      return { now: at("Descending to", to, "Descending"), next: lands };
    case "approach":
      return { now: at("On approach to", to, "On approach"), next: lands };
    case "landing":
      return { now: at("Landing in", to, "Landing"), next: null };
    case "taxi_in":
      return { now: at("Landed in", to, "Landed"), next: "Taxiing to the gate" };
    default:
      return { now: at("Arrived in", to, "Arrived"), next: null };
  }
}

function ContactMark({ contact }: { contact: Contact }) {
  const seconds = Math.round((Date.now() - lastSeen()) / 1000);
  return (
    <span className="contact" data-contact={contact} role="status">
      <i aria-hidden />
      {contact === "live" ? "Live" : contact === "quiet" ? `${seconds} s ago` : "No contact"}
    </span>
  );
}

interface Step {
  name: string;
  at: number | null;
  done: boolean;
  more?: React.ReactNode;
}

/** The first time the flight came into a phase. */
const cameInto = (events: FlightEvent[], phase: string) => {
  const e = events.find((x) => x.type === "phase" && x.data?.to === phase);
  return e ? Date.parse(e.occurred_at) : null;
};

/** The whole flight from gate to gate: what is behind you, where you are and what comes, each with its time. */
function Journey({ flight: f, events, arrival }: { flight: CurrentFlight; events: FlightEvent[]; arrival: number | null }) {
  const [s, x, plan] = [f.summary!, f.sample, f.plan];
  const zone = getPrefs().time;
  const airborne = Boolean(s.takeoffAt) && !s.landingAt;
  const later = (nm: number | null | undefined) => {
    const m = airborne && nm != null && nm > s.distanceNm ? inMinutes(nm - s.distanceNm, x?.groundSpeedKt) : null;
    return m === null ? null : Date.now() + m * 60_000;
  };
  const top = cameInto(events, "cruise");
  const descent = cameInto(events, "descent");
  const past = s.phase === "descent" || s.phase === "approach" || Boolean(s.landingAt);
  const planned = (sec: number | null | undefined) => (sec ? `Planned ${clock(sec * 1000, zone)}` : null);
  const steps: Step[] = [
    { name: "Off blocks", at: s.blockOffAt ?? (plan?.schedOut ? plan.schedOut * 1000 : null), done: Boolean(s.blockOffAt), more: s.blockOffAt ? planned(plan?.schedOut) : null },
    { name: "Takeoff", at: s.takeoffAt, done: Boolean(s.takeoffAt) },
    ...(top || plan?.tocNm ? [{ name: "Cruise altitude", at: top ?? later(plan?.tocNm), done: Boolean(top) || past, more: plan?.cruiseAltitudeFt ? level(plan.cruiseAltitudeFt) : null }] : []),
    ...(descent || plan?.todNm ? [{ name: "Descent", at: descent ?? later(plan?.todNm), done: Boolean(descent) || past }] : []),
    {
      name: "Landing",
      at: s.landingAt ?? (airborne && arrival ? arrival - 5 * 60_000 : null),
      done: Boolean(s.landingAt),
      more: s.landingRateFpm != null ? <LandingRate fpm={s.landingRateFpm} withLabel /> : null,
    },
    { name: "On blocks", at: s.blockOnAt ?? arrival, done: Boolean(s.blockOnAt), more: planned(plan?.schedIn) },
  ];
  // You are on the way to the first one that is still to come.
  const now = steps.findIndex((p) => !p.done);
  return (
    <section>
      <div className="flex items-center justify-between gap-3">
        <h3 className="caps">From gate to gate</h3>
        <button className="press trip-zone !mt-0" onClick={() => setPref("time", zone === "utc" ? "local" : "utc")} title={zone === "utc" ? "Show your own time" : "Show UTC"}>
          {zone === "utc" ? "UTC" : localZoneName()}
        </button>
      </div>
      <ol className="journey">
        {steps.map((p, i) => (
          <li key={p.name} data-done={p.done || undefined} data-now={i === now || undefined}>
            {i === now && (
              <span className="journey-now">
                <PlaneSolid width={18} height={18} />
                {PHASE_LABEL[s.phase]}
              </span>
            )}
            <span className="journey-step">
              <span>
                {p.name}
                {p.more && <small>{p.more}</small>}
              </span>
              <time>{p.at ? `${p.done ? "" : "about "}${clock(p.at, zone)}` : ""}</time>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Keeps the screen of a phone or tablet beside the PC on. */
function useScreenOn() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!on) return;
    let lock: WakeLockSentinel | null = null;
    let gone = false;
    const hold = () => {
      if (document.hidden) return;
      navigator.wakeLock.request("screen").then(
        (l) => (gone ? void l.release() : void (lock = l)),
        () => setOn(false),
      );
    };
    hold();
    // The browser lets go when you look at something else.
    document.addEventListener("visibilitychange", hold);
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", hold);
      void lock?.release();
    };
  }, [on]);
  return { can: "wakeLock" in navigator, on, toggle: () => setOn((o) => !o) };
}

const SunIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" />
  </svg>
);

/** All of these places straight from above, in what is free of the map: beside the card, or above the sheet with the round buttons on it. */
function lookAt(map: MlMap, points: [number, number][], terrain3d: boolean) {
  const phone = map.getContainer().clientWidth < 768;
  frameRoute(map, points, terrain3d, phone ? { top: 40, left: 34, right: 60, bottom: sheetHeight() + 84 } : { top: 70, left: 500, right: 110, bottom: 70 }, 9, true);
}

/**
 * All of the route in sight when you come in, and again with its button. The
 * camera flies along with the aircraft beside it (shell/OwnFlight).
 */
function RouteView({ points, ready, id }: { points: [number, number][]; ready: boolean; id: string }) {
  const map = useMapInstance();
  const { terrain3d } = useLayers();
  const { on } = useFlyAlongState();
  const look = () => {
    if (!map) return;
    stopFlyAlong();
    backToGround(map);
    lookAt(map, points, terrain3d);
  };
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (!map || !ready || shown.current === id) return;
    shown.current = id;
    if (!on) look();
    // Once for every flight.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, ready, id]);
  // Flying along: the aircraft in the middle of what is free of the map.
  useEffect(() => {
    if (!map || !on) return;
    const phone = map.getContainer().clientWidth < 768;
    map.setPadding({ top: 0, right: 0, left: phone ? 0 : 436, bottom: phone ? sheetHeight() : 0 });
  }, [map, on]);
  useEffect(() => () => void map?.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }), [map]);
  return (
    <button className="route-view press" onClick={look} title="Show the whole route" aria-label="Show the whole route">
      <RouteIcon width={26} height={26} />
    </button>
  );
}

/** The flight in progress on your PC, on the web. */
export function LiveFlight({ status }: { status: TrackerStatus }) {
  const f = status.flight!;
  const [s, x, plan] = [f.summary!, f.sample, f.plan];
  const dest = f.arrival ?? plan?.destination ?? null;
  const { data: airports, isFetched } = useAirports([f.departure, dest]);
  const { data: events = [], refetch } = useEvents(f.id, true);
  const { data: row } = useFlight(f.id);
  const { shares } = useSharing();
  // A new phase: its event is there a moment later.
  useEffect(() => {
    const t = setTimeout(() => void refetch(), 2500);
    return () => clearTimeout(t);
  }, [s.phase, refetch]);
  const contact = contactAt(Date.now());
  const away = contact === "away";
  const times = flightTimes(f, dest ? airports?.get(dest) : null);
  const { out, left, arrived, remainingNm, share } = times;
  // Without contact nobody knows how it goes on: no guesses.
  const [arrival, schedule] = away && !arrived ? [null, null] : [times.arrival, times.schedule];
  const zone = getPrefs().time;
  const [from, to] = [cityOf(f.departure, airports) || f.departure || "", cityOf(dest, airports) || dest || ""];
  const codes = [shortCode(f.departure, airports), shortCode(dest, airports)];
  const doing = saying(f, from, to, arrival);
  const toGo = arrival && !arrived ? formatRemaining((arrival - Date.now()) / 60_000) : null;
  const number = plan?.flightNumber || plan?.callsign || status.aircraft?.callsign || "Your flight";
  const navigate = useNavigate();
  const screen = useScreenOn();

  // Also in the tab of the browser.
  const tab = `${codes.filter(Boolean).join(" to ") || number}${away ? ", no contact" : s.pauseStartedAt ? ", paused" : toGo && s.takeoffAt ? `, ${toGo} to go` : `, ${PHASE_LABEL[s.phase]}`}`;
  useEffect(() => {
    document.title = tab;
    return () => void (document.title = "Kronos Flight");
  }, [tab]);

  const [copied, setCopied] = useState(false);
  const shareIt = async () => {
    const url = `${COMPANION_URL}#/flights/${f.id}`;
    const title = `${number}, ${from} to ${to}`;
    if (!shares) return void showText("You keep your flights private", url, "Only you can open this link. To share it, choose to share your flights in Settings, under Account.");
    if (row && !row.is_public) return void showText("This flight is private", url, "Only you can open this link. Make the flight public under All details, Notes to share it.");
    try {
      if (navigator.share && matchMedia("(pointer: coarse)").matches) return await navigator.share({ title, url });
      await navigator.clipboard.writeText(`${title}\n${url}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      if ((e as Error).name !== "AbortError") void showText("Copy this flight", url, "Select the link and copy it.");
    }
  };

  const total = plan?.distanceNm && plan.distanceNm > 0 ? plan.distanceNm : null;
  const points = useMemo(() => {
    const list = plan && plan.path.length > 1 ? [...plan.path] : [f.departure, dest].flatMap((c) => (c && airports?.get(c) ? [[airports.get(c)!.longitude, airports.get(c)!.latitude] as [number, number]] : []));
    if (x) list.push([x.longitude, x.latitude]);
    return list;
  }, [plan, airports, f.departure, dest, x]);

  const end = (code: string | null, at: number | null, sure: boolean, about: string) => (
    <span className="live-end" title={at ? `${about} ${clock(at, zone)}` : undefined}>
      <strong className="code">{code ?? "····"}</strong>
      <span data-sure={sure || undefined}>{at ? clock(at, zone) : ""}</span>
    </span>
  );
  const fact = (label: string, value: string | null) => (
    <div>
      <dt>{label}</dt>
      <dd>
        <Drum value={value ?? "–"} />
      </dd>
    </div>
  );
  const figures: [string, string | null][] = [
    ["To go", remainingNm ? fmtDist(remainingNm) : null],
    ["Flown", fmtDist(s.distanceNm)],
    ["Climb", x && Math.abs(x.verticalSpeedFpm) >= 50 ? fmtVs(Math.round(x.verticalSpeedFpm / 50) * 50) : "Level"],
    ["Heading", x ? `${String(Math.round(x.headingDeg) % 360).padStart(3, "0")}°` : null],
    ["Airspeed", x?.indicatedAirspeedKt ? fmtSpeed(x.indicatedAirspeedKt) : null],
    ["Highest", s.maxAltitudeFt ? fmtAlt(s.maxAltitudeFt) : null],
    ["Time so far", formatDuration(flownMs(s) / 60_000)],
  ];
  return (
    <>
      <RouteView id={f.id} points={points} ready={isFetched || Boolean(plan && plan.path.length > 1)} />
      <Sheet
        label="Your flight"
        head={
          <>
            <p className="live-about">
              <span>{[number, registrationOf(plan?.registration, status.aircraft?.callsign), status.aircraft?.icao].filter(Boolean).join(", ")}</span>
              <ContactMark contact={contact} />
            </p>
            <h2 className="live-now">{away ? `Last seen at ${clock(lastSeen(), zone)}` : doing.now}</h2>
            {(away || doing.next) && <p className="live-next">{away ? doing.now : doing.next}</p>}
            <div className="live-route" data-away={away || undefined}>
              <div>
                {end(codes[0], out, left, left ? "Left at" : "Planned to leave at")}
                {schedule && (
                  <span className="live-schedule" style={{ color: readable(SCHEDULE_COLOR[schedule.kind]) }}>
                    {schedule.label} <span>{formatDiff(schedule.diffMin)}</span>
                  </span>
                )}
                {end(codes[1], arrival, arrived, arrived ? "Arrived at" : "Expected at")}
              </div>
              <FlightProfile
                progress={share}
                toc={total && plan?.tocNm ? plan.tocNm / total : null}
                tod={total && plan?.todNm ? plan.todNm / total : null}
                color="var(--profile)"
                live={contact === "live"}
              />
            </div>
            <dl className="live-facts">
              {fact("Altitude", x && fmtAlt(Math.round(x.altitudeFt / 10) * 10))}
              {fact("Speed", x && fmtSpeed(x.groundSpeedKt))}
              {fact(arrived ? "Flight time" : "To the gate", arrived ? formatRemaining(flownMs(s, s.blockOnAt!) / 60_000) : toGo)}
            </dl>
            {!away && !arrived && !status.demoRunning && <PauseButton flight={f} />}
          </>
        }
      >
        {away && (
          <p className="live-notice">
            Your PC, the simulator or the connection is away. The flight carries on here by itself as soon as it is back.
          </p>
        )}
        <Journey flight={f} events={events} arrival={arrival} />
        <section>
          <h3 className="caps">In figures</h3>
          <dl className="live-figures">
            {figures.map(
              ([label, value]) =>
                value && (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ),
            )}
          </dl>
        </section>
        {plan && (plan.route || plan.fixes?.length) && (
          <section className="part">
            <h3>Flight plan</h3>
            <PlanProcedures plan={plan} />
            {plan.route && (
              <details className="part-route" open={!plan.fixes?.length}>
                <summary>
                  Route
                  <ChevronUp width={16} height={16} />
                </summary>
                <p className="selectable">{plan.route}</p>
              </details>
            )}
          </section>
        )}
        <div className="actions">
          <Action icon={<ShareIcon width={19} height={19} />} onClick={() => void shareIt()}>
            {copied ? "Link copied" : "Share"}
          </Action>
          <Action icon={<LogbookIcon width={19} height={19} />} onClick={() => navigate(`/flights/${f.id}`)}>
            All details
          </Action>
          {screen.can && (
            <Action wide icon={<SunIcon />} onClick={screen.toggle}>
              {screen.on ? "The screen stays on" : "Keep the screen on"}
            </Action>
          )}
        </div>
      </Sheet>
    </>
  );
}

/** Not flying: what happens next, and your last flights. */
export function LiveHome() {
  const { session } = useAuth();
  const known = useLiveKnown();
  const { data: flights, isLoading } = usePilotFlights(session?.user.id);
  const recent = useMemo(() => (flights ?? []).filter((f) => f.status !== "active").slice(0, 6), [flights]);
  const roster = useRoster();
  const next = useMemo(() => (roster ? legStates(roster.legs, flights ?? []).next : null), [roster, flights]);
  const { data: airports } = useAirports([...recent.flatMap((f) => [f.departure_icao, f.arrival_icao ?? f.planned_arrival_icao]), next?.dep, next?.arr]);
  const routes = useMemo(() => recent.filter((f) => f.departure_icao && f.arrival_icao).map((f) => ({ from: f.departure_icao!, to: f.arrival_icao!, flightId: f.id })), [recent]);
  const fresh = !isLoading && !recent.length;
  // Your last flights in sight, once.
  const map = useMapInstance();
  const { terrain3d } = useLayers();
  const shown = useRef(false);
  useEffect(() => {
    const points = routes.flatMap((r) => [r.from, r.to].flatMap((c) => (airports?.get(c) ? [[airports.get(c)!.longitude, airports.get(c)!.latitude] as [number, number]] : [])));
    if (!map || !known || shown.current || !points.length) return;
    shown.current = true;
    lookAt(map, points, terrain3d);
  }, [map, known, routes, airports, terrain3d]);
  useEffect(() => () => void map?.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }), [map]);
  return (
    <>
      <RoutesLayer routes={routes} airports={airports} fit={false} />
      <Sheet
        label="Your flights"
        head={
          !known ? (
            <>
              <h2 className="live-now">Looking for your flight</h2>
              <Spinner />
            </>
          ) : (
            <>
              <h2 className="live-now">{fresh ? "Follow your flights here" : "You are not flying now"}</h2>
              <p className="live-idle">
                {fresh ? "Kronos Flight on your PC records them. Install it there, sign in with this account and start flying." : "Start a flight in Kronos Flight on your PC. It shows up here by itself."}
              </p>
              <div className="live-ways">
                {fresh ? (
                  <a href={DOWNLOAD_URL} className="press start-button">
                    Get it for Windows
                  </a>
                ) : (
                  <Link to="/plan" className="press part-action">
                    Plan a flight
                  </Link>
                )}
              </div>
            </>
          )
        }
      >
        {next && (
          <section>
            <h3 className="caps">Next on your roster</h3>
            <Link to="/roster" className="ledger">
              <span className="code text-[20px]">{shortCode(next.dep, airports)}</span>
              <span className="text-muted">to</span>
              <span className="code text-[20px]">{shortCode(next.arr, airports)}</span>
              <span className="ml-auto truncate text-muted">{cityOf(next.arr, airports)}</span>
            </Link>
          </section>
        )}
        {recent.length > 0 && (
          <section>
            <div className="flex items-baseline justify-between gap-3">
              <h3 className="caps">Your last flights</h3>
              <Link to="/flights" className="py-1 text-[13px] text-muted hover:text-text">
                All {flights?.length}
              </Link>
            </div>
            {recent.map((f) => (
              <FlightCard key={f.id} flight={f} airports={airports} />
            ))}
          </section>
        )}
      </Sheet>
    </>
  );
}
