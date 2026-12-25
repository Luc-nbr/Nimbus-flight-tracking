import { useState } from "react";
import { engine, notify, stopAll } from "../../lib/omroep/store";

// One preview at a time.
let current: { id: string; stop: () => void } | null = null;

/** Listen to a shared sound without the PA effect; the same id again stops it. */
export function usePreview(): [string | null, (id: string, load: () => Promise<Uint8Array>) => Promise<void>] {
  const [playing, setPlaying] = useState<string | null>(null);
  const toggle = async (id: string, load: () => Promise<Uint8Array>) => {
    const same = current?.id === id;
    current?.stop();
    current = null;
    if (same) return setPlaying(null);
    stopAll();
    let stopped = false;
    const me: { id: string; stop: () => void } = { id, stop: () => void (stopped = true) };
    current = me;
    setPlaying(id);
    try {
      const pa = engine();
      pa.resume();
      const buf = await pa.ctx.decodeAudioData((await load()).slice().buffer);
      if (stopped) return;
      const p = pa.playBuffer(buf, { dry: true });
      me.stop = () => p.stop();
      await p;
    } catch (e) {
      notify(`Cannot play: ${e instanceof Error ? e.message : String(e)}`, true);
    } finally {
      if (current === me) current = null;
      setPlaying((x) => (x === id && !current ? null : x));
    }
  };
  return [playing, toggle];
}
