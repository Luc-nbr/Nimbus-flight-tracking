import { invoke } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { atisFacts } from "../lib/atis";
import { useNetworkFeed } from "../lib/networks";
import { palette } from "../lib/palette";
import { findRunway, loadRunways, type Runway, type RunwayInUse } from "../lib/runways";
import { hasTracker } from "../lib/tracker";
import { airportsIn } from "./AirportsLayer";
import { useMapInstance } from "./MapProvider";
import { isFlyAlong } from "./useFlyAlong";
import { offsetPoint, threshold } from "./RunwayLights";
import { useGeoJsonLayer } from "./useGeoJsonLayer";

/** From this zoom the runways in use show at every airport in view. */
export const ACTIVE_RUNWAY_ZOOM = 10;
const LABEL_FONT = ["Noto Sans Regular"];
const FT = 0.3048;
const NM = 1852;

interface Wind {
  icao: string;
  dir: number | null;
  speed: number;
  gust: number | null;
}

type Role = "arr" | "dep" | "both" | "use" | "calm";
interface Active {
  icao: string;
  rwy: RunwayInUse;
  role: Role;
  /** Second label line: where it comes from. */
  note: string;
}

// The wind per airport, kept 15 minutes (METARs come twice an hour).
const WIND_MS = 15 * 60_000;
const winds = new Map<string, { at: number; wind: Wind | null }>();
async function loadWinds(icaos: string[]): Promise<void> {
  const now = Date.now();
  const need = icaos.filter((i) => (winds.get(i)?.at ?? 0) < now - WIND_MS);
  if (!need.length || !hasTracker) return;
  for (const i of need) winds.set(i, { at: now, wind: winds.get(i)?.wind ?? null });
  try {
    const got = await invoke<Wind[]>("airport_winds", { icaos: need });
    for (const w of got) winds.set(w.icao, { at: now, wind: w });
  } catch {
    for (const i of need) winds.delete(i);
  }
}

const angle = (a: number, b: number) => ((a - b + 540) % 360) - 180;
const pad3 = (n: number) => String(Math.round(n) % 360 || 360).padStart(3, "0");

/**
 * The runways a controller would use in this wind: the most headwind, with
 * parallels and runways in nearly the same direction alongside; calm or
 * variable: the longest runway, either way.
 */
export function byWind(icao: string, runways: Runway[], w: Wind): Active[] {
  const longest = Math.max(...runways.map((r) => r.lengthFt ?? 0));
  const usable = runways.filter((r) => !longest || (r.lengthFt ?? 0) >= longest * 0.5);
  const windNote = w.dir == null ? `VRB ${Math.round(w.speed)} kt` : `${pad3(w.dir)}° ${Math.round(w.speed)}${w.gust ? `G${Math.round(w.gust)}` : ""} kt`;
  if (w.dir == null || w.speed < 3) {
    const r = usable.sort((a, b) => (b.lengthFt ?? 0) - (a.lengthFt ?? 0))[0];
    return r ? [{ icao, rwy: { end: r.ends[0], far: r.ends[1], widthFt: r.widthFt }, role: "calm", note: `${windNote}, METAR` }] : [];
  }
  const dir = w.dir;
  const options = usable.map((r) => {
    const [a, b] = r.ends;
    const head = (e: typeof a) => w.speed * Math.cos((angle(dir, e.heading) * Math.PI) / 180);
    const [end, far] = head(a) >= head(b) ? [a, b] : [b, a];
    return { r, end, far, head: head(end), cross: Math.abs(w.speed * Math.sin((angle(dir, end.heading) * Math.PI) / 180)) };
  });
  const top = options.reduce((a, o) => (o.head > a.head ? o : a), options[0]);
  if (!top) return [];
  // The best runway, plus those within 25° of it (parallels, near-parallels).
  const chosen = options.filter((o) => o === top || (Math.abs(angle(o.end.heading, top.end.heading)) <= 25 && o.cross <= 25));
  return chosen.map((o) => ({ icao, rwy: { end: o.end, far: o.far, widthFt: o.r.widthFt }, role: "use" as const, note: `${windNote}, METAR` }));
}

