//! Starts MSFS 2024 and loads a prepared flight into it: aircraft, livery and
//! stand, chosen in Kronos Flight.
//!
//! The flight is a small flight file (.FLT) loaded with SimConnect_FlightLoad.
//! It holds only what to fly and where: saved flights with the state of ATC in
//! them made MSFS 1.9.36 and 1.9.37 crash. The simulator puts the aircraft at
//! the position in the file, not at the stand named in it, so the position of
//! the stand is asked from the simulator first.

use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::time::{sleep, timeout, Instant};

use crate::simconnect::msfs::{connect, MsfsOptions, Stream};
use crate::simconnect::protocol::{self as p, DataType, Period, Reader};

/// The camera the simulator reports in its main menu.
const CAMERA_MENU: i32 = 32;
const CAMERA_LOADING: i32 = 31;

/// An aircraft and a livery that go together, by the names the simulator shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Model {
    pub aircraft: String,
    pub livery: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stand {
    /// "G 12", "Parking 4".
    pub name: String,
    /// The simulator's own words, for the flight file.
    pub code: String,
    pub number: u32,
    pub suffix: String,
    /// "gate", "ramp", "cargo", "military", "dock"; others are not for parking.
    pub kind: String,
    pub latitude: f64,
    pub longitude: f64,
    pub heading: f64,
    /// How large an aircraft fits, in metres from its middle.
    pub radius_m: f64,
    /// Metres east and north of the airport's own position, for the ground plan.
    #[serde(default)]
    pub x: f32,
    #[serde(default)]
    pub y: f32,
}

/// The start of a runway, where an aircraft lines up.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunwayStart {
    pub name: String,
    pub number: u32,
    pub designator: String,
    pub latitude: f64,
    pub longitude: f64,
    pub heading: f64,
    pub altitude_m: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Places {
    pub altitude_m: f64,
    pub stands: Vec<Stand>,
    pub runways: Vec<RunwayStart>,
    #[serde(default)]
    pub ground: Ground,
}

/// A runway on the ground plan, in metres like the stands. Its first name is
/// at the end where `heading` starts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Strip {
    pub x: f32,
    pub y: f32,
    pub heading: f32,
    pub length: f32,
    pub width: f32,
    pub names: [String; 2],
}

/// The airport from above, as the simulator has it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Ground {
    pub runways: Vec<Strip>,
    /// Taxiways and the lines to the stands: from x, y to x, y, and the width.
    pub taxiways: Vec<[f32; 5]>,
    /// Service roads: from x, y to x, y.
    pub roads: Vec<[f32; 4]>,
    /// The names of the taxiways, at their longest stretch.
    pub names: Vec<(String, f32, f32)>,
}

/// The parts of a ground plan as they come in: paths refer to points by their number.
#[derive(Default)]
struct Parts {
    runways: Vec<Strip>,
    points: Vec<[f32; 2]>,
    parkings: Vec<[f32; 2]>,
    /// Kind, width, start, end and name.
    paths: Vec<(u32, f32, u32, u32, u32)>,
    names: Vec<String>,
}

impl Parts {
    fn runway(&mut self, r: &mut Reader, lat: f64, lon: f64) {
        let (la, lo) = (r.f64(), r.f64());
        let (heading, length, width) = (r.f32(), r.f32(), r.f32());
        let mut name = || {
            let (number, side) = (r.u32(), r.u32() as usize);
            format!("{number:02}{}", ["", "L", "R", "C"].get(side).unwrap_or(&""))
        };
        let names = [name(), name()];
        let (east, north) = degree(lat);
        self.runways.push(Strip { x: ((lo - lon) * east) as f32, y: ((la - lat) * north) as f32, heading, length, width, names });
    }

    fn ground(self) -> Ground {
        let mut out = Ground { runways: self.runways, ..Default::default() };
        let mut longest: std::collections::BTreeMap<u32, (f32, f32, f32)> = Default::default();
        for (kind, width, start, end, name) in self.paths {
            let Some(&[x, y]) = self.points.get(start as usize) else { continue };
            // 1 taxiway, 3 the last part to a stand, 4 path; 6 and 7 roads. Runways are drawn from their own size.
            let to = if kind == 3 { &self.parkings } else { &self.points };
            let Some(&[u, v]) = to.get(end as usize) else { continue };
            match kind {
                1 | 3 | 4 => out.taxiways.push([x, y, u, v, width]),
                6 | 7 => out.roads.push([x, y, u, v]),
                _ => {}
            }
            let length = (u - x).hypot(v - y);
            if kind == 1 && longest.get(&name).is_none_or(|l| l.0 < length) {
                longest.insert(name, (length, (x + u) / 2.0, (y + v) / 2.0));
            }
        }
        out.names = longest.into_iter().filter_map(|(n, (_, x, y))| Some((self.names.get(n as usize).filter(|n| !n.is_empty())?.clone(), x, y))).collect();
        out
    }
}

