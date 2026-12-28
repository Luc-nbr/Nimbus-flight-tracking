import type { Map as MlMap } from "maplibre-gl";
import { useEffect, useRef, type RefObject } from "react";
import { altScale } from "../lib/map";
import { prefersReducedMotion } from "../lib/prefs";
import type { SimSample } from "../lib/tracker";
import type { Position } from "../lib/types";
import type { FlightPathLayer } from "./FlightPath3D";

/** Goes with every camera move made here, so that what listens to the pilot's own moves can tell. */
export const FLY_ALONG = { flyAlong: true };
export const isFlyAlong = (e: unknown) => Boolean((e as { flyAlong?: boolean } | undefined)?.flyAlong);

/** The tilt behind the aircraft in the 3D view. */
const PITCH = 66;
/** At most this often a new picture: smooth, and the simulator needs the graphics card more. */
const FRAME_MS = 30;
/** How long the camera takes to reach the aircraft. */
const ARRIVE_MS = 2400;

/**
 * In a replay: room for the path around the aircraft. Not below 12: there the
 * map turns into the globe, and draws the aircraft above the middle.
 */
const CHASE_ZOOM = 12.1;

const FT = 0.3048;
const RAD = Math.PI / 180;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
/** From -180 to 180: the short way round. */
const turn = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Close on the ground, with more room around the aircraft the higher it flies. */
const closeUp = (aglFt: number, tilted: boolean) => {
  const high = clamp(Math.log10(Math.max(aglFt, 100) / 100) / 2.5);
  return tilted ? mix(16, 14, high) : mix(15.5, 12, high);
};

interface State {
  lon: number;
  lat: number;
  altFt: number;
  aglFt: number;
  heading: number;
}
interface Report extends State {
  time: number;
  /** When it came in, on the clock of this window. */
  at: number;
  /** Change a second. */
  speed: State;
}
const STILL: State = { lon: 0, lat: 0, altFt: 0, aglFt: 0, heading: 0 };

function report(s: SimSample, prev: Report | null): Report {
  const now: State = { lon: s.longitude, lat: s.latitude, altFt: s.altitudeFt, aglFt: s.altitudeAglFt, heading: s.headingDeg };
  const seconds = prev ? (s.time - prev.time) / 1000 : 0;
  let speed = STILL;
  if (prev && seconds > 0.1 && seconds < 4) {
    speed = {
      lon: turn(now.lon - prev.lon) / seconds,
      lat: (now.lat - prev.lat) / seconds,
      altFt: (now.altFt - prev.altFt) / seconds,
      aglFt: (now.aglFt - prev.aglFt) / seconds,
      heading: turn(now.heading - prev.heading) / seconds,
    };
    // Moved to another place: that is no speed.
    if (Math.hypot(speed.lat, speed.lon * Math.cos(now.lat * RAD)) > 0.05) speed = STILL;
  }
  return { ...now, time: s.time, at: performance.now(), speed };
}

/**
 * The camera of the map as a wingman: it goes to the aircraft, zooms in, and
 * then stays with it, turned the way it flies. The simulator reports twice a
 * second; in between the aircraft moves on by its own speed. Zooming and
 * tilting stay the pilot's. Letting go leaves the camera where it is.
 *
 * Not with map.easeTo: that leaves out the altitude, and an aircraft at 11 km
 * is then far outside a picture that is zoomed in on the ground below it.
 */
