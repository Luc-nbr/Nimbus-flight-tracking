import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams } from "react-router";
import "../components/fly/fly.css";
import { Apron } from "../components/fly/Apron";
import { dropPictures, plannedFor, wholeFleet, type Version } from "../components/fly/fleet";
import { GroundPlan, type Place } from "../components/fly/GroundPlan";
import { Stage } from "../components/fly/Stage";
import { clockText, Sky, weatherName } from "../components/fly/Sky";
import { isParking, Stands } from "../components/fly/Stands";
import { CloseIcon } from "../components/icons";
import {
  cancelPreparing,
  clearPreparing,
  flightChoices,
  flightNeeds,
  flightPlaces,
  isOn,
  loadAddons,
  onModels,
  planes,
  prepareFlight,
  useAddons,
  usePreparing,
  type Conditions,
  type FlightAddons,
  type Preparing,
  type StartStep,
} from "../lib/addons";
import { openLink } from "../lib/links";
import { change } from "../lib/motion";
import { setLayer, useLayers } from "../lib/networks";
import { prefersReducedMotion, setPref, usePrefs } from "../lib/prefs";
import { useAirports, type Airport } from "../lib/queries";
import { openPlaces, runwaysOf } from "../lib/stands";
import { sceneryTitle, useScenery } from "../lib/scenery";
import { tracker, type TrackerStatus } from "../lib/tracker";
import { useTick } from "../lib/useTick";
import { AirportsLayer } from "../map/AirportsLayer";
import { OwnshipLayer } from "../map/layers";
import { useMapInstance } from "../map/MapProvider";
import { Toggle } from "./settings/controls";

const LAST_KEY = "kronos.fly.v1";
interface Last {
  aircraft: string;
  livery: string;
  /** What was chosen last of each aircraft: its version and livery. */
  each: Record<string, [aircraft: string, livery: string]>;
  airport: string;
}
function loadLast(): Last {
  const empty = { aircraft: "", livery: "", each: {}, airport: "" };
  try {
    return { ...empty, ...(JSON.parse(localStorage.getItem(LAST_KEY) ?? "{}") as Partial<Last>) };
  } catch {
    return empty;
  }
}

/** Whether a free flight goes into the logbook: as it was the last time. */
const RECORD_KEY = "kronos.free.record";

const STEPS: [StartStep, string, string][] = [
  ["addons", "Add-ons", "Switching on your add-ons"],
  ["simulator", "Simulator", "Starting the simulator"],
  ["menu", "Main menu", "Waiting for the main menu"],
  ["flight", "Your flight", "Loading your flight"],
];

/** Turn the globe to the airport the flight leaves from, then come down to it. */
function Departure({ airport }: { airport: Airport | undefined }) {
  const map = useMapInstance();
  const { terrain3d } = useLayers();
  // On the globe, also for who flies on the flat map: that comes back afterwards.
  const [flat] = useState(!terrain3d);
  useEffect(() => {
    if (!flat) return;
    setLayer("terrain3d", true);
    return () => setLayer("terrain3d", false);
  }, [flat]);
  useEffect(() => {
    if (!map || !airport || !terrain3d) return;
    const center: [number, number] = [airport.longitude, airport.latitude];
    if (prefersReducedMotion()) return void map.jumpTo({ center, zoom: 11.5, pitch: 0, bearing: 0 });
    const { clientWidth, clientHeight } = map.getContainer();
    const whole = Math.log2((0.8 * Math.min(clientWidth, clientHeight) * Math.PI) / 512);
    map.easeTo({ center, zoom: whole, pitch: 0, bearing: 0, elevation: 0, duration: 1800 });
    const down = setTimeout(() => map.flyTo({ center, zoom: 12.2, pitch: 45, bearing: 20, duration: 5200 }), 2600);
    // The pilot takes the map over: leave it there.
    const stop = () => clearTimeout(down);
    map.on("mousedown", stop);
    map.on("wheel", stop);
    return () => {
      stop();
      map.off("mousedown", stop);
      map.off("wheel", stop);
    };
  }, [map, airport, terrain3d]);
  return null;
}