const FIELDS: [&str; 49] = [
    "OPEN AIRPORT", "LATITUDE", "LONGITUDE", "ALTITUDE",
    "OPEN START", "LATITUDE", "LONGITUDE", "ALTITUDE", "HEADING", "NUMBER", "DESIGNATOR", "TYPE", "CLOSE START",
    "OPEN TAXI_PARKING", "TYPE", "NAME", "SUFFIX", "NUMBER", "HEADING", "RADIUS", "BIAS_X", "BIAS_Z", "CLOSE TAXI_PARKING",
    "OPEN RUNWAY", "LATITUDE", "LONGITUDE", "HEADING", "LENGTH", "WIDTH", "PRIMARY_NUMBER", "PRIMARY_DESIGNATOR", "SECONDARY_NUMBER", "SECONDARY_DESIGNATOR", "CLOSE RUNWAY",
    "OPEN TAXI_POINT", "BIAS_X", "BIAS_Z", "CLOSE TAXI_POINT",
    "OPEN TAXI_PATH", "TYPE", "WIDTH", "START", "END", "NAME_INDEX", "CLOSE TAXI_PATH",
    "OPEN TAXI_NAME", "NAME", "CLOSE TAXI_NAME",
    "CLOSE AIRPORT",
];

/// The simulator's name for a stand, and the one a pilot reads.
fn stand_name(v: u32) -> (String, String) {
    const PARKING: [&str; 9] = ["PARKING", "N_PARKING", "NE_PARKING", "E_PARKING", "SE_PARKING", "S_PARKING", "SW_PARKING", "W_PARKING", "NW_PARKING"];
    match v {
        1..=9 => {
            let code = PARKING[v as usize - 1];
            let side = code.trim_end_matches("PARKING").trim_end_matches('_');
            (code.into(), format!("Parking {side}").trim_end().to_string())
        }
        10 => ("GATE".into(), "Gate".into()),
        11 => ("DOCK".into(), "Dock".into()),
        12..=37 => {
            let letter = char::from(b'A' + (v - 12) as u8);
            (format!("GATE_{letter}"), letter.to_string())
        }
        _ => ("NONE".into(), String::new()),
    }
}

fn stand_kind(v: u32) -> &'static str {
    match v {
        8..=10 | 15 => "gate",
        1..=4 | 14 => "ramp",
        5 => "cargo",
        6 | 7 => "military",
        11 => "dock",
        _ => "",
    }
}

/// Metres in a degree east and north (on the WGS84 shape: a round earth is
/// 16 m off at the far end of a large airport).
fn degree(lat: f64) -> (f64, f64) {
    let f = lat.to_radians();
    let per_lat = 111_132.954 - 559.822 * (2.0 * f).cos() + 1.175 * (4.0 * f).cos();
    let per_lon = 111_412.84 * f.cos() - 93.5 * (3.0 * f).cos() + 0.118 * (5.0 * f).cos();
    (per_lon, per_lat)
}

/// The position at so many metres east and north of a place.
fn offset(lat: f64, lon: f64, east: f64, north: f64) -> (f64, f64) {
    let (per_lon, per_lat) = degree(lat);
    (lat + north / per_lat, lon + east / per_lon)
}

fn read_start(r: &mut Reader) -> Option<RunwayStart> {
    let (latitude, longitude, altitude_m) = (r.f64(), r.f64(), r.f64());
    let (heading, number, designator, kind) = (f64::from(r.f32()), r.u32(), r.u32(), r.u32());
    let (code, letter) = [("NONE", ""), ("LEFT", "L"), ("RIGHT", "R"), ("CENTER", "C")].get(designator as usize)?;
    // The file format takes the letter, as in the simulator's own files.
    let designator = if letter.is_empty() { *code } else { *letter };
    (kind == 1 && (1..=36).contains(&number)).then(|| RunwayStart { name: format!("{number:02}{letter}"), number, designator: designator.into(), latitude, longitude, heading, altitude_m })
}

