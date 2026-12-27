import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Spinner } from "../components/ui";
import { useAddressed } from "../lib/useAddressed";
import { useExtended } from "../lib/prefs";
import { CHIMES } from "../lib/omroep/engine";
import { CABIN_PHASE_LABEL, PHASES, PHASE_GROUPS, byTime, phaseReady, phaseSounds, type PhaseDef, type PlayMode } from "../lib/omroep/phases";
import { PRESETS } from "../lib/omroep/presets";
import {
  ALLOWED_EXT,
  BIND_ACTIONS,
  MAX_VOLUME,
  activeProfile,
  bindingText,
  clearBinding,
  deleteSound,
  discardTake,
  engine,
  fxChanged,
  importFiles,
  instantReplay,
  openFolder,
  playSound,
  presetName,
  pttEnd,
  pttStart,
  recordPrefs,
  renameSound,
  resetFlight,
  saveTake,
  setAuto,
  setInputDevice,
  setOutputDevice,
  setPaVolume,
  startBindCapture,
  stopMusic,
  stopPa,
  testChime,
  toggleMusic,
  toggleMute,
  toggleRecord,
  triggerPhase,
  updatePhase,
  useAudioDevices,
  useMeter,
  useOmroep,
  type OmroepConfig,
  type OmroepState,
} from "../lib/omroep/store";
import { usePrinterSettings } from "../lib/printer";
import { hasTracker } from "../lib/tracker";
import { Panel, PanelStack } from "../shell/Panel";
import { Group, Row, Segmented, StatusPill, Toggle } from "./settings/controls";
import { StreamDeck } from "./settings/PrinterPane";
import { Check, FolderIcon, MicIcon, MusicIcon, PlayIcon, ReplayIcon, Slider, SlidersIcon, StopIcon, TrashIcon, WaveIcon, XIcon, fmtDuration, fmtPct, smallSelect } from "./omroep/controls";
import { DropFiles } from "./omroep/DropFiles";
import { drawMini } from "./omroep/eqDraw";
import { EqDialog } from "./omroep/EqDialog";
import { Music } from "./omroep/Music";
import { PresetBar } from "./omroep/PresetBar";
import { ProfileBar } from "./omroep/Profiles";
import { Shared } from "./omroep/Shared";
import { Studio } from "./omroep/Studio";
import { TimeSounds } from "./omroep/TimeSounds";

/** Four subjects. The sounds are made, found and kept in one place; everything you set up once is together. */
const TABS = [
  ["Announcements", ["announcements"]],
  ["Music", ["music"]],
  ["Sounds", ["library", "record", "studio", "shared"]],
  ["Setup", ["sound"]],
] as const;
type Tab = (typeof TABS)[number][1][number];
const ALL_TABS = TABS.flatMap(([, of]) => of as readonly Tab[]);
const SOUNDS: [Tab, string][] = [
  ["library", "Your sounds"],
  ["record", "Record"],
  ["studio", "Edit"],
  ["shared", "From other pilots"],
];

const iconBtn = "icon-pop grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted hover:bg-panel-3 hover:text-text disabled:opacity-30";