/** What goes on for the flight, by what it is for, and what the pilot does not have. */
function AddonsList({ about, title }: { about: FlightAddons; title: string }) {
  const rows = (list: FlightAddons["on"]) =>
    list.map((x) => (
      <li key={x.label}>
        <span>{x.label}</span>
        <b>{x.name}</b>
      </li>
    ));
  return (
    <div className="fly-list">
      {about.on.length > 0 && <h3>{title}</h3>}
      {about.on.length > 0 && <ul>{rows(about.on)}</ul>}
      {about.already.length > 0 && <h3>{about.on.length ? "On already" : "Everything for this flight is on already"}</h3>}
      {about.already.length > 0 && <ul>{rows(about.already)}</ul>}
      {about.gaps.length > 0 && <h3>Not on this PC</h3>}
      {about.gaps.map((g) => (
        <p key={g.title}>
          <b>{g.title}</b> {g.text}
        </p>
      ))}
    </div>
  );
}

/** Something for this flight is missing: what goes on, what is not there, and whether to go on. */
function MissingAsk({ about, onGo, onBack }: { about: FlightAddons; onGo: (skip: boolean) => void; onBack: () => void }) {
  const [skip, setSkip] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onBack();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  return (
    <div className="fly-ask" role="alertdialog" aria-modal="true" aria-labelledby="fly-ask" onMouseDown={(e) => e.target === e.currentTarget && onBack()}>
      <div>
        <h2 id="fly-ask">Start without {about.gaps.length > 1 ? "these add-ons" : "this add-on"}?</h2>
        <AddonsList about={about} title="Kronos Flight switches these on" />
        <label>
          <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
          Do not ask this again
        </label>
        <div className="fly-ask-go">
          <button onClick={onBack}>Go back</button>
          <button autoFocus onClick={() => onGo(skip)}>Start anyway</button>
        </div>
      </div>
    </div>
  );
}

