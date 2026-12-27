import { useEffect, useState } from "react";
import { SlipPaper } from "../../components/SlipPaper";
import { colsFor, PRESETS, presetOf, printer, type PreparedSlips, type PrinterSettings, type SlipStyle } from "../../lib/printer";
import { inputClass } from "../../components/ui";
import { Group, Msg, Row, Segmented, Toggle } from "./controls";

type Save = (p: Partial<PrinterSettings>) => Promise<void>;

const RULE_CHAR: Record<SlipStyle["rules"], string> = { dashes: "-", dots: ".", equals: "=", line: "─", doubleLine: "═" };

/** A thumbnail of a style: a few lines of a loadsheet. */
function MiniSlip({ style }: { style: SlipStyle }) {
  const cols = style.font === "compact" ? 30 : 22;
  const rule = RULE_CHAR[style.rules].repeat(cols);
  const heading = (t: string) => {
    if (style.headings === "double") return `== ${t} `.padEnd(cols, "=");
    if (style.headings === "bar") return ` ${t}`.padEnd(cols, " ");
    return t;
  };
  const line = (t: string) => <div className="whitespace-pre" style={{ transform: style.size === "tall" ? "scaleY(1.6)" : undefined, margin: style.size === "tall" ? "2px 0" : undefined }}>{t}</div>;
  const gap = { compact: 0, normal: 1, relaxed: 3 }[style.spacing];
  const head = (
    <div
      className="whitespace-pre font-bold"
      style={{
        background: style.headings === "bar" ? "#111" : undefined,
        color: style.headings === "bar" ? "#f7f5f0" : undefined,
        textDecoration: style.headings === "underline" ? "underline" : undefined,
      }}
    >
      {heading("WEIGHTS")}
    </div>
  );
  const title = { normal: 1, large: 1.6, huge: 2.1 }[style.titles];
  return (
    <div
      className="pointer-events-none overflow-hidden rounded-sm bg-[#f7f5f0] px-1.5 py-1.5 text-[#111]"
      style={{ fontFamily: "var(--font-mono)", fontSize: style.font === "compact" ? 5.2 : 6.8, lineHeight: 1.15 + gap * 0.08, fontWeight: style.bold ? 700 : 500, height: 86 }}
      aria-hidden
    >
      <div className="text-center font-bold" style={{ fontSize: `${title}em`, lineHeight: 1.1 }}>
        LOADSHEET
      </div>
      {line(rule)}
      {style.headings === "framed" && line(rule)}
      {head}
      {style.headings === "framed" && line(rule)}
      {line("ZERO FUEL WT".padEnd(cols - 6) + "60 580")}
      {line("TAKE OFF WT".padEnd(cols - 6) + "65 310")}
      {line("LANDING WT".padEnd(cols - 6) + "62 710")}
    </div>
  );
}

const DOCS: [string, string][] = [
  ["ofp", "OFP"],
  ["loadsheet", "Loadsheet"],
  ["dep-atis", "ATIS"],
  ["takeoff", "Takeoff"],
  ["landing", "Runways"],
];

