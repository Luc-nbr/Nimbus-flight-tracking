import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { PlaneSolid, SearchIcon, SettingsIcon } from "../components/icons";
import { Logo } from "../components/Logo";
import { usePreparing } from "../lib/addons";
import { useAuth } from "../lib/auth";
import { formatDuration } from "../lib/format";
import { getPrefs } from "../lib/prefs";
import { estimateArrival, remainingAlongPath } from "../lib/schedule";
import { supabase } from "../lib/supabase";
import { hasTracker, type TrackerStatus } from "../lib/tracker";
import { PLACES, SCREENS, placeOf } from "./places";

type Result = { to: string; title: string; sub: string };

/** Airports, pilots and flights from the database, for two letters or more. */
function useFound(q: string) {
  const [found, setFound] = useState<Result[]>([]);
  useEffect(() => {
    const term = q.trim().replace(/[%,()]/g, "");
    if (term.length < 2) return setFound([]);
    let current = true;
    const t = setTimeout(async () => {
      const up = term.toUpperCase();
      const [airports, pilots, flights] = await Promise.all([
        supabase
          .from("airports")
          .select("ident, name, municipality, iso_country, type")
          .or(`ident.ilike.${up}%,iata_code.eq.${up},name.ilike.%${term}%`)
          .in("type", ["large_airport", "medium_airport", "small_airport"])
          .order("type")
          .limit(5),
        supabase.from("profiles").select("username, display_name").ilike("username", `%${term}%`).limit(3),
        supabase
          .from("flights")
          .select("id, callsign, flight_number, departure_icao, arrival_icao, started_at")
          .or(`callsign.ilike.%${term}%,flight_number.ilike.%${term}%`)
          .order("started_at", { ascending: false })
          .limit(3),
      ]);
      if (!current) return;
      setFound([
        ...(airports.data ?? []).map((a) => ({ to: `/airports/${a.ident}`, title: a.name, sub: [a.ident, a.municipality, a.iso_country].filter(Boolean).join(", ") })),
        ...(flights.data ?? []).map((f) => ({
          to: `/flights/${f.id}`,
          title: f.callsign || f.flight_number || "Flight",
          sub: `${f.departure_icao ?? "?"} to ${f.arrival_icao ?? "?"}, ${new Date(f.started_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`,
        })),
        ...(pilots.data ?? []).map((p) => ({ to: `/pilots/${p.username}`, title: p.display_name || p.username, sub: "Pilot" })),
      ]);
    }, 220);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [q]);
  return found;
}

/** Everything by name: screens, settings, airports, flights and pilots. Ctrl+K. */
function Search({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const found = useFound(q);
  const navigate = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const results = useMemo<Result[]>(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const screens = SCREENS.filter((s) => (words.length ? words.every((w) => `${s.title} ${s.where} ${s.words}`.toLowerCase().includes(w)) : !s.to.startsWith("/settings/")));
    return [...screens.slice(0, words.length ? 5 : 12).map((s) => ({ to: s.to, title: s.title, sub: s.where })), ...found];
  }, [q, found]);
  useEffect(() => setAt(0), [q]);
  useEffect(() => {
    // In braces: it gives back a promise, and an effect may not.
    list.current?.children[at]?.scrollIntoView({ block: "nearest" });
  }, [at]);
  useEffect(() => {
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose();
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [onClose]);
  const go = (r: Result | undefined) => {
    if (!r) return;
    onClose();
    navigate(r.to);
  };
  return (
    <div ref={box} className="bar-search" role="dialog" aria-label="Search">
      <label>
        <SearchIcon width={18} height={18} />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "Enter") go(results[at]);
            else if (e.key === "ArrowDown") setAt((i) => Math.min(results.length - 1, i + 1));
            else if (e.key === "ArrowUp") setAt((i) => Math.max(0, i - 1));
            else return;
            e.preventDefault();
          }}
          placeholder="An airport, flight, pilot or setting"
          aria-label="Search"
          role="combobox"
          aria-expanded
          aria-controls="bar-found"
          aria-activedescendant={results[at] ? `bar-found-${at}` : undefined}
        />
      </label>
      {results.length > 0 ? (
        <ul ref={list} id="bar-found" role="listbox" aria-label="Results" className="scroll-thin">
          {results.map((r, i) => (
            <li key={r.to} id={`bar-found-${i}`} role="option" aria-selected={i === at} onMouseMove={() => i !== at && setAt(i)} onClick={() => go(r)}>
              <span className="truncate">{r.title}</span>
              <span className="truncate text-[12px] text-muted">{r.sub}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-5 pb-4 text-[13px] text-muted">Nothing found for “{q.trim()}”.</p>
      )}
    </div>
  );
}

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 5_000);
    return () => clearInterval(t);
  }, []);
  const utc = getPrefs().time === "utc";
  const text = now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", ...(utc ? { timeZone: "UTC" } : {}) });
  return (
    <span className="tabular text-[13px] max-lg:hidden" title={utc ? "The time in UTC" : "The time on this PC"}>
      {text} {utc && <span className="text-muted">UTC</span>}
    </span>
  );
}

