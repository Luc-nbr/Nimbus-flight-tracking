import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Conditions } from "../../lib/addons";
import type { Airport } from "../../lib/queries";
import { useTick } from "../../lib/useTick";

/** The weather the simulator has ready; the id is the name of its own preset. */
const WEATHER: { id: string | null; name: string; cover: number; gloom: number; falls?: "rain" | "snow" }[] = [
  { id: null, name: "Live weather", cover: 0.42, gloom: 0.04 },
  { id: "ClearSky", name: "Clear skies", cover: 0, gloom: 0 },
  { id: "FewClouds", name: "Few clouds", cover: 0.36, gloom: 0.03 },
  { id: "ScatteredClouds", name: "Scattered clouds", cover: 0.52, gloom: 0.1 },
  { id: "HighLevelClouds", name: "High clouds", cover: 0.5, gloom: 0.06 },
  { id: "Overcast", name: "Overcast", cover: 1.05, gloom: 0.66 },
  { id: "Rain", name: "Rain", cover: 1.1, gloom: 0.78, falls: "rain" },
  { id: "Snow", name: "Snow", cover: 1.1, gloom: 0.62, falls: "snow" },
  { id: "Storm", name: "Storm", cover: 1.2, gloom: 0.92, falls: "rain" },
];

export const weatherName = (id: string | null) => WEATHER.find((w) => w.id === id)?.name ?? "Live weather";
export const clockText = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

type Rgb = [number, number, number];
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const mix = (a: Rgb, b: Rgb, t: number) => a.map((v, i) => v + (b[i]! - v) * t) as Rgb;
const css = (c: Rgb) => `rgb(${c.map(Math.round).join(" ")})`;
/** The sky by the height of the sun: above, halfway, at the horizon, and the ground. */
const SKY: [number, Rgb[]][] = (
  [
    [-18, "#060a18", "#0a1124", "#131c36", "#0b101d"],
    [-9, "#0e1736", "#242e58", "#5d4a6c", "#121829"],
    [-2, "#22345e", "#66668d", "#ef9a68", "#232b3d"],
    [5, "#3a639b", "#8ca8c6", "#f6d3a2", "#3b4a52"],
    [20, "#3c7cc2", "#7cb0df", "#cfe3f0", "#4d6353"],
    [90, "#2c70bd", "#66a5de", "#c3def2", "#54705a"],
  ] as [number, ...string[]][]
).map(([at, ...c]) => [at, c.map(rgb)]);

function colours(sun: number, gloom: number) {
  const i = Math.max(1, SKY.findIndex(([at]) => at >= sun));
  const [[a, from], [b, to]] = [SKY[i - 1]!, SKY[i]!];
  const t = Math.min(1, Math.max(0, (sun - a) / (b - a)));
  // How light it is: grey weather is as dark as the hour.
  const light = Math.min(1, Math.max(0.07, (sun + 12) / 30));
  const grey = mix([10, 14, 24], [139, 149, 162], light);
  return from.map((c, n) => css(mix(mix(c, to[n]!, t), n === 3 ? mix(grey, [20, 26, 34], 0.6) : grey, gloom * (n === 3 ? 0.6 : 0.9 - n * 0.08))));
}

/** The height of the sun in degrees, at this local time (by the clock of the hour zone the airport lies in). */
function sunAt(minutes: number, date: string, lat: number, lon: number) {
  const [y, m, d] = date.split("-").map(Number) as Rgb;
  const day = (Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 0)) / 86_400_000;
  const rad = Math.PI / 180;
  const tilt = -23.44 * Math.cos((2 * Math.PI * (day + 10)) / 365.25) * rad;
  const hour = ((minutes / 60 - 12) * 15 + (lon - Math.round(lon / 15) * 15)) * rad;
  return Math.asin(Math.sin(lat * rad) * Math.sin(tilt) + Math.cos(lat * rad) * Math.cos(tilt) * Math.cos(hour)) / rad;
}

