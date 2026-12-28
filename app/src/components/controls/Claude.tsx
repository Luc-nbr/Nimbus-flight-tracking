import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Toggle } from "../../pages/settings/controls";
import { Button } from "../ui";

interface State {
  on: boolean;
  /** The Claude app is on this computer, and has Kronos Flight in its list. */
  app: boolean;
  connected: boolean;
  /** For Claude Code. */
  command: string;
}

/** Letting Claude set up the controls. Everything it does shows up on the page, with an undo. */
export function Claude({ onNote }: { onNote: (t: string | null) => void }) {
  const [s, setS] = useState<State | null>(null);
  const [fresh, setFresh] = useState(false);
  const [copied, setCopied] = useState(false);
  const load = () => invoke<State>("claude_state").then(setS, () => setS(null));
  useEffect(() => void load(), []);
  if (!s) return null;
  const run = (what: string, args?: Record<string, unknown>) =>
    invoke(what, args).then(
      () => (onNote(null), load()),
      (e) => onNote(String(e)),
    );
  return (
    <section className="controls-more" id="controls-claude">
      <h3>With the help of Claude</h3>
      <ul>
        <li>
          <div>
            <b>Let Claude set up your controls</b>
            <p>Tell Claude what you want and it chooses the buttons, levers and aircraft for you. You see every change here and can undo it. Claude gets to see your devices, your buttons and the aircraft you fly.</p>
          </div>
          <Toggle checked={s.on} onChange={(on) => void run("claude_switch", { on })} label="Let Claude set up your controls" />
        </li>
        {s.on && s.app && (
          <li>
            <div>
              <b>Claude app</b>
              <p role="status">{s.connected ? (fresh ? "Connected. Quit Claude completely and open it again." : "Connected. Does Claude not see Kronos Flight? Quit it completely and open it again.") : "Adds Kronos Flight to the Claude app on this computer."}</p>
            </div>
            {!s.connected && (
              <Button variant="secondary" onClick={() => void run("claude_connect").then(() => setFresh(true))}>
                Connect
              </Button>
            )}
          </li>
        )}
        {s.on && (
          <li>
            <div>
              <b>Claude Code</b>
              <p>Run this once in a terminal.</p>
              <code className="claude-command">{s.command}</code>
            </div>
            <Button
              variant="secondary"
              onClick={() =>
                void navigator.clipboard.writeText(s.command).then(
                  () => (setCopied(true), setTimeout(() => setCopied(false), 2000)),
                  () => onNote("Copying did not work. Select the text and copy it yourself."),
                )
              }
            >
              {copied ? "Copied" : "Copy"}
            </Button>
          </li>
        )}
      </ul>
      {s.on && <p className="claude-try">Keep Kronos Flight open and ask Claude something like “Set up my throttle for the A320” or “What does this button do?”</p>}
    </section>
  );
}
