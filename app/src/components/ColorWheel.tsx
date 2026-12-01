import { useEffect, useRef, useState } from "react";
import { hexToRgb, rgbToHex, type Rgb } from "../lib/accent";

type Hsv = { h: number; s: number; v: number };

function rgbToHsv([r, g, b]: Rgb): Hsv {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const d = max - Math.min(R, G, B);
  const h = d === 0 ? 0 : max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max === 0 ? 0 : d / max, v: max };
}

function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [f(5) * 255, f(3) * 255, f(1) * 255];
}

/** "#abc" or "abc123" → "#aabbcc"; null when it is not a colour. */
export function normalizeHex(text: string): string | null {
  const t = text.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(t)) return `#${t.split("").map((c) => c + c).join("")}`.toLowerCase();
  if (/^[0-9a-f]{6}$/i.test(t)) return `#${t}`.toLowerCase();
  return null;
}

/**
 * Pick any colour: hue around the wheel, saturation from the centre (white)
 * to the edge, brightness on the slider below, or type a hex code.
 * Arrow keys on the wheel move the hue (left/right) and saturation (up/down).
 */
export function ColorWheel({ value, onChange, size = 168 }: { value: string; onChange: (hex: string) => void; size?: number }) {
  const [hsv, setHsv] = useState<Hsv>(() => rgbToHsv(hexToRgb(value) ?? [59, 130, 246]));
  const [text, setText] = useState(value.toUpperCase());
  const wheel = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const latest = useRef(value);

  // Follow outside changes (presets, reset), keeping hue and saturation when black/grey hide them.
  useEffect(() => {
    if (value.toLowerCase() === latest.current.toLowerCase()) return;
    latest.current = value;
    const rgb = hexToRgb(value);
    if (rgb) setHsv(rgbToHsv(rgb));
    setText(value.toUpperCase());
  }, [value]);

  const emit = (next: Hsv) => {
    setHsv(next);
    const hex = rgbToHex(hsvToRgb(next));
    latest.current = hex;
    setText(hex.toUpperCase());
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => onChange(hex)); // at most once per frame while dragging
  };

  const pick = (e: React.PointerEvent) => {
    const r = wheel.current!.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    const h = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
    const s = Math.min(1, Math.hypot(dx, dy) / (r.width / 2));
    emit({ h, s, v: hsv.v === 0 ? 1 : hsv.v });
  };

  const key = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 15 : 3;
    if (e.key === "ArrowLeft") emit({ ...hsv, h: (hsv.h - step + 360) % 360 });
    else if (e.key === "ArrowRight") emit({ ...hsv, h: (hsv.h + step) % 360 });
    else if (e.key === "ArrowUp") emit({ ...hsv, s: Math.min(1, hsv.s + step / 100) });
    else if (e.key === "ArrowDown") emit({ ...hsv, s: Math.max(0, hsv.s - step / 100) });
    else return;
    e.preventDefault();
  };

  const rad = (hsv.h * Math.PI) / 180;
  const mx = 50 + 50 * hsv.s * Math.sin(rad);
  const my = 50 - 50 * hsv.s * Math.cos(rad);
  const pure = rgbToHex(hsvToRgb({ h: hsv.h, s: hsv.s, v: 1 }));
  const current = rgbToHex(hsvToRgb(hsv));
  const valid = normalizeHex(text) !== null;

  return (
    <div className="flex items-center gap-5 max-sm:flex-col max-sm:items-stretch">
      <div
        ref={wheel}
        role="slider"
        tabIndex={0}
        aria-label="Colour wheel: hue and saturation"
        aria-valuetext={`Hue ${Math.round(hsv.h)} degrees, saturation ${Math.round(hsv.s * 100)} percent`}
        onKeyDown={key}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          pick(e);
        }}
        onPointerMove={(e) => e.buttons && pick(e)}
        className="relative shrink-0 cursor-crosshair touch-none rounded-full shadow-[0_0_0_1px_rgb(255_255_255/0.1)] max-sm:self-center"
        style={{ width: size, height: size, background: "radial-gradient(circle closest-side, #fff, rgb(255 255 255 / 0)), conic-gradient(red, #ff0, #0f0, #0ff, #00f, #f0f, red)" }}
      >
        {/* brightness: darken the whole wheel */}
        <span className="pointer-events-none absolute inset-0 rounded-full bg-black" style={{ opacity: 1 - hsv.v }} aria-hidden />
        <span
          className="pointer-events-none absolute h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white shadow-[0_0_0_1px_rgb(0_0_0/0.4),0_2px_6px_rgb(0_0_0/0.5)]"
          style={{ left: `${mx}%`, top: `${my}%`, background: current }}
          aria-hidden
        />
      </div>

      <div className="min-w-0 flex-1 space-y-3">
        <label className="block">
          <span className="label mb-1.5 block">Brightness</span>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(hsv.v * 100)}
            onChange={(e) => emit({ ...hsv, v: Number(e.target.value) / 100 })}
            className="color-range h-3 w-full cursor-pointer appearance-none rounded-full"
            style={{ background: `linear-gradient(to right, #000, ${pure})` }}
            aria-label="Brightness"
          />
        </label>
        <label className="block">
          <span className="label mb-1.5 block">Hex code</span>
          <div className={`flex items-center gap-2 rounded-md border bg-panel-3 px-2.5 py-1.5 ${valid ? "border-transparent focus-within:border-accent" : "border-bad"}`}>
            <span className="h-5 w-5 shrink-0 rounded-md ring-1 ring-hair-strong" style={{ background: current }} aria-hidden />
            <input
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                const hex = normalizeHex(e.target.value);
                if (hex) {
                  latest.current = hex;
                  setHsv(rgbToHsv(hexToRgb(hex)!));
                  onChange(hex);
                }
              }}
              onBlur={() => setText(latest.current.toUpperCase())}
              spellCheck={false}
              maxLength={7}
              className="tabular w-full min-w-0 bg-transparent text-body uppercase text-text focus:outline-none focus-visible:outline-none"
              aria-label="Hex colour code"
              aria-invalid={!valid}
              placeholder="#3B82F6"
            />
          </div>
          {!valid && <span className="mt-1 block text-[11px] text-bad">Use six hex digits, like #3B82F6.</span>}
        </label>
      </div>
    </div>
  );
}
