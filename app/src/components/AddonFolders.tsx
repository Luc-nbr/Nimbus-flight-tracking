import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useEffect, useState, type ReactNode } from "react";
import { loadAddons, setCommunity, useAddons } from "../lib/addons";
import { removeSceneryFolder, replaceSceneryFolder, setCommunityOnly, switchSceneryFolder, useScenery, type SceneryFolder } from "../lib/scenery";
import "./addonFolders.css";
import { Button } from "./ui";

type Kind = SceneryFolder["kind"];

/** A folder with sheets in it: the ones the simulator loads are in the accent colour. */
const Folder = ({ x, on, name }: { x: number; on: boolean[]; name: string }) => (
  <g transform={`translate(${x} 0)`}>
    <path d="M0 18a4 4 0 0 1 4-4h16l5 6h31a4 4 0 0 1 4 4v34a4 4 0 0 1-4 4H4a4 4 0 0 1-4-4Z" fill="var(--hair-strong)" />
    {on.map((yes, i) => (
      <rect key={i} x={8 + i * 15.5} y="30" width="12.5" height="22" rx="2" fill={yes ? "var(--accent)" : "var(--card)"} stroke={yes ? "none" : "var(--hair-strong)"} />
    ))}
    <text x="30" y="77" textAnchor="middle" fontSize="10" fill="var(--muted-foreground)">
      {name}
    </text>
  </g>
);

/** How the add-ons get into the simulator, as a drawing. */
const Drawing = ({ managed }: { managed: boolean }) => (
  <svg viewBox="0 0 168 82" className="folder-drawing" aria-hidden>
    {managed ? (
      <>
        <Folder x={4} on={[true, false, true]} name="Your folder" />
        <path d="M70 41h26m-6-6 6 6-6 6" fill="none" stroke="var(--foreground)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        <Folder x={104} on={[true, true]} name="Community" />
      </>
    ) : (
      <Folder x={54} on={[true, true, true]} name="Community" />
    )}
  </svg>
);

function Way({ managed, chosen, title, children, onChoose }: { managed: boolean; chosen: boolean; title: string; children: ReactNode; onChoose: () => void }) {
  return (
    <button role="radio" aria-checked={chosen} onClick={onChoose} className="press folder-way">
      <Drawing managed={managed} />
      <b>{title}</b>
      <span>{children}</span>
    </button>
  );
}

const inside = (path: string, folder: string) => `${path.toLowerCase()}\\`.startsWith(`${folder.toLowerCase().replace(/\\+$/, "")}\\`);

/**
 * Where the pilot's add-ons are, and whether Kronos Flight may switch them:
 * from a folder of their own into Community, or only reading Community. In the
 * wizard and in Settings.
 */
