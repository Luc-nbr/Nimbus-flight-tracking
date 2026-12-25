import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { askConfirm } from "../../components/ConfirmDialog";
import { Button } from "../../components/ui";
import { useAuth } from "../../lib/auth";
import { timeAgo } from "../../lib/format";
import { DEFAULT_PROFILE, FAMILIES, FAMILY_GROUPS, completeness, profileFor, typeLabel } from "../../lib/omroep/profiles";
import { LANGUAGES, type ShareSort } from "../../lib/omroep/share";
import { listProfiles, loadShared, profileFile, profileSounds, shareProfile, unshareProfile, type SharedProfile } from "../../lib/omroep/shareProfiles";
import { activeProfile, chooseProfile, notify, type OmroepConfig } from "../../lib/omroep/store";
import { Group, Segmented } from "../settings/controls";
import { PlayIcon, StopIcon, TrashIcon, UploadIcon, fmtDuration, smallSelect } from "./controls";
import { usePreview } from "./usePreview";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const fmtSize = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} kB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

/** Share one of your profiles; every announcement that is on needs a sound. */
function ShareForm({ c, userId, onDone }: { c: OmroepConfig; userId: string; onDone: () => void }) {
  const [id, setId] = useState(activeProfile(c).id);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [language, setLanguage] = useState("en");
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const p = c.profiles.find((x) => x.id === id) ?? activeProfile(c);
  const isDefault = p.id === DEFAULT_PROFILE;
  const { missing, complete, total } = completeness(p);
  const go = async () => {
    setProgress([0, 1]);
    try {
      const title = (isDefault ? name : p.name).trim();
      await shareProfile(userId, { ...p, name: title }, { description, language }, (a, b) => setProgress([a, b]));
      notify(`Shared: ${title}. Thank you!`);
      onDone();
    } catch (e) {
      notify(`Sharing failed: ${errText(e)}`, true);
    } finally {
      setProgress(null);
    }
  };
  return (
    <div className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <select value={p.id} onChange={(e) => setId(e.target.value)} disabled={!!progress} className={`${smallSelect} max-w-[280px] py-2`} aria-label="Profile to share">
          {c.profiles.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        {isDefault && <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Name for other pilots" className={`${smallSelect} min-w-[200px] flex-1 py-2`} aria-label="Name for other pilots" />}
        <select value={language} onChange={(e) => setLanguage(e.target.value)} className={`${smallSelect} py-2`} aria-label="Language">
          {LANGUAGES.map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <span className="text-[12px] text-muted">{profileFor(p) || "Any airline and aircraft"}</span>
      </div>
      <textarea
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        maxLength={500}
        rows={2}
        placeholder="Anything worth knowing about this profile (optional)"
        className="w-full resize-none rounded-xl border border-transparent bg-panel-3 px-3 py-2 text-[12.5px] text-text focus:border-solid focus:outline-none"
        aria-label="Description"
      />
      {!complete && (
        <p className="rounded-xl bg-warn/10 px-3 py-2 text-[12px] text-warn">
          {total ? `Not complete yet. Add a sound, or switch the announcement off: ${missing.map((m) => m.name).join(", ")}.` : "Every announcement of this profile is switched off."}
        </p>
      )}
      <div className="flex items-center justify-between gap-3">
        <p className="text-[11px] text-muted">Everyone can listen to and download what you share. Share only your own voice or sounds you may share.</p>
        <Button onClick={() => void go()} disabled={!complete || !!progress || (isDefault && !name.trim())}>
          <UploadIcon size={14} /> {progress ? `Sharing ${progress[0]}/${progress[1]}…` : "Share profile"}
        </Button>
      </div>
    </div>
  );
}

/** The sounds of a shared profile, to listen before loading it. */
function Inside({ s }: { s: SharedProfile }) {
  const q = useQuery({ queryKey: ["shared-profile", s.id], queryFn: () => profileSounds(s), staleTime: 600_000 });
  const [playing, listen] = usePreview();
  if (q.isLoading) return <div className="my-3 h-0.5 w-24 animate-pulse rounded-full bg-accent" />;
  if (q.error) return <p className="mt-2 text-[12px] text-bad">{errText(q.error)}</p>;
  return (
    <ul className="fade-enter mt-2 grid gap-x-4 rounded-xl bg-panel-2 p-2 sm:grid-cols-2">
      {q.data?.map((x, i) => {
        const id = `${s.id}-${i}`;
        return (
          <li key={id} className="flex min-w-0 items-center gap-2 py-0.5">
            <button onClick={() => void listen(id, () => profileFile(s, x.file))} className="icon-pop grid h-6 w-6 shrink-0 place-items-center rounded-full bg-panel-3 text-text" aria-label={playing === id ? `Stop ${x.name}` : `Listen to ${x.name}`}>
              {playing === id ? <StopIcon size={9} /> : <PlayIcon size={10} />}
            </button>
            <span className="min-w-0 truncate text-[12px] text-text" title={x.name}>
              {x.phase}
              <span className="text-muted">
                {x.slot ? ` · ${x.slot.toLowerCase()}` : ""}
                {x.duration ? ` · ${fmtDuration(x.duration)}` : ""}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Find and load other pilots' complete profiles, and share your own. */
export function SharedProfiles({ c }: { c: OmroepConfig }) {
  const { session } = useAuth();
  const me = session?.user.id;
  const qc = useQueryClient();
  const [query, setQuery] = useState("");
  const [aircraft, setAircraft] = useState("");
  const [language, setLanguage] = useState("");
  const [sort, setSort] = useState<ShareSort>("popular");
  const [mineOnly, setMineOnly] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [loading, setLoading] = useState<{ id: string; done: number; total: number } | null>(null);

  const list = useQuery({
    queryKey: ["shared-profiles", query, aircraft, language, sort, mineOnly ? me : null],
    queryFn: () => listProfiles({ query, aircraft, language, sort, mine: mineOnly ? me : undefined }),
    staleTime: 60_000,
    retry: false,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["shared-profiles"] });

  const load = async (s: SharedProfile) => {
    setLoading({ id: s.id, done: 0, total: s.sounds });
    try {
      await loadShared(s, (done, total) => setLoading({ id: s.id, done, total }));
    } catch (e) {
      notify(`Loading failed: ${errText(e)}`, true);
    } finally {
      setLoading(null);
    }
  };
  const remove = async (s: SharedProfile) => {
    const ok = await askConfirm({ title: `Stop sharing “${s.name}”?`, message: "It is removed for everyone. Pilots who already loaded it keep their copy.", confirm: "Stop sharing", danger: true });
    if (!ok) return;
    try {
      await unshareProfile(s);
      refresh();
    } catch (e) {
      notify(`Could not remove it: ${errText(e)}`, true);
    }
  };

  return (
    <>
      {me ? (
        <Group
          title="Share a profile"
          description="Give other pilots your complete set of announcements, with its PA sound."
          action={
            <button onClick={() => setSharing((o) => !o)} className="shrink-0 rounded-full bg-panel-3 px-3 py-1 text-[12px] text-text hover:bg-panel-2">
              {sharing ? "Close" : "Share a profile"}
            </button>
          }
        >
          {sharing && <ShareForm c={c} userId={me} onDone={() => (setSharing(false), refresh())} />}
        </Group>
      ) : (
        <p className="px-1 text-[12px] text-muted">Sign in to share your own profiles.</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name or airline…" className={`${smallSelect} min-w-[180px] flex-1 py-2`} aria-label="Search shared profiles" />
        <select value={aircraft} onChange={(e) => setAircraft(e.target.value)} className={`${smallSelect} max-w-[180px] py-2`} aria-label="Aircraft">
          <option value="">Every aircraft</option>
          {FAMILY_GROUPS.map((g) => (
            <optgroup key={g} label={g}>
              {FAMILIES.filter((f) => f.group === g).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </optgroup>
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
        <Segmented<ShareSort>
          label="Sort"
          value={sort}
          options={[
            ["popular", "Popular"],
            ["new", "Newest"],
          ]}
          onChange={setSort}
        />
        {me && (
          <label className="inline-flex items-center gap-1.5 text-[12px] text-muted">
            <input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} className="h-3.5 w-3.5 accent-[var(--solid)]" /> Mine
          </label>
        )}
      </div>

      {list.isLoading ? (
        <div className="mx-auto my-8 h-0.5 w-24 animate-pulse rounded-full bg-accent" />
      ) : list.error ? (
        <p className="rounded-xl bg-bad/10 px-3 py-2 text-[12.5px] text-bad">Shared profiles are not available: {errText(list.error)}</p>
      ) : !list.data?.length ? (
        <p className="px-1 py-6 text-center text-[12.5px] text-muted">{query || aircraft || language || mineOnly ? "Nothing matches. Try other filters." : "Nothing shared yet. Be the first to share a profile."}</p>
      ) : (
        <Group title={`Shared profiles · ${list.data.length}`}>
          {list.data.map((s) => {
            const by = s.pilot?.display_name || s.pilot?.username || "A pilot";
            const mine = c.profiles.find((p) => p.sharedId === s.id);
            const tags = [s.airline_name || s.airline, ...s.aircraft.map(typeLabel), LANGUAGES.find((l) => l[0] === s.language)?.[1]].filter(Boolean);
            const busy = loading?.id === s.id;
            return (
              <div key={s.id} className="py-3">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-body text-text">{s.name}</div>
                    <div className="truncate text-[11.5px] text-muted">
                      {s.pilot?.username ? (
                        <Link to={`/pilots/${s.pilot.username}`} className="hover:text-text">
                          {by}
                        </Link>
                      ) : (
                        by
                      )}
                      {` · ${timeAgo(s.created_at)} · ${s.sounds} ${s.sounds === 1 ? "sound" : "sounds"}, ${fmtSize(s.size_bytes)} · ${s.downloads} ${s.downloads === 1 ? "download" : "downloads"}`}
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
                    {mine ? (
                      <Button variant="secondary" onClick={() => chooseProfile(mine.id)} disabled={c.active === mine.id}>
                        {c.active === mine.id ? "In use" : "Use"}
                      </Button>
                    ) : (
                      <Button onClick={() => void load(s)} disabled={!!loading}>
                        {busy ? `Loading ${loading.done}/${loading.total}…` : "Load"}
                      </Button>
                    )}
                    <button onClick={() => setOpen(open === s.id ? null : s.id)} aria-expanded={open === s.id} className="text-[11.5px] text-muted hover:text-text">
                      {open === s.id ? "Close" : "Listen first"}
                    </button>
                    {s.user_id === me && (
                      <button onClick={() => void remove(s)} className="inline-flex items-center gap-1 text-[11.5px] text-muted hover:text-bad">
                        <TrashIcon size={12} /> Stop sharing
                      </button>
                    )}
                  </div>
                </div>
                {open === s.id && <Inside s={s} />}
              </div>
            );
          })}
        </Group>
      )}
    </>
  );
}