fn read_stand(r: &mut Reader, lat: f64, lon: f64) -> Option<Stand> {
    let (kind, name, suffix, number) = (stand_kind(r.u32()), r.u32(), r.u32(), r.u32());
    let (heading, radius, east, north) = (r.f32(), r.f32(), r.f32(), r.f32());
    let ((code, shown), (suffix, after)) = (stand_name(name), stand_name(suffix));
    let (latitude, longitude) = offset(lat, lon, f64::from(east), f64::from(north));
    let name = format!("{shown} {number}{}", if after.len() == 1 { after } else { String::new() }).trim().to_string();
    (!kind.is_empty()).then(|| Stand { name, code, number, suffix, kind: kind.into(), latitude, longitude, heading: f64::from(heading), radius_m: f64::from(radius), x: east, y: north })
}

/// Where the flight starts.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "at", rename_all = "lowercase")]
pub enum Start {
    Stand(Stand),
    Runway(RunwayStart),
}

/// The weather the simulator has ready, by the names of its own presets.
/// Weather made by a pilot is not taken from a flight file.
const WEATHER: [&str; 8] = ["ClearSky", "FewClouds", "ScatteredClouds", "HighLevelClouds", "Overcast", "Rain", "Snow", "Storm"];

/// A date and a time by the clock at the airport.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct When {
    pub year: u32,
    pub month: u32,
    pub day: u32,
    pub hours: u32,
    pub minutes: u32,
}

/// What the pilot wants it to be like; empty is live weather and the time it is now.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Conditions {
    pub weather: Option<String>,
    pub when: Option<When>,
}

impl Conditions {
    fn weather_lines(&self) -> String {
        let (live, preset) = match self.weather.as_deref().and_then(|w| WEATHER.iter().find(|p| **p == w)) {
            Some(p) => ("False", *p),
            None => ("True", "fewclouds"),
        };
        format!("UseWeatherFile=False\nUseLiveWeather={live}\nWeatherPresetFile=.\\WeatherPresets\\{preset}.WPR\nWeatherCanBeLive=False\n")
    }

    /// The part with the date and time; without it the simulator takes the time it is now.
    fn time_lines(&self, latitude: f64) -> String {
        let Some(w) = self.when.filter(|w| (1..=12).contains(&w.month) && (1..=31).contains(&w.day) && w.hours < 24 && w.minutes < 60 && (1900..=2100).contains(&w.year)) else { return String::new() };
        let leap = w.year % 4 == 0 && (w.year % 100 != 0 || w.year % 400 == 0);
        let before = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334][w.month as usize - 1];
        let day = before + w.day + u32::from(leap && w.month > 2);
        // South of the equator the seasons are the other way round.
        let quarter = (w.month % 12 / 3 + if latitude < 0.0 { 2 } else { 0 }) % 4;
        let season = ["Winter", "Spring", "Summer", "Fall"][quarter as usize];
        format!("[DateTimeSeason]\nSeason={season}\nYear={}\nDay={day}\nHours={}\nMinutes={}\nSeconds=0\nUseZuluTime=False\n\n", w.year, w.hours, w.minutes)
    }
}

/// The flight to load.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Flight {
    /// Its title for the simulator.
    pub aircraft: String,
    /// The folder of the livery; empty for the aircraft's own.
    pub livery: String,
    pub tail: String,
    pub airport: String,
    pub start: Start,
    pub altitude_m: f64,
    #[serde(default)]
    pub conditions: Conditions,
}

/// "N1° 20' 7.4301"", as the simulator writes positions.
fn dms(v: f64, plus: char, minus: char) -> String {
    let side = if v < 0.0 { minus } else { plus };
    // In ten-thousandths of a second, so that 59.99999 never becomes 60.
    let t = (v.abs() * 36_000_000.0).round() as u64;
    format!("{side}{}° {}' {:.4}\"", t / 36_000_000, t / 600_000 % 60, (t % 600_000) as f64 / 10_000.0)
}

/// One line in a file of lines: nothing in a name can add another one.
fn one_line(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).collect()
}

