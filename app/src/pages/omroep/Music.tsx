import { useState } from "react";
import { MUSIC_ENDS, PHASES, type MusicEnd } from "../../lib/omroep/phases";
import { MAX_VOLUME, activeProfile, importMusic, musicList, setMusic, setMusicList, startMusic, stopMusic, toggleMusic, type OmroepConfig, type OmroepState } from "../../lib/omroep/store";
import { Group, Row, Toggle } from "../settings/controls";
import { DropFiles } from "./DropFiles";
import { MusicIcon, NextIcon, PlayIcon, Slider, StopIcon, XIcon, fmtDuration, fmtPct, smallSelect } from "./controls";

const iconBtn = "icon-pop grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted hover:bg-panel-3 hover:text-text disabled:opacity-30";

/** Boarding music through the cabin speakers: what plays, and when. */
export function Music({ st, c }: { st: OmroepState; c: OmroepConfig }) {
  const [busy, setBusy] = useState(false);
  const m = c.music;
  const { ids, own } = musicList(c);
  const list = ids.map((id) => c.sounds.find((s) => s.id === id)).filter((s) => s !== undefined);
  const now = c.sounds.find((s) => s.id === st.music);
  const profile = activeProfile(c);
  const mine = profile.music ?? [];
  const others = c.sounds.filter((s) => !mine.includes(s.id));
  const add = async (files: File[]) => {
    setBusy(true);
    await importMusic(files);
    setBusy(false);
  };
  return (
    <>
      <section className="tile space-y-4 p-4">
        <div className="flex items-center gap-3">
          <button
            onClick={toggleMusic}
            disabled={!list.length}
            className={`press inline-flex h-11 shrink-0 items-center gap-2 rounded-full px-5 text-[13px] font-medium disabled:opacity-40 ${now ? "bg-panel-3 text-text" : "bg-solid text-solid-ink"}`}
          >
            {now ? <StopIcon size={13} /> : <PlayIcon size={14} />}
            {now ? "Stop music" : "Play music"}
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-body text-text">{now?.name ?? (list.length ? "Boarding music" : "No music yet")}</div>
            <div className="truncate text-[11.5px] text-muted">
              {now ? (st.playing !== null || st.recording ? "Quieter while someone speaks" : "Playing through the cabin speakers") : list.length ? `${list.length} ${list.length === 1 ? "piece" : "pieces"}` : "Add your own music below."}
            </div>
          </div>
          {now && list.length > 1 && (
            <button className={iconBtn} onClick={() => startMusic()} aria-label="Next piece" title="Next">
              <NextIcon size={16} />
            </button>
          )}
        </div>
        <Slider label="Music volume" value={m.volume} min={0} max={MAX_VOLUME} format={fmtPct} onChange={(volume) => setMusic({ volume })} />
      </section>

      <DropFiles title={busy ? "Adding…" : "Drop music here"} hint="MP3 is best. A long mix is fine too. Your music stays on this computer; it is left out when you share a profile." onFiles={(f) => void add(f)}>
        {others.length > 0 && (
          <select value="" onChange={(e) => e.target.value && setMusicList([...mine, e.target.value])} className={`${smallSelect} max-w-[180px]`} aria-label="Add music from the library">
            <option value="">From the library</option>
            {others.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
      </DropFiles>

      {list.length > 0 && (
        <Group
          title={`Music · ${profile.name}`}
          description={own ? undefined : `“${profile.name}” has no music of its own, so it plays the music of the default profile. Add music to give it its own.`}
        >
          {list.map((s) => (
            <div key={s.id} className="flex items-center gap-2 py-2">
              <span className={`grid h-8 w-6 shrink-0 place-items-center ${s.id === st.music ? "text-accent" : "text-muted"}`}>
                <MusicIcon size={15} />
              </span>
              <div className="min-w-0 flex-1">
                <div className={`truncate text-body ${s.id === st.music ? "text-accent" : "text-text"}`}>{s.name}</div>
                <div className="tabular text-[11.5px] text-muted">{fmtDuration(s.duration)}</div>
              </div>
              <button className={iconBtn} onClick={() => (s.id === st.music ? stopMusic() : startMusic(s.id))} aria-label={`${s.id === st.music ? "Stop" : "Play"} ${s.name}`} title={s.id === st.music ? "Stop" : "Play"}>
                {s.id === st.music ? <StopIcon size={13} /> : <PlayIcon size={14} />}
              </button>
              {own && (
                <button className={iconBtn} onClick={() => setMusicList(mine.filter((x) => x !== s.id))} aria-label={`Remove ${s.name} from the music`} title="Remove from the music (it stays in the library)">
                  <XIcon size={13} />
                </button>
              )}
            </div>
          ))}
          <Row label="Shuffle" hint="Off: in the order above.">
            <Toggle checked={m.shuffle} onChange={(shuffle) => setMusic({ shuffle })} label="Shuffle" />
          </Row>
        </Group>
      )}

      <Group title="When it plays" description="Announcements and the live PA go first: the music goes down, and comes back afterwards.">
        <Row label="Start by itself while boarding" hint="At the gate with the engines off, when the simulator connects or you choose New flight.">
          <Toggle checked={m.auto} onChange={(auto) => setMusic({ auto })} label="Start by itself while boarding" />
        </Row>
        {m.auto && (
          <>
            <Row label="Stop at" hint="It fades out. Not every aircraft reports its doors; then it stops at the pushback.">
              <select value={m.end} onChange={(e) => setMusic({ end: e.target.value as MusicEnd })} className={smallSelect} aria-label="Stop the music at">
                {MUSIC_ENDS.map((id) => (
                  <option key={id} value={id}>
                    {id === "taxi_out" ? "Taxi out" : PHASES.find((p) => p.id === id)!.name}
                  </option>
                ))}
              </select>
            </Row>
            <Row label="Again after landing" hint="At the gate once the engines are off, for ten minutes.">
              <Toggle checked={m.after} onChange={(after) => setMusic({ after })} label="Again after landing" />
            </Row>
          </>
        )}
      </Group>
    </>
  );
}
