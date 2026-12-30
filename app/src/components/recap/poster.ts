import { formatNumber } from "../../lib/format";
import { HEADINGS, homeMap, loadLand, namedSpots } from "../../lib/homeMap";
import { cityOf, codeOf, monthName, type Period, type Recap } from "../../lib/recap";
import type { Airport } from "../../lib/queries";
import { fmtDist } from "../../lib/units";

export const POSTER = { width: 1080, height: 1350 };
const YELLOW = "#ffc91f";
const LAND = "#f0b400";
const INK = "#17150f";
const FONT = '"Lexend Variable", Poppins, sans-serif';

/** The last page of a wrapped as a picture to keep or share. */
export async function drawPoster(canvas: HTMLCanvasElement, recap: Recap, places: Map<string, Airport> | undefined, period: Period, pilot: string) {
  const [land] = await Promise.all([loadLand().catch(() => null), document.fonts.load(`800 100px ${FONT}`), document.fonts.load(`500 30px ${FONT}`)]);
  const { width: W, height: H } = POSTER;
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext("2d")!;
  const text = (t: string, x: number, y: number, size: number, weight = 500, align: CanvasTextAlign = "left") => {
    g.font = `${weight} ${size}px ${FONT}`;
    g.textAlign = align;
    g.fillText(t, x, y);
  };
  g.fillStyle = YELLOW;
  g.fillRect(0, 0, W, H);

  // The map runs off the right side: the title and the numbers keep the left.
  const [cx, cy, r] = [660, 610, 500];
  const map = homeMap(recap, places, cx, cy, r, g);
  if (map) {
    if (land) {
      g.beginPath();
      map.path(land);
      g.fillStyle = LAND;
      g.fill();
    }
    g.strokeStyle = INK;
    g.lineWidth = 3;
    g.beginPath();
    g.arc(cx, cy, r, 0, 7);
    g.stroke();
    for (const h of HEADINGS) {
      const a = (h.deg * Math.PI) / 180;
      const [x, y] = [Math.sin(a), -Math.cos(a)];
      const long = h.name ? 24 : 12;
      g.beginPath();
      g.moveTo(cx + x * r, cy + y * r);
      g.lineTo(cx + x * (r - long), cy + y * (r - long));
      g.stroke();
    }
    g.lineCap = "round";
    const most = Math.max(1, ...map.routes.map((x) => x.flights));
    for (const route of map.routes) {
      g.beginPath();
      map.path(route.line);
      g.lineWidth = 2 + 5 * Math.sqrt((route.flights - 1) / most);
      g.stroke();
    }
    g.fillStyle = INK;
    for (const s of map.spots) {
      g.beginPath();
      g.arc(s.x, s.y, s.airport === map.home ? 13 : 5, 0, 7);
      g.fill();
    }
    g.lineJoin = "round";
    for (const s of namedSpots(map, 6, 28)) {
      const x = s.left ? s.x - 16 : s.x + 16;
      g.font = `700 28px ${FONT}`;
      g.textAlign = s.left ? "right" : "left";
      g.strokeStyle = YELLOW;
      g.lineWidth = 8;
      g.strokeText(codeOf(s.airport, s.ident), x, s.y + 10);
      g.fillText(codeOf(s.airport, s.ident), x, s.y + 10);
    }
  }

  // The name of the period on a plate, as the sign that tells where you are.
  const name = period.month ? monthName(period.month) : String(period.year);
  g.font = `800 132px ${FONT}`;
  const wide = g.measureText(name).width;
  g.fillStyle = INK;
  g.fillRect(56, 56, wide + 76, 176);
  g.strokeStyle = YELLOW;
  g.lineWidth = 5;
  g.strokeRect(68, 68, wide + 52, 152);
  g.fillStyle = YELLOW;
  text(name, 92, 192, 132, 800);

  g.fillStyle = INK;
  g.fillRect(0, 1130, W, H - 1130);
  g.fillStyle = YELLOW;
  const facts: [string, string][] = [
    [formatNumber(recap.flights.length), recap.flights.length === 1 ? "flight" : "flights"],
    [`${formatNumber(Math.round(recap.minutes / 60))} h`, "in the air"],
    [fmtDist(recap.nm), "flown"],
  ];
  const spots = [56, 330, 620];
  facts.forEach(([n, what], i) => {
    text(n, spots[i]!, 1216, 58, 700);
    text(what, spots[i]!, 1256, 28);
  });
  const home = recap.home ? cityOf(places?.get(recap.home), recap.home) : null;
  text([pilot, home && `from ${home}`, period.month && period.year].filter(Boolean).join(", "), 56, 1314, 24);
  text("Kronos Flight", W - 56, 1314, 24, 700, "right");
}