/** Now at the airport, by that same clock. */
export function nowAt(lon: number) {
  const t = new Date(Date.now() + Math.round(lon / 15) * 3_600_000).toISOString();
  return { date: t.slice(0, 10), minutes: Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16)) };
}

/** Clouds, drawn once for each kind of weather: layers of smooth noise, flattened towards the horizon. */
function Clouds({ cover, high }: { cover: number; high: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current?.getContext("2d");
    if (!c) return;
    const { width: w, height: h } = c.canvas;
    const image = c.createImageData(w, h);
    const hash = (x: number, y: number) => {
      const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
      return n - Math.floor(n);
    };
    const smooth = (t: number) => t * t * (3 - 2 * t);
    const noise = (x: number, y: number) => {
      const [i, j] = [Math.floor(x), Math.floor(y)];
      const [u, v] = [smooth(x - i), smooth(y - j)];
      return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v;
    };
    for (let y = 0; y < h; y++) {
      const far = 1 / (1.08 - y / h); // rows closer together further away
      for (let x = 0; x < w; x++) {
        const [px, py] = [((x - w / 2) / w) * (high ? 5 : 7) * far + 40, far * (high ? 5 : 3) + 9];
        let [v, size, step] = [0, 0.5, 1];
        for (let o = 0; o < 5; o++, size /= 2, step *= 2.03) v += size * noise(px * step * (high ? 0.45 : 1), py * step);
        const dense = Math.min(1, Math.max(0, (v - (1.02 - cover) * 0.78) * (high ? 2.2 : 4.2)));
        const at = (y * w + x) * 4;
        // White at the edges, darker where it is thick; a closed sky shows its folds.
        const shade = 255 - dense * dense * (cover > 1 ? 60 + (v - 0.45) * 190 : 26 + Math.max(0, v - 0.6) * 150);
        image.data[at] = shade * 0.95;
        image.data[at + 1] = shade * 0.975;
        image.data[at + 2] = Math.min(255, shade * 1.02);
        image.data[at + 3] = 255 * dense * (high ? 0.6 : 0.94) * Math.min(1, (h - y) / 26);
      }
    }
    c.putImageData(image, 0, 0);
  }, [cover, high]);
  return <canvas ref={ref} width={460} height={190} className="fly-clouds" />;
}

const scatter = (i: number) => (Math.sin(i * 91.345) * 47453.5453) % 1;
const STARS = Array.from({ length: 150 }, (_, i) => [Math.abs(scatter(i + 1)) * 100, Math.abs(scatter(i + 501)) * 70, 0.4 + Math.abs(scatter(i + 901)) ** 3 * 1.3] as const);

/**
 * The sky over the airport at the chosen hour and in the chosen weather. The
 * sun stands on its own path for that day: pull it along to choose the time.
 */
