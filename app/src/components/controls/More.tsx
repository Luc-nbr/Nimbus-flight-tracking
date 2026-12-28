import { useEffect, useState } from "react";
import { askConfirm } from "../ConfirmDialog";
import { useAuth } from "../../lib/auth";
import { actionName, ALL, matchSwitches, serialPorts, useControls, type Config, type Profile } from "../../lib/controls";
import { addCounted, carries, listControls, removeControls, shareControls, withoutSounds, type SharedControls } from "../../lib/controlsShare";
import { tracker } from "../../lib/tracker";
import { Toggle } from "../../pages/settings/controls";
import { Button, inputClass } from "../ui";

const SKETCH = `// An example for a board that works with Kronos Flight: two buttons, a knob
// and a light that shows whether the landing gear is down.
//
// The board sends a line for everything that changes:
//   KRONOS My panel    its name
//   B1 1               button 1 goes down (0: up)
//   A1 512             knob 1 is at 512, from 0 to 1023
//   ASK gear           keep telling this value; answers come as "gear=1"

const int BUTTONS[] = {2, 3};
const int KNOB = A0;
const int LIGHT = 13;

bool down[2];
int knob = -100;
String heard;

void hello() {
  Serial.println("KRONOS My panel");
  Serial.println("ASK gear");
}

void setup() {
  Serial.begin(115200);
  for (int pin : BUTTONS) pinMode(pin, INPUT_PULLUP);
  pinMode(LIGHT, OUTPUT);
  delay(500);
  hello();
}

void loop() {
  for (int i = 0; i < 2; i++) {
    bool now = digitalRead(BUTTONS[i]) == LOW;
    if (now != down[i]) {
      down[i] = now;
      Serial.print("B");
      Serial.print(i + 1);
      Serial.println(now ? " 1" : " 0");
      delay(5);
    }
  }

  int at = analogRead(KNOB);
  if (abs(at - knob) > 3) {
    knob = at;
    Serial.print("A1 ");
    Serial.println(at);
  }

  while (Serial.available()) {
    char c = Serial.read();
    if (c != '\\n') {
      heard += c;
    } else {
      if (heard.startsWith("gear=")) digitalWrite(LIGHT, heard.endsWith("=1") ? HIGH : LOW);
      heard = "";
    }
  }

  // Also when Kronos Flight started after the board.
  static unsigned long last = 0;
  if (millis() - last > 5000) {
    last = millis();
    hello();
  }
}
`;