/// An aircraft that has not talked to ATC yet, as the simulator writes it.
const ATC_NEUTRAL: &str = "ActiveFlightPlan=False
RequestedFlightPlan=False
AcState=ACSTATE_REQUEST_TAXI_CLEARANCE_OUT_VFR_ATIS
NumberofWaypoints=0
ClearanceFlags=82
CtCur=CLEARANCE_NONE
WaypointNext=0
AltCleared=-1
HdgAssigned=-1
SquawkAssigned=4608
LandingSequence=LANDING_NONE
DepartureRequest=DEPARTURE_VFR_REQUEST_NONE
ParkingRequest=PARKING_NAME_NONE
ParkingTypeRequest=PARKING_TYPE_NONE
PatternLeg=PATTERN_LEG_NONE
ApproachIndex=-1
ApproachTransitionIndex=-1
ApproachRequestIndex=-1
ApproachTransitionRequestIndex=-1
HelipadIndex=-1
HelipadRequestIndex=-1
RunwayIndex=-1
RunwayRequestIndex=-1
ParkingIndex=-1
FlightFollowing=FLIGHT_FOLLOWING_NO
AirspaceTransition=AIRSPACE_TRANSITION_NONE
BVAirspaceTransition=BV_TYPE_NONE
BVAirspaceTransitionReq=BV_TYPE_NONE
TakeoffSequence=TAKEOFF_SEQUENCE_NONE
LandingSequenceNumber=-1
TaxiRouteCurrent=-1
CruisingAltitude=-1
RequestedCruisingAltitude=-1
ExpectedAltitude=-1
AircraftSignature=1,0
";

/// The flight file.
pub fn flight_file(f: &Flight) -> String {
    let (state, gate, runway, lat, lon, heading, altitude_m) = match &f.start {
        Start::Stand(s) => ("PREFLIGHT_GATE", Some(s), None, s.latitude, s.longitude, s.heading, f.altitude_m),
        Start::Runway(r) => ("FLIGHT_RUNWAY", None, Some(r), r.latitude, r.longitude, r.heading, r.altitude_m),
    };
    let heading = if heading > 180.0 { heading - 360.0 } else { heading };
    let gate = gate.map(|s| format!("GateName={}\nGateNumber={}\nGateSuffix={}\n", s.code, s.number, s.suffix)).unwrap_or_default();
    // A runway belongs to every departure, also from a stand.
    let (number, designator) = runway.map_or((1, "NONE"), |r| (r.number, r.designator.as_str()));
    let livery = if f.livery.is_empty() { String::new() } else { format!("Livery={}\n", one_line(&f.livery)) };
    let text = format!(
        "[Main]\nTitle=Kronos Flight\nDescription=Kronos Flight\nAppVersion=12.0.1\nFlightVersion=1\nMissionType=FreeFlight\nMissionLocation={airport}\nOriginalFlight=\nFlightType=NORMAL\nStartingCameraCategory=Custom\n\n\
[Options]\nSound=True\nMoonlight=False\nSave=False\nSaveOriginalFlightPlan=False\nTextDisplayPage=0\nSlewDisplayPage=0\nAxisIndicator=Off\nTitles=False\n\n\
[Sim.0]\nSim={aircraft}\n{livery}Pilot=Default\nCopilot=Default\nTailNumber={tail}\nAirlineCallSign=\nFlightNumber=\nAppendHeavy=False\nDisableMassSections=False\n\n\
[ObjectFile]\nFile.0=Missions\\Asobo\\FreeFlights\\FreeFlight\\FreeFlight\nFile.1=Missions\\Asobo\\FreeFlights\\FreeFlight\\Generic_Logic_Pause\nFile.2=missions\\Asobo\\FreeFlights\\FreeFlight\\Generic_Logic_MissionFailed\nFile.3=Missions\\Asobo\\FreeFlights\\FreeFlight\\ToolBarSettings\nFile.4=Missions\\Asobo\\FreeFlights\\FreeFlight\\FreeFlight_Services\nFile.5=Missions\\Asobo\\FreeFlights\\FreeFlight\\Generic_Logic_FlightPath\nFile.6=Missions\\Asobo\\FreeFlights\\FreeFlight\\Freeflight_BackOnTrack\nFile.7=missions\\Asobo\\SR\\Common\\Generic\\Utilities\\Detent_Notif_Mgr\nFile.8=missions\\Asobo\\SR\\Common\\Generic\\FullFlight\\FullFlightOverride\n\n\
[WolfProgram]\nNbFiles=1\nFile.0=missions\\Asobo\\FreeFlights\\FreeFlight\\FreeFlightMain.wolf\n\n\
[FreeFlight]\nFirstFlightState={state}\n\n\
{time}[Weather]\n{weather}CloudmapPosOverride=False\nCloudmapInitialPosX=0\nCloudmapInitialPosY=0\nFixedClouds=False\nDebugPublicAirflowDisplay=False\n\n\
[SoundPackages]\nNbFiles=0\n\n\
[Departure]\nICAO={airport}\n{gate}RunwayNumber={number}\nRunwayDesignator={designator}\n\n\
[ATC_AgentManager]\nNumberofAgents=0\n\n[ATC_Aircraft.0]\n{ATC_NEUTRAL}\n[ATC_AircraftManager]\nNumberofAircraft=1\n\n[ATC_MessageSystem]\nFrequencyNodes=0\n\n\
[SimplifiedSim.0]\nMode=None\n\n\
[SimVars.0]\nLatitude={lat}\nLongitude={lon}\nAltitude={altitude:+010.2}\nPitch=0\nBank=0\nHeading={heading:.6}\nPVelBodyAxis=0\nBVelBodyAxis=0\nHVelBodyAxis=0\nXVelBodyAxis=0\nYVelBodyAxis=0\nZVelBodyAxis=0\nZVelBodyAxis_IAS=0\nSimOnGround=True\nOnPlatformHeight=-9999999999\n",
        airport = one_line(&f.airport),
        aircraft = one_line(&f.aircraft),
        tail = one_line(&f.tail),
        lat = dms(lat, 'N', 'S'),
        lon = dms(lon, 'E', 'W'),
        altitude = altitude_m / 0.3048,
        time = f.conditions.time_lines(lat),
        weather = f.conditions.weather_lines(),
    );
    text.replace('\n', "\r\n")
}

