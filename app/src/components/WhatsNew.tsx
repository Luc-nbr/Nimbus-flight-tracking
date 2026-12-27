import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useAuth } from "../lib/auth";
import { useWelcome } from "../lib/onboarding";
import { useTrackerStatus } from "../lib/tracker";
import { closeWhatsNew, useWhatsNew } from "../lib/whatsNew";
import { PLANE_PATH } from "./Logo";
import { Button } from "./ui";
import "./WhatsNew.css";

const LIME = "#d9f064";
const LAVENDER = "#bbb2f5";
const ASPHALT = "#2b2a2e";
const EDGE = "#39383d";
const QUIET = "#a6a6ab";

/** The aircraft of the logo without its nose curve, which leaves a loose speck at this size. */
const PLANE = PLANE_PATH.replace("c.6-.2.6-1.4 0-1.6z", "z");

const n = (i: number) => ({ "--n": i }) as CSSProperties;

function Aircraft({ size = 1, fill = "#fff" }: { size?: number; fill?: string }) {
  return <path d={PLANE} transform={`scale(${size}) translate(-12 -11.2)`} fill={fill} />;
}

function Scene({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 320 320" className="h-full max-h-[440px] w-full max-w-[440px]" aria-hidden="true">
      {children}
    </svg>
  );
}

/** A "3" of taxiway; the aircraft draws the line along it. */
const THREE = "M96 78 C118 36 222 36 222 102 C222 142 188 156 150 156 C196 156 236 176 234 222 C232 288 118 292 84 240";
function Three() {
  return (
    <Scene>
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d={THREE} stroke={EDGE} strokeWidth="46" />
        <path d={THREE} stroke={ASPHALT} strokeWidth="42" />
        <path d={THREE} stroke="#55545a" strokeWidth="2" strokeDasharray="8 9" strokeLinecap="butt" />
        <path d={THREE} stroke={LIME} strokeWidth="5" pathLength={1} className="wn-draw" />
      </g>
      <g className="wn-ride" style={{ offsetPath: `path("${THREE}")` }}>
        <Aircraft size={2} />
      </g>
    </Scene>
  );
}

function StartScene() {
  const line = "M40 236 C110 236 150 232 190 190 C222 156 244 116 284 84";
  return (
    <Scene>
      <rect x="24" y="228" width="272" height="16" rx="3" fill={ASPHALT} />
      <path d="M36 236 H284" stroke="#55545a" strokeWidth="2" strokeDasharray="12 10" />
      <path d={line} fill="none" stroke={LIME} strokeWidth="4" strokeLinecap="round" pathLength={1} className="wn-draw-quick" />
      <g className="wn-ride wn-ride-quick" style={{ offsetPath: `path("${line}")` }}>
        <Aircraft size={2.2} />
      </g>
    </Scene>
  );
}

function GateScene() {
  const stands = Array.from({ length: 7 }, (_, i) => 52 + i * 36);
  return (
    <Scene>
      <rect x="28" y="140" width="264" height="40" rx="10" fill={ASPHALT} stroke={EDGE} />
      {[104, 216].map((y, row) =>
        stands.map((x, i) => {
          const chosen = row === 0 && i === 4;
          return (
            <g key={`${y}-${x}`} className="wn-pop" style={n(row * 7 + i)}>
              <circle cx={x} cy={y} r={chosen ? 13 : 9} fill={chosen ? LIME : "transparent"} stroke={chosen ? LIME : LAVENDER} strokeWidth="2.5" />
            </g>
          );
        }),
      )}
      <g className="wn-pop" style={n(18)}>
        <g transform="translate(196 62) rotate(90)">
          <Aircraft size={1.9} />
        </g>
      </g>
    </Scene>
  );
}

function SkyScene() {
  const arc = "M36 220 A124 124 0 0 1 247.7 132.3";
  return (
    <Scene>
      <path d="M36 220 A124 124 0 0 1 284 220" fill="none" stroke={EDGE} strokeWidth="3" strokeDasharray="3 9" strokeLinecap="round" />
      <path d={arc} fill="none" stroke={LIME} strokeWidth="4" strokeLinecap="round" pathLength={1} className="wn-draw-quick" />
      <path d="M20 220 H300" stroke={EDGE} strokeWidth="2" />
      <g className="wn-ride wn-ride-quick" style={{ offsetPath: `path("${arc}")` }}>
        <circle r="20" fill={LIME} />
      </g>
      <path d="M112 196 a18 18 0 0 1 4 -35 a26 26 0 0 1 50 -6 a21 21 0 0 1 6 41 Z" fill={LAVENDER} className="wn-pop" style={n(8)} />
    </Scene>
  );
}

