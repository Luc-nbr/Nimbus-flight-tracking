import { useEffect, useState } from "react";
import { Button, Field, inputClass } from "../../components/ui";
import { DOWNLOAD_URL } from "../../lib/supabase";
import { AUTO_MOMENTS, DOCS, autoPlan, printer, STREAMDECK_PORT, usePrinterSettings, type DocId, type PrinterSettings } from "../../lib/printer";
import { hasTracker } from "../../lib/tracker";
import { Group, Msg, Row, Segmented, StatusPill, Toggle } from "./controls";
import { PrintStyle } from "./PrintStyle";

type Message = { ok: boolean; text: string } | null;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Where the slips go: a printer installed in Windows, or one on the network. */
function Connection({ s, save }: { s: PrinterSettings; save: (p: Partial<PrinterSettings>) => Promise<void> }) {
  const [list, setList] = useState<{ printers: string[]; default: string | null } | null>(null);
  const [address, setAddress] = useState(s.address);
  const [msg, setMsg] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void printer.list().then(setList);
  }, []);
  useEffect(() => setAddress(s.address), [s.address]);
  // Receipt printers by name, so the pilot finds theirs quickly.
  const likely = (n: string) => /pos|receipt|thermal|xprinter|xp-|tm-|epson tm|star|bixolon|rongta|munbyn|zjiang|80|58/i.test(n);
  const printers = list?.printers ?? [];
  const sorted = [...printers.filter(likely), ...printers.filter((p) => !likely(p))];
  const test = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await printer.test();
      setMsg({ ok: true, text: "Test slip sent." });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };
  const ready = s.connection === "windows" ? Boolean(s.printerName) : s.connection === "network" ? Boolean(s.address.trim()) : false;
  return (
    <Group
      title="Receipt printer"
      description="An ESC/POS thermal receipt printer, like the ones in shops. The slips are printed in the printer's own language, so choose your receipt printer here, not an office printer."
      action={ready ? <StatusPill tone="good">Ready</StatusPill> : <StatusPill tone="muted">Not set up</StatusPill>}
    >
      <div className="space-y-3 py-3">
        <Field label="Connection">
          <select value={s.connection} onChange={(e) => void save({ connection: e.target.value as PrinterSettings["connection"] })} className={inputClass}>
            <option value="none">No printer</option>
            <option value="windows">Printer installed in Windows (USB, Bluetooth)</option>
            <option value="network">Network printer (Ethernet, Wi-Fi)</option>
          </select>
        </Field>
        {s.connection === "windows" && (
          <Field label="Printer" hint="Install the printer's Windows driver first (often called 'POS-80' or after the brand).">
            <select value={s.printerName} onChange={(e) => void save({ printerName: e.target.value })} className={inputClass}>
              <option value="">Choose a printer…</option>
              {s.printerName && !printers.includes(s.printerName) && <option value={s.printerName}>{s.printerName} (not found)</option>}
              {sorted.map((p) => (
                <option key={p} value={p}>
                  {p}
                  {p === list?.default ? " (default)" : ""}
                </option>
              ))}
            </select>
          </Field>
        )}
        {s.connection === "network" && (
          <Field label="Printer address" hint="The printer's IP address. Port 9100 unless you add another, like 192.168.1.50:9100.">
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              onBlur={() => address !== s.address && void save({ address: address.trim() })}
              placeholder="192.168.1.50"
              className={inputClass}
            />
          </Field>
        )}
        {s.connection !== "none" && (
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="secondary" disabled={busy || !ready} onClick={() => void test()}>
              {busy ? "Printing…" : "Print a test slip"}
            </Button>
            <Msg msg={msg} />
          </div>
        )}
      </div>
      <Row label="Paper width" hint={`${s.paperMm === 58 ? 32 : 48} characters per line.`}>
        <Segmented
          label="Paper width"
          value={String(s.paperMm) as "80" | "58"}
          options={[
            ["80", "80 mm"],
            ["58", "58 mm"],
          ]}
          onChange={(v) => void save({ paperMm: Number(v) as 80 | 58 })}
        />
      </Row>
      <Row label="Cut after each slip" hint="For printers with a paper cutter.">
        <Toggle checked={s.cut} onChange={(v) => void save({ cut: v })} label="Cut after each slip" />
      </Row>
    </Group>
  );
}

