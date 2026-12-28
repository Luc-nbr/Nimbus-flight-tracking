/**
 * Key images, drawn as SVG in the Kronos Flight style: navy, cyan accent,
 * monospace figures. 144 x 144 (the @2x key size).
 */

const BG = "#03080f";
const EDGE = "#1a222b";
const TEXT = "#e6ebf0";
const MUTED = "#95a0ab";
const ACCENT = "#009ed8";
const WARN = "#f5a524";
const BAD = "#f05252";
const GOOD = "#22c55e";
const FONT = "Segoe UI, Helvetica, Arial, sans-serif";
const MONO = "Consolas, Menlo, monospace";

export type Tone = "accent" | "muted" | "warn" | "bad" | "good";
const toneColor = (t: Tone) => ({ accent: ACCENT, muted: MUTED, warn: WARN, bad: BAD, good: GOOD })[t];

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Font size that fits `text` in `width` px (roughly 0.6 em per character). */
const fit = (text: string, size: number, width = 128) => Math.min(size, Math.floor(width / (Math.max(1, text.length) * 0.6)));

function svg(body: string, tone: Tone = "accent", lit = false): string {
  // A lit key (live, recording, playing) is filled with its colour, faintly.
  const glow = lit ? `<rect width="144" height="144" fill="${toneColor(tone)}" fill-opacity="0.22"/>` : "";
  const s = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
<rect width="144" height="144" fill="${BG}"/>${glow}
<rect x="3" y="3" width="138" height="138" rx="10" fill="none" stroke="${EDGE}" stroke-width="2"/>
<rect x="3" y="3" width="138" height="5" rx="2" fill="${toneColor(tone)}"/>
${body}
</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(s)}`;
}

const printerGlyph = (color: string, y = 22) => `<g transform="translate(52 ${y})" fill="none" stroke="${color}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">
<path d="M10 14V2h20v12"/><rect x="2" y="14" width="36" height="16" rx="3"/><path d="M10 24h20v12H10z"/><path d="M14 30h12"/></g>`;

const text = (t: string, y: number, size: number, color: string, opts: { mono?: boolean; bold?: boolean } = {}) =>
  `<text x="72" y="${y}" text-anchor="middle" font-family="${opts.mono ? MONO : FONT}" font-size="${size}" font-weight="${opts.bold ? 700 : 500}" fill="${color}">${esc(t)}</text>`;

/** A print key: printer glyph, what it prints, and a second line. */
export function printKey(label: string, sub: string, tone: Tone = "accent"): string {
  return svg(
    printerGlyph(tone === "accent" ? ACCENT : toneColor(tone)) + text(label, 88, fit(label, 22), TEXT, { bold: true }) + text(sub, 114, fit(sub, 15), MUTED),
    tone,
  );
}

/** A key that is busy. */
export function busyKey(label: string): string {
  return svg(text("···", 62, 40, ACCENT, { bold: true }) + text(label, 98, fit(label, 18), TEXT, { bold: true }), "accent");
}

/** A short message after a press: OK or what went wrong. */
export function messageKey(title: string, sub: string, tone: Tone): string {
  return svg(text(title, 70, fit(title, 24), toneColor(tone), { bold: true }) + text(sub, 100, fit(sub, 14), MUTED), tone);
}

/** The flight status key: callsign, phase, route. */
export function statusKey(top: string, middle: string, bottom: string, tone: Tone): string {
  return svg(
    text(top, 42, fit(top, 20), ACCENT, { mono: true, bold: true }) + text(middle, 82, fit(middle, 24), TEXT, { bold: true }) + text(bottom, 116, fit(bottom, 17), MUTED, { mono: true }),
    tone,
  );
}

/** Reload SimBrief: a circular arrow and the route. */
export function reloadKey(top: string, bottom: string, tone: Tone = "accent"): string {
  const glyph = `<g transform="translate(52 20)" fill="none" stroke="${ACCENT}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">