/** Cabin PA: announcements that play by themselves on simulator events, recorded or uploaded, through a tuned aircraft PA. */
export function Omroep() {
  const st = useOmroep();
  const [tab, setTab] = useAddressed<Tab>("tab", ALL_TABS);
  const extended = useExtended();
  const [eqOpen, setEqOpen] = useState(false);

  // Keys on this page: R record, P replay, V hold for live PA, M music, Esc stop.
  useEffect(() => {
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLElement && (e.target.closest("input, textarea, select, [contenteditable]") !== null || e.target.isContentEditable);
    const down = (e: KeyboardEvent) => {
      // The studio has keys of its own.
      if (typing(e) || e.ctrlKey || e.metaKey || e.altKey || eqOpen || tab === "studio") return;
      const k = e.key.toLowerCase();
      if (k === "r" && !e.repeat) toggleRecord();
      else if (k === "p" && !e.repeat) void instantReplay();
      else if (k === "v" && !e.repeat) pttStart();
      else if (k === "m" && !e.repeat) toggleMusic();
      else if (e.key === "Escape") stopPa();
      else return;
      e.preventDefault();
    };
    const up = (e: KeyboardEvent) => e.key.toLowerCase() === "v" && pttEnd();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [eqOpen, tab]);

  if (!hasTracker) {
    return (
      <PanelStack>
        <Panel title="Cabin" width="w-[520px]">
          <p className="px-1 pb-2 text-body text-muted">The cabin PA plays announcements from the simulator, so it works in the Kronos Flight desktop app.</p>
        </Panel>
      </PanelStack>
    );
  }

  const c = st.config;
  const t = st.cabin.t;
  const subtitle = t
    ? `${Math.round(t.altFt).toLocaleString("en-US")} ft, ${Math.round(t.gsKt)} kt, ${t.engines > 0 ? `${t.engines} engine${t.engines > 1 ? "s" : ""} running` : "engines off"}`
    : "Announcements start when the simulator is connected.";

  return (
    <PanelStack>
      <Panel
        title="Cabin"
        subtitle={t ? `${CABIN_PHASE_LABEL[st.cabin.key] ?? st.cabin.key}, ${subtitle}` : subtitle}
        width="w-[860px]"
        className="min-h-0"
        actions={
          <>
            {st.muted && (
              <button onClick={toggleMute} className="press inline-flex h-8 items-center rounded-full bg-warn/15 px-3 text-[12px] font-medium text-warn" title="Switch the sound of the PA on again">
                Muted
              </button>
            )}
            {st.music !== null && (
              <button onClick={stopMusic} className="press inline-flex h-8 items-center gap-1.5 rounded-full bg-accent/15 px-3 text-[12px] font-medium text-accent" title="Stop the boarding music">
                <MusicIcon size={13} /> Stop music
              </button>
            )}
            {st.playing !== null && (
              <button onClick={stopPa} className="press inline-flex h-8 items-center gap-1.5 rounded-full bg-bad/15 px-3 text-[12px] font-medium text-bad">
                <StopIcon size={12} /> Stop
              </button>
            )}
            <button onClick={() => void resetFlight()} className="press inline-flex h-8 items-center rounded-full bg-panel-2 px-3 text-[12px] text-text hover:bg-panel-3" title="Arm every announcement again">
              New flight
            </button>
          </>
        }
      >
        {st.notice && (
          <div role="status" className={`fade-enter mb-3 rounded-xl px-3 py-2 text-[12.5px] ${st.notice.error ? "bg-bad/10 text-bad" : "bg-good/10 text-good"}`}>
            {st.notice.text}
          </div>
        )}
        <div className="sticky top-0 z-10 -mx-5 mb-3 bg-panel px-5 pb-2">
          <div className="flex" role="tablist" aria-label="Cabin">
            {TABS.map(([label, of]) => (
              <button key={label} role="tab" aria-selected={(of as readonly Tab[]).includes(tab)} onClick={() => setTab(of[0])} className="flex-1 whitespace-nowrap">
                {label}
                {label === "Sounds" && st.recording && <span className="ml-1.5 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-bad align-middle" />}
              </button>
            ))}
          </div>
          {SOUNDS.some(([id]) => id === tab) && (
            <div className="pt-3">
              <Segmented label="Sounds" value={tab} onChange={setTab} options={SOUNDS} />
            </div>
          )}
        </div>
        {!c ? (
          <Spinner />
        ) : (
          <div className="space-y-5 pb-2">
            {tab === "announcements" && <Announcements st={st} c={c} goLibrary={() => setTab("library")} goShared={() => setTab("shared")} />}
            {tab === "music" && <Music st={st} c={c} />}
            {tab === "library" && <Library c={c} />}
            {tab === "record" && <Record st={st} c={c} />}
            {tab === "studio" && <Studio c={c} />}
            {tab === "shared" && <Shared c={c} />}
            {tab === "sound" && (
              <>
                <Sound st={st} c={c} openEq={() => setEqOpen(true)} />
                {extended ? (
                  <>
                    <Joystick st={st} c={c} />
                    <Log st={st} />
                  </>
                ) : (
                  <p className="text-[13px] text-muted">Joystick buttons and the log of the PA are in the extended view, behind the gear at the top.</p>
                )}
              </>
            )}
          </div>
        )}
      </Panel>
      {eqOpen && <EqDialog onClose={() => setEqOpen(false)} />}
    </PanelStack>
  );
}

// ------------------------------------------------------------------ announcements

function Announcements({ st, c, goLibrary, goShared }: { st: OmroepState; c: OmroepConfig; goLibrary: () => void; goShared: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <ProfileBar st={st} c={c} onShare={goShared} />
      {c.sounds.length === 0 && (
        <div className="tile flex flex-wrap items-center justify-between gap-3 p-4">
          <p className="text-[12.5px] text-muted">Add or record a few announcements first, then choose which one plays at each moment. Or load a complete profile another pilot shared.</p>
          <Button variant="secondary" onClick={goLibrary}>
            Add sounds
          </Button>
        </div>
      )}
      {PHASE_GROUPS.map((g) => (
        <Group key={g} title={g}>
          {PHASES.filter((p) => p.group === g).map((p) => (
            <PhaseRow key={p.id} def={p} st={st} c={c} open={open === p.id} onToggle={() => setOpen(open === p.id ? null : p.id)} />
          ))}
        </Group>
      ))}
    </>
  );
}

function PhaseRow({ def, st, c, open, onToggle }: { def: PhaseDef; st: OmroepState; c: OmroepConfig; open: boolean; onToggle: () => void }) {
  const pc = c.phases[def.id];
  const playing = st.playing === def.id;
  const recent = st.recent.includes(def.id);
  const fired = st.fired.includes(def.id);
  const names = pc.sounds.map((id) => c.sounds.find((s) => s.id === id)?.name).filter(Boolean);
  const unassigned = c.sounds.filter((s) => !pc.sounds.includes(s.id));
  return (
    <div className={`py-2.5 transition-colors ${recent ? "-mx-4 bg-accent/10 px-4" : ""}`}>
      <div className="flex items-center gap-3">
        <button onClick={onToggle} className="min-w-0 flex-1 text-left" aria-expanded={open}>
          <div className="flex items-center gap-2">
            <span className={`text-body ${pc.enabled ? "text-text" : "text-muted line-through decoration-1"}`}>{def.name}</span>
            {playing ? <StatusPill tone="accent">Playing</StatusPill> : fired ? <StatusPill tone="muted">Done</StatusPill> : null}
          </div>
          <div className="mt-0.5 truncate text-[11.5px] text-muted">
            {byTime(pc) ? `Morning, afternoon and evening${pc.delay ? `, after ${pc.delay} s` : ""}` : names.length ? `${names.length > 1 ? `${names.length} sounds, ${modeLabel(pc.mode)}` : names[0]}${pc.delay ? `, after ${pc.delay} s` : ""}` : "No sound yet"}, {def.trigger}
          </div>
        </button>
        <button className={iconBtn} disabled={!phaseReady(pc)} onClick={() => triggerPhase(def.id, { manual: true })} aria-label={`Play ${def.name}`} title="Play now">
          <PlayIcon size={14} />
        </button>
        <Toggle checked={pc.enabled} onChange={(v) => updatePhase(def.id, { enabled: v })} label={`${def.name} on`} />
      </div>
      {open && (
        <div className="fade-enter mt-3 space-y-3 rounded-xl bg-panel-2 p-3">
          <div className="flex flex-wrap gap-1.5">
            {pc.sounds.map((id) => {
              const s = c.sounds.find((x) => x.id === id);
              return (
                <span key={id} className="inline-flex items-center gap-1 rounded-full bg-panel-3 py-1 pl-3 pr-1 text-[12px]">
                  {s?.name}
                  <button onClick={() => updatePhase(def.id, { sounds: pc.sounds.filter((x) => x !== id) })} className="grid h-5 w-5 place-items-center rounded-full text-muted hover:bg-panel hover:text-text" aria-label={`Remove ${s?.name}`}>
                    <XIcon size={11} />
                  </button>
                </span>
              );
            })}
            {unassigned.length > 0 && (
              <select value="" onChange={(e) => e.target.value && updatePhase(def.id, { sounds: [...pc.sounds, e.target.value] })} className={smallSelect} aria-label="Add a sound">
                <option value="">+ Add a sound</option>
                {unassigned.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
            {c.sounds.length === 0 && <span className="text-[12px] text-muted">The library is empty.</span>}
          </div>
          <TimeSounds def={def} c={c} />
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            {pc.sounds.length > 1 && (
              <Segmented<PlayMode>
                label="Which sound"
                value={pc.mode}
                options={[
                  ["random", "Random"],
                  ["sequence", "In turn"],
                  ["all", "All, one after another"],
                ]}
                onChange={(v) => updatePhase(def.id, { mode: v })}
              />
            )}
            <label className="flex items-center gap-2 text-[12px] text-muted">
              Wait
              <input
                type="number"
                min={0}
                max={600}
                value={pc.delay}
                onChange={(e) => updatePhase(def.id, { delay: Math.max(0, Math.min(600, Number(e.target.value) || 0)) })}
                className={`${smallSelect} w-16 text-right`}
              />
              s
            </label>
            <Check checked={pc.chime} onChange={(v) => updatePhase(def.id, { chime: v })}>
              Chime first
            </Check>
          </div>
        </div>
      )}
    </div>
  );
}

const modeLabel = (m: PlayMode) => ({ random: "random", sequence: "in turn", all: "all" })[m];

// ------------------------------------------------------------------ library

function Library({ c }: { c: OmroepConfig }) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const used = (id: string) => [
    ...PHASES.filter((p) => phaseSounds(c.phases[p.id]).includes(id)).map((p) => p.name),
    ...(activeProfile(c).music?.includes(id) ? ["Boarding music"] : []),
    // Used by a profile that is not on now.
    ...c.profiles.filter((p) => p.id !== c.active && (p.music?.includes(id) || Object.values(p.phases).some((pc) => phaseSounds(pc).includes(id)))).map((p) => `profile “${p.name}”`),
  ];
  return (
    <>
      <DropFiles title="Drop audio files here" hint={`${ALLOWED_EXT.map((e) => e.toUpperCase()).join(", ")}. They are copied into Kronos Flight.`} onFiles={(f) => void importFiles(f)}>
        <Button variant="secondary" onClick={() => void openFolder()}>
          <FolderIcon size={14} /> Folder
        </Button>
      </DropFiles>
      {c.sounds.length > 0 && (
        <Group title={`Sounds ${c.sounds.length}`}>
          {c.sounds.map((s) => {
            const u = used(s.id);
            return (
              <div key={s.id} className="flex items-center gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <input
                    defaultValue={s.name}
                    key={s.name}
                    onBlur={(e) => e.target.value.trim() !== s.name && renameSound(s.id, e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    className="w-full truncate rounded-md bg-transparent px-1 py-0.5 text-body text-text hover:bg-panel-2 focus:bg-panel-3 focus:outline-none"
                    aria-label="Sound name"
                  />
                  <div className="truncate px-1 text-[11.5px] text-muted">
                    <span className="tabular">{fmtDuration(s.duration)}</span>
                    {u.length ? `, ${u.join(", ")}` : ", not used yet"}
                  </div>
                </div>
                <button className={iconBtn} onClick={() => void playSound(s.id)} title="Play through the PA" aria-label={`Play ${s.name} through the PA`}>
                  <PlayIcon size={14} />
                </button>
                <button className={iconBtn} onClick={() => void playSound(s.id, true)} title="Play without the PA effect" aria-label={`Play ${s.name} without the PA effect`}>
                  <WaveIcon size={15} />
                </button>
                {confirm === s.id ? (
                  <span className="flex items-center gap-1">
                    <button
                      onClick={() => {
                        setConfirm(null);
                        void deleteSound(s.id);
                      }}
                      className="rounded-full bg-bad/15 px-3 py-1 text-[12px] font-medium text-bad"
                    >
                      Delete
                    </button>
                    <button onClick={() => setConfirm(null)} className="rounded-full px-2 py-1 text-[12px] text-muted hover:text-text">
                      Keep
                    </button>
                  </span>
                ) : (
                  <button className={`${iconBtn} hover:!text-bad`} onClick={() => setConfirm(s.id)} aria-label={`Delete ${s.name}`} title="Delete">
                    <TrashIcon size={15} />
                  </button>
                )}
              </div>
            );
          })}
        </Group>
      )}
    </>
  );
}

// ------------------------------------------------------------------ record

function Record({ st, c }: { st: OmroepState; c: OmroepConfig }) {
  const level = useMeter();
  const [now, setNow] = useState(Date.now());
  const [name, setName] = useState("");
  const [phase, setPhase] = useState("");
  const [prefs, setPrefs] = useState({ ...recordPrefs });
  const rec = st.recording;
  useEffect(() => {
    if (!rec) return;
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, [rec]);
  const secs = rec ? Math.max(0, (now - rec.startedAt) / 1000) : 0;
  const setPref = (k: keyof typeof recordPrefs, v: boolean) => {
    recordPrefs[k] = v;
    setPrefs({ ...recordPrefs });
  };
  return (
    <>
      <section className="tile space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={toggleRecord}
            disabled={rec?.mode === "ptt"}
            className={`press inline-flex h-11 items-center gap-2 rounded-full px-5 text-[13px] font-medium disabled:opacity-40 ${rec?.mode === "rec" ? "bg-bad text-white" : "bg-solid text-solid-ink"}`}
          >
            <span className={`h-2.5 w-2.5 rounded-full ${rec?.mode === "rec" ? "animate-pulse bg-white" : "bg-bad"}`} />
            {rec?.mode === "rec" ? "Stop recording" : "Record"}
          </button>
          <button
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              pttStart();
            }}
            onPointerUp={pttEnd}
            onPointerCancel={pttEnd}
            disabled={rec?.mode === "rec"}
            className={`press inline-flex h-11 select-none items-center gap-2 rounded-full px-5 text-[13px] font-medium disabled:opacity-40 ${rec?.mode === "ptt" ? "bg-accent text-black" : "bg-panel-3 text-text"}`}
          >
            <MicIcon size={15} /> {rec?.mode === "ptt" ? "On the PA…" : "Hold for live PA"}
          </button>
          <button onClick={() => void instantReplay()} disabled={!st.take} className="press inline-flex h-11 items-center gap-2 rounded-full bg-panel-3 px-5 text-[13px] font-medium text-text disabled:opacity-40">
            <ReplayIcon size={15} /> Instant replay
          </button>
          <div className="ml-auto flex min-w-[140px] flex-1 items-center gap-3">
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-panel-3" aria-hidden>
              <div className={`h-full rounded-full transition-[width] duration-75 ${level > 0.9 ? "bg-bad" : "bg-good"}`} style={{ width: `${level * 100}%` }} />
            </div>
            <span className="tabular w-10 text-right text-[12px] text-muted">{rec ? fmtDuration(secs) || "0:00" : ""}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          <Check checked={prefs.autoReplay} onChange={(v) => setPref("autoReplay", v)}>
            Replay a recording when it stops
          </Check>
          <Check checked={prefs.replayChime} onChange={(v) => setPref("replayChime", v)}>
            Chime before a replay
          </Check>
        </div>
        <p className="text-[11.5px] text-muted">
          Keys on this page: <Kbd>R</Kbd> record, <Kbd>P</Kbd> replay, hold <Kbd>V</Kbd> for live PA, <Kbd>M</Kbd> music, <Kbd>Esc</Kbd> stop. Joystick buttons work everywhere.
        </p>
      </section>

      {st.take && (
        <Group title={`Last recording, ${st.take.duration.toFixed(1)} s`} description="Keep it in the library, and choose straight away when it plays.">
          <div className="flex flex-wrap items-center gap-2 py-3">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, like ‘Welcome aboard’" className={`${smallSelect} min-w-[200px] flex-1 py-2`} aria-label="Name of the recording" />
            <select value={phase} onChange={(e) => setPhase(e.target.value)} className={`${smallSelect} py-2`} aria-label="Play it at">
              <option value="">Only in the library</option>
              {PHASES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <Button
              onClick={() => {
                void saveTake(name, phase);
                setName("");
                setPhase("");
              }}
            >
              Save
            </Button>
            <Button variant="ghost" onClick={discardTake}>
              Discard
            </Button>
          </div>
        </Group>
      )}
      {c.sounds.length === 0 && !st.take && <p className="px-1 text-[12px] text-muted">Recordings you keep appear in the library.</p>}
    </>
  );
}

const Kbd = ({ children }: { children: ReactNode }) => <kbd className="rounded bg-panel-3 px-1.5 py-0.5 font-mono text-[10.5px] text-text">{children}</kbd>;

// ------------------------------------------------------------------ PA sound

/** Where the PA plays and which microphone it records, with the system default as the first choice. */
export function AudioDevicesGroup({ c }: { c: OmroepConfig }) {
  const [dev, unlock] = useAudioDevices();
  const out = c.audio?.output ?? "";
  const inp = c.audio?.input ?? "";
  const name = (d: MediaDeviceInfo, i: number, kind: string) => d.label || `${kind} ${i + 1}`;
  // A chosen device that is unplugged stays in the list, so it is clear why the default plays.
  const missingOut = out && !dev.outputs.some((d) => d.deviceId === out);
  const missingIn = inp && !dev.inputs.some((d) => d.deviceId === inp);
  return (
    <Group
      title="Audio devices"
      description="Play the announcements on a headset or other speakers than the simulator, and pick the microphone you record with."
      action={
        !dev.named ? (
          <button onClick={() => void unlock()} className="shrink-0 whitespace-nowrap rounded-full bg-panel-3 px-3 py-1 text-[12px] text-text hover:bg-panel-2" title="Windows shows the devices once the microphone is allowed">
            Show devices
          </button>
        ) : undefined
      }
    >
      <Row label="Output" hint={dev.canChooseOutput ? "Every announcement, the chime, the studio and previews play here." : "This version of WebView2 cannot choose an output; the PA plays on the Windows default."}>
        <div className="flex items-center gap-1.5">
          <select
            value={out}
            disabled={!dev.canChooseOutput}
            onChange={(e) => void setOutputDevice(e.target.value, e.target.selectedOptions[0]?.textContent ?? "")}
            className={`${smallSelect} max-w-[260px] disabled:opacity-50`}
            aria-label="Output device"
          >
            <option value="">System default</option>
            {dev.outputs.map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>
                {name(d, i, "Output")}
              </option>
            ))}
            {missingOut && <option value={out}>{c.audio?.outputLabel || "Chosen device"} (not connected)</option>}
          </select>
          <button className={iconBtn} disabled={!dev.canChooseOutput} onClick={() => void testChime()} aria-label="Test the output with the chime" title="Test with the chime">
            <PlayIcon size={14} />
          </button>
        </div>
      </Row>
      <Row label="Microphone" hint="For recording and the live PA.">
        <select
          value={inp}
          onChange={(e) => setInputDevice(e.target.value, e.target.selectedOptions[0]?.textContent ?? "")}
          className={`${smallSelect} max-w-[260px]`}
          aria-label="Microphone"
        >
          <option value="">System default</option>
          {dev.inputs.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {name(d, i, "Microphone")}
            </option>
          ))}
          {missingIn && <option value={inp}>{c.audio?.inputLabel || "Chosen microphone"} (not connected)</option>}
        </select>
      </Row>
    </Group>
  );
}

function Sound({ st, c, openEq }: { st: OmroepState; c: OmroepConfig; openEq: () => void }) {
  const fx = c.fx;
  const mini = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (mini.current) drawMini(mini.current, engine(), fx.eq);
  });
  const preset = PRESETS[fx.preset];
  const profile = activeProfile(c);
  return (
    <>
      <AudioDevicesGroup c={c} />
      <Group title="Aircraft" description="Each preset copies the PA system of an aircraft family: its speakers, amplifier and cabin.">
        <Row
          label="Follow the aircraft"
          hint={
            profile.types.length
              ? `The profile “${profile.name}” is made for certain aircraft and brings its own PA sound.`
              : `${st.aircraft?.type ? `${st.aircraft.type} is in the simulator. ` : ""}Use the PA sound of the aircraft in the simulator. A preset you choose yourself is remembered for that aircraft.`
          }
        >
          <Toggle checked={c.auto.sound} onChange={(v) => setAuto({ sound: v })} label="PA sound follows the aircraft" />
        </Row>
        <div className="space-y-3 py-3">
          <PresetBar />
          <p className="text-[12px] text-muted">
            {presetName(fx, c.userPresets) ?? "Unknown preset"}
            {preset ? `, ${preset.types}` : ""}
          </p>
          <button onClick={openEq} className="group block w-full overflow-hidden rounded-xl bg-[#0d1017] text-left ring-1 ring-inset ring-white/5" aria-label="Tune the PA">
            <canvas ref={mini} className="block h-[110px] w-full" />
            <span className="flex items-center justify-between px-3 py-2 text-[12px] text-white/70 group-hover:text-white">
              <span>EQ, amplifier, speakers, cabin and noise</span>
              <span className="inline-flex items-center gap-1.5 font-medium">
                <SlidersIcon size={14} /> Tune the PA…
              </span>
            </span>
          </button>
        </div>
      </Group>
      <Group title="Chime">
        <Row label="Chime" hint="Plays before an announcement when that announcement has ‘Chime first’ on.">
          <div className="flex items-center gap-1.5">
            <select
              value={fx.chime}
              onChange={(e) => {
                fx.chime = e.target.value;
                fxChanged(false);
              }}
              className={`${smallSelect} max-w-[240px]`}
              aria-label="Chime"
            >
              {Object.entries(CHIMES).map(([k, ch]) => (
                <option key={k} value={k}>
                  {ch.label}
                </option>
              ))}
              {c.sounds.length > 0 && (
                <optgroup label="From your library">
                  {c.sounds.map((s) => (
                    <option key={s.id} value={`sound:${s.id}`}>
                      {s.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <button className={iconBtn} onClick={() => void testChime()} aria-label="Play the chime" title="Play the chime">
              <PlayIcon size={14} />
            </button>
          </div>
        </Row>
        <div className="py-3">
          <Slider
            label="Chime volume"
            value={fx.chimeVolume}
            min={0}
            max={1}
            format={fmtPct}
            onChange={(v) => {
              fx.chimeVolume = v;
              fxChanged(false);
            }}
          />
        </div>
      </Group>
      <Group title="Volume">
        <div className="space-y-3 py-3">
          <Slider
            label="PA volume"
            value={fx.volume}
            min={0}
            max={MAX_VOLUME}
            format={fmtPct}
            onChange={setPaVolume}
          />
          <p className="text-[11.5px] text-muted">
            As in the aircraft, the PA is {fx.engineBoost ? `${fx.engineBoost} dB` : "no"} louder once the engines run. Without a simulator it plays at the engines-running level.
          </p>
        </div>
      </Group>
    </>
  );
}

// ------------------------------------------------------------------ joystick

function Joystick({ st, c }: { st: OmroepState; c: OmroepConfig }) {
  // The Stream Deck plugin has PA keys too (live PA, record, announcements).
  const [printerSettings, savePrinter] = usePrinterSettings();
  const rows: [string, string, string?][] = [...BIND_ACTIONS.map((a) => [a.id, a.label, "hint" in a ? a.hint : undefined] as [string, string, string?]), ...PHASES.map((p) => [`phase:${p.id}`, p.name] as [string, string])];
  const row = ([id, label, hint]: [string, string, string?]) => {
    const b = c.bindings[id];
    const capturing = st.capturing === id;
    return (
      <div key={id} className="flex items-center gap-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="text-body text-text">{label}</div>
          {hint && <div className="text-[11.5px] text-muted">{hint}</div>}
        </div>
        {capturing ? (
          <span className="animate-pulse text-[12px] text-accent">Press a button…</span>
        ) : b ? (
          <span className="pill max-w-[260px] truncate">{bindingText(b)}</span>
        ) : (
          <span className="text-[12px] text-muted">Not set</span>
        )}
        <button
          onClick={() => startBindCapture(id)}
          className={`press rounded-full px-3 py-1 text-[12px] font-medium ${capturing ? "bg-panel-3 text-text" : "bg-panel-2 text-text hover:bg-panel-3"}`}
        >
          {capturing ? "Cancel" : b ? "Change" : "Set"}
        </button>
        <button className={iconBtn} disabled={!b} onClick={() => clearBinding(id)} aria-label={`Clear ${label}`} title="Clear">
          <XIcon size={13} />
        </button>
      </div>
    );
  };
  return (
    <>
      <Group
        title="Controllers"
        description="Joysticks, throttles and button boxes connected to Windows. Buttons work on every screen, also while Kronos Flight is in the tray."
        action={st.devices.length ? <StatusPill tone="good">{st.devices.length} found</StatusPill> : <StatusPill tone="muted">None found</StatusPill>}
      >
        {st.devices.length ? (
          st.devices.map((d) => (
            <div key={d.key} className="flex items-center justify-between py-2.5">
              <span className="text-body text-text">{d.name}</span>
              <span className="text-[11.5px] text-muted">{d.buttons} buttons</span>
            </div>
          ))
        ) : (
          <p className="py-3 text-[12px] text-muted">Plug in a controller; it appears here within a few seconds.</p>
        )}
      </Group>
      <Group title="PA buttons" description="Choose Set, then press the button on your controller (within 10 seconds).">
        {rows.slice(0, BIND_ACTIONS.length).map(row)}
      </Group>
      <Group title="Announcement buttons" description="Play an announcement by hand.">
        {rows.slice(BIND_ACTIONS.length).map(row)}
      </Group>
      {printerSettings && <StreamDeck s={printerSettings} save={savePrinter} />}
    </>
  );
}

// ------------------------------------------------------------------ log

function Log({ st }: { st: OmroepState }) {
  if (!st.log.length) return <p className="px-1 py-6 text-center text-[12.5px] text-muted">Nothing has happened yet.</p>;
  return (
    <div className="tile divide-y divide-hair px-4">
      {st.log.map((l, i) => (
        <div key={`${l.time}-${i}`} className="flex gap-3 py-2 text-[12.5px]">
          <span className="tabular shrink-0 text-muted">{new Date(l.time).toLocaleTimeString("en-GB")}</span>
          <span className={l.error ? "text-bad" : "text-text"}>{l.text}</span>
        </div>
      ))}
    </div>
  );
}
