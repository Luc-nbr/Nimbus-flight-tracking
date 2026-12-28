import { useState } from "react";
import { ALL, lookAtMsfs, newBinding, pidOf, sameInput, useControls, type Binding, type Config, type Device, type MsfsOffer, type Profile } from "../../lib/controls";
import { Toggle } from "../../pages/settings/controls";
import { Button, inputClass } from "../ui";

const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const things = (n: number) => `${n} ${n === 1 ? "function" : "functions"}`;

/** Letting Kronos Flight do what MSFS did with the pilot's devices. Keyboard and mouse stay in MSFS. */
export function Msfs({ config, profile, onConfig, onTake, onNote }: { config: Config; profile: Profile; onConfig: (c: Config) => void; onTake: (device: Device, list: Binding[], text: string) => void; onNote: (t: string) => void }) {
  const { devices, msfs } = useControls();
  const [looking, setLooking] = useState(false);
  const on = Boolean(config.takeOver);
  const all = config.profiles.flatMap((p) => p.bindings);
  const taken = all.filter((b) => b.fromMsfs);
  const mine = devices.map((d) => ({ d, offers: msfs.offers.filter((o) => o.pid === pidOf(d.key)) })).filter((x) => x.offers.length);
  if (!on && !mine.length && !taken.length) return null;

  const check = async () => {
    setLooking(true);
    await lookAtMsfs().catch((e) => onNote(String(e)));
    setLooking(false);
  };
  /** Does MSFS still do something with buttons that Kronos uses as well? */
  const twice = (d: Device) => msfs.uses.some((u) => !u.stays && u.pid === pidOf(d.key) && all.some((b) => sameInput(b, { device: d.key, control: u.control })));
  const used = devices.filter((d) => taken.some((b) => b.device === d.key));
  const still = used.filter(twice);

  return (
    <section className="controls-more" id="controls-msfs">
      <h3>Instead of the controls of MSFS</h3>
      <ul>
        <li>
          <div>
            <b>Let Kronos Flight take over</b>
            <p>Your joystick, throttle, pedals and panels then work from here, with their own buttons for each aircraft. Your keyboard, mouse and cameras stay in MSFS.</p>
            {!on && taken.length > 0 && (
              <p>
                {things(taken.length)} from MSFS {taken.length === 1 ? "rests" : "rest"} here. To use them in MSFS, choose your own profiles there again.
              </p>
            )}
          </div>
          <Toggle checked={on} onChange={(takeOver) => onConfig({ ...config, takeOver })} label="Let Kronos Flight take over the controls of MSFS" />
        </li>
        {on && mine.map(({ d, offers }) => <Row key={d.key} d={d} offers={offers} profile={profile} onTake={onTake} />)}
        {on && !mine.length && <li>MSFS has no profiles for the devices that are connected now.</li>}
      </ul>
      {on && used.length > 0 && (
        <div className="msfs-off" role="status">
          {still.length ? (
            <>
              <h4>One more thing, in MSFS</h4>
              <p>MSFS still listens to these devices as well, so one press does two things. Kronos Flight cannot switch that off for you.</p>
              <ol>
                <li>Open the controls in the settings of MSFS and choose the {still.map((d) => d.name).join(", then the ")}.</li>
                <li>Make a new, empty profile for it and save.</li>
                <li>Leave your keyboard and mouse as they are.</li>
              </ol>
            </>
          ) : (
            <>
              <h4>Only Kronos Flight uses these now</h4>
              <p>The newest profiles in MSFS leave the buttons you took over alone. If something still happens twice, look in MSFS whether an older profile is chosen.</p>
            </>
          )}
          <Button variant="secondary" disabled={looking} onClick={() => void check()}>
            {looking ? "Looking" : "Check again"}
          </Button>
        </div>
      )}
    </section>
  );
}

function Row({ d, offers, profile, onTake }: { d: Device; offers: MsfsOffer[]; profile: Profile; onTake: (device: Device, list: Binding[], text: string) => void }) {
  const [n, setN] = useState(() => Math.max(0, offers.findIndex((o) => o.current && o.category === "AIRPLANE")));
  const offer = offers[n] ?? offers[0]!;
  const here = profile.bindings.filter((b) => b.device === d.key);
  // What the pilot chose here goes before what MSFS did.
  const own = new Set(here.filter((b) => !b.fromMsfs).map((b) => b.control));
  const free = offer.bindings.filter((b) => !own.has(b.control));
  const kept = new Set(offer.bindings.filter((b) => own.has(b.control)).map((b) => b.control)).size;
  const have = here.filter((b) => b.fromMsfs).length;
  const levers = have > 0 && here.some((b) => b.fromMsfs && (b.shape.reverse || (b.action.type === "function" && /^(throttle|brake-|.*-axis|mixture|propeller)/.test(b.action.id))));
  const take = () => {
    const list = free.map((b) => ({ ...newBinding({ device: d.key, control: b.control }, d.name, b.action), trigger: b.trigger, with: b.with ? { device: d.key, control: b.with } : null, shape: b.shape, repeat: b.repeat, range: b.range, fromMsfs: true }));
    onTake(d, list, `${things(list.length)} of the ${d.name} came over from MSFS.`);
  };
  return (
    <li>
      <div>
        <b>{d.name}</b>
        <p>
          {have ? `${things(have)} came over. ` : ""}
          {things(offer.bindings.length)} in this profile
          {kept ? `. ${kept} ${kept === 1 ? "button keeps" : "buttons keep"} what you chose here` : ""}.
          {offer.stays.length ? ` ${offer.stays.length} for cameras and menus ${offer.stays.length === 1 ? "stays" : "stay"} in MSFS.` : ""}
        </p>
        {levers && <p className="is-asking">Move each lever once and see whether it goes the right way.</p>}
      </div>
      <select className={inputClass} aria-label={`Profile of MSFS for the ${d.name}`} value={n} onChange={(e) => setN(Number(e.target.value))}>
        {offers.map((o, i) => (
          <option key={i} value={i}>
            {[o.name || "Without a name", o.category === "HELICOPTER" ? "helicopters" : o.category === "GLIDER" ? "gliders" : null, day.format(o.changed)].filter(Boolean).join(", ")}
          </option>
        ))}
      </select>
      <Button variant="secondary" disabled={!free.length} onClick={take}>
        Use in {profile.id === ALL ? "all aircraft" : `the ${profile.name}`}
      </Button>
    </li>
  );
}
