import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import type { SlipBitmap, SlipLine, SlipStyle } from "../lib/printer";

/** Screen pixels per printer dot: 80 mm paper (576 dots) is about 357 px wide. */
const PX = 0.62;

const RULE: Record<SlipStyle["rules"], string> = { dashes: "-", dots: ".", equals: "=", line: "─", doubleLine: "═" };

/**
 * A slip as it comes out of the printer, following the style: font width
 * (48 or 64 characters), tall letters, bold, headings, rules, line spacing,
 * title size and the dithered logo at its printed size.
 */
export function SlipPaper({ lines, cols, dots, style, logo }: { lines: SlipLine[]; cols: number; dots: number; style: SlipStyle; logo: SlipBitmap | null }) {
  const width = dots * PX;
  // JetBrains Mono is 0.6 em wide: size the letters so `cols` fill the paper.
  const font = width / (cols * 0.6);
  const letterDots = style.font === "compact" ? 17 : 24;
  const air = { compact: 2, normal: 8, relaxed: 16 }[style.spacing];
  const tall = style.size === "tall";
  const line = (letterDots * (tall ? 2 : 1) + air) * PX;
  const titleScale = { normal: 1, large: 2, huge: 3 }[style.titles];
  const rule = RULE[style.rules].repeat(cols);
  const weight = style.bold ? 700 : 500;

  /** One printed line; `scale` = character size (GS !), `stretch` = double height only. */
  const row = (key: number, content: ReactNode, opts: { scale?: number; stretch?: boolean; bold?: boolean; center?: boolean; style?: CSSProperties } = {}) => {
    const scale = opts.scale ?? 1;
    const stretch = opts.stretch ?? false;
    const height = (letterDots * scale * (stretch ? 2 : 1) + air) * PX;
    return (
      <div
        key={key}
        className="whitespace-pre"
        style={{ height, lineHeight: `${height}px`, fontSize: font * scale, textAlign: opts.center ? "center" : "left", fontWeight: opts.bold ? 700 : weight, ...opts.style }}
      >
        <span style={{ display: "inline-block", transform: stretch ? "scaleY(2)" : undefined }}>{content || " "}</span>
      </div>
    );
  };

  const out: ReactNode[] = [];
  lines.forEach((l, i) => {
    const k = i * 4;
    switch (l.kind) {
      case "logo":
        if (logo) out.push(<LogoCanvas key={k} bitmap={logo} />);
        else out.push(row(k, l.fallback, { scale: style.titles === "huge" ? 4 : 3, bold: true, center: true }));
        break;
      case "big":
        out.push(row(k, l.text, { scale: titleScale, stretch: titleScale === 1 && tall, bold: true, center: true }));
        break;
      case "center":
        out.push(row(k, l.text, { stretch: tall, bold: l.bold, center: true }));
        break;
      case "text":
        out.push(row(k, l.text, { stretch: tall, bold: l.bold }));
        break;
      case "rule":
        out.push(row(k, rule, { stretch: tall }));
        break;
      case "space":
        out.push(row(k, "", { stretch: tall }));
        break;
      case "heading":
        out.push(row(k, "", { stretch: tall }));
        if (style.headings === "framed") out.push(row(k + 1, rule, { stretch: tall }));
        out.push(
          row(k + 2, l.text, {
            stretch: tall,
            bold: true,
            style:
              style.headings === "bar"
                ? { background: "#111", color: "#f7f5f0" }
                : style.headings === "underline"
                  ? { textDecoration: "underline", textDecorationThickness: 2, textUnderlineOffset: 2 }
                  : undefined,
          }),
        );
        if (style.headings === "framed") out.push(row(k + 3, rule, { stretch: tall }));
        break;
    }
  });

  return (
    <div className="bg-[#f7f5f0] px-4 py-5 text-[#111] shadow-[0_0_0_1px_rgb(0_0_0/0.4)]" style={{ width: width + 32, fontFamily: "var(--font-mono)", letterSpacing: 0, fontVariantLigatures: "none" }}>
      <div style={{ minHeight: line }}>{out}</div>
    </div>
  );
}

/** The 1-bit logo at its printed size. */
function LogoCanvas({ bitmap }: { bitmap: SlipBitmap }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const bytes = Uint8Array.from(atob(bitmap.data), (ch) => ch.charCodeAt(0));
    const img = ctx.createImageData(bitmap.width, bitmap.height);
    const row = bitmap.width / 8;
    for (let y = 0; y < bitmap.height; y++) {
      for (let x = 0; x < bitmap.width; x++) {
        const on = (bytes[y * row + (x >> 3)] >> (7 - (x & 7))) & 1;
        const o = (y * bitmap.width + x) * 4;
        img.data[o] = on ? 17 : 247;
        img.data[o + 1] = on ? 17 : 245;
        img.data[o + 2] = on ? 17 : 240;
        img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [bitmap]);
  return (
    <div className="flex justify-center pb-1">
      <canvas ref={ref} width={bitmap.width} height={bitmap.height} style={{ width: bitmap.width * PX, imageRendering: "pixelated" }} />
    </div>
  );
}