/// Write the flight file. The simulator reads it as Latin-1.
pub fn write_flight(path: &Path, f: &Flight) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, flight_file(f).chars().map(|c| u8::try_from(u32::from(c)).unwrap_or(b'?')).collect::<Vec<u8>>())
}

/// What the simulator is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SimScreen {
    Menu,
    Loading,
    Flight,
}

fn quiet(in_menu: Duration, since_aircraft: Option<Duration>) -> bool {
    since_aircraft.map_or(in_menu >= QUIET_MENU, |t| t >= AFTER_MENU_AIRCRAFT)
}

fn screen(camera: i32) -> SimScreen {
    match camera {
        // 11 and up are menus, the hangar and loading screens; below are the views of a flight.
        CAMERA_MENU => SimScreen::Menu,
        CAMERA_LOADING => SimScreen::Loading,
        2..=10 => SimScreen::Flight,
        _ => SimScreen::Loading,
    }
}

/// A connection of its own next to the tracker's, only for preparing a flight.
pub struct Client {
    stream: Box<dyn Stream>,
    send_id: u32,
    /// The simulator was told what to say about an airport: only once, a second time is an error.
    asked_places: bool,
    /// When the simulator last had an aircraft ready, model and all.
    aircraft_at: Option<Instant>,
    /// How many times it had one ready.
    aircraft_count: u32,
}

const REQ_CAMERA: u32 = 1;
const REQ_MODELS: u32 = 2;
const REQ_PLACES: u32 = 3;
const EVENT_AIRCRAFT: u32 = 1;

/// The simulator shows an aircraft of its own in the main menu, and loads it
/// after the menu itself. A flight that comes in between gets the airport
/// without an aircraft, so the menu must be quiet first: this long after that
/// aircraft, or this long in all when it was there before we looked.
const AFTER_MENU_AIRCRAFT: Duration = Duration::from_secs(5);
const QUIET_MENU: Duration = Duration::from_secs(15);

impl Client {
    /// Connect. While the simulator starts it accepts the connection long before it answers.
    pub async fn open(opts: &MsfsOptions, patience: Duration) -> anyhow::Result<Self> {
        let mut c = Self { stream: connect(opts).await?, send_id: 0, asked_places: false, aircraft_at: None, aircraft_count: 0 };
        c.stream.write_all(&p::open_sunrise("Kronos Flight Start", 0)).await?;
        c.send_id = 1;
        timeout(patience, async {
            while c.receive().await?.0 != 2 {}
            anyhow::Ok(())
        })
        .await
        .map_err(|_| anyhow::anyhow!("The simulator does not answer."))??;
        c.send(|id| p::add_to_data_definition(REQ_CAMERA, "CAMERA STATE", Some("number"), DataType::Int32, id)).await?;
        c.send(|id| p::subscribe_to_system_event(EVENT_AIRCRAFT, "AircraftLoaded", id)).await?;
        Ok(c)
    }

    async fn send(&mut self, packet: impl FnOnce(u32) -> Vec<u8>) -> anyhow::Result<()> {
        let id = self.send_id;
        self.send_id += 1;
        let mut packet = packet(id);
        // One protocol for the whole connection: the simulator ignores the others.
        packet[4..8].copy_from_slice(&p::PROTOCOL_SUNRISE.to_le_bytes());
        Ok(self.stream.write_all(&packet).await?)
    }