/** What is going on: the flight on its line, the flight being prepared, or the simulator that is ready. */
function Now({ status }: { status: TrackerStatus | null }) {
  const preparing = usePreparing();
  const flight = status?.flight;
  if (flight) {
    const total = flight.plan?.distanceNm ?? null;
    const flown = flight.summary?.distanceNm ?? 0;
    const [s, x, plan] = [flight.summary, flight.sample, flight.plan];
    const landed = Boolean(s?.landingAt);
    const share = landed ? 1 : total ? Math.min(0.97, flown / total) : 0.5;
    // The same estimate as in the panel of the flight (BlockTimes).
    const remainingNm = x && plan?.path?.length ? remainingAlongPath(plan.path, x.latitude, x.longitude) : total != null ? Math.max(0, total - flown) : null;
    const est =
      s && !landed
        ? estimateArrival({ schedOut: null, schedIn: null, blockOff: s.blockOffAt, takeoff: s.takeoffAt, landing: s.landingAt, blockOn: s.blockOnAt, live: true, remainingNm, groundSpeedKt: x?.groundSpeedKt, now: Date.now() })
        : null;
    const togo = est ? Math.max(0, (est.at - Date.now()) / 60_000) : null;
    return (
      <Link to="/" className="bar-flight" aria-label="Your current flight" title={flight.pausedAt ? "Paused: waiting for the simulator" : "Your current flight"}>
        <span className="code">{flight.departure ?? "····"}</span>
        <span className="bar-way" style={{ "--flown": share } as React.CSSProperties}>
          <PlaneSolid width={15} height={15} />
        </span>
        <span className="code">{flight.arrival ?? flight.plan?.destination ?? "····"}</span>
        <span className="tabular text-muted max-xl:hidden">{flight.pausedAt ? "Paused" : landed ? "Landed" : togo ? `${formatDuration(togo)} to go` : null}</span>
      </Link>
    );
  }
  if (preparing)
    return (
      <Link to="/fly" className="bar-flight">
        {preparing.step === "ready" ? `Ready at ${preparing.airport}` : preparing.step === "failed" ? "Flight not ready" : `Preparing ${preparing.airport}`}
      </Link>
    );
  if (!status?.sim) return null;
  return (
    <span className="flex items-center gap-2 text-[13px] text-muted max-lg:hidden" title={status.simDescription ?? undefined}>
      <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden />
      {status.sim === "xplane" ? "X-Plane" : status.sim === "replay" ? "Demo" : "MSFS"} connected
    </span>
  );
}

function WindowButtons() {
  if (!hasTracker) return null;
  const w = getCurrentWindow();
  const cls = "grid h-full w-11 place-items-center text-muted hover:bg-panel-2 hover:text-text";
  return (
    <div className="flex self-stretch">
      <button className={cls} onClick={() => void w.minimize()} aria-label="Minimize">
        <svg width="10" height="10"><path d="M0 5h10" stroke="currentColor" /></svg>
      </button>
      <button className={cls} onClick={() => void w.toggleMaximize()} aria-label="Maximize">
        <svg width="10" height="10"><rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor" /></svg>
      </button>
      <button className={`${cls} hover:!bg-bad/80 hover:!text-white`} onClick={() => void w.close()} aria-label="Close">
        <svg width="10" height="10"><path d="M0 0l10 10M10 0 0 10" stroke="currentColor" /></svg>
      </button>
    </div>
  );
}

/**
 * The only bar of the app: where you can go, in words, and what is going on.
 * The place you are at is marked as on an airport: a lit plate on a dark sign.
 */
export function TitleBar({ status }: { status: TrackerStatus | null }) {
  const { profile, session } = useAuth();
  const { pathname } = useLocation();
  const [search, setSearch] = useState(false);
  const here = placeOf(pathname);
  useEffect(() => {
    if (!session) return;
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearch((s) => !s);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [session]);
  const settings = pathname.startsWith("/settings");
  return (
    <header data-tauri-drag-region className="frame app-bar">
      <Link to="/" aria-label="Kronos Flight" title="Kronos Flight" className="press grid h-full w-14 shrink-0 place-items-center">
        <Logo className="h-7 w-7" />
      </Link>
      {session && (
        <nav className="bar-places" aria-label="Main">
          {PLACES.map((p) => (
            <Link key={p.label} to={p.screens[0].to} aria-current={p === here ? "page" : undefined}>
              {p.label}
            </Link>
          ))}
        </nav>
      )}
      <div data-tauri-drag-region className="h-full min-w-2 flex-1" />
      {session && (
        <div className="flex items-center gap-4 pr-2">
          <Now status={status} />
          {status && status.pendingUploads > 3 && (
            <span className="text-[12px] text-warn max-lg:hidden" title="Kept on this PC until there is a connection">
              {status.pendingUploads} waiting to upload
            </span>
          )}
          <Clock />
          <div className="flex items-center">
            <button className="bar-button" onClick={() => setSearch(true)} aria-label="Search" title="Search (Ctrl+K)" aria-expanded={search}>
              <SearchIcon width={18} height={18} />
            </button>
            <Link to="/settings" className="bar-button" aria-label="Settings" title="Settings" aria-current={settings ? "page" : undefined}>
              <SettingsIcon width={18} height={18} />
            </Link>
            {profile && (
              <Link to={`/pilots/${profile.username}`} className="ml-1 max-w-[14ch] truncate rounded-lg px-2 py-1 text-[13px] text-muted hover:text-text max-md:hidden" title="Your profile">
                {profile.display_name || profile.username}
              </Link>
            )}
          </div>
        </div>
      )}
      <WindowButtons />
      {search && <Search onClose={() => setSearch(false)} />}
    </header>
  );
}