export function useFlyAlong(map: MlMap | null, sample: SimSample | null, on: boolean, press: number, tilted: boolean, layer: RefObject<FlightPathLayer | null>) {
  const last = useRef<Report | null>(null);
  useEffect(() => {
    if (sample && Number.isFinite(sample.latitude) && Number.isFinite(sample.longitude)) last.current = report(sample, last.current);
  }, [sample]);

  useEffect(() => {
    if (!map || !on) return;
    const from = { ...map.getCenter(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
    let arriving: number | null = null;
    let shown: State | null = null;
    /** Metres above sea level of what is in the middle of the picture. */
    let height = map.getCenterElevation();
    let then = 0;
    let request = 0;

    const frame = (now: number) => {
      request = requestAnimationFrame(frame);
      const dt = (now - then) / 1000;
      if (dt * 1000 < FRAME_MS - 2) return;
      then = now;
      const r = last.current;
      if (!r) return;
      // Where it is by now. No report for a while (paused): where it was.
      const age = (now - r.at) / 1000;
      const ahead = age < 1.5 ? clamp(age) : 0;
      const at = (k: keyof State) => r[k] + r.speed[k] * ahead;
      const fresh = !shown || dt > 1 || Math.abs(shown.lat - r.lat) > 0.05 || Math.abs(turn(shown.lon - r.lon)) > 0.2;
      if (fresh) shown = { lon: at("lon"), lat: at("lat"), altFt: at("altFt"), aglFt: at("aglFt"), heading: at("heading") };
      else {
        // On at its own speed, and what that was off by goes away unseen.
        const fix = 1 - Math.exp(-dt / 0.35);
        for (const k of ["lon", "lat", "altFt", "aglFt", "heading"] as const) {
          const next: number = shown![k] + (age < 1.5 ? r.speed[k] * dt : 0);
          const off = at(k) - next;
          shown![k] = next + (k === "lon" || k === "heading" ? turn(off) : off) * fix;
        }
      }
      const s = shown!;

      arriving ??= now;
      const t = prefersReducedMotion() ? 1 : clamp((now - arriving) / ARRIVE_MS);
      const e = smooth(t);
      const target = { zoom: closeUp(r.aglFt, tilted), pitch: tilted ? PITCH : 0 };
      let zoom = map.getZoom();
      if (from) {
        // Far away and already close to the ground: up first, over there, and down again.
        const apart = Math.max(Math.hypot(s.lat - from.lat, turn(s.lon - from.lng)), 1e-4);
        const see = Math.log2(360 / apart) + 0.5;
        const dip = Math.max(0, Math.min(from.zoom, target.zoom) - see);
        if (arriving !== Infinity) zoom = mix(from.zoom, target.zoom, e * e) - dip * Math.sin(Math.PI * t);
      }

      // On the ground of the relief, which is drawn higher than it is.
      const relief = tilted ? (map.queryTerrainElevation([s.lon, s.lat]) ?? 0) : 0;
      const scale = altScale(zoom);
      const metres = tilted ? Math.max(0, s.altFt * FT * scale, relief + Math.max(0, s.aglFt) * FT) : 0;
      layer.current?.setLive({ lon: s.lon, lat: s.lat, alt: metres / FT / scale, heading: s.heading });

      if (arriving !== Infinity) {
        const over = smooth(clamp(t / 0.7));
        height = mix(height, metres, t === 1 ? 1 : e);
        map.jumpTo(
          {
            center: [from.lng + turn(s.lon - from.lng) * over, mix(from.lat, s.lat, over)],
            zoom,
            pitch: mix(from.pitch, target.pitch, e),
            bearing: from.bearing + turn(s.heading - from.bearing) * e,
            elevation: height,
          },
          FLY_ALONG,
        );
        if (t === 1) arriving = Infinity;
        return;
      }
      // The pilot zooms, tilts or looks around: the camera waits for that.
      if (map.isZooming() || map.dragRotate.isActive() || map.touchZoomRotate.isActive()) return;
      const c = map.getCenter();
      const behind = turn(s.heading - map.getBearing());
      height += (metres - height) * (1 - Math.exp(-dt / 0.2));
      if (Math.abs(metres - height) < 0.2) height = metres;
      const still = Math.abs(c.lat - s.lat) < 1e-7 && Math.abs(turn(c.lng - s.lon)) < 1e-7 && Math.abs(behind) < 0.02 && Math.abs(map.getCenterElevation() - height) < 0.2;
      if (still) return;
      map.jumpTo({ center: [s.lon, s.lat], bearing: map.getBearing() + behind * (1 - Math.exp(-dt / 0.6)), elevation: height }, FLY_ALONG);
    };
    request = requestAnimationFrame(frame);
    const live = layer.current;
    return () => {
      cancelAnimationFrame(request);
      live?.setLive(null);
      layer.current?.setLive(null);
      backToGround(map);
    };
  }, [map, on, press, tilted, layer]);
}

/**
 * The same behind an aircraft in a replay, which moves from one recorded
 * position to the next. Zooming and tilting stay the pilot's.
 */
export function useChase3D(map: MlMap | null, at: Position | undefined, on: boolean) {
  const goal = useRef(at);
  goal.current = at;
  const ready = Boolean(at);
  useEffect(() => {
    if (!map || !on || !ready) return;
    const from = { ...map.getCenter(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() };
    let height = map.getCenterElevation();
    let begin: number | null = null;
    let arrived = false;
    let then = 0;
    let request = 0;
    const frame = (now: number) => {
      request = requestAnimationFrame(frame);
      const dt = (now - then) / 1000;
      if (dt * 1000 < FRAME_MS - 2) return;
      then = now;
      const p = goal.current;
      if (!p) return;
      // The pilot zooms, tilts or looks around: the camera waits for that.
      if (arrived && (map.isZooming() || map.dragRotate.isActive() || map.touchZoomRotate.isActive())) return;
      begin ??= now;
      const t = prefersReducedMotion() ? 1 : clamp((now - begin) / ARRIVE_MS);
      const e = smooth(t);
      const zoom = arrived ? map.getZoom() : mix(from.zoom, CHASE_ZOOM, e * e);
      const relief = map.queryTerrainElevation([p.longitude, p.latitude]) ?? 0;
      const metres = Math.max(p.altitude_ft * FT * altScale(zoom), relief + Math.max(0, p.altitude_agl_ft ?? 0) * FT);
      const heading = p.heading_deg ?? map.getBearing();
      if (!arrived) {
        const over = smooth(clamp(t / 0.6));
        height = mix(height, metres, e);
        map.jumpTo(
          {
            center: [from.lng + turn(p.longitude - from.lng) * over, mix(from.lat, p.latitude, over)],
            zoom,
            pitch: mix(from.pitch, PITCH, e),
            bearing: from.bearing + turn(heading - from.bearing) * e,
            elevation: height,
          },
          FLY_ALONG,
        );
        arrived = t === 1;
        return;
      }
      const c = map.getCenter();
      const [north, east, behind] = [p.latitude - c.lat, turn(p.longitude - c.lng), turn(heading - map.getBearing())];
      if (Math.abs(north) < 1e-6 && Math.abs(east) < 1e-6 && Math.abs(behind) < 0.02 && Math.abs(metres - map.getCenterElevation()) < 0.5) return;
      // A fast replay: never so far behind that the aircraft leaves the picture.
      const cos = Math.max(0.05, Math.cos(p.latitude * RAD));
      const px = (Math.hypot(north, east * cos) * 512 * 2 ** zoom) / (360 * cos);
      const step = Math.max(1 - Math.exp(-dt / 0.12), px > 30 ? 1 - 30 / px : 0);
      height += (metres - height) * step;
      map.jumpTo({ center: [c.lng + east * step, c.lat + north * step], bearing: map.getBearing() + behind * (1 - Math.exp(-dt / 0.4)), elevation: height }, FLY_ALONG);
    };
    request = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(request);
      backToGround(map);
    };
  }, [map, on, ready]);
}

/**
 * The middle of the picture from the aircraft to the ground behind it, with
 * the camera staying where it is: from there the map moves as always.
 */
export function backToGround(map: MlMap) {
  const height = map.getCenterElevation();
  if (height < 1) return;
  const pitch = Math.min(map.getPitch(), 75) * RAD;
  const bearing = map.getBearing() * RAD;
  const { lat, lng } = map.getCenter();
  const zoom = map.getZoom();
  // From the camera to the middle of the picture, in metres.
  const distance = ((map.getContainer().clientHeight / 2 / Math.tan((map.getVerticalFieldOfView() * RAD) / 2)) * 40_075_017 * Math.cos(lat * RAD)) / (512 * 2 ** zoom);
  const further = height / Math.cos(pitch);
  const north = (further * Math.sin(pitch) * Math.cos(bearing)) / 111_320;
  const east = (further * Math.sin(pitch) * Math.sin(bearing)) / (111_320 * Math.max(0.05, Math.cos(lat * RAD)));
  map.jumpTo({ center: [lng + east, clamp(lat + north, -85, 85)], zoom: zoom - Math.log2((distance + further) / distance), elevation: 0 }, FLY_ALONG);
}