    /// The next message: its kind and its body.
    async fn receive(&mut self) -> anyhow::Result<(u32, Vec<u8>)> {
        let mut head = [0u8; 12];
        self.stream.read_exact(&mut head).await?;
        let mut r = Reader::new(&head);
        let (len, _, id) = (r.u32() as usize, r.u32(), r.u32());
        anyhow::ensure!((12..=1 << 24).contains(&len), "invalid SimConnect message size {len}");
        let mut body = vec![0u8; len - 12];
        self.stream.read_exact(&mut body).await?;
        anyhow::ensure!(id != 3, "The simulator was closed.");
        // An event with a file name: the group, then the event.
        if id == 6 && Reader::new(body.get(4..).unwrap_or_default()).u32() == EVENT_AIRCRAFT {
            self.aircraft_at = Some(Instant::now());
            self.aircraft_count += 1;
        }
        Ok((id, body))
    }

    /// Whether the main menu, which has been there for this long, is done loading.
    pub fn menu_is_quiet(&self, in_menu: Duration) -> bool {
        quiet(in_menu, self.aircraft_at.map(|t| t.elapsed()))
    }

    /// The menu, a loading screen or a flight.
    pub async fn screen(&mut self) -> anyhow::Result<SimScreen> {
        self.send(|id| p::request_data_on_sim_object(REQ_CAMERA, REQ_CAMERA, p::OBJECT_ID_USER, Period::Once, 0, 0, 0, 0, id)).await?;
        timeout(Duration::from_secs(10), async {
            loop {
                let (id, body) = self.receive().await?;
                let mut r = Reader::new(&body);
                if id == 8 && r.u32() == REQ_CAMERA {
                    return Ok(screen(Reader::new(&body[28.min(body.len())..]).i32()));
                }
            }
        })
        .await
        // It answers nothing about the camera while it is busy loading.
        .unwrap_or(Ok(SimScreen::Loading))
    }

    /// Every aircraft the pilot can choose, with its liveries.
    pub async fn models(&mut self) -> anyhow::Result<Vec<Model>> {
        self.send(|id| p::enumerate_models(REQ_MODELS, id)).await?;
        let mut out = Vec::new();
        timeout(Duration::from_secs(30), async {
            loop {
                let (id, body) = self.receive().await?;
                let mut r = Reader::new(&body);
                if id != 38 || r.u32() != REQ_MODELS {
                    continue;
                }
                let (count, entry, out_of) = (r.u32(), r.u32(), r.u32());
                out.extend((0..count).map(|_| Model { aircraft: r.string(256), livery: r.string(256) }));
                if entry + 1 >= out_of {
                    return anyhow::Ok(());
                }
            }
        })
        .await??;
        out.retain(|m: &Model| !m.aircraft.is_empty());
        Ok(out)
    }

    /// The stands and runways of an airport, with the sceneries the simulator has loaded.
    pub async fn places(&mut self, icao: &str) -> anyhow::Result<Places> {
        if !self.asked_places {
            for field in FIELDS {
                self.send(|id| p::add_to_facility_definition(REQ_PLACES, field, id)).await?;
            }
            self.asked_places = true;
        }
        let request = self.send_id;
        self.send(|id| p::request_facility_data(REQ_PLACES, REQ_PLACES, icao, id)).await?;
        let mut out = Places::default();
        let (mut lat, mut lon) = (0.0, 0.0);
        let mut parts = Parts::default();
        timeout(Duration::from_secs(20), async {
            loop {
                let (id, body) = self.receive().await?;
                let mut r = Reader::new(&body);
                match id {
                    // Not known: an answer with an error instead of data.
                    1 if (r.u32(), r.u32()).1 == request => anyhow::bail!("The simulator does not know {icao}."),
                    28 if r.u32() == REQ_PLACES => {
                        let (_, _, kind) = (r.u32(), r.u32(), r.u32());
                        let (_, _, _) = (r.u32(), r.u32(), r.u32());
                        match kind {
                            0 => (lat, lon, out.altitude_m) = (r.f64(), r.f64(), r.f64()),
                            2 => out.runways.extend(read_start(&mut r)),
                            1 => parts.runway(&mut r, lat, lon),
                            14 => parts.points.push([r.f32(), r.f32()]),
                            15 => {
                                // Every one counts for the paths, also those not for parking.
                                let mut at = Reader::new(body.get(28 + 24..).unwrap_or_default());
                                parts.parkings.push([at.f32(), at.f32()]);
                                out.stands.extend(read_stand(&mut r, lat, lon));
                            }
                            16 => parts.paths.push((r.u32(), r.f32(), r.u32(), r.u32(), r.u32())),
                            17 => parts.names.push(r.string(32)),
                            _ => {}
                        }
                    }
                    29 if r.u32() == REQ_PLACES => return Ok(()),
                    _ => {}
                }
            }
        })
        .await
        .map_err(|_| anyhow::anyhow!("The simulator did not say which stands {icao} has."))??;
        anyhow::ensure!(!out.stands.is_empty() || !out.runways.is_empty(), "The simulator does not know {icao}.");
        out.ground = parts.ground();
        out.stands.sort_by(|a, b| (&a.code, a.number, &a.suffix).cmp(&(&b.code, b.number, &b.suffix)));
        out.runways.sort_by(|a, b| a.name.cmp(&b.name));
        out.runways.dedup_by(|a, b| a.name == b.name);
        Ok(out)
    }

