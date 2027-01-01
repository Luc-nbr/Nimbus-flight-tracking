use serde::{Deserialize, Serialize};

/// One reading of the aircraft state, normalised across simulators.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SimSample {
    /// Unix time in milliseconds.
    pub time: i64,
    pub latitude: f64,
    pub longitude: f64,
    pub altitude_ft: f64,
    pub altitude_agl_ft: f64,
    pub ground_speed_kt: f64,
    pub indicated_airspeed_kt: f64,
    pub vertical_speed_fpm: f64,
    pub heading_deg: f64,
    pub pitch_deg: f64,
    pub bank_deg: f64,
    pub g_force: f64,
    pub on_ground: bool,
    pub parking_brake: bool,
    pub engines_running: bool,
    /// How many engines are running (of the first four).
    #[serde(default)]
    pub engines_running_count: u8,
    /// Total fuel on board in kg, when the simulator reports it.
    pub fuel_kg: Option<f64>,
    pub paused: bool,
    /// Touchdown values measured by the simulator itself (MSFS); more precise
    /// than anything derived from sampled vertical speed.
    pub touchdown: Option<Touchdown>,
    /// Cabin and systems state, for the cabin announcements (Omroep).
    #[serde(default)]
    pub cabin: CabinState,
}

/// Cabin and systems state. Every field is `None` when the simulator (or the
/// aircraft) does not report it.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CabinState {
    /// Altitude on the altimeter (baro), the one the 10,000 ft calls go by.
    pub indicated_altitude_ft: Option<f64>,
    /// A pushback is in progress (tug attached and pushing).
    pub pushback: Option<bool>,
    pub gear_down: Option<bool>,
    pub strobe: Option<bool>,
    /// The fasten seatbelt sign is on.
    pub seatbelt_sign: Option<bool>,
    /// The main cabin door is open.
    pub door_open: Option<bool>,
    /// Local time of day at the aircraft in the simulator, in seconds after midnight.
    pub local_time_s: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Touchdown {
    pub vertical_speed_fpm: f64,
    pub pitch_deg: Option<f64>,
    pub bank_deg: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AircraftInfo {
    pub title: String,
    pub icao: Option<String>,
    pub callsign: Option<String>,
    /// The airline as the simulator names it ("ATC AIRLINE", MSFS), like "TRANSAVIA".
    #[serde(default)]
    pub airline: Option<String>,
    /// The livery, when it is not part of the title (MSFS 2024).
    #[serde(default)]
    pub livery: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SimName {
    Msfs,
    Xplane,
    Replay,
}

impl SimName {
    pub fn as_str(self) -> &'static str {
        match self {
            SimName::Msfs => "msfs",
            SimName::Xplane => "xplane",
            SimName::Replay => "replay",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlightPhase {
    Preflight,
    TaxiOut,
    Takeoff,
    Climb,
    Cruise,
    Descent,
    Approach,
    Landing,
    TaxiIn,
    Arrived,
}

impl FlightPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            FlightPhase::Preflight => "preflight",
            FlightPhase::TaxiOut => "taxi_out",
            FlightPhase::Takeoff => "takeoff",
            FlightPhase::Climb => "climb",
            FlightPhase::Cruise => "cruise",
            FlightPhase::Descent => "descent",
            FlightPhase::Approach => "approach",
            FlightPhase::Landing => "landing",
            FlightPhase::TaxiIn => "taxi_in",
            FlightPhase::Arrived => "arrived",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FlightEventType {
    FlightStarted,
    BlockOff,
    Takeoff,
    Touchdown,
    Bounce,
    GoAround,
    Phase,
    BlockOn,
    FlightCompleted,
    FlightAborted,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlightEvent {
    #[serde(rename = "type")]
    pub kind: FlightEventType,
    pub time: i64,
    pub latitude: f64,
    pub longitude: f64,
    pub data: serde_json::Value,
}

/// Another aircraft in the simulator: AI traffic, including traffic injected
/// by add-ons such as SayIntentions.AI, or multiplayer aircraft.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiAircraft {
    pub id: String,
    pub callsign: Option<String>,
    pub model: Option<String>,
    pub latitude: f64,
    pub longitude: f64,
    pub altitude_ft: f64,
    pub heading_deg: f64,
    pub ground_speed_kt: f64,
    pub on_ground: bool,
}

/// What a simulator connection reports to the tracker.
#[derive(Debug, Clone)]
pub enum SimMessage {
    Connected { sim: SimName, description: String },
    Disconnected { sim: SimName, reason: String },
    Aircraft { sim: SimName, info: AircraftInfo },
    Sample { sim: SimName, sample: SimSample },
    /// The simulator stands still since then (Unix ms), or runs again (None).
    Paused { sim: SimName, since: Option<i64> },
    /// Full list of other aircraft around the user, replacing the previous one.
    Traffic { sim: SimName, aircraft: Vec<AiAircraft> },
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
