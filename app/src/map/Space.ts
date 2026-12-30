import type { Map as MlMap, SkySpecification } from "maplibre-gl";
import { useEffect } from "react";
import { subsolarPoint, sunAltitude } from "../lib/sun";
import { addGlobeGlow } from "./GlobeGlow";

/**
 * The 3D view as seen from space: stars behind the globe, a glow
 * around it (GlobeGlow.ts), and when zooming in through the atmosphere (zoom 4.5 to 7)
 * the sky turns blue, deep blue at night, with a glow at sunrise and sunset,
 * after the sun where the camera looks.
 */

/** The starfield tile, in CSS pixels; it repeats without a seam. */
const SIZE = 2048;
let stars: string | null = null;

/**
 * A starfield, made once at the screen's resolution: thousands of tiny faint
 * stars and a few brighter ones. A star near an edge is drawn again on the
 * other side, so the repeating tile has no seam.
 */
function starfield(): string {
  if (stars) return stars;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.round(SIZE * scale);
  const c = document.createElement("canvas");
  c.width = c.height = W;
  const g = c.getContext("2d")!;
  g.fillStyle = "#020309";
  g.fillRect(0, 0, W, W);
  // Seeded, so the sky is the same every time.
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  /** Draw at (x, y) and again across every edge it reaches, so the tile wraps. */
  const wrapped = (x: number, y: number, reach: number, draw: (x: number, y: number) => void) => {
    for (const dx of [-W, 0, W]) {
      for (const dy of [-W, 0, W]) {
        const px = x + dx;
        const py = y + dy;
        if (px + reach < 0 || px - reach > W || py + reach < 0 || py - reach > W) continue;
        draw(px, py);
      }
    }
  };

  // Stars: mostly tiny and faint, a few bright; slightly blue or warm.
  const tints = ["255,255,255", "205,218,255", "255,238,215", "240,244,255"];
  const count = Math.round(5200 * (SIZE / 2048) ** 2);
  for (let i = 0; i < count; i++) {
    const x = rnd() * W;
    const y = rnd() * W;
    const m = rnd() ** 9; // brightness: very few bright stars
    const r = (0.4 + m * 1.1) * scale;
    const a = 0.18 + m * 0.8;
    const tint = tints[Math.floor(rnd() * tints.length)];
    wrapped(x, y, r * 4, (px, py) => {
      if (m > 0.45) {
        const glow = g.createRadialGradient(px, py, 0, px, py, r * 4);
        glow.addColorStop(0, `rgba(${tint},${a * 0.22})`);
        glow.addColorStop(1, `rgba(${tint},0)`);
        g.fillStyle = glow;
        g.fillRect(px - r * 4, py - r * 4, r * 8, r * 8);
      }
      g.fillStyle = `rgba(${tint},${a})`;
      g.beginPath();
      g.arc(px, py, r, 0, Math.PI * 2);
      g.fill();
    });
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

/**
 * The sky for the sun's altitude (degrees) where the camera looks. MapLibre
 * adds its sunlit haze on top of the map: a fine glow on the dark views, but the
 * light chart would turn white. There the glow around the globe is enough.
 */
export function skyFor(sunAlt: number, light = false): SkySpecification {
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
    "atmosphere-blend": light ? 0 : ["interpolate", ["linear"], ["zoom"], 0, 1, 5, 1, 7, 0] as unknown as number,
  };
}

/** Stars behind the map and the sky after the sun, while `on` (the 3D view). */
export function useSpace(map: MlMap | null, on: boolean, light: boolean) {
  useEffect(() => {
    if (!map || !on) return;
    const el = map.getContainer();
    el.style.backgroundImage = `url(${starfield()})`;
    el.style.backgroundSize = `${SIZE}px ${SIZE}px`;
    el.style.backgroundColor = "#020309";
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
      map.setSky(skyFor(alt, light));
    };
    const removeGlow = addGlobeGlow(map);
    drift();
    sky();
    map.on("move", drift);
    map.on("moveend", sky);
    const timer = setInterval(sky, 60_000);
    return () => {
      map.off("move", drift);
      map.off("moveend", sky);
      clearInterval(timer);
      removeGlow();
      el.style.backgroundImage = "";
      el.style.backgroundColor = "";
      el.style.backgroundPosition = "";
    };
  }, [map, on, light]);
}
