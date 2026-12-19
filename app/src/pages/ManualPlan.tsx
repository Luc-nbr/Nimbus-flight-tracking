import { useEffect, useMemo, useState } from "react";
import { Button, Field, inputClass } from "../components/ui";
import { useAirports, type Airport } from "../lib/queries";
import { hasTracker, tracker, useTrackerStatus, type FlightPlan, type PlanImport } from "../lib/tracker";
import { fmtDist } from "../lib/units";

/** Nautical miles along the great circle. */
function nm(a: Airport, b: Airport) {
  const r = Math.PI / 180;
  const h = Math.sin(((b.latitude - a.latitude) * r) / 2) ** 2 + Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin(((b.longitude - a.longitude) * r) / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.sqrt(h));
}

/** [lon, lat] points along the great circle, so long routes curve like on a chart. */
function greatCircle(a: Airport, b: Airport, steps = 48): [number, number][] {
  const r = Math.PI / 180;
  const [la1, lo1, la2, lo2] = [a.latitude * r, a.longitude * r, b.latitude * r, b.longitude * r];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2));
  if (d < 1e-6) return [[a.longitude, a.latitude], [b.longitude, b.latitude]];
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
    const y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
    const z = A * Math.sin(la1) + B * Math.sin(la2);
    out.push([Math.atan2(y, x) / r, Math.atan2(z, Math.sqrt(x * x + y * y)) / r]);
  }
  return out;
}

const icao = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);

/**
 * A flight plan made by hand: departure, destination, cruise level, callsign
 * and (as text) the route. Used for the next flight, or attached to the one in
 * progress, like a SimBrief plan. The line on the map is the great circle.
 */