/** Runways named in an online ATIS. */
export function byAtis(icao: string, runways: Runway[], text: string, network: string): Active[] {
  const f = atisFacts(text);
  const idents = (s: string | null) => (s ? s.split(/,\s*/) : []);
  const arr = idents(f.arrival);
  const dep = idents(f.departure);
  const use = idents(f.inUse);
  const out: Active[] = [];
  const add = (ident: string, role: Role) => {
    const rwy = findRunway(runways, ident);
    if (rwy && !out.some((o) => o.rwy.end.ident === rwy.end.ident)) out.push({ icao, rwy, role, note: `${network} ATIS` });
  };
  for (const r of arr) add(r, dep.includes(r) ? "both" : "arr");
  for (const r of dep) add(r, "dep");
  for (const r of use) add(r, "use");
  return out;
}

type AtisMap = Map<string, { text: string; network: string }>;

/** Online ATIS texts by airport ("JFK_ATIS" counts for KJFK). */
function atisIndex(stations: { callsign: string; lines: string[] }[], network: string, into: AtisMap) {
  for (const s of stations) {
    if (!/_ATIS$/i.test(s.callsign) || !s.lines.length) continue;
    const pre = s.callsign.split("_")[0].toUpperCase();
    const keys = pre.length === 3 ? [pre, `K${pre}`] : [pre];
    for (const k of keys) {
      const have = into.get(k);
      into.set(k, { text: `${have ? `${have.text}. ` : ""}${s.lines.join(" ")}`, network });
    }
  }
}