export function PrintStyle({ s, save, ready }: { s: PrinterSettings; save: Save; ready: boolean }) {
  const style = s.style;
  const current = s.stylePreset === "custom" ? presetOf(style) : s.stylePreset;
  const set = (patch: Partial<SlipStyle>) => {
    const next = { ...style, ...patch };
    void save({ style: next, stylePreset: presetOf(next) });
  };
  const [doc, setDoc] = useState("loadsheet");
  const [data, setData] = useState<PreparedSlips | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // The sample flight in the chosen style, drawn by the same code that prints.
  const key = JSON.stringify([style, s.paperMm, doc, s.logo]);
  useEffect(() => {
    let live = true;
    printer
      .sample(doc, style, s.paperMm)
      .then((d) => {
        if (!live) return;
        setData(d);
        setError(null);
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const printSample = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await printer.printSample(doc);
      setMsg({ ok: true, text: "Sample sent to the printer." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <div className="px-1">
          <h3 className="text-body font-medium text-text">Print style</h3>
          <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
            How your papers look. Pick a ready-made style, then change anything below. The preview shows a sample flight exactly as it prints.
          </p>
        </div>
        <div className="grid grid-cols-3 gap-2 max-sm:grid-cols-2" role="radiogroup" aria-label="Print style">
          {PRESETS.map((p) => {
            const on = current === p.id;
            return (
              <button
                key={p.id}
                role="radio"
                aria-checked={on}
                onClick={() => void save({ style: p.style, stylePreset: p.id })}
                className={`tile flex flex-col gap-2 p-2 text-left transition-colors ${on ? "border-accent bg-accent/[0.06]" : "hover:bg-panel-2"}`}
              >
                <MiniSlip style={p.style} />
                <div>
                  <div className={`text-[12px] font-medium ${on ? "text-accent" : "text-text"}`}>{p.name}</div>
                  <div className="text-[11px] leading-snug text-muted">{p.description}</div>
                </div>
              </button>
            );
          })}
        </div>
        {current === "custom" && <p className="px-1 text-[11px] text-muted">Your own style. Pick a ready-made one above to start again.</p>}
      </section>

      <Group advanced title="Letters and layout" description={`${colsFor(style, s.paperMm)} characters per line on ${s.paperMm} mm paper with these settings.`}>
        <Row label="Font" hint="Compact fits more on a line (64 instead of 48 characters on 80 mm), in smaller letters.">
          <Segmented
            label="Font"
            value={style.font}
            options={[
              ["standard", "Standard"],
              ["compact", "Compact"],
            ]}
            onChange={(v) => set({ font: v })}
          />
        </Row>
        <Row label="Letter height" hint="Tall letters are twice as high and much easier to read, on twice the paper.">
          <Segmented
            label="Letter height"
            value={style.size}
            options={[
              ["normal", "Normal"],
              ["tall", "Tall"],
            ]}
            onChange={(v) => set({ size: v })}
          />
        </Row>
        <Row label="Bold text" hint="All text in bold: darker and clearer on thermal paper.">
          <Toggle checked={style.bold} onChange={(v) => set({ bold: v })} label="Bold text" />
        </Row>
        <Row label="Line spacing">
          <Segmented
            label="Line spacing"
            value={style.spacing}
            options={[
              ["compact", "Compact"],
              ["normal", "Normal"],
              ["relaxed", "Relaxed"],
            ]}
            onChange={(v) => set({ spacing: v })}
          />
        </Row>
        <Row label="Section headings" hint="Black bars can bleed on some thermal printers.">
          <select value={style.headings} onChange={(e) => set({ headings: e.target.value as SlipStyle["headings"] })} className={`${inputClass} w-48`}>
            <option value="double">== Double rule ==</option>
            <option value="framed">Framed by lines</option>
            <option value="underline">Underlined</option>
            <option value="plain">Plain bold</option>
            <option value="bar">Black bar</option>
          </select>
        </Row>
        <Row label="Lines">
          <select value={style.rules} onChange={(e) => set({ rules: e.target.value as SlipStyle["rules"] })} className={`${inputClass} w-48`}>
            <option value="dashes">Dashes  - - - -</option>
            <option value="dots">Dots  . . . .</option>
            <option value="equals">Equals  = = = =</option>
            <option value="line">Solid line  ────</option>
            <option value="doubleLine">Double line  ════</option>
          </select>
        </Row>
        <Row label="Titles" hint="The document name and the V-speeds.">
          <Segmented
            label="Titles"
            value={style.titles}
            options={[
              ["normal", "Normal"],
              ["large", "Large"],
              ["huge", "Huge"],
            ]}
            onChange={(v) => set({ titles: v })}
          />
        </Row>
        <Row label="Logo size" hint={s.logo ? undefined : "The logo is off (Airline logo, below)."}>
          <Segmented
            label="Logo size"
            value={style.logo}
            options={[
              ["small", "Small"],
              ["medium", "Medium"],
              ["large", "Large"],
            ]}
            onChange={(v) => set({ logo: v })}
          />
        </Row>
      </Group>

      <section className="space-y-2">
        <div className="flex flex-wrap items-end justify-between gap-2 px-1">
          <div>
            <h3 className="text-body font-medium text-text">Preview</h3>
            <p className="mt-0.5 text-[12px] text-muted">A sample flight, KLM1001 Amsterdam - London.</p>
          </div>
          <Segmented label="Sample paper" value={doc} options={DOCS} onChange={setDoc} />
        </div>
        <div className="tile flex flex-col items-center gap-3 p-4">
          <div className="max-h-[560px] w-full overflow-y-auto rounded-md bg-bg/60 p-4">
            <div className="flex justify-center">
              {data?.receipts[0] ? (
                <SlipPaper lines={data.receipts[0].lines} cols={data.cols} dots={data.dots} style={data.style} logo={data.logo} />
              ) : (
                <div className="py-16 text-[12px] text-muted">{error ?? "Drawing the sample…"}</div>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={() => void printSample()}
              disabled={!ready || busy}
              className="press inline-flex h-8 items-center rounded-md border border-edge bg-panel-2 px-3 text-[12px] text-text hover:bg-panel-3 disabled:opacity-40"
            >
              {busy ? "Printing…" : "Print this sample"}
            </button>
            {!ready && <span className="text-[11px] text-muted">Choose your printer above to print it.</span>}
            <Msg msg={msg} />
          </div>
        </div>
      </section>
    </div>
  );
}