function Logo({ s, save }: { s: PrinterSettings; save: (p: Partial<PrinterSettings>) => Promise<void> }) {
  const [msg, setMsg] = useState<Message>(null);
  return (
    <Group advanced title="Airline logo" description="Printed at the top of every slip, for the airline in your SimBrief plan.">
      <Row label="Print the airline logo" hint="Without a logo the airline code is printed in large letters.">
        <Toggle checked={s.logo} onChange={(v) => void save({ logo: v })} label="Print the airline logo" />
      </Row>
      {s.logo && (
        <>
          <Row label="Find logos online" hint="Looks the logo up by the airline code the first time, then keeps it on this PC.">
            <Toggle checked={s.onlineLogos} onChange={(v) => void save({ onlineLogos: v })} label="Find logos online" />
          </Row>
          <Row
            label="Your own logos"
            hint={
              <>
                Put a PNG named after the airline's ICAO code in this folder, like <span className="code">KLM.png</span>. Black on white or transparent prints best.
              </>
            }
          >
            <div className="flex flex-col items-end gap-1">
              <Button variant="secondary" onClick={() => printer.openLogos().catch((e) => setMsg({ ok: false, text: errText(e) }))}>
                Open logo folder
              </Button>
              <Msg msg={msg} />
            </div>
          </Row>
        </>
      )}
    </Group>
  );
}

/** Quick setups for the whole flight. */
const AUTO_PRESETS: { label: string; plan: Record<string, DocId[]> }[] = [
  { label: "Off", plan: {} },
  { label: "Standard", plan: { start: ["ofp", "loadsheet"], taxi_out: ["dep-atis", "takeoff"], descent: ["arr-atis", "landing"] } },
  { label: "Everything at start", plan: { start: ["ofp", "loadsheet", "dep-atis", "takeoff", "arr-atis", "landing"] } },
  { label: "ATIS fresh", plan: { start: ["ofp", "loadsheet"], taxi_out: ["dep-atis", "takeoff"], descent: ["arr-atis", "landing"], approach: ["arr-atis"] } },
];