export function ManualPlan({
  onPlan,
  compact = false,
  initialOrigin = "",
  actionLabel,
  onUsed,
}: {
  onPlan: (plan: FlightPlan | null) => void;
  /** Only departure, destination and route (the Start flight panel). */
  compact?: boolean;
  initialOrigin?: string;
  /** The button text instead of "Use for my next flight". */
  actionLabel?: string;
  /** Called once the plan is attached or kept for the next flight. */
  onUsed?: () => void;
}) {
  const status = useTrackerStatus();
  const flying = Boolean(status?.flight);
  const armed = status?.armedPlan ?? null;
  const aircraft = status?.aircraft ?? null;
  const [form, setForm] = useState({ origin: initialOrigin, destination: "", cruise: "", callsign: "", flightNumber: "", route: "" });
  // The airport you stand at, once known, unless you typed one already.
  useEffect(() => {
    if (initialOrigin) setForm((f) => (f.origin ? f : { ...f, origin: initialOrigin }));
  }, [initialOrigin]);
  const [state, setState] = useState<{ busy: boolean; error: string | null; result: PlanImport | null }>({ busy: false, error: null, result: null });
  const { data: airports, isFetching } = useAirports([icao(form.origin), icao(form.destination)]);
  const from = airports?.get(icao(form.origin));
  const to = airports?.get(icao(form.destination));
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const plan = useMemo((): FlightPlan | null => {
    if (!from || !to || from.ident === to.ident) return null;
    const fl = Number(form.cruise.replace(/^FL/i, ""));
    const cruiseFt = Number.isFinite(fl) && fl > 0 ? (fl < 1000 ? fl * 100 : fl) : null;
    return {
      origin: from.ident,
      destination: to.ident,
      callsign: form.callsign.trim().toUpperCase() || null,
      flightNumber: form.flightNumber.trim().toUpperCase() || null,
      aircraftIcao: aircraft?.icao ?? null,
      registration: aircraft?.callsign ?? null,
      route: form.route.trim().toUpperCase() || null,
      distanceNm: Math.round(nm(from, to)),
      schedOut: null,
      schedIn: null,
      path: greatCircle(from, to),
      generatedAt: Date.now(),
      cruiseAltitudeFt: cruiseFt,
      tocNm: null,
      todNm: null,
    };
  }, [from, to, form, aircraft]);

  // Show the line on the map while planning (once per departure and destination).
  const shown = plan ? `${plan.origin}-${plan.destination}` : "";
  useEffect(() => {
    onPlan(plan);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  const use = async () => {
    if (!plan) return;
    setState({ busy: true, error: null, result: null });
    try {
      const result = await tracker.attachPlan({ ...plan, generatedAt: Date.now() });
      setState({ busy: false, error: null, result });
      if (result) onUsed?.();
    } catch (e) {
      setState({ busy: false, error: String(e), result: null });
    }
  };

  const unknown = (code: string, found: Airport | undefined) => icao(code).length >= 3 && !isFetching && !found;

  if (compact) {
    return (
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Departure" hint={from ? from.municipality || from.name : unknown(form.origin, from) ? <span className="text-bad">Airport not found</span> : "ICAO code"}>
            <input value={form.origin} onChange={set("origin")} className={`${inputClass} code`} placeholder="EHAM" maxLength={4} />
          </Field>
          <Field label="Destination" hint={to ? to.municipality || to.name : unknown(form.destination, to) ? <span className="text-bad">Airport not found</span> : "ICAO code"}>
            <input value={form.destination} onChange={set("destination")} className={`${inputClass} code`} placeholder="LEMD" maxLength={4} autoFocus={Boolean(initialOrigin)} />
          </Field>
        </div>
        <Field label="Route" hint="Optional, as text.">
          <input value={form.route} onChange={set("route")} className={`${inputClass} code`} placeholder="ANDIK1S ANDIK L980 …" />
        </Field>
        <Button className="h-11 w-full" disabled={!plan || state.busy} onClick={() => void use()}>
          {state.busy ? "Saving…" : (actionLabel ?? (flying ? "Attach to current flight" : "Use for my next flight"))}
        </Button>
        {state.error && (
          <p className="text-micro text-bad" role="alert">
            {state.error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4 p-4">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Departure" hint={from ? from.municipality || from.name : unknown(form.origin, from) ? <span className="text-bad">Airport not found</span> : "ICAO code"}>
          <input value={form.origin} onChange={set("origin")} className={`${inputClass} code`} placeholder="EHAM" maxLength={4} />
        </Field>
        <Field label="Destination" hint={to ? to.municipality || to.name : unknown(form.destination, to) ? <span className="text-bad">Airport not found</span> : "ICAO code"}>
          <input value={form.destination} onChange={set("destination")} className={`${inputClass} code`} placeholder="LEMD" maxLength={4} />
        </Field>
        <Field label="Cruise level" hint="Flight level, e.g. 350">
          <input value={form.cruise} onChange={set("cruise")} className={inputClass} placeholder="350" inputMode="numeric" />
        </Field>
        <Field label="Callsign" hint="Optional">
          <input value={form.callsign} onChange={set("callsign")} className={`${inputClass} code`} placeholder="KLM1001" />
        </Field>
      </div>
      <Field label="Flight number" hint="Optional">
        <input value={form.flightNumber} onChange={set("flightNumber")} className={`${inputClass} code`} placeholder="KL1001" />
      </Field>
      <Field label="Route" hint="Optional, as text (e.g. ANDIK1S ANDIK L980 …). The map shows the direct great-circle line.">
        <textarea value={form.route} onChange={set("route")} className={`${inputClass} code min-h-[72px]`} placeholder="DCT" />
      </Field>
      {aircraft && (
        <p className="text-micro text-muted">
          Aircraft: {aircraft.title}
          {aircraft.callsign ? ` · ${aircraft.callsign}` : ""}
        </p>
      )}
      {plan && (
        <div className="tile flex items-center justify-between px-3 py-2.5 text-body">
          <span>
            <span className="code">{plan.origin}</span> → <span className="code">{plan.destination}</span>
          </span>
          <span className="text-muted">
            {fmtDist(plan.distanceNm ?? 0)}
            {plan.cruiseAltitudeFt ? ` · FL${Math.round(plan.cruiseAltitudeFt / 100)}` : ""}
          </span>
        </div>
      )}
      {hasTracker ? (
        <div className="space-y-2">
          <Button className="h-11 w-full" disabled={!plan || state.busy} onClick={() => void use()}>
            {state.busy ? "Saving…" : flying ? "Attach to current flight" : "Use for my next flight"}
          </Button>
          {state.error && (
            <p className="text-micro text-bad" role="alert">
              {state.error}
            </p>
          )}
          {state.result === "attached" && <p className="text-micro text-good">Attached to the flight in progress.</p>}
          {state.result === "armed" && armed && (
            <p className="text-micro text-muted">
              <span className="text-good">Ready</span> · {armed.origin} → {armed.destination} is used for your next flight.
            </p>
          )}
        </div>
      ) : (
        <p className="text-micro text-muted">Plans made by hand are used by the desktop app.</p>
      )}
    </div>
  );
}