    /// Load a flight file and wait until the aircraft is there. One aircraft
    /// gets ready with it. None, or two (it was still busy with its own), and
    /// the stand is empty: once more puts that right. Tells how many got ready
    /// the first time.
    pub async fn load(&mut self, file: &Path) -> anyhow::Result<u32> {
        let before = self.aircraft_count;
        self.load_once(file).await?;
        let ready = self.aircraft_count - before;
        if ready != 1 {
            self.load_once(file).await?;
        }
        Ok(ready)
    }

    async fn load_once(&mut self, file: &Path) -> anyhow::Result<()> {
        let path = file.to_string_lossy().into_owned();
        // SimConnect takes 260 bytes of Latin-1.
        anyhow::ensure!(path.chars().count() < 260 && path.chars().all(|c| u32::from(c) < 256), "The simulator cannot open a file in this folder: {path}");
        self.send(|id| p::flight_load(&path, id)).await?;
        let end = Instant::now() + Duration::from_secs(300);
        let mut loading = false;
        while Instant::now() < end {
            sleep(Duration::from_secs(1)).await;
            match self.screen().await.map_err(|_| anyhow::anyhow!("The simulator stopped while it was loading the flight."))? {
                SimScreen::Loading => loading = true,
                SimScreen::Flight if loading => return Ok(()),
                _ => {}
            }
        }
        anyhow::bail!("The simulator did not finish loading the flight.")
    }
}

/// How MSFS 2024 is installed here.
#[cfg(windows)]
fn start_command() -> Option<(String, &'static str)> {
    const STORE: &str = "Microsoft.Limitless_8wekyb3d8bbwe";
    let has = |var: &str, dir: &[&str]| std::env::var_os(var).is_some_and(|v| dir.iter().fold(std::path::PathBuf::from(v), |p, d| p.join(d)).is_dir());
    if has("LOCALAPPDATA", &["Packages", STORE]) {
        Some((format!("shell:AppsFolder\\{STORE}!App"), "-FastLaunch"))
    } else if has("APPDATA", &["Microsoft Flight Simulator 2024"]) {
        Some(("steam://run/2537590//-FastLaunch/".into(), ""))
    } else {
        None
    }
}

/// Start MSFS 2024 (Microsoft Store or Steam). It takes minutes before it answers.
#[cfg(windows)]
pub fn start_simulator() -> anyhow::Result<()> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    let (what, args) = start_command().ok_or_else(|| anyhow::anyhow!("MSFS 2024 was not found on this PC."))?;
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (verb, file, args) = (wide("open"), wide(&what), wide(args));
    // SAFETY: the strings end with a zero and live until the call returns.
    let r = unsafe { ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), file.as_ptr(), args.as_ptr(), std::ptr::null(), 1) };
    anyhow::ensure!(r as usize > 32, "Windows could not start MSFS 2024.");
    Ok(())
}

#[cfg(not(windows))]
pub fn start_simulator() -> anyhow::Result<()> {
    anyhow::bail!("MSFS runs on Windows.")
}

/// Whether MSFS 2024 runs. It does minutes before it accepts a connection.
#[cfg(windows)]
pub fn simulator_runs() -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    // SAFETY: a snapshot of the processes, read entry by entry and closed again.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return false;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snapshot, &mut entry) != 0;
        let mut found = false;
        while more && !found {
            let end = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
            found = String::from_utf16_lossy(&entry.szExeFile[..end]).eq_ignore_ascii_case("FlightSimulator2024.exe");
            more = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
        found
    }
}

