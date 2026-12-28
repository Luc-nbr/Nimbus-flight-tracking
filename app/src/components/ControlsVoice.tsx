import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { hasTracker } from "../lib/tracker";

/** What a button of the pilot says or plays, whatever page is open. */
export function ControlsVoice() {
  useEffect(() => {
    if (!hasTracker) return;
    const playing = new Set<HTMLAudioElement>();
    const play = async (file: string) => {
      const bytes = await invoke<ArrayBuffer>("controls_sound", { file });
      const url = URL.createObjectURL(new Blob([bytes]));
      const sound = new Audio(url);
      const end = () => (playing.delete(sound), URL.revokeObjectURL(url));
      sound.onended = end;
      sound.onerror = end;
      playing.add(sound);
      await sound.play().catch(end);
    };
    const stop = listen<{ type: string; text?: string; file?: string }>("controls", ({ payload: n }) => {
      if (n.type === "say" && n.text) {
        const say = new SpeechSynthesisUtterance(n.text);
        say.lang = "en-US";
        speechSynthesis.speak(say);
      } else if (n.type === "sound" && n.file) void play(n.file).catch(() => {});
    });
    return () => {
      void stop.then((f) => f());
      playing.forEach((s) => s.pause());
    };
  }, []);
  return null;
}