const vatsimAtis = (j: never): AtisMap => {
  const m: AtisMap = new Map();
  const list = ((j as { atis?: { callsign: string; text_atis?: string[] | null }[] }).atis ?? []).map((s) => ({ callsign: s.callsign, lines: s.text_atis ?? [] }));
  atisIndex(list, "VATSIM", m);
  return m;
};
const ivaoAtis = (j: never): AtisMap => {
  const m: AtisMap = new Map();
  const atcs = (j as { clients?: { atcs?: { callsign: string; atis?: { lines?: string[] } | null }[] } }).clients?.atcs ?? [];
  atisIndex(atcs.map((s) => ({ callsign: s.callsign, lines: (s.atis?.lines ?? []).filter((l) => !/\.ivao\.aero\//i.test(l)) })), "IVAO", m);
  return m;
};

const ROLE_TEXT: Record<Role, string> = { arr: "ARR", dep: "DEP", both: "ARR + DEP", use: "IN USE", calm: "CALM" };

export function features(active: Active[]) {
  const polys = [];
  const lines = [];
  const labels = [];
  for (const a of active) {
    const { end, far } = a.rwy;
    const width = Math.max(30, (a.rwy.widthFt ?? 148) * FT);
    const side = (end.heading + 90) % 360;
    const corner = (lat: number, lon: number, s: number) => offsetPoint(lat, lon, side, (s * width) / 2);
    polys.push({
      type: "Feature" as const,
      properties: { role: a.role },
      geometry: { type: "Polygon" as const, coordinates: [[corner(end.lat, end.lon, -1), corner(end.lat, end.lon, 1), corner(far.lat, far.lon, 1), corner(far.lat, far.lon, -1), corner(end.lat, end.lon, -1)]] },
    });
    const out = (end.heading + 180) % 360;
    // Landing: the final approach, 5 NM out to the threshold. Taking off: the climb-out past the far end.
    if (a.role !== "dep" && a.role !== "calm") {
      const thr = threshold(a.rwy);
      lines.push({ type: "Feature" as const, properties: { role: a.role, leg: "final" }, geometry: { type: "LineString" as const, coordinates: [offsetPoint(thr[1], thr[0], out, 5 * NM), thr] } });
    }
    if (a.role === "dep" || a.role === "both") {
      lines.push({ type: "Feature" as const, properties: { role: a.role, leg: "climb" }, geometry: { type: "LineString" as const, coordinates: [[far.lon, far.lat], offsetPoint(far.lat, far.lon, end.heading, 3 * NM)] } });
    }
    const ident = a.role === "calm" ? `${end.ident}/${far.ident}` : end.ident;
    const labelAt = a.role === "dep" ? [end.lon, end.lat] : offsetPoint(end.lat, end.lon, out, 1.6 * NM);
    labels.push({ type: "Feature" as const, properties: { role: a.role, label: `RWY ${ident} ${ROLE_TEXT[a.role]}\n${a.note}` }, geometry: { type: "Point" as const, coordinates: labelAt } });
  }
  const fc = <T,>(f: T[]) => ({ type: "FeatureCollection" as const, features: f });
  return { polys: fc(polys), lines: fc(lines), labels: fc(labels) };
}

const roleColor = () => ["match", ["get", "role"], "arr", palette.caution, "dep", palette.good, "both", palette.caution, "calm", palette.muted, palette.good] as unknown as string;

/**
 * Zoomed in on airports, the runways in use at each: from the online ATIS
 * (VATSIM, IVAO) when a controller has one up, else from the real wind in the
 * latest METAR (desktop app). Arrivals amber with the final approach, departures
 * green with the climb-out.
 */
export function ActiveRunwaysLayer() {
  const map = useMapInstance();
  const [icaos, setIcaos] = useState<string[]>([]);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!map) return;
    let last = 0;
    const update = (e?: unknown) => {
      // The camera flying along moves many times a second.
      if (isFlyAlong(e) && performance.now() - last < 1000) return;
      last = performance.now();
      if (map.getZoom() < ACTIVE_RUNWAY_ZOOM) {
        setIcaos((p) => (p.length ? [] : p));
        return;
      }
      const b = map.getBounds();
      const next = airportsIn(b.getWest(), b.getSouth(), b.getEast(), b.getNorth()).map((a) => a[0]).sort();
      setIcaos((p) => (p.join() === next.join() ? p : next));
    };
    update();
    map.on("moveend", update);
    return () => {
      map.off("moveend", update);
    };
  }, [map]);

  const on = icaos.length > 0;
  const runways = useQuery({ queryKey: ["runways-all"], queryFn: loadRunways, enabled: on, staleTime: Infinity, retry: 1 });
  const vatsim = useNetworkFeed("vatsim", on, useCallback(vatsimAtis, []), 60_000);
  const ivao = useNetworkFeed("ivao", on, useCallback(ivaoAtis, []), 60_000);

  // Winds for the airports in view, then every 15 minutes.
  useEffect(() => {
    if (!on) return;
    let live = true;
    const load = () => void loadWinds(icaos).then(() => live && setTick((t) => t + 1));
    load();
    const t = setInterval(load, WIND_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [icaos, on]);

  const data = useMemo(() => {
    const rw = runways.data;
    const active: Active[] = [];
    if (rw) {
      for (const icao of icaos) {
        const list = rw.get(icao);
        if (!list?.length) continue;
        const atis = vatsim.data?.get(icao) ?? ivao.data?.get(icao);
        const fromAtis = atis ? byAtis(icao, list, atis.text, atis.network) : [];
        if (fromAtis.length) active.push(...fromAtis);
        else {
          const w = winds.get(icao)?.wind;
          if (w) active.push(...byWind(icao, list, w));
        }
      }
    }
    return features(active);
    // tick: new winds arrived
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [icaos, runways.data, vatsim.data, ivao.data, tick]);

  useGeoJsonLayer("active-rwy", data.polys, [
    { id: "active-rwy-fill", type: "fill", minzoom: ACTIVE_RUNWAY_ZOOM - 0.5, paint: { "fill-color": roleColor(), "fill-opacity": 0.28 } },
    { id: "active-rwy-edge", type: "line", minzoom: ACTIVE_RUNWAY_ZOOM - 0.5, paint: { "line-color": roleColor(), "line-width": ["interpolate", ["linear"], ["zoom"], 10, 2.5, 14, 1.5], "line-opacity": 0.95 } },
  ]);
  useGeoJsonLayer("active-rwy-legs", data.lines, [
    {
      id: "active-rwy-legs",
      type: "line",
      minzoom: ACTIVE_RUNWAY_ZOOM - 0.5,
      layout: { "line-cap": "round" },
      paint: { "line-color": roleColor(), "line-width": 2, "line-opacity": 0.85, "line-dasharray": [2, 2] },
    },
  ]);
  useGeoJsonLayer("active-rwy-labels", data.labels, [
    {
      id: "active-rwy-labels",
      type: "symbol",
      minzoom: ACTIVE_RUNWAY_ZOOM - 0.5,
      layout: {
        "text-field": ["get", "label"],
        "text-font": LABEL_FONT,
        "text-size": 11,
        "text-line-height": 1.25,
        "text-padding": 2,
      },
      paint: { "text-color": roleColor(), "text-halo-color": palette.halo, "text-halo-width": 1.8 },
    },
  ]);
  return null;
}