#[cfg(not(windows))]
pub fn simulator_runs() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn positions_as_the_simulator_writes_them() {
        assert_eq!(dms(1.335_397_25, 'N', 'S'), "N1° 20' 7.4301\"");
        assert_eq!(dms(-103.983_670_67, 'E', 'W'), "W103° 59' 1.2144\"");
        assert_eq!(dms(51.999_999_999_9, 'N', 'S'), "N52° 0' 0.0000\"");
    }

    #[test]
    fn a_flight_waits_for_the_aircraft_of_the_menu() {
        let s = Duration::from_secs;
        assert!(!quiet(s(3), None) && quiet(s(15), None));
        assert!(!quiet(s(8), Some(s(2))) && quiet(s(11), Some(s(5))));
    }

    #[test]
    fn a_stand_is_where_the_simulator_puts_the_aircraft() {
        // G1 of Changi, with the numbers MSFS gave; its own flight started there at 1.335397, 103.983671.
        let mut data = Vec::new();
        for v in [9u32, 18, 0, 1] {
            data.extend(v.to_le_bytes());
        }
        for v in [293.059_23f32, 23.0, -623.0, -2636.6] {
            data.extend(v.to_le_bytes());
        }
        let s = read_stand(&mut Reader::new(&data), 1.359_219_141_304_493, 103.989_315_927_028_66).unwrap();
        assert_eq!((s.name.as_str(), s.code.as_str(), s.kind.as_str()), ("G 1", "GATE_G", "gate"));
        assert!(crate::geo::distance_nm(s.latitude, s.longitude, 1.335_397_25, 103.983_670_67) * 1852.0 < 8.0, "{s:?}");
        assert_eq!(stand_name(3), ("NE_PARKING".to_string(), "Parking NE".to_string()));
    }

    #[test]
    fn the_flight_file_says_what_and_where() {
        let stand = Stand { name: "G 1".into(), code: "GATE_G".into(), number: 1, suffix: "NONE".into(), kind: "gate".into(), latitude: 1.335_397_25, longitude: 103.983_670_67, heading: 293.0, radius_m: 23.0, x: 0.0, y: 0.0 };
        let flight = Flight { aircraft: "737-800 PAX BW HD\nUseLiveWeather=False".into(), livery: "MSFS24_GIA".into(), tail: "PK-GFF".into(), airport: "WSSS".into(), start: Start::Stand(stand), altitude_m: 7.928, conditions: Conditions::default() };
        let text = flight_file(&flight);
        assert!(text.contains("UseLiveWeather=True") && !text.contains("DateTimeSeason"));
        for line in ["Livery=MSFS24_GIA", "ICAO=WSSS", "GateName=GATE_G", "GateNumber=1", "FirstFlightState=PREFLIGHT_GATE", "Heading=-67.000000", "Altitude=+000026.01", "Latitude=N1° 20' 7.4301\"", "NumberofAgents=0"] {
            assert!(text.contains(&format!("\r\n{line}\r\n")), "{line} in\n{text}");
        }
        let when = |year, month, day| Some(When { year, month, day, hours: 6, minutes: 39 });
        let rain = flight_file(&Flight { conditions: Conditions { weather: Some("Rain".into()), when: when(2024, 6, 13) }, ..flight.clone() });
        // Day 165 of 2024, as in a flight the simulator saved itself.
        for line in ["[DateTimeSeason]", "Season=Summer", "Year=2024", "Day=165", "Hours=6", "Minutes=39", "UseZuluTime=False", "UseLiveWeather=False", "WeatherPresetFile=.\\WeatherPresets\\Rain.WPR"] {
            assert!(rain.contains(&format!("\r\n{line}\r\n")), "{line} in\n{rain}");
        }
        let season = |c: Conditions, lat| c.time_lines(lat).lines().nth(1).unwrap_or_default().to_string();
        assert_eq!(season(Conditions { weather: None, when: when(2025, 12, 1) }, -33.9), "Season=Summer");
        assert_eq!(season(Conditions { weather: None, when: when(2025, 13, 1) }, 0.0), "");
        // Only weather the simulator has: anything else stays live.
        assert!(Conditions { weather: Some("..\\x\nSim=1".into()), when: None }.weather_lines().contains("UseLiveWeather=True"));
        // A name cannot add a line of its own, and there is no state of ATC that made MSFS crash.
        assert!(!text.contains("\nUseLiveWeather=False") && text.contains("TaxiRouteCurrent=-1") && !text.contains("[ATC_Agent.0]"));
        let runway = RunwayStart { name: "02R".into(), number: 2, designator: "R".into(), latitude: 1.3, longitude: 103.9, heading: 23.0, altitude_m: 6.0 };
        let text = flight_file(&Flight { livery: String::new(), start: Start::Runway(runway), ..flight });
        assert!(text.contains("FirstFlightState=FLIGHT_RUNWAY") && text.contains("RunwayNumber=2\r\nRunwayDesignator=R") && !text.contains("GateName") && !text.contains("Livery="));
    }
}
