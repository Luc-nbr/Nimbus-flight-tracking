import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { SearchIcon } from "../components/icons";
import { Logo, Wordmark } from "../components/Logo";
import { useAuth } from "../lib/auth";
import { supabase } from "../lib/supabase";
import { hasTracker, type TrackerStatus } from "../lib/tracker";
import { getPrefs } from "../lib/prefs";

type Result = { kind: "airport" | "pilot" | "flight"; id: string; title: string; sub: string };

function useUtcClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 10_000);
    return () => clearInterval(t);
  }, []);
  const utc = getPrefs().time === "utc";
  const [h, m] = utc ? [now.getUTCHours(), now.getUTCMinutes()] : [now.getHours(), now.getMinutes()];
  return { text: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`, utc };
}

function Search() {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const term = q.trim().replace(/[%,()]/g, "");
    if (term.length < 2) {
      setResults([]);
      return;
    }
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
        supabase.from("profiles").select("username, display_name").ilike("username", `%${term}%`).limit(4),
        supabase
          .from("flights")
          .select("id, callsign, flight_number, departure_icao, arrival_icao, started_at")
          .or(`callsign.ilike.%${term}%,flight_number.ilike.%${term}%`)
          .order("started_at", { ascending: false })
          .limit(4),
      ]);
      setResults([
        ...(airports.data ?? []).map((a) => ({ kind: "airport" as const, id: a.ident, title: `${a.ident} · ${a.name}`, sub: [a.municipality, a.iso_country].filter(Boolean).join(", ") })),
        ...(pilots.data ?? []).map((p) => ({ kind: "pilot" as const, id: p.username, title: p.display_name || p.username, sub: `@${p.username}` })),
        ...(flights.data ?? []).map((f) => ({
          kind: "flight" as const,
          id: f.id,
          title: f.callsign || f.flight_number || "Flight",
          sub: `${f.departure_icao ?? "????"} → ${f.arrival_icao ?? "…"} · ${new Date(f.started_at).toLocaleDateString("en-GB")}`,
        })),
      ]);
      setOpen(true);
    }, 220);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, []);

  const go = (r: Result) => {
    setOpen(false);
    setQ("");
    if (r.kind === "airport") navigate(`/airports/${r.id}`);
    if (r.kind === "pilot") navigate(`/pilots/${r.id}`);
    if (r.kind === "flight") navigate(`/flights/${r.id}`);
  };

  return (
    <div ref={box} className="relative w-full max-w-[500px]">
      <SearchIcon width={15} height={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" />
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onFocus={() => results.length && setOpen(true)}
        onKeyDown={(e) => e.key === "Enter" && results[0] && go(results[0])}
        placeholder="Search for airports, flights or pilots"
        className="h-8 w-full rounded-full border border-transparent bg-panel-3 pl-9 pr-4 text-[12.5px] placeholder:text-muted/80 focus:border-accent focus:outline-none"
      />
      {open && results.length > 0 && (
        <ul className="pop-enter lift absolute left-0 right-0 top-10 z-50 overflow-hidden rounded-xl border border-line bg-panel p-1">
          {results.map((r) => (
            <li key={`${r.kind}-${r.id}`}>
              <button onClick={() => go(r)} className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-panel-3">
                <span className="label w-14 shrink-0">{r.kind}</span>
                <span className="min-w-0">
                  <span className="block truncate text-body">{r.title}</span>
                  <span className="block truncate text-micro text-muted">{r.sub}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function WindowButtons() {
  if (!hasTracker) return null;
  const w = getCurrentWindow();
  const cls = "icon-pop grid h-10 w-11 place-items-center text-muted hover:bg-panel-2 hover:text-text";
  return (
    <div className="flex">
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

export function TitleBar({ status }: { status: TrackerStatus | null }) {
  const clock = useUtcClock();
  const { profile } = useAuth();
  const connected = Boolean(status?.sim);
  return (
    <header data-tauri-drag-region className="frame relative z-30 flex h-12 shrink-0 items-center gap-4 bg-bg pl-4">
      <Link to="/" className="flex items-center gap-2" title={connected ? status?.simDescription ?? "" : "No simulator connected"}>
        <Logo className="h-6 w-6" />
        <Wordmark />
        {hasTracker ? (
          <span className={`ml-1 flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${connected ? "bg-accent text-accent-ink" : "bg-panel-3 text-muted"}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${connected ? "bg-[#161616]" : "bg-muted/60"}`} aria-hidden />
            {connected ? "Sim connected" : "No sim"}
          </span>
        ) : (
          <span className="ml-1 rounded-full bg-panel-3 px-2.5 py-0.5 text-[11px] text-muted">Web</span>
        )}
      </Link>
      <div data-tauri-drag-region className="flex flex-1 justify-center max-md:hidden">
        <Search />
      </div>
      <div className="flex items-center gap-3 text-body max-md:ml-auto max-md:pr-3">
        {status && status.pendingUploads > 3 && (
          <span className="text-micro text-warn" title="Waiting to upload">
            ↑ {status.pendingUploads}
          </span>
        )}
        <span className="tabular text-body text-muted max-md:hidden">
          {clock.text}
          {clock.utc && "Z"}
        </span>
        {profile && (
          <Link
            to={`/pilots/${profile.username}`}
            className="display grid h-8 w-8 place-items-center rounded-full bg-lavender text-[13px] uppercase text-[#161616] ring-2 ring-transparent hover:ring-accent"
            title={profile.username}
          >
            {profile.username.slice(0, 1)}
          </Link>
        )}
      </div>
      <WindowButtons />
    </header>
  );
}
