import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { askConfirm } from "../../components/ConfirmDialog";
import { Button } from "../../components/ui";
import { useAuth } from "../../lib/auth";
import { timeAgo } from "../../lib/format";
import { PHASES } from "../../lib/omroep/phases";
import { LANGUAGES, addShared, listShared, shareSound, sharedBytes, unshare, type SharedSound, type ShareSort } from "../../lib/omroep/share";
import { engine, notify, stopAll, type OmroepConfig } from "../../lib/omroep/store";
import { Group } from "../settings/controls";
import { PlayIcon, StopIcon, TrashIcon, UploadIcon, fmtDuration, smallSelect } from "./controls";

const phaseName = (id: string | null) => (id ? (PHASES.find((p) => p.id === id)?.name ?? id) : null);
const langName = (id: string | null) => (id ? (LANGUAGES.find((l) => l[0] === id)?.[1] ?? id) : null);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// One preview at a time.
let preview: { id: string; stop: () => void } | null = null;

/** Share a sound from your library. */
function ShareForm({ c, userId, onDone }: { c: OmroepConfig; userId: string; onDone: () => void }) {
  const [sound, setSound] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [phase, setPhase] = useState("");
  const [language, setLanguage] = useState("en");
  const [airline, setAirline] = useState("");
  const [busy, setBusy] = useState(false);
  const pick = (id: string) => {
    setSound(id);
    const s = c.sounds.find((x) => x.id === id);
    if (s && !title) setTitle(s.name);
    // The phase it plays at in your own PA, as a first guess.
    const used = PHASES.find((p) => c.phases[p.id]?.sounds.includes(id));
    if (used && !phase) setPhase(used.id);
  };
  const go = async () => {
    if (!sound) return;
    setBusy(true);
    try {
      await shareSound(userId, sound, { title, description, phase, language, airline });
      notify(`Shared: ${title || "your sound"}. Thank you!`);
      setSound("");
      setTitle("");
      setDescription("");
      setPhase("");
      setAirline("");
      onDone();
    } catch (e) {
      notify(`Sharing failed: ${errText(e)}`, true);
    } finally {
      setBusy(false);
    }
  };
  if (!c.sounds.length) return <p className="px-1 py-3 text-[12px] text-muted">Record or add a sound to your library first, then share it here.</p>;
  return (
    <div className="space-y-2 py-3">
      <div className="flex flex-wrap gap-2">
        <select value={sound} onChange={(e) => pick(e.target.value)} className={`${smallSelect} py-2`} aria-label="Sound to share">
          <option value="">Choose a sound from your library…</option>
          {c.sounds.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.duration ? ` · ${fmtDuration(s.duration)}` : ""}
            </option>
          ))}
        </select>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Title, like ‘KLM welcome aboard’" className={`${smallSelect} min-w-[200px] flex-1 py-2`} aria-label="Title" />
      </div>
      <div className="flex flex-wrap gap-2">
        <select value={phase} onChange={(e) => setPhase(e.target.value)} className={`${smallSelect} py-2`} aria-label="Meant for">
          <option value="">Any moment</option>
          {PHASES.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select value={language} onChange={(e) => setLanguage(e.target.value)} className={`${smallSelect} py-2`} aria-label="Language">
          {LANGUAGES.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <input value={airline} onChange={(e) => setAirline(e.target.value.toUpperCase())} maxLength={8} placeholder="Airline (ICAO)" className={`${smallSelect} w-32 py-2`} aria-label="Airline ICAO code" />
      </div>
      <textarea
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        maxLength={500}
        rows={2}
        placeholder="What is said, and anything else worth knowing (optional)"
        className="w-full resize-none rounded-xl border border-transparent bg-panel-3 px-3 py-2 text-[12.5px] text-text focus:border-solid focus:outline-none"
        aria-label="Description"
      />
      <div className="flex items-center justify-between gap-3">
        <p className="text-[11px] text-muted">Everyone can listen to and download what you share. Share only your own voice or sounds you may share.</p>
        <Button onClick={() => void go()} disabled={!sound || busy}>
          <UploadIcon size={14} /> {busy ? "Sharing…" : "Share"}
        </Button>
      </div>
    </div>
  );
}