/** Other things with buttons, and what counts for all of them. */
export function More({ config, onConfig, onNote }: { config: Config; onConfig: (c: Config) => void; onNote: (t: string) => void }) {
  const [ports, setPorts] = useState<string[]>([]);
  const boards = config.boards ?? [];
  useEffect(() => void serialPorts().then(setPorts, () => {}), []);
  const free = ports.filter((p) => !boards.includes(p));
  return (
    <section className="controls-more">
      <h3>More that can take part</h3>
      <ul>
        <li>
          <div>
            <b>Switches as they stand</b>
            <p>At the start of a flight the cockpit becomes the same as the switches on your desk that stay in place.</p>
          </div>
          <Button variant="secondary" onClick={() => void matchSwitches()}>
            Match them now
          </Button>
          <Toggle checked={Boolean(config.sync)} onChange={(sync) => onConfig({ ...config, sync })} label="Match the cockpit to your switches at the start of a flight" />
        </li>
        <li>
          <div>
            <b>Stream Deck</b>
            <p>Put the key “Control” of Kronos Flight on your Stream Deck and press it. It shows up here like any other button, and it can show a value of your aircraft.</p>
          </div>
        </li>
        <li>
          <div>
            <b>MIDI controllers</b>
            <p>Keys, knobs and dials of a MIDI device. Other programs cannot use it while this is on.</p>
          </div>
          <Toggle checked={Boolean(config.midi)} onChange={(midi) => onConfig({ ...config, midi })} label="Listen to MIDI controllers" />
        </li>
        <li>
          <div>
            <b>Your own Arduino</b>
            <p>A board that you built yourself, on a serial port. The example shows what it has to send.</p>
            {boards.map((b) => (
              <span key={b} className="controls-board">
                {b}
                <button className="press quiet" onClick={() => onConfig({ ...config, boards: boards.filter((x) => x !== b) })}>
                  Stop using it
                </button>
              </span>
            ))}
          </div>
          <Button variant="secondary" onClick={() => void tracker.saveTextFile("Kronos board.ino", SKETCH).catch((e) => onNote(String(e)))}>
            Save the example
          </Button>
          <select className={inputClass} aria-label="Use the board on a port" value="" disabled={!free.length} onFocus={() => void serialPorts().then(setPorts, () => {})} onChange={(e) => e.target.value && onConfig({ ...config, boards: [...boards, e.target.value] })}>
            <option value="">{free.length ? "Use a port…" : "No port found"}</option>
            {free.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </li>
      </ul>
    </section>
  );
}

/** What is in there that a pilot should know before it runs here. */
export async function agree(title: string, profiles: Profile[], what: string) {
  const { scripts, keys } = carries(profiles);
  const more = [scripts && `${scripts} ${scripts === 1 ? "script" : "scripts"}`, keys && `${keys} ${keys === 1 ? "button that presses keys" : "buttons that press keys"}`].filter(Boolean).join(" and ");
  return askConfirm({ title, message: `${what}${more ? ` It has ${more}. Look at them before you fly if you do not know the pilot who made it.` : ""}`, confirm: "Use it" });
}

/** Set-ups of other pilots. Not there for as long as the server does not know them. */
export function Sharing({ profile, onUse, onNote }: { profile: Profile; onUse: (p: Profile, text: string) => void; onNote: (t: string) => void }) {
  const { session } = useAuth();
  const me = session?.user.id;
  const { devices, functions } = useControls();
  const [list, setList] = useState<SharedControls[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState("");
  const [sharing, setSharing] = useState(false);
  const load = () => listControls().then(setList, () => setList(null));
  useEffect(() => void load(), []);
  if (!list || !me) return null;
  const mine = new Set(devices.map((d) => d.key));
  const fits = (s: SharedControls) => s.devices.filter((d) => mine.has(d.key)).length;
  const run = async (what: () => Promise<unknown>) => {
    setBusy(true);
    await what().then(load, (e) => onNote(e instanceof Error ? e.message : String(e)));
    setBusy(false);
  };
  return (
    <section className="controls-more">
      <h3>Set-ups of other pilots</h3>
      <ul>
        {[...list]
          .sort((a, b) => fits(b) - fits(a))
          .map((s) => (
            <li key={s.id}>
              <div>
                <b>{s.title}</b>
                <p>
                  {s.aircraft ? `For the ${s.aircraft}, ` : ""}
                  {s.devices.map((d) => d.name).join(", ") || "the keyboard"}. By {s.pilot?.display_name ?? s.pilot?.username ?? "a pilot"}
                  {s.devices.length > 0 && !fits(s) ? ". You have none of these" : ""}
                </p>
              </div>
              {s.user_id === me && (
                <Button variant="secondary" disabled={busy} onClick={() => void run(() => removeControls(s.id))}>
                  Stop sharing
                </Button>
              )}
              <Button
                variant="secondary"
                disabled={busy}
                onClick={async () => {
                  const got: Profile = { id: ALL, name: s.title, aircraft: { icao: null, title: null }, ...withoutSounds(s.content) };
                  const first = got.bindings[0];
                  if (!(await agree(`Use “${s.title}”?`, [got], `${got.bindings.length} buttons${first ? `, such as ${actionName(first.action, functions)},` : ""} take the place of yours on the same buttons, in ${profile.id === ALL ? "all aircraft" : `the ${profile.name}`}. You can undo it right after.`))) return;
                  onUse(got, `“${s.title}” is in use.`);
                  addCounted(s.id);
                }}
              >
                Use it
              </Button>
            </li>
          ))}
        {!list.length && <li>Nobody shared one yet.</li>}
      </ul>
      {sharing ? (
        <form
          className="controls-share"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => shareControls(me, title, profile)).then(() => setSharing(false));
          }}
        >
          <input autoFocus className={inputClass} value={title} maxLength={80} aria-label="What to call it" placeholder="A name, like A320 with the WinWing FCU" onChange={(e) => setTitle(e.target.value)} />
          <Button type="submit" disabled={busy || title.trim().length < 3}>
            Share with every pilot
          </Button>
          <Button variant="secondary" onClick={() => setSharing(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <Button variant="secondary" className="mt-4" disabled={!profile.bindings.length} onClick={() => setSharing(true)}>
          Share {profile.id === ALL ? "yours for all aircraft" : `yours for the ${profile.name}`}
        </Button>
      )}
    </section>
  );
}