export function Sky({ airport, icao, value, onChange }: { airport: Airport | undefined; icao: string; value: Conditions; onChange: (c: Conditions) => void }) {
  useTick(20_000);
  const [lat, lon] = [airport?.latitude ?? 50, airport?.longitude ?? 0];
  const now = nowAt(lon);
  const { date, minutes } = value.at ?? now;
  const w = WEATHER.find((x) => x.id === value.weather) ?? WEATHER[0]!;
  const sun = sunAt(minutes, date, lat, lon);
  const [top, middle, horizon, land] = colours(sun, w.gloom);
  const ground = w.falls === "snow" ? `color-mix(in srgb, ${land} 35%, ${horizon})` : land;
  /** In percent of the scene: the horizon at 72, the sun straight above at 8. */
  const y = (deg: number) => 72 - (deg > 0 ? deg * 0.71 : 26 * (Math.exp((deg * 0.71) / 26) - 1));
  const path = useMemo(() => Array.from({ length: 97 }, (_, i) => `${i ? "L" : "M"}${(i / 96) * 100} ${y(sunAt(i * 15, date, lat, lon)).toFixed(2)}`).join(""), [date, lat, lon]);
  const at = (next: Partial<{ date: string; minutes: number }>) => onChange({ ...value, at: { date, minutes, ...next } });
  const [typed, setTyped] = useState<string | null>(null);
  const type = (text: string) => {
    setTyped(text);
    const m = /^(\d{1,2})[:. ]?(\d{2})$/.exec(text.trim());
    if (m && Number(m[1]) < 24 && Number(m[2]) < 60) at({ minutes: Number(m[1]) * 60 + Number(m[2]) });
  };
  const night = Math.min(1, Math.max(0, (-sun - 4) / 8)) * (1 - w.gloom);
  const day = new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  return (
    <div className="fly-sky" style={{ "--a": top, "--b": middle, "--c": horizon, "--g": ground, "--light": Math.min(1, Math.max(0.16, (sun + 10) / 24)) * (1 - w.gloom * 0.35), "--night": night, "--veil": 1 - w.gloom * 0.72 } as CSSProperties}>
      <svg className="fly-stars" aria-hidden>
        {STARS.map(([sx, sy, r], i) => (
          <circle key={i} cx={`${sx}%`} cy={`${sy}%`} r={r} />
        ))}
      </svg>
      {w.cover > 0 && <Clouds key={w.name} cover={w.cover} high={w.id === "HighLevelClouds"} />}
      <div className="fly-land" aria-hidden>
        {/* The runway ahead, with its lights when it is dark. */}
        <svg viewBox="-100 0 200 100" preserveAspectRatio="xMidYMin slice">
          <path className="fly-runway" d="M-3 0H3L70 100H-70Z" />
          {[2, 7, 15, 27, 44, 68].map((v) => (
            <path key={v} className="fly-centre" d={`M${-0.09 - v * 0.012} ${v}h${0.18 + v * 0.024}l${v * 0.004} ${v * 0.2 + 0.6}h${-0.18 - v * 0.032}Z`} />
          ))}
          {[1, 3, 6, 10, 15, 22, 31, 43, 58, 77].flatMap((v) => [-1, 1].map((s) => <circle key={`${v}${s}`} className="fly-light" cx={s * (3.4 + v * 0.69)} cy={v} r={0.22 + v * 0.013} />))}
        </svg>
      </div>
      {w.falls && <div className={`fly-falls is-${w.falls}`} aria-hidden />}

      <div className="fly-arc">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          <path d={path} />
        </svg>
        {[6, 12, 18].map((h) => (
          <span key={h} style={{ left: `${(h / 24) * 100}%` }} aria-hidden>{`${String(h).padStart(2, "0")}:00`}</span>
        ))}
        <input type="range" min={0} max={1439} step={5} value={minutes} onChange={(e) => (setTyped(null), at({ minutes: Number(e.target.value) }))} aria-label="Time of day" aria-valuetext={clockText(minutes)} />
        <i className={sun > -0.8 ? "" : "is-down"} style={{ left: `${(minutes / 1440) * 100}%`, top: `${y(sun)}%` }} aria-hidden />
      </div>

      <div className="fly-airport">
        <input className="fly-code" value={typed ?? clockText(minutes)} onChange={(e) => type(e.target.value)} onFocus={(e) => e.target.select()} onBlur={() => setTyped(null)} maxLength={5} inputMode="numeric" aria-label="Time at the airport" spellCheck={false} />
        <h2>
          {day}
          {icao && `, at ${icao}`}
        </h2>
        <div className="fly-when">
          <button aria-pressed={!value.at} onClick={() => (setTyped(null), onChange({ ...value, at: null }))}>
            Now
          </button>
          <input type="date" value={date} min="2000-01-01" max="2099-12-31" onChange={(e) => e.target.value && at({ date: e.target.value })} aria-label="Date" />
        </div>
        <div className="fly-weather" role="radiogroup" aria-label="Weather">
          {WEATHER.map((x) => (
            <button key={x.name} role="radio" aria-checked={x === w} onClick={() => onChange({ ...value, weather: x.id })}>
              {x.name}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