/** Find other pilots' announcements and share your own. */
export function Shared({ c }: { c: OmroepConfig }) {
  const { session } = useAuth();
  const me = session?.user.id;
  const qc = useQueryClient();
  const [query, setQuery] = useState("");
  const [phase, setPhase] = useState("");
  const [language, setLanguage] = useState("");
  const [sort, setSort] = useState<ShareSort>("popular");
  const [mineOnly, setMineOnly] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [target, setTarget] = useState<Record<string, string>>({});
  const [sharing, setSharing] = useState(false);

  const list = useQuery({
    queryKey: ["shared-sounds", query, phase, language, sort, mineOnly ? me : null],
    queryFn: () => listShared({ query, phase, language, sort, mine: mineOnly ? me : undefined }),
    staleTime: 60_000,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["shared-sounds"] });
  // Already in your library: by title (a sound you added keeps its title).
  const have = new Set(c.sounds.map((s) => s.name));

  const listen = async (s: SharedSound) => {
    if (preview?.id === s.id) {
      preview.stop();
      preview = null;
      setPlaying(null);
      return;
    }
    preview?.stop();
    stopAll();
    setPlaying(s.id);
    try {
      const pa = engine();
      pa.resume();
      const buf = await pa.ctx.decodeAudioData((await sharedBytes(s)).slice().buffer);
      const p = pa.playBuffer(buf, { dry: true });
      preview = { id: s.id, stop: () => p.stop() };
      await p;
    } catch (e) {
      notify(`Cannot play: ${errText(e)}`, true);
    } finally {
      if (preview?.id === s.id) preview = null;
      setPlaying((x) => (x === s.id ? null : x));
    }
  };

  const add = async (s: SharedSound) => {
    setBusy(s.id);
    try {
      if (await addShared(s, target[s.id] ?? s.phase ?? "")) refresh();
    } catch (e) {
      notify(`Download failed: ${errText(e)}`, true);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (s: SharedSound) => {
    const ok = await askConfirm({ title: `Stop sharing “${s.title}”?`, message: "It is removed for everyone. Copies others already added stay in their libraries.", confirm: "Stop sharing", danger: true });
    if (!ok) return;
    try {
      await unshare(s);
      refresh();
    } catch (e) {
      notify(`Could not remove it: ${errText(e)}`, true);
    }
  };

  return (
    <>
      {me ? (
        <Group
          title="Share an announcement"
          description="Upload a sound from your library for every Kronos Flight pilot."
          action={
            <button onClick={() => setSharing((o) => !o)} className="rounded-full bg-panel-3 px-3 py-1 text-[12px] text-text hover:bg-panel-2">
              {sharing ? "Close" : "Share a sound"}
            </button>
          }
        >
          {sharing && <ShareForm c={c} userId={me} onDone={() => (setSharing(false), refresh())} />}
        </Group>
      ) : (
        <p className="px-1 text-[12px] text-muted">Sign in to share your own announcements.</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search title, text or airline…" className={`${smallSelect} min-w-[180px] flex-1 py-2`} aria-label="Search shared sounds" />
        <select value={phase} onChange={(e) => setPhase(e.target.value)} className={`${smallSelect} py-2`} aria-label="Phase">
          <option value="">Every phase</option>
          {PHASES.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select value={language} onChange={(e) => setLanguage(e.target.value)} className={`${smallSelect} py-2`} aria-label="Language">
          <option value="">Every language</option>
          {LANGUAGES.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <div className="flex rounded-full bg-panel-3 p-0.5" role="tablist" aria-label="Sort">
          {(
            [
              ["popular", "Popular"],
              ["new", "Newest"],
            ] as const
          ).map(([k, label]) => (
            <button key={k} role="tab" aria-selected={sort === k} onClick={() => setSort(k)} className={`rounded-full px-3 py-1 text-[12px] ${sort === k ? "bg-panel text-text" : "text-muted hover:text-text"}`}>
              {label}
            </button>
          ))}
        </div>
        {me && (
          <label className="inline-flex items-center gap-1.5 text-[12px] text-muted">
            <input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} className="h-3.5 w-3.5 accent-[var(--solid)]" /> Mine
          </label>
        )}
      </div>

      {list.isLoading ? (
        <div className="mx-auto my-8 h-0.5 w-24 animate-pulse rounded-full bg-accent" />
      ) : list.error ? (
        <p className="rounded-xl bg-bad/10 px-3 py-2 text-[12.5px] text-bad">Shared sounds are not available: {errText(list.error)}</p>
      ) : !list.data?.length ? (
        <p className="px-1 py-6 text-center text-[12.5px] text-muted">{query || phase || language || mineOnly ? "Nothing matches. Try other filters." : "Nothing shared yet. Be the first to share an announcement."}</p>
      ) : (
        <Group title={`Shared sounds · ${list.data.length}`}>
          {list.data.map((s) => {
            const mine = s.user_id === me;
            const by = s.pilot?.display_name || s.pilot?.username || "A pilot";
            const tags = [phaseName(s.phase), langName(s.language), s.airline].filter(Boolean);
            return (
              <div key={s.id} className="flex items-start gap-3 py-2.5">
                <button
                  onClick={() => void listen(s)}
                  className="icon-pop mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-panel-3 text-text hover:bg-panel-2"
                  aria-label={playing === s.id ? `Stop ${s.title}` : `Listen to ${s.title}`}
                  title={playing === s.id ? "Stop" : "Listen (without the PA effect)"}
                >
                  {playing === s.id ? <StopIcon size={12} /> : <PlayIcon size={13} />}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-body text-text">{s.title}</div>
                  <div className="truncate text-[11.5px] text-muted">
                    {s.pilot?.username ? (
                      <Link to={`/pilots/${s.pilot.username}`} className="hover:text-text">
                        {by}
                      </Link>
                    ) : (
                      by
                    )}
                    {" · "}
                    {timeAgo(s.created_at)}
                    {s.duration_s ? ` · ${fmtDuration(s.duration_s)}` : ""} · {s.downloads} {s.downloads === 1 ? "download" : "downloads"}
                  </div>
                  {tags.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {tags.map((t) => (
                        <span key={t} className="rounded-md bg-panel-3 px-1.5 py-0.5 text-[10.5px] text-muted">
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                  {s.description && <p className="mt-1 line-clamp-2 text-[12px] text-muted">{s.description}</p>}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <select
                      value={target[s.id] ?? s.phase ?? ""}
                      onChange={(e) => setTarget((t) => ({ ...t, [s.id]: e.target.value }))}
                      className={`${smallSelect} max-w-[150px] py-1`}
                      aria-label="Play it at"
                    >
                      <option value="">Only in the library</option>
                      {PHASES.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <Button onClick={() => void add(s)} disabled={busy === s.id} variant={have.has(s.title) ? "secondary" : "primary"}>
                      {busy === s.id ? "Adding…" : have.has(s.title) ? "Add again" : "Add"}
                    </Button>
                  </div>
                  {mine && (
                    <button onClick={() => void remove(s)} className="inline-flex items-center gap-1 text-[11.5px] text-muted hover:text-bad">
                      <TrashIcon size={12} /> Stop sharing
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </Group>
      )}
    </>
  );
}
