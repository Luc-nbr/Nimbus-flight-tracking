import type { Map as MlMap, SkySpecification } from "maplibre-gl";
import { useEffect } from "react";
import { subsolarPoint, sunAltitude } from "../lib/sun";

/**
 * The 3D view as seen from space: stars behind the globe, the atmosphere's
 * glow around it, and when zooming in through the atmosphere (zoom 4.5 to 7)
 * the sky turns blue, deep blue at night, with a glow at sunrise and sunset,
 * after the sun where the camera looks.
 */

const SIZE = 1024;
let stars: string | null = null;

/** A starfield, made once: many faint stars, a few bright ones, a hazy band of the Milky Way. */
function starfield(): string {
  if (stars) return stars;
  const c = document.createElement("canvas");
  c.width = c.height = SIZE;
  const g = c.getContext("2d")!;
  g.fillStyle = "#03040a";
  g.fillRect(0, 0, SIZE, SIZE);
  // Seeded, so the sky is the same every time.
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  // Milky Way: soft blobs along a diagonal band.
  for (let i = 0; i < 260; i++) {
    const t = rnd();
    const x = t * SIZE;
    const y = SIZE * 0.25 + t * SIZE * 0.5 + (rnd() - 0.5) * 140;
    const r = 30 + rnd() * 90;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(150,160,200,${0.025 + rnd() * 0.03})`);
    grad.addColorStop(1, "rgba(150,160,200,0)");
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // Stars, most of them faint; slightly blue or warm.
  const tints = ["255,255,255", "200,215,255", "255,236,210", "235,240,255"];
  for (let i = 0; i < 1600; i++) {
    const x = rnd() * SIZE;
    const y = rnd() * SIZE;
    const m = rnd() ** 6; // brightness: few bright stars
    const r = 0.35 + m * 1.4;
    const a = 0.25 + m * 0.75;
    const tint = tints[Math.floor(rnd() * tints.length)];
    if (m > 0.35) {
      const glow = g.createRadialGradient(x, y, 0, x, y, r * 5);
      glow.addColorStop(0, `rgba(${tint},${a * 0.35})`);
      glow.addColorStop(1, `rgba(${tint},0)`);
      g.fillStyle = glow;
      g.fillRect(x - r * 5, y - r * 5, r * 10, r * 10);
    }
    g.fillStyle = `rgba(${tint},${a})`;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  stars = c.toDataURL("image/png");
  return stars;
}

type Rgb = [number, number, number];
const hex = (s: string): Rgb => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16)) as Rgb;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => a.map((v, i) => Math.round(v + (b[i] - v) * t)) as Rgb;
const css = (c: Rgb) => `rgb(${c[0]},${c[1]},${c[2]})`;
const clamp = (v: number) => Math.max(0, Math.min(1, v));

const DAY = { sky: hex("#2c6cc4"), horizon: hex("#a9cdf2"), fog: hex("#7f9fc4") };
const NIGHT = { sky: hex("#050914"), horizon: hex("#17233d"), fog: hex("#111827") };
const DUSK = hex("#f08a4b");

/** The sky for the sun's altitude (degrees) where the camera looks. */
export function skyFor(sunAlt: number): SkySpecification {
  const day = clamp((sunAlt + 8) / 14); // night below -8°, full day from 6°
  const glow = clamp(1 - Math.abs(sunAlt - 1) / 7) * 0.55; // sunrise and sunset
  const sky = mix(NIGHT.sky, DAY.sky, day);
  const horizon = mix(mix(NIGHT.horizon, DAY.horizon, day), DUSK, glow);
  const fog = mix(NIGHT.fog, DAY.fog, day);
  const clear = "rgba(0,0,0,0)";
  // Seen from space the sky is clear (the stars show); entering the atmosphere it fills in.
  const through = (c: Rgb) => ["interpolate", ["linear"], ["zoom"], 4.5, clear, 7, css(c)] as unknown as string;
  return {
    "sky-color": through(sky),
    "horizon-color": through(horizon),
    "fog-color": css(fog),
    "sky-horizon-blend": 0.7,
    "horizon-fog-blend": 0.5,
    "fog-ground-blend": 0.85,
    "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 5, 1, 7, 0] as unknown as number,
  };
}

/** Stars behind the map and the sky after the sun, while `on` (the 3D view). */
export function useSpace(map: MlMap | null, on: boolean) {
  useEffect(() => {
    if (!map || !on) return;
    const el = map.getContainer();
    el.style.backgroundImage = `url(${starfield()})`;
    el.style.backgroundSize = `${SIZE}px ${SIZE}px`;
    el.style.backgroundColor = "#03040a";
    // The stars turn with the camera, slowly, like a far-away sky.
    const drift = () => {
      const c = map.getCenter();
      const x = -((c.lng + map.getBearing()) / 360) * SIZE * 2;
      const y = (c.lat / 180) * SIZE + map.getPitch() * 6;
      el.style.backgroundPosition = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
    };
    let last = "";
    const sky = () => {
      const c = map.getCenter();
      const alt = Math.round(sunAltitude(c.lat, c.lng, subsolarPoint(Date.now())));
      const key = String(alt);
      if (key === last) return;
      last = key;
      map.setSky(skyFor(alt));
    };
    drift();
    sky();
    map.on("move", drift);
    map.on("moveend", sky);
    const timer = setInterval(sky, 60_000);
    return () => {
      map.off("move", drift);
      map.off("moveend", sky);
      clearInterval(timer);
      el.style.backgroundImage = "";
      el.style.backgroundColor = "";
      el.style.backgroundPosition = "";
    };
  }, [map, on]);
}