function SwitchScene() {
  return (
    <Scene>
      {["737 MAX 8", "A320neo", "777-300ER"].map((name, i) => (
        <g key={name} className="wn-pop" style={n(i * 2)}>
          <rect x="36" y={76 + i * 60} width="248" height="48" rx="14" fill={ASPHALT} stroke={EDGE} />
          <text x="56" y={105 + i * 60} fill={i === 0 ? "#fff" : QUIET} fontSize="15" fontWeight="500">
            {name}
          </text>
          <rect x="226" y={88 + i * 60} width="42" height="24" rx="12" fill={i === 0 ? LIME : EDGE} className={i === 0 ? "wn-switch-bg" : undefined} />
          <circle cx={i === 0 ? 256 : 238} cy={100 + i * 60} r="8" fill={i === 0 ? "#161616" : QUIET} className={i === 0 ? "wn-switch" : undefined} />
        </g>
      ))}
    </Scene>
  );
}

function FreeScene() {
  const loop = "M70 214 C40 130 120 60 190 88 C262 116 262 216 186 222 C130 226 124 160 174 150";
  return (
    <Scene>
      <path d={loop} fill="none" stroke={LAVENDER} strokeWidth="4" strokeLinecap="round" pathLength={1} className="wn-draw-quick" />
      <circle cx="70" cy="214" r="8" fill={LIME} />
      <g className="wn-ride wn-ride-quick" style={{ offsetPath: `path("${loop}")` }}>
        <Aircraft size={2.2} />
      </g>
    </Scene>
  );
}

function ShelvesScene() {
  const shelves: [string, number[]][] = [
    ["Aircraft", [54, 38, 62]],
    ["Liveries", [30, 30, 30, 30, 30]],
    ["Sceneries", [70, 46, 40]],
    ["Tools", [40, 56]],
  ];
  return (
    <Scene>
      {shelves.map(([name, items], row) => {
        let x = 118;
        return (
          <g key={name}>
            <text x="30" y={86 + row * 52} fill={QUIET} fontSize="14">
              {name}
            </text>
            {items.map((w, i) => {
              const at = x;
              x += w + 6;
              return <rect key={i} x={at} y={66 + row * 52} width={w} height="30" rx="8" fill={row === 0 && i === 0 ? LIME : ASPHALT} stroke={row === 0 && i === 0 ? LIME : EDGE} className="wn-pop" style={n(row * 2 + i)} />;
            })}
          </g>
        );
      })}
    </Scene>
  );
}

function ViewsScene() {
  return (
    <Scene>
      <g className="wn-pop" style={n(0)}>
        <rect x="28" y="84" width="124" height="150" rx="16" fill={ASPHALT} stroke={EDGE} />
        <rect x="46" y="104" width="60" height="10" rx="5" fill="#fff" />
        <rect x="46" y="190" width="88" height="26" rx="13" fill={LIME} />
        <text x="90" y="260" textAnchor="middle" fill={QUIET} fontSize="14">
          Simple
        </text>
      </g>
      <g className="wn-pop" style={n(4)}>
        <rect x="168" y="84" width="124" height="150" rx="16" fill={ASPHALT} stroke={EDGE} />
        {Array.from({ length: 8 }, (_, i) => (
          <rect key={i} x={182 + (i % 2) * 50} y={100 + Math.floor(i / 2) * 31} width="44" height="24" rx="7" fill={i === 7 ? LIME : i % 3 === 0 ? LAVENDER : EDGE} />
        ))}
        <text x="230" y="260" textAnchor="middle" fill={QUIET} fontSize="14">
          Advanced
        </text>
      </g>
    </Scene>
  );
}

function FlatScene() {
  return (
    <Scene>
      <path d="M20 226 L70 150 L100 184 L128 132 L150 196 H214 L246 120 L272 168 L300 142 V250 H20 Z" fill={ASPHALT} stroke={EDGE} strokeWidth="2" strokeLinejoin="round" />
      <path d="M84 196 H252" stroke={LIME} strokeWidth="7" strokeLinecap="round" pathLength={1} className="wn-draw-quick" />
      <g className="wn-pop" style={n(12)}>
        <g transform="translate(168 178)">
          <Aircraft size={1.7} />
        </g>
      </g>
    </Scene>
  );
}

/** Everything new in 3.0, the biggest first. */
const NEW: { title: string; text: string; scene: () => ReactNode }[] = [
  {
    title: "Start your flight from Kronos Flight",
    text: "Press Start in MSFS. Your aircraft, its livery and the add-ons for both airports are switched on, then MSFS 2024 opens with your flight. If the aircraft is missing, Kronos Flight loads it again.",
    scene: StartScene,
  },
  {
    title: "Pick your own gate",
    text: "Choose a stand from the list or click its dot on the airport map. When MSFS does not know an airport's stands yet, they come from OpenStreetMap.",
    scene: GateScene,
  },
  { title: "Set the sky", text: "Drag the sun to set the time, pick a date and choose the weather you want to fly in.", scene: SkyScene },
  {
    title: "Switch aircraft on and off",
    text: "The start menu shows which aircraft are on in your Community folder. The switch next to each one turns it on or off.",
    scene: SwitchScene,
  },
  { title: "Free flight", text: "No flight plan needed: choose an aircraft and a gate, and go. It only goes in your logbook if you want it to.", scene: FreeScene },
  {
    title: "Add-ons, sorted",
    text: "A full screen for everything you installed, split into aircraft, liveries, sceneries and tools. What needs your attention is kept apart.",
    scene: ShelvesScene,
  },
  {
    title: "Simple or Advanced",
    text: "Simple keeps only what you need. Advanced puts every function in view. Switch at any time in Settings, under Display.",
    scene: ViewsScene,
  },
  {
    title: "A new look, from menu to runway",
    text: "Menus at the top, full-screen pages, a new loading screen and smoother animations, which you can turn off. In 3D, airports now lie flat, whatever the terrain.",
    scene: FlatScene,
  },
];