<path d="M34 20a14 14 0 1 1-4.1-9.9"/><path d="M34 4v8h-8"/></g>`;
  return svg(glyph + text(top, 88, fit(top, 20), TEXT, { bold: true }) + text(bottom, 114, fit(bottom, 15), MUTED, { mono: true }), tone);
}

/** Cabin PA glyphs, drawn in a 40 x 40 box at the top of the key. */
export type PaGlyph = "mic" | "rec" | "replay" | "stop" | "chime" | "speaker" | "muted" | "reset" | "music" | "dial";
const paGlyph = (g: PaGlyph, color: string) => {
  const line = `fill="none" stroke="${color}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"`;
  const body: Record<PaGlyph, string> = {
    mic: `<g ${line}><rect x="13" y="2" width="14" height="22" rx="7"/><path d="M6 18a14 14 0 0 0 28 0M20 32v6M13 38h14"/></g>`,
    rec: `<circle cx="20" cy="20" r="15" fill="none" stroke="${color}" stroke-width="3.5"/><circle cx="20" cy="20" r="8" fill="${color}"/>`,
    replay: `<g ${line}><path d="M6 20a14 14 0 1 0 4.1-9.9"/><path d="M6 4v8h8"/></g><path d="M17 14l9 6-9 6z" fill="${color}"/>`,
    stop: `<rect x="7" y="7" width="26" height="26" rx="4" fill="${color}"/>`,
    chime: `<g ${line}><path d="M10 28V18a10 10 0 0 1 20 0v10l3 4H7z"/><path d="M17 36a3 3 0 0 0 6 0"/></g>`,
    speaker: `<g ${line}><path d="M4 15h7l10-8v26l-10-8H4z"/><path d="M27 13a9 9 0 0 1 0 14M31 8a15 15 0 0 1 0 24"/></g>`,
    muted: `<g ${line}><path d="M4 15h7l10-8v26l-10-8H4z"/><path d="M27 15l10 10M37 15L27 25"/></g>`,
    music: `<g ${line}><path d="M14 31V8l20-4v23"/><circle cx="9.5" cy="31" r="4.5"/><circle cx="29.5" cy="27" r="4.5"/></g>`,
    dial: `<circle cx="20" cy="20" r="15" fill="none" stroke="${color}" stroke-width="3.5"/><path d="M20 20V9" ${line}/>`,
    reset: `<g ${line}><path d="M34 20a14 14 0 1 1-4.1-9.9"/><path d="M34 4v8h-8"/></g><circle cx="20" cy="20" r="3.5" fill="${color}"/>`,
  };
  return `<g transform="translate(52 18)">${body[g]}</g>`;
};

/** The icon beside a dial on the touch strip. */
export function dialIcon(glyph: PaGlyph, tone: Tone): string {
  const s = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="50 16 44 44">${paGlyph(glyph, toneColor(tone))}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(s).toString("base64")}`;
}

/** A cabin PA key: glyph, what it does, and a second line (a time, a state). */
export function paKey(glyph: PaGlyph, top: string, bottom: string, tone: Tone = "accent", lit = false): string {
  const color = tone === "muted" ? MUTED : toneColor(tone);
  return svg(
    paGlyph(glyph, color) + text(top, 88, fit(top, 20), TEXT, { bold: true }) + text(bottom, 114, fit(bottom, 15), lit ? TEXT : MUTED, { mono: /\d/.test(bottom) }),
    tone,
    lit,
  );
}

/** A key of the pilot's own: its name, and a value of the aircraft when there is one. */
export function controlKey(label: string, value: string): string {
  if (!value) return svg(paGlyph("dial", ACCENT) + text(label, 96, fit(label, 22), TEXT, { bold: true }));
  const lines = value.split("\n").slice(0, 2);
  return svg(text(label, 42, fit(label, 18), MUTED) + lines.map((l, i) => text(l, (lines.length > 1 ? 80 : 94) + i * 36, fit(l, lines.length > 1 ? 30 : 38), TEXT, { bold: true })).join(""));
}

/** Start flight: a play triangle. */
export function startKey(top: string, bottom: string, tone: Tone = "accent"): string {
  const glyph = `<path d="M62 22l24 16-24 16z" fill="${toneColor(tone)}"/>`;
  return svg(glyph + text(top, 88, fit(top, 20), TEXT, { bold: true }) + text(bottom, 114, fit(bottom, 15), MUTED), tone);
}
