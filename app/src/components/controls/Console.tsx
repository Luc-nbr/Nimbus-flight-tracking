import { controlName, isAxis, KEYBOARD, keyName, useAxis, useDown, type Input, type Shape, type SimFunction } from "../../lib/controls";

/** What the simulator gets for a lever at `raw`, as in engine.rs. */
export function shaped(raw: number, s: Shape, centre: boolean) {
  let v = Math.min(1, Math.max(0, (raw - s.ends) / (1 - 2 * s.ends)));
  if (s.reverse) v = 1 - v;
  const calm = (x: number) => (s.curve >= 0 ? (1 - s.curve) * x + s.curve * x ** 3 : (1 + s.curve) * x - s.curve * Math.cbrt(x));
  if (!centre) return calm(v);
  const c = v * 2 - 1;
  const out = Math.max(0, (Math.abs(c) - s.deadzone) / (1 - s.deadzone));
  return (Math.sign(c) * calm(out) + 1) / 2;
}

const percent = (v: number) => `${Math.round(v * 100)}%`;

/** A lever in its slot. It is where the pilot's hand is, the way round the simulator gets it. */
function Lever({ input, f, shape }: { input: Input; f?: SimFunction; shape: Shape }) {
  const raw = useAxis(input);
  const at = raw === null ? null : shape.reverse ? 1 - raw : raw;
  const across = f?.ends?.[0] === "Left";
  const v = at ?? 0.5;
  return (
    <div className={`lever ${across ? "is-across" : ""} ${at === null ? "is-asleep" : ""}`}>
      <span>{f?.ends?.[across ? 0 : 1] ?? "100%"}</span>
      <div className="lever-slot" role="meter" aria-label={controlName(input)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)}>
        {f?.centre && <i />}
        <b style={across ? { left: percent(v) } : { bottom: percent(v) }} />
      </div>
      <span>{f?.ends?.[across ? 1 : 0] ?? "0%"}</span>
    </div>
  );
}

function Hat({ input }: { input: Input }) {
  const down = useDown(input);
  const way = input.control.split("-")[1];
  return (
    <svg viewBox="0 0 120 120" className="hat" aria-hidden>
      <circle cx="60" cy="60" r="54" className="hat-base" />
      {["up", "right", "down", "left"].map((w, i) => (
        <path key={w} d="M60 17 74 35H46Z" transform={`rotate(${i * 90} 60 60)`} className={w === way ? (down ? "is-down" : "is-this") : ""} />
      ))}
      <circle cx="60" cy="60" r="16" className="hat-top" />
    </svg>
  );
}

function Cap({ input }: { input: Input }) {
  const down = useDown(input);
  if (input.device === KEYBOARD)
    return (
      <div className="keycaps">
        {input.control.split("+").map((k) => (
          <kbd key={k} className={down ? "is-down" : ""}>
            {keyName(k)}
          </kbd>
        ))}
      </div>
    );
  return (
    <div className={`cap ${down ? "is-down" : ""}`}>
      <span>{/^b(\d+)/.exec(input.control)?.[1]}</span>
    </div>
  );
}

/** The control that the pilot touched, moving as it does in their hand. */
export function Drawn({ input, f, shape }: { input: Input | null; f?: SimFunction; shape: Shape }) {
  if (!input)
    return (
      <div className="cap is-waiting" aria-hidden>
        <span />
      </div>
    );
  if (isAxis(input)) return <Lever input={input} f={f} shape={shape} />;
  return input.control.startsWith("hat") ? <Hat input={input} /> : <Cap input={input} />;
}

/** The same in the list: a light, or how far it is. */
export function Light({ input, reverse = false }: { input: Input; reverse?: boolean }) {
  const down = useDown(input);
  const raw = useAxis(input);
  if (!isAxis(input)) return <span className={`light ${down ? "is-on" : ""}`} aria-hidden />;
  return (
    <span className="light-bar" aria-hidden>
      <i style={{ transform: `scaleX(${raw === null ? 0 : reverse ? 1 - raw : raw})` }} />
    </span>
  );
}

/** How the travel of the lever becomes the value, with a dot where it is now. */
export function Curve({ input, shape, centre }: { input: Input; shape: Shape; centre: boolean }) {
  const raw = useAxis(input);
  const flat = { ...shape, reverse: false };
  const y = (x: number) => 100 - shaped(x, flat, centre) * 100;
  const at = raw === null ? null : shape.reverse ? 1 - raw : raw;
  return (
    <svg viewBox="-4 -4 108 108" className="curve" aria-hidden>
      <rect width="100" height="100" />
      <path d="M0 100 100 0" className="curve-plain" />
      <path d={`M${Array.from({ length: 51 }, (_, i) => `${i * 2} ${y(i / 50).toFixed(1)}`).join("L")}`} />
      {at !== null && <circle cx={at * 100} cy={y(at)} r="4" />}
    </svg>
  );
}