/** The announcement of Kronos Flight 3: once after the update, never during a flight or over the welcome wizard. */
export function WhatsNew() {
  const open = useWhatsNew();
  const settingUp = useWelcome() !== "closed";
  const { profile } = useAuth();
  const flying = Boolean(useTrackerStatus()?.flight);
  if (!open || settingUp || flying || !profile || profile.needs_setup) return null;
  return <Announcement onClose={closeWhatsNew} />;
}

export function Announcement({ onClose }: { onClose: () => void }) {
  // -1: the opening, with the 3.
  const [i, setI] = useState(-1);
  const box = useRef<HTMLDivElement>(null);
  const rows = useRef<(HTMLLIElement | null)[]>([]);
  useEffect(() => {
    const before = document.activeElement;
    box.current?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);
  // In braces: newer WebViews return a promise from scrollIntoView, which React would take for a clean-up.
  useEffect(() => {
    rows.current[i]?.scrollIntoView({ block: "nearest" });
  }, [i]);

  const last = i === NEW.length - 1;
  const Picture = i < 0 ? Three : NEW[i].scene;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown" || e.key === "ArrowRight") setI((x) => Math.min(x + 1, NEW.length - 1));
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") setI((x) => Math.max(x - 1, -1));
    else if (e.key === "Tab") {
      // Keep the focus inside: the app behind it is covered.
      const all = box.current!.querySelectorAll<HTMLElement>("button");
      const from = document.activeElement;
      if (e.shiftKey && (from === all[0] || from === box.current)) all[all.length - 1].focus();
      else if (!e.shiftKey && from === all[all.length - 1]) all[0].focus();
      else return;
    } else return;
    e.preventDefault();
  };

  return (
    <div
      ref={box}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      role="dialog"
      aria-modal="true"
      aria-labelledby="whats-new-title"
      className="fade-enter pointer-events-auto absolute inset-0 z-50 flex bg-panel outline-none max-md:flex-col"
    >
      <div className="frame min-h-0 overflow-hidden bg-bg p-6 max-md:h-[32%] md:w-[46%]">
        <div key={i} className="fade-enter flex h-full min-h-0 w-full items-center justify-center">
          <Picture />
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-6 pt-8 md:px-12 md:pt-12">
          <div className="mx-auto max-w-[560px]">
            <h1 id="whats-new-title" className="display whitespace-nowrap text-[clamp(34px,5.2vw,64px)] leading-[1.02]">
              Kronos Flight 3
            </h1>
            <p className="mt-4 max-w-[46ch] text-lead leading-relaxed text-muted">Prepare the whole flight here, then step into the cockpit at your gate. The biggest update so far.</p>
            <ol className="mb-6 mt-7 divide-y divide-hair border-y border-hair">
              {NEW.map((f, k) => (
                <li
                  key={f.title}
                  ref={(el) => {
                    rows.current[k] = el;
                  }}
                >
                  <button
                    aria-expanded={k === i}
                    onClick={() => setI(k === i ? -1 : k)}
                    className={`flex w-full items-center gap-3 py-3 text-left text-lead font-medium ${k === i ? "text-text" : "text-muted hover:text-text"}`}
                  >
                    <span className={`h-2 w-2 shrink-0 rounded-full ${k === i ? "bg-accent ring-2 ring-text" : "bg-panel-3"}`} aria-hidden />
                    {f.title}
                  </button>
                  <div className="wn-fold" data-open={k === i} aria-hidden={k !== i}>
                    <p className="pl-5 text-body leading-relaxed text-text">
                      {f.text}
                      <span className="block h-4" />
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>
        <footer className="flex items-center gap-2 border-t border-hair px-6 py-4 md:px-12">
          <span className="text-[12px] text-muted">Later in Settings → About</span>
          <div className="ml-auto flex shrink-0 gap-2">
            {!last && (
              <Button variant="ghost" onClick={onClose}>
                Close
              </Button>
            )}
            <Button onClick={() => (last ? onClose() : setI(i + 1))}>{last ? "Start flying" : i < 0 ? "See what's new" : "Next"}</Button>
          </div>
        </footer>
      </div>
    </div>
  );
}