export function AddonFolders() {
  const s = useScenery();
  const { state: addons } = useAddons();
  const [wrong, setWrong] = useState<{ kind: Kind; text: string } | null>(null);
  const libraries = s.folders.filter((f) => f.kind === "library");
  // Nothing chosen and nothing found: then neither is marked, and the pilot chooses.
  const [chose, setChose] = useState(false);
  const managed = !s.communityOnly && (chose || libraries.some((f) => !f.off));

  // How many are in each folder: the best sign that it is the right one.
  useEffect(() => void (s.ready && !s.scanning && loadAddons()), [s.ready, s.scanning]);
  const count = (f: SceneryFolder) => addons?.addons.filter((a) => (f.kind === "community" ? a.onIn.some((c) => c.toLowerCase() === f.path.toLowerCase()) : a.library && inside(a.path, f.path))).length;

  const pick = async (kind: Kind, instead?: SceneryFolder) => {
    setWrong(null);
    const picked = await openDialog({ directory: true, multiple: false, defaultPath: instead?.exists ? instead.path : undefined, title: kind === "community" ? "Your Community folder" : "The folder you keep your add-ons in" });
    if (typeof picked !== "string") return;
    if (kind === "library" && s.folders.some((f) => f.kind === "community" && (inside(picked, f.path) || inside(f.path, picked))))
      return setWrong({ kind, text: "That is, or contains, your Community folder. Choose the separate folder you keep your add-ons in, also the ones that are off." });
    await replaceSceneryFolder(instead?.path ?? null, picked, kind);
    if (kind === "community") await setCommunity(picked);
  };

  const list = (kind: Kind, title: string, hint: string, empty: string) => {
    const all = s.folders.filter((f) => f.kind === kind);
    const used = all.filter((f) => !f.off);
    return (
      <section className="folder-list body-enter" aria-label={title}>
        <h4>{title}</h4>
        <p>{hint}</p>
        {used.map((f) => {
          const n = count(f);
          return (
            <div key={f.path} className={`folder-well ${f.exists ? "" : "is-missing"}`}>
              <div className="min-w-0 flex-1">
                <div className="selectable folder-path" title={f.path}>
                  {/* From the end: that is where folders differ. */}
                  <bdi>{f.path}</bdi>
                </div>
                <div className="folder-found" role="status">
                  {!f.exists ? "Not found. Is its drive connected?" : n === undefined || s.scanning ? "Counting your add-ons…" : n ? `${n} ${n === 1 ? "add-on" : "add-ons"}${f.sim ? `, ${f.sim}` : ""}` : `No add-ons in here yet${f.sim ? `, ${f.sim}` : ""}`}
                </div>
              </div>
              {(f.custom || used.length > 1) && (
                <button onClick={() => void (f.custom ? removeSceneryFolder(f.path) : switchSceneryFolder(f.path, false))} className="press folder-small">
                  {f.custom ? "Remove" : "Do not use"}
                </button>
              )}
              <Button variant="secondary" onClick={() => void pick(kind, f)}>
                Change…
              </Button>
            </div>
          );
        })}
        {!used.length && (
          <button className="press folder-choose" onClick={() => void pick(kind)}>
            <b>Choose folder…</b>
            <span>{s.ready ? empty : "Looking for your folders…"}</span>
          </button>
        )}
        {wrong?.kind === kind && (
          <p role="alert" className="!text-bad">
            {wrong.text}
          </p>
        )}
        {all
          .filter((f) => f.off)
          .map((f) => (
            <div key={f.path} className="folder-unused">
              <span className="selectable folder-path" title={f.path}>
                <bdi>{f.path}</bdi>
              </span>
              <button className="press folder-small" onClick={() => void switchSceneryFolder(f.path, true)}>
                Use this too
              </button>
            </div>
          ))}
        {used.length > 0 && (
          <button className="press folder-small -ml-2.5" onClick={() => void pick(kind)}>
            Add another folder…
          </button>
        )}
      </section>
    );
  };

  return (
    <div className="space-y-5">
      <div className="folder-ways" role="radiogroup" aria-label="Where your add-ons are">
        <Way managed chosen={managed} title="In a folder of my own" onChoose={() => (setChose(true), s.communityOnly && void setCommunityOnly(false))}>
          Kronos Flight switches them on and off for you. Also if you use Addons Linker.
        </Way>
        <Way managed={false} chosen={s.communityOnly} title="Only in Community" onChoose={() => void setCommunityOnly(true)}>
          Kronos Flight only reads that folder, and leaves your add-ons alone.
        </Way>
      </div>
      {managed && list("library", "Your add-ons folder", "All your add-ons, on or off. Kronos Flight never moves or changes them: on means a link in Community.", "The folder with all your aircraft, sceneries and tools")}
      {(managed || s.communityOnly) && list("community", "Community folder", "What the simulator loads. Usually found by itself.", "It is called Community, and was not found by itself")}
      {s.error && (
        <p role="alert" className="text-[13px] text-bad">
          {s.error}
        </p>
      )}
    </div>
  );
}