function AutoPrint({ s, save }: { s: PrinterSettings; save: (p: Partial<PrinterSettings>) => Promise<void> }) {
  const plan = autoPlan(s);
  const set = (next: Record<string, DocId[]>) => {
    // Keep only the moments with something on them, each in printing order.
    const clean: Record<string, DocId[]> = {};
    for (const [k, v] of Object.entries(next)) if (v.length) clean[k] = DOCS.map((d) => d.id).filter((id) => v.includes(id));
    void save({ autoDocs: clean });
  };
  const toggle = (moment: string, doc: DocId) => {
    const now = plan[moment] ?? [];
    set({ ...plan, [moment]: now.includes(doc) ? now.filter((d) => d !== doc) : [...now, doc] });
  };
  const same = (a: Record<string, DocId[]>, b: Record<string, DocId[]>) => {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter((k) => (a[k]?.length ?? 0) + (b[k]?.length ?? 0) > 0));
    return [...keys].every((k) => (a[k] ?? []).join() === (b[k] ?? []).join());
  };
  const count = Object.values(plan).reduce((n, v) => n + v.length, 0);
  return (
    <Group
      title="Print by itself"
      description="Choose per moment of the flight which papers print by themselves, once per flight, from your latest SimBrief plan. An ATIS printed later in the flight is the latest one."
    >
      <div className="flex flex-wrap items-center gap-1.5 py-3">
        <span className="mr-1 text-[12px] text-muted">Quick setup</span>
        {AUTO_PRESETS.map((p) => (
          <button
            key={p.label}
            onClick={() => set(p.plan)}
            aria-pressed={same(plan, p.plan)}
            className={`rounded-md border px-2.5 py-1 text-[12px] ${same(plan, p.plan) ? "border-accent bg-accent/15 text-text" : "border-hair text-muted hover:text-text"}`}
          >
            {p.label}
          </button>
        ))}
        <span className="tabular ml-auto text-[12px] text-muted">{count ? `${count} ${count === 1 ? "paper" : "papers"} per flight` : "Nothing prints by itself"}</span>
      </div>
      <div className="divide-y divide-hair border-t border-hair">
        {AUTO_MOMENTS.map((m) => {
          const on = plan[m.id] ?? [];
          return (
            <div key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5">
              <div className="w-32 shrink-0">
                <div className={`text-body ${on.length ? "text-text" : "text-muted"}`}>{m.label}</div>
                <div className="text-[11px] text-muted">{m.hint}</div>
              </div>
              <div className="flex flex-1 flex-wrap gap-1" role="group" aria-label={`Print at ${m.label}`}>
                {DOCS.map((d) => {
                  const active = on.includes(d.id);
                  return (
                    <button
                      key={d.id}
                      onClick={() => toggle(m.id, d.id)}
                      aria-pressed={active}
                      title={`${d.title} at ${m.label.toLowerCase()}`}
                      className={`rounded-md border px-2 py-1 text-[11.5px] ${active ? "border-accent bg-accent text-accent-ink" : "border-hair text-muted hover:border-accent hover:text-text"}`}
                    >
                      {d.short}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </Group>
  );
}

export function StreamDeck({ s, save }: { s: PrinterSettings; save: (p: Partial<PrinterSettings>) => Promise<void> }) {
  const [msg, setMsg] = useState<Message>(null);
  const install = async () => {
    setMsg(null);
    try {
      await printer.installStreamDeck();
      setMsg({ ok: true, text: "Opened in the Stream Deck app: confirm the install there." });
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    }
  };
  return (
    <Group
      title="Stream Deck"
      description="Print papers, reload your SimBrief plan, start the flight or run the cabin PA (announcements, live PA, recording) with a key on your Elgato Stream Deck. Kronos Flight has to be running."
    >
      <Row label="Install the Kronos Flight plugin" hint="Needs the Stream Deck app 6.6 or newer. Then drag the Kronos Flight actions onto your keys.">
        <div className="flex flex-col items-end gap-1">
          <Button onClick={() => void install()}>Install plugin</Button>
          <Msg msg={msg} />
        </div>
      </Row>
      <Row label="Allow the Stream Deck to control Kronos Flight" hint={`Through port ${STREAMDECK_PORT} on this PC only. Web pages are always refused.`}>
        <Toggle checked={s.apiEnabled} onChange={(v) => void save({ apiEnabled: v })} label="Allow the Stream Deck to control Kronos Flight" />
      </Row>
    </Group>
  );
}

export function PrinterPane() {
  const [s, save] = usePrinterSettings();
  if (!hasTracker) {
    return (
      <Group title="Printer">
        <div className="space-y-3 py-3 text-body text-muted">
          <p>The receipt printer and the Stream Deck work with the Kronos Flight desktop app on the PC you fly on.</p>
          <a href={DOWNLOAD_URL} className="display inline-flex h-9 items-center rounded-md bg-accent px-4 text-[13px] text-accent-ink hover:bg-accent-strong">
            Download the desktop app
          </a>
        </div>
      </Group>
    );
  }
  if (!s) return null;
  return (
    <div className="space-y-6">
      {!s.simbriefUsername && (
        <p className="tile border-warn/30 px-4 py-3 text-[12px] leading-relaxed text-warn">
          Connect SimBrief under Connections first: the slips are made from your latest SimBrief plan.
        </p>
      )}
      <Connection s={s} save={save} />
      <PrintStyle s={s} save={save} ready={s.connection === "windows" ? Boolean(s.printerName) : s.connection === "network" ? Boolean(s.address.trim()) : false} />
      <Logo s={s} save={save} />
      <AutoPrint s={s} save={save} />
      <StreamDeck s={s} save={save} />
    </div>
  );
}
