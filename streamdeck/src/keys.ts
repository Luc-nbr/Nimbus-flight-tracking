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

function svg(body: string, tone: Tone = "accent"): string {
  const s = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
<rect width="144" height="144" fill="${BG}"/>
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

/** Start flight: a play triangle. */
export function startKey(top: string, bottom: string, tone: Tone = "accent"): string {
  const glyph = `<path d="M62 22l24 16-24 16z" fill="${toneColor(tone)}"/>`;
  return svg(glyph + text(top, 88, fit(top, 20), TEXT, { bold: true }) + text(bottom, 114, fit(bottom, 15), MUTED), tone);
}