/** While the simulator gets ready, over the globe: what it is doing, and the steps in the strip. */
function Progress({ p, onGo, onOwn }: { p: Preparing; onGo: () => void; onOwn: () => void }) {
  useTick(1000);
  const [stopping, setStopping] = useState(false);
  if (p.step === "ready")
    return (
      <>
        <div className="fly-status" role="status" key={p.step}>
          <h2>You are at {p.place}</h2>
          <p>Press "Ready to fly" in the simulator.</p>
          {p.missing && <p>This airport has no {p.missing} in the simulator, so another place was chosen.</p>}
          {p.without?.map((w) => <p key={w.name}>Without {w.name}: {w.reason}.</p>)}
        </div>
        <div className="fly-strip is-end">
          <div className="fly-box"><span>Your flight</span><span>Ready</span></div>
          <button className="fly-quiet" onClick={clearPreparing}>Prepare another flight</button>
          <button className="fly-go" onClick={onGo}><span>Go to your flight</span></button>
        </div>
      </>
    );
  if (p.step === "failed")
    return (
      <>
        <div className="fly-status" role="alert">
          <h2>Your flight is not ready</h2>
          <p>{p.error}</p>
        </div>
        <div className="fly-strip is-end">
          <div className="fly-box is-warn"><span>Your flight</span><span>Stopped</span></div>
          <button className="fly-quiet" onClick={onOwn}>Start the simulator myself</button>
          <button className="fly-go" onClick={clearPreparing}><span>Change your flight</span></button>
        </div>
      </>
    );
  const now = STEPS.findIndex(([id]) => id === p.step);
  const s = Math.max(0, Math.floor((Date.now() - p.since) / 1000));
  return (
    <>
      <div className="fly-status" role="status" key={p.step}>
        <h2>{STEPS[now]?.[2]}</h2>
        <p>This takes a few minutes. You do not have to press anything until your flight is loaded.</p>
        {p.about && <AddonsList about={p.about} title={p.step === "addons" ? "For this flight" : "Switched on for this flight"} />}
      </div>
      <div className="fly-strip is-steps">
        {STEPS.map(([id, label], i) => (
          <div key={id} aria-current={i === now ? "step" : undefined} className={`fly-box ${i < now ? "is-done" : i > now ? "is-empty" : ""}`}>
            <span>{label}</span>
            <span className="tabular">{i < now ? "Done" : i > now ? "Next" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`}</span>
          </div>
        ))}
        <button className="fly-quiet" disabled={stopping} onClick={() => (setStopping(true), void cancelPreparing())}>Stop</button>
      </div>
    </>
  );
}

function Box({ label, value, empty, here, warn, expanded, onClick }: { label: string; value: string; empty?: boolean; here?: boolean; warn?: boolean; expanded?: boolean; onClick: () => void }) {
  return (
    <button className={`fly-box ${empty ? "is-empty" : ""} ${warn ? "is-warn" : ""}`} aria-current={here || undefined} aria-expanded={expanded} onClick={onClick} title={value}>
      <span>{label}</span>
      <span key={value}>{value}</span>
    </button>
  );
}

/**
 * Prepare a flight, over the whole window: the aircraft on the apron, then the
 * airport from above. The strip along the bottom holds what is chosen; its
 * last box starts the simulator with that flight.
 */
export function Fly({ status }: { status: TrackerStatus | null }) {
  const navigate = useNavigate();
  const preparing = usePreparing();
  // A free flight has no plan, and needs no logbook.
  const free = useSearchParams()[0].has("free");
  const { askMissingAddons } = usePrefs();
  const [record, setRecord] = useState(() => localStorage.getItem(RECORD_KEY) === "1");
  const plan = free ? null : (status?.armedPlan ?? null);
  const { state: addons } = useAddons();
  const scenery = useScenery();
  const { data: choices, error, refetch: readAgain } = useQuery({ queryKey: ["flight-choices"], queryFn: flightChoices, staleTime: 60_000, networkMode: "always" });

  const [last] = useState(loadLast);
  const [scene, setScene] = useState<"aircraft" | "airport" | "sky">("aircraft");
  /** Live weather and the time it is, until the pilot wants something else. */
  const [conditions, setConditions] = useState<Conditions>({ weather: null, at: null });
  const [showAddons, setShowAddons] = useState(false);
  const [asking, setAsking] = useState(false);
  const [picked, setPicked] = useState<{ aircraft: string; livery: string } | null>(last.aircraft ? last : null);
  const [each, setEach] = useState(last.each);
  /** Typed here; until then the one of the plan. */
  const [typed, setAirport] = useState<string | null>(null);
  const airport = typed ?? plan?.origin ?? last.airport;
  const [place, setPlace] = useState<Place | null>(null);
  /** What the pointer is on, in the table or on the plan. */
  const [point, setPoint] = useState<Place | null>(null);
  /** The pier being looked at. */
  const [look, setLook] = useState<string[] | null>(null);
  /** Only the stands for this kind of aircraft. */
  const [size, setSize] = useState<string | null>(null);
  /** Sceneries switched by the pilot here; the others follow the suggestion. */
  const [switched, setSwitched] = useState<Record<string, boolean>>({});

  useEffect(() => {
    void loadAddons();
    return dropPictures;
  }, []);
  // MSFS told which aircraft it has, while this screen was open.
  useEffect(() => onModels(() => void readAgain()), [readAgain]);
  const close = () => navigate("/");
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (document.querySelector("[role=alertdialog]")) return;
      const way = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (way && scene === "aircraft" && !preparing && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) stepLivery(way);
      if (e.key !== "Escape") return;
      if (showAddons) setShowAddons(false);
      else close();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  // Everything there is to choose, arranged.
  const fleet = useMemo(() => (choices && addons ? wholeFleet(choices, addons.addons) : []), [choices, addons]);
  const titles = useMemo(() => new Set(choices ? planes(choices).map((p) => p.title) : []), [choices]);
  // The one of the flight plan, else the one chosen last, else the first.
  const planned = useMemo(() => (plan ? plannedFor(plan, fleet, last) : undefined), [plan?.aircraftIcao, plan?.registration, plan?.flightNumber, plan?.callsign, fleet, last]);
  const [touched, setTouched] = useState(false);
  const wish = (!touched && planned?.version) || (picked && titles.has(picked.aircraft) ? picked : (fleet.find((f) => !f.builtIn) ?? fleet[0])?.types[0]?.paints[0]?.options[0]);
  const aircraft = wish?.aircraft ?? "";
  const fleetNow = fleet.find((f) => f.types.some((t) => t.planes.some((p) => p.title === aircraft)));
  const type = fleetNow?.types.find((t) => t.planes.some((p) => p.title === aircraft));
  const plane = type?.planes.find((p) => p.title === aircraft);
  const paint = type?.paints.find((p) => p.options.some((o) => o.aircraft === aircraft && o.livery === wish?.livery)) ?? type?.paints.find((p) => p.options.some((o) => o.aircraft === aircraft));
  const version = paint?.options.find((o) => o.aircraft === aircraft);
  const tail = version?.tail || plane?.tail || "";
  const image = version?.image ?? plane?.image ?? null;
  const chooseVersion = (v: Version) => {
    setTouched(true);
    setPicked({ aircraft: v.aircraft, livery: v.livery });
    const f = fleet.find((x) => x.types.some((t) => t.planes.some((p) => p.title === v.aircraft)));
    if (f) setEach({ ...each, [f.name]: [v.aircraft, v.livery] });
  };
  /** The next or previous livery of this type, with a picture of its own. */
  const stepLivery = (by: 1 | -1): boolean => {
    const list = type?.paints.map((p) => p.options.find((o) => o.aircraft === aircraft) ?? p.options[0]!) ?? [];
    const at = type?.paints.indexOf(paint!) ?? -1;
    const next = list[(at + by + list.length) % (list.length || 1)];
    if (at < 0 || !next?.image || next.image === image) return false;
    chooseVersion(next);
    return true;
  };
  /** Another aircraft of the pilot's: as it was chosen the last time. */
  const chooseFleet = (name: string) => {
    const options = fleet.find((f) => f.name === name)?.types.flatMap((t) => t.paints.flatMap((p) => p.options)) ?? [];
    const [a, l] = each[name] ?? [];
    const next = options.find((o) => o.aircraft === a && o.livery === l) ?? options[0];
    if (next) chooseVersion(next);
  };

  // The airport.
  const icao = (preparing?.airport ?? airport).trim().toUpperCase();
  const valid = /^[A-Z0-9]{3,4}$/.test(icao);
  const { data: airports } = useAirports([valid ? icao : null]);
  const field = airports?.get(icao);
  const { data: places, isFetching } = useQuery({ queryKey: ["flight-places", icao], queryFn: () => flightPlaces(icao), enabled: valid, staleTime: 60_000, networkMode: "always" });
  const known = Boolean(places?.ground?.runways.length || places?.stands.length);
  // Not known by the simulator yet: from the open map, and its runways while that is looked up.
  const lookUp = Boolean(field) && !isFetching && !known;
  const { data: outline } = useQuery({ queryKey: ["runways-of", icao], queryFn: () => runwaysOf(field!), enabled: lookUp, staleTime: Infinity });
  const open = useQuery({ queryKey: ["open-places", icao], queryFn: () => openPlaces(field!), enabled: lookUp, staleTime: Infinity, gcTime: Infinity, retry: 2 });
  const from = known ? places! : (open.data ?? outline);
  const ground = from?.ground.runways.length || from?.stands.length ? from.ground : undefined;
  const stands = useMemo(() => (from?.stands ?? []).filter(isParking), [from]);
  const goTo = (code: string) => (setAirport(code), setPlace(null), setPoint(null), setLook(null), setSize(null));

  // The add-ons this flight needs, and which of them are off.
  const { data: planeNeeds, isPending: looking } = useQuery({ queryKey: ["flight-needs", aircraft, version?.livery], queryFn: () => flightNeeds(aircraft, version?.livery || null), enabled: Boolean(aircraft), networkMode: "always" });
  // Of both airports: one scenery each, unless there is one on already.
  const codes = [...new Set([valid ? icao : "", plan?.destination ?? ""])].filter(Boolean);
  const fields = codes.map((code) => ({ code, own: scenery.airports.get(code)?.sceneries ?? [] })).filter((a) => a.own.length);
  const wanted = (own: (typeof fields)[number]["own"], i: number) => switched[own[i]!.path] ?? (i === 0 && !own.some((p) => p.active));
  const needs = [...(planeNeeds ?? []), ...fields.flatMap(({ own }) => own.filter((p, i) => !p.active && wanted(own, i)).map((p) => p.path))];
  const goOn = (addons?.addons ?? []).filter((a) => a.library && needs.some((n) => n.toLowerCase() === a.path.toLowerCase()) && !isOn(a, addons!));
  const restart = Boolean(addons?.simRuns && goOn.length);

  /** For who starts the simulator by hand: the flight begins as soon as it sends data. */
  const own = () => {
    clearPreparing();
    void (free && !record ? tracker.holdRecording(true) : tracker.startFlight()).catch(() => {});
    navigate("/");
  };
  const start = async (about: FlightAddons) => {
    setAsking(false);
    localStorage.setItem(LAST_KEY, JSON.stringify({ aircraft, livery: version?.livery ?? "", each, airport: icao } satisfies Last));
    setShowAddons(false);
    const stand = !known && place && !place.runway ? stands.find((s) => s.name === place.name) : undefined;
    const start = !place?.name.trim() ? null : stand ? { ...place, near: [stand.latitude, stand.longitude] as [number, number] } : place;
    // A plan that was kept for the next flight is not of this one.
    if (free && record && status?.armedPlan) await tracker.cancelStart().catch(() => {});
    // The scene closes to a point, and that point is the airport on the globe.
    change("start", () => void prepareFlight({ aircraft, livery: version?.livery ?? "", tail, airport: icao, start, needs, conditions }, !free || record, about));
  };

  // "Fenix A321" says more than "Fenix A320 Family".
  const title = !fleetNow ? aircraft : fleetNow.builtIn ? type!.name : fleetNow.types.length > 1 && /\d/.test(type!.name) ? `${fleetNow.name.split(" ")[0]} ${type!.name}` : fleetNow.name;
  const mine = new Set((planeNeeds ?? []).map((n) => n.toLowerCase()));
  const forPlane = (list: typeof goOn) => list.some((a) => mine.has(a.path.toLowerCase()));
  const sceneries = (which: (p: (typeof fields)[number]["own"][number], on: boolean) => boolean) =>
    fields.map(({ code, own }) => ({ label: `Scenery for ${code}`, name: own.filter((p, i) => which(p, wanted(own, i))).map(sceneryTitle).join(", ") })).filter((x) => x.name);
  const thePlane = type && !fleetNow?.builtIn ? [{ label: "Aircraft", name: title }] : [];
  const about: FlightAddons = {
    on: [...(forPlane(goOn) ? thePlane : []), ...sceneries((p, on) => !p.active && on)],
    already: [...(forPlane(goOn) ? [] : thePlane), ...sceneries((p) => p.active)],
    gaps: [
      ...(!touched && plan?.aircraftIcao && !planned?.same ? [{ title: `Aircraft ${plan.aircraftIcao}.`, text: planned ? `The ${title} comes closest, so you fly that one.` : `You do not have one, so you fly the ${title} instead.` }] : []),
      // Only when the sceneries could be looked up at all.
      ...(scenery.airports.size ? codes.filter((c) => !fields.some((f) => f.code === c)).map((c) => ({ title: `Scenery for ${c}.`, text: "The simulator uses its own version of this airport." })) : []),
    ],
  };
  const press = () => (about.gaps.length && askMissingAddons ? setAsking(true) : void start(about));
  const livery = paint ? [paint.name, paint.detail].filter(Boolean).join(" ") : "Standard";
  const cross = (
    <button className="fly-close press" onClick={close} aria-label="Close" title="Close">
      <CloseIcon width={16} height={16} />
    </button>
  );
  // On its way: the globe, turned to the departure, is what there is to see.
  if (preparing)
    return (
      <>
        <AirportsLayer />
        <OwnshipLayer status={status} />
        <Departure airport={field} />
        <div className="fly is-busy">
          <Progress p={preparing} onGo={() => (clearPreparing(), navigate("/"))} onOwn={own} />
          {cross}
        </div>
      </>
    );

  let screen;
  if (error || !choices || !addons) {
    screen = (
      <div className="fly-scene">
        {/* Shut: they open once the hangar can be seen. */}
        <div className="fly-doors" aria-hidden>
          <i />
          <i />
        </div>
        <div className="fly-status is-door" role={error ? "alert" : "status"}>
          <h2>{error ? "Your aircraft could not be read" : "Opening your hangar"}</h2>
          <p>{error ? String(error) : "The first time, every aircraft and livery is looked up."}</p>
        </div>
      </div>
    );
  } else {
    screen = (
      <>
        <div className="fly-scene">
          {scene === "aircraft" ? (
            <>
              <div className="fly-doors is-open" aria-hidden>
                <i />
                <i />
              </div>
              <Stage image={image} tail={tail} title={title} type={`${fleetNow?.name} ${type?.name}`} onStep={stepLivery} />
              <Apron choices={choices} addons={addons} fleet={fleet} aircraft={aircraft} fleetNow={fleetNow} type={type} paint={paint} version={version} onAircraft={chooseFleet} onVersion={chooseVersion} />
            </>
          ) : scene === "sky" ? (
            <Sky airport={field} icao={valid ? icao : ""} value={conditions} onChange={setConditions} />
          ) : (
            <>
              {ground && <GroundPlan key={`${icao} ${stands.length}`} ground={ground} stands={stands} sized={known} only={known ? size : null} value={place} point={point} look={look} onChange={setPlace} onPoint={setPoint} left={400} />}
              <div className="fly-airport">
                <input className="fly-code" value={airport} onChange={(e) => goTo(e.target.value)} onFocus={(e) => e.target.select()} maxLength={4} placeholder="ICAO" aria-label="Airport, ICAO code" spellCheck={false} autoFocus={!valid} />
                <h2>{field ? field.name : !valid ? "Type the code of your airport" : airports ? "Kronos Flight does not know this airport. The simulator may." : ""}</h2>
                {valid && ground && (
                  <Stands ground={ground} stands={stands} sized={known} only={known ? size : null} onOnly={setSize} value={place} point={point} onChange={setPlace} onPoint={setPoint} onLook={setLook} />
                )}
                {lookUp && open.isFetching && <p role="status">Looking up the stands…</p>}
                {lookUp && stands.length > 0 && (
                  <p className="fly-source">
                    Stands from <button onClick={() => openLink("https://www.openstreetmap.org/copyright")}>© OpenStreetMap contributors</button>. If MSFS has another name for yours, you still start there. Choose this airport once while MSFS is running to see which aircraft fit.
                  </p>
                )}
                {valid && !isFetching && !known && !open.isFetching && !stands.length && (
                  <>
                    <p>
                      {open.isError ? "The stands could not be looked up now." : "No stands are known here."} If you know yours, type it. Otherwise one is chosen for you.
                      {open.isError && <button className="fly-again" onClick={() => void open.refetch()}>Try again</button>}
                    </p>
                    <p>
                      <input value={place && !place.runway ? place.name : ""} onChange={(e) => setPlace(e.target.value ? { runway: false, name: e.target.value } : null)} placeholder="Stand, for example G 12" aria-label="Stand" />
                    </p>
                  </>
                )}
              </div>
            </>
          )}
        </div>
        <div className="fly-strip is-choice">
          <Box label="Aircraft" value={title || "Choose one"} empty={!title} here={scene === "aircraft"} onClick={() => setScene("aircraft")} />
          <Box label="Livery" value={livery} empty={!paint} here={scene === "aircraft"} onClick={() => setScene("aircraft")} />
          <Box label={plan ? `Departure for ${plan.destination}` : "Departure"} value={valid ? [icao, field?.municipality].filter(Boolean).join(" ") : "Choose one"} empty={!valid} here={scene === "airport"} onClick={() => setScene("airport")} />
          <Box label={place?.runway ? "Runway" : "Stand"} value={place?.name.trim() || "Any"} empty={!place?.name.trim()} here={scene === "airport"} onClick={() => setScene("airport")} />
          <Box label={weatherName(conditions.weather)} value={conditions.at ? `${clockText(conditions.at.minutes)}, ${new Date(`${conditions.at.date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}` : "Time now"} here={scene === "sky"} onClick={() => setScene("sky")} />
          <Box label="Add-ons" value={restart ? "Close MSFS first" : looking && aircraft ? "Looking…" : about.gaps.length ? `${about.gaps.length} missing` : about.on.length ? "Go on at start" : "All on"} warn={restart || about.gaps.length > 0} expanded={showAddons} onClick={() => setShowAddons(!showAddons)} />
          {scene === "aircraft" && !valid ? (
            <button className="fly-go" disabled={!aircraft} onClick={() => setScene("airport")}>
              <span>Choose the airport</span>
            </button>
          ) : (
            <button className="fly-go" disabled={!aircraft || !valid || looking} onClick={press}>
              <span>Start in MSFS</span>
            </button>
          )}
        </div>
        {showAddons && (
          <section className="fly-addons scroll-thin" aria-label="Add-ons for this flight">
            <AddonsList about={about} title="Kronos Flight switches these on when you start" />
            {goOn.length > 0 && !restart && <p>They go off again when you close the simulator.</p>}
            {restart && <p>The simulator is running and only sees new add-ons after a restart. Close it, then press Start.</p>}
            {fields.filter((f) => f.own.length > 1 || f.own.some((p) => !p.active)).map(({ code, own }) => (
              <div key={code}>
                <h3>Your scenery for {code}</h3>
                <ul>
                  {own.map((p, i) => (
                    <li key={p.path}>
                      <span className="min-w-0 truncate">{sceneryTitle(p)}</span>
                      {p.active ? <span>On</span> : <Toggle checked={wanted(own, i)} onChange={(v) => setSwitched({ ...switched, [p.path]: v })} label={`Switch on ${sceneryTitle(p)}`} />}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        )}
      </>
    );
  }
  return createPortal(
    <div className="fly" role="dialog" aria-label={free ? "Free flight" : "Prepare a flight"}>
      {screen}
      <div className="fly-top">
        {!status?.sim && <button className="fly-own" onClick={own}>Start the simulator myself</button>}
        {free && (
          <label className="fly-own">
            Record it in your logbook
            <Toggle checked={record} onChange={(v) => (setRecord(v), localStorage.setItem(RECORD_KEY, v ? "1" : "0"))} label="Record this flight in your logbook" />
          </label>
        )}
      </div>
      {cross}
      {asking && (
        <MissingAsk
          about={about}
          onBack={() => setAsking(false)}
          onGo={(skip) => {
            if (skip) setPref("askMissingAddons", false);
            void start(about);
          }}
        />
      )}
    </div>,
    document.body,
  );
}
