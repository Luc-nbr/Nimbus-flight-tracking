//! MSFS adapter: connects over SimConnect, asks for the aircraft state and
//! turns it into samples. Reconnects automatically when the sim restarts.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use super::protocol::{self as p, DataType, Period, Reader, Recv};
use crate::geo::distance_nm;
use crate::types::{now_ms, AiAircraft, AircraftInfo, CabinState, SimMessage, SimName, SimSample, Touchdown};

const LB_TO_KG: f64 = 0.453_592_37;
#[cfg(windows)]
const PIPE: &str = r"\\.\pipe\Microsoft Flight Simulator\SimConnect";

const DEF_MAIN: u32 = 0;
const DEF_AIRCRAFT: u32 = 1;
const DEF_TOUCHDOWN: u32 = 2;
const DEF_TRAFFIC: u32 = 3;
const DEF_CABIN: u32 = 4;
const DEF_SEATBELT: u32 = 5;
const DEF_DOOR: u32 = 6;
const DEF_CLOCK: u32 = 7;
const DEF_AIRLINE: u32 = 8;
const DEF_LIVERY: u32 = 9;
const REQ_MAIN: u32 = 0;
const REQ_AIRCRAFT: u32 = 1;
const REQ_TOUCHDOWN: u32 = 2;
const REQ_TRAFFIC: u32 = 3;
const REQ_CABIN: u32 = 4;
const REQ_SEATBELT: u32 = 5;
const REQ_DOOR: u32 = 6;
const REQ_CLOCK: u32 = 7;
const REQ_AIRLINE: u32 = 8;
const REQ_LIVERY: u32 = 9;
/// Radius for other aircraft around the user (about 80 nm).
const TRAFFIC_RADIUS_M: u32 = 150_000;
const EVENT_PAUSE: u32 = 0;
/// Which kinds of pause are on: full, active, the menu.
const EVENT_PAUSE_KINDS: u32 = 1;
/// Events we send ourselves.
const SEND_PAUSE_SET: u32 = 100;
const SEND_PAUSE_OFF: u32 = 101;

#[derive(Debug, Clone, Default)]
pub struct MsfsOptions {
    /// Remote SimConnect TCP server (see SimConnect.xml). When `None` the
    /// local named pipe is used, which only exists on Windows.
    pub host: Option<String>,
    pub port: Option<u16>,
}

pub(crate) trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}

pub(crate) async fn connect(opts: &MsfsOptions) -> anyhow::Result<Box<dyn Stream>> {
    if let Some(host) = &opts.host {
        let s = tokio::net::TcpStream::connect((host.as_str(), opts.port.unwrap_or(500))).await?;
        s.set_nodelay(true)?;
        return Ok(Box::new(s));
    }
    #[cfg(windows)]
    {
        let pipe = tokio::net::windows::named_pipe::ClientOptions::new().open(PIPE)?;
        Ok(Box::new(pipe))
    }
    #[cfg(not(windows))]
    {
        anyhow::bail!("MSFS runs on Windows; set a SimConnect host to connect from here")
    }
}

/// Pull the ICAO type out of "ATC MODEL", which MSFS often returns as a localisation key.
pub fn parse_atc_model(raw: &str) -> Option<String> {
    let s = raw.trim();
    let upper = s.to_ascii_uppercase();
    if let Some(i) = upper.find("AC_MODEL") {
        let rest = upper[i + 8..].trim_start_matches(['_', ' ']);
        let code: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
        if (2..=4).contains(&code.len()) {
            return Some(code);
        }
    }
    if (2..=4).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Some(upper);
    }
    None
}

/// Whether the simulator stands still. What it says about that itself is not
/// always right: in active pause some versions say nothing, or the opposite. So
/// an aircraft that should move and does not is paused, and one that moves is not.
#[derive(Default)]
struct PauseWatch {
    paused_event: bool,
    kinds: u32,
    /// When it said so.
    said_at: i64,
    /// (time, latitude, longitude, altitude) of the last few seconds.
    seen: VecDeque<(i64, f64, f64, f64)>,
    since: Option<i64>,
}

impl PauseWatch {
    /// This long without moving counts.
    const LOOK_MS: i64 = 2_000;

    fn said(&mut self) {
        self.said_at = now_ms();
        self.since = if self.paused_event || self.kinds != 0 { self.since.or(Some(self.said_at)) } else { None };
        // What it did before does not tell anything about now.
        self.seen.clear();
    }

    /// Since when it is paused, after one more sample.
    fn look(&mut self, s: &SimSample) -> Option<i64> {
        while self.seen.get(1).is_some_and(|x| x.0 <= s.time - Self::LOOK_MS) {
            self.seen.pop_front();
        }
        self.seen.push_back((s.time, s.latitude, s.longitude, s.altitude_ft));
        let (time, lat, lon, alt) = self.seen[0];
        let ms = s.time - time;
        if ms < Self::LOOK_MS {
            return self.since;
        }
        let moved = distance_nm(lat, lon, s.latitude, s.longitude);
        if s.ground_speed_kt > 3.0 {
            let expected = s.ground_speed_kt * ms as f64 / 3_600_000.0;
            if moved < expected * 0.05 {
                self.since.get_or_insert(time);
            } else if moved > expected * 0.2 {
                self.since = None;
            }
        } else if !s.on_ground && s.altitude_agl_ft > 50.0 {
            // Even a hovering helicopter never hangs perfectly still.
            if moved == 0.0 && alt == s.altitude_ft {
                self.since.get_or_insert(time);
            } else {
                self.since = None;
            }
        }
        self.since
    }
}

struct Session {
    pause: PauseWatch,
    told_pause: Option<i64>,
    cabin: CabinState,
    aircraft: AircraftInfo,
    last_on_ground: Option<bool>,
    touchdown_wanted: Option<Instant>,
    last_touchdown_value: Option<f64>,
    pending_touchdown: Option<Touchdown>,
}

async fn setup(w: &mut (impl AsyncWrite + Unpin), send_id: &mut u32) -> std::io::Result<()> {
    let mut packets: Vec<Vec<u8>> = Vec::new();
    let mut next = || {
        let id = *send_id;
        *send_id += 1;
        id
    };
    let main: [(&str, &str, DataType); 18] = [
        ("PLANE LATITUDE", "degrees", DataType::Float64),
        ("PLANE LONGITUDE", "degrees", DataType::Float64),
        ("PLANE ALTITUDE", "feet", DataType::Float64),
        ("PLANE ALT ABOVE GROUND", "feet", DataType::Float64),
        ("GROUND VELOCITY", "knots", DataType::Float64),
        ("AIRSPEED INDICATED", "knots", DataType::Float64),
        ("VERTICAL SPEED", "feet per minute", DataType::Float64),
        ("PLANE HEADING DEGREES TRUE", "degrees", DataType::Float64),
        ("PLANE PITCH DEGREES", "degrees", DataType::Float64),
        ("PLANE BANK DEGREES", "degrees", DataType::Float64),
        ("G FORCE", "GForce", DataType::Float64),
        ("FUEL TOTAL QUANTITY WEIGHT", "pounds", DataType::Float64),
        ("SIM ON GROUND", "bool", DataType::Int32),
        ("BRAKE PARKING POSITION", "bool", DataType::Int32),
        ("GENERAL ENG COMBUSTION:1", "bool", DataType::Int32),
        ("GENERAL ENG COMBUSTION:2", "bool", DataType::Int32),
        ("GENERAL ENG COMBUSTION:3", "bool", DataType::Int32),
        ("GENERAL ENG COMBUSTION:4", "bool", DataType::Int32),
    ];
    for (name, unit, t) in main {
        packets.push(p::add_to_data_definition(DEF_MAIN, name, Some(unit), t, next()));
    }
    packets.push(p::add_to_data_definition(DEF_AIRCRAFT, "TITLE", None, DataType::String256, next()));
    packets.push(p::add_to_data_definition(DEF_AIRCRAFT, "ATC MODEL", None, DataType::String32, next()));
    packets.push(p::add_to_data_definition(DEF_AIRCRAFT, "ATC ID", None, DataType::String32, next()));
    // Separate definition: if a sim version lacks these, only this request fails.
    packets.push(p::add_to_data_definition(DEF_TOUCHDOWN, "PLANE TOUCHDOWN NORMAL VELOCITY", Some("feet per second"), DataType::Float64, next()));
    packets.push(p::add_to_data_definition(DEF_TOUCHDOWN, "PLANE TOUCHDOWN PITCH DEGREES", Some("degrees"), DataType::Float64, next()));
    packets.push(p::add_to_data_definition(DEF_TOUCHDOWN, "PLANE TOUCHDOWN BANK DEGREES", Some("degrees"), DataType::Float64, next()));
    // Every 4th simulation frame: roughly 5-15 samples a second.
    packets.push(p::request_data_on_sim_object(REQ_MAIN, DEF_MAIN, p::OBJECT_ID_USER, Period::SimFrame, 0, 0, 3, 0, next()));
    packets.push(p::request_data_on_sim_object(REQ_AIRCRAFT, DEF_AIRCRAFT, p::OBJECT_ID_USER, Period::Second, p::DATA_REQUEST_FLAG_CHANGED, 0, 0, 0, next()));
    packets.push(p::request_data_on_sim_object(REQ_TOUCHDOWN, DEF_TOUCHDOWN, p::OBJECT_ID_USER, Period::VisualFrame, p::DATA_REQUEST_FLAG_CHANGED, 0, 0, 0, next()));
    // Cabin state for the cabin announcements. Seatbelt sign and door each in
    // their own definition: not every sim version or aircraft knows them.
    let cabin: [(&str, &str, DataType); 4] = [
        ("INDICATED ALTITUDE", "feet", DataType::Float64),
        ("PUSHBACK STATE", "enum", DataType::Int32),
        ("GEAR HANDLE POSITION", "bool", DataType::Int32),
        ("LIGHT STROBE", "bool", DataType::Int32),
    ];
    for (name, unit, t) in cabin {
        packets.push(p::add_to_data_definition(DEF_CABIN, name, Some(unit), t, next()));
    }
    packets.push(p::add_to_data_definition(DEF_SEATBELT, "CABIN SEATBELTS ALERT SWITCH", Some("bool"), DataType::Int32, next()));
    packets.push(p::add_to_data_definition(DEF_DOOR, "EXIT OPEN:0", Some("percent"), DataType::Float64, next()));
    packets.push(p::add_to_data_definition(DEF_CLOCK, "LOCAL TIME", Some("seconds"), DataType::Float64, next()));
    for (req, def) in [(REQ_CABIN, DEF_CABIN), (REQ_SEATBELT, DEF_SEATBELT), (REQ_DOOR, DEF_DOOR), (REQ_CLOCK, DEF_CLOCK)] {
        packets.push(p::request_data_on_sim_object(req, def, p::OBJECT_ID_USER, Period::Second, 0, 0, 0, 0, next()));
    }
    // Airline and livery (the livery only exists in MSFS 2024), for the cabin PA profile.
    packets.push(p::add_to_data_definition(DEF_AIRLINE, "ATC AIRLINE", None, DataType::String64, next()));
    packets.push(p::add_to_data_definition(DEF_LIVERY, "LIVERY NAME", None, DataType::String256, next()));
    for (req, def) in [(REQ_AIRLINE, DEF_AIRLINE), (REQ_LIVERY, DEF_LIVERY)] {
        packets.push(p::request_data_on_sim_object(req, def, p::OBJECT_ID_USER, Period::Second, p::DATA_REQUEST_FLAG_CHANGED, 0, 0, 0, next()));
    }
    // Other aircraft (AI, SayIntentions, multiplayer), requested every few seconds.
    let traffic: [(&str, Option<&str>, DataType); 8] = [
        ("PLANE LATITUDE", Some("degrees"), DataType::Float64),
        ("PLANE LONGITUDE", Some("degrees"), DataType::Float64),
        ("PLANE ALTITUDE", Some("feet"), DataType::Float64),
        ("PLANE HEADING DEGREES TRUE", Some("degrees"), DataType::Float64),
        ("GROUND VELOCITY", Some("knots"), DataType::Float64),
        ("SIM ON GROUND", Some("bool"), DataType::Int32),
        ("ATC ID", None, DataType::String32),
        ("ATC MODEL", None, DataType::String32),
    ];
    for (name, unit, t) in traffic {
        packets.push(p::add_to_data_definition(DEF_TRAFFIC, name, unit, t, next()));
    }
    packets.push(p::subscribe_to_system_event(EVENT_PAUSE, "Pause", next()));
    packets.push(p::subscribe_to_system_event(EVENT_PAUSE_KINDS, "Pause_EX1", next()));
    // PAUSE_SET is the active pause; PAUSE_OFF also ends a full pause.
    packets.push(p::map_client_event(SEND_PAUSE_SET, "PAUSE_SET", next()));
    packets.push(p::map_client_event(SEND_PAUSE_OFF, "PAUSE_OFF", next()));
    for pk in packets {
        w.write_all(&pk).await?;
    }
    w.flush().await
}

/// Parse the main data block (same order as the definition above).
/// Parse one traffic entry (same order as the DEF_TRAFFIC definition).
pub fn parse_traffic(object_id: u32, data: &[u8]) -> AiAircraft {
    let mut r = Reader::new(data);
    let latitude = r.f64();
    let longitude = r.f64();
    let altitude_ft = r.f64();
    let heading_deg = r.f64();
    let ground_speed_kt = r.f64();
    let on_ground = r.i32() == 1;
    let callsign = Some(r.string(32).trim().to_string()).filter(|s| !s.is_empty());
    let model = parse_atc_model(&r.string(32));
    AiAircraft { id: format!("msfs-{object_id}"), callsign, model, latitude, longitude, altitude_ft, heading_deg, ground_speed_kt, on_ground }
}

pub fn parse_main(data: &[u8], time: i64, paused: bool) -> SimSample {
    let mut r = Reader::new(data);
    let mut s = SimSample {
        time,
        latitude: r.f64(),
        longitude: r.f64(),
        altitude_ft: r.f64(),
        altitude_agl_ft: r.f64(),
        ground_speed_kt: r.f64(),
        indicated_airspeed_kt: r.f64(),
        vertical_speed_fpm: r.f64(),
        heading_deg: r.f64(),
        pitch_deg: -r.f64(), // MSFS reports nose-up as negative
        bank_deg: r.f64(),
        g_force: r.f64(),
        fuel_kg: None,
        paused,
        ..Default::default()
    };
    s.fuel_kg = Some(r.f64() * LB_TO_KG);
    s.on_ground = r.i32() == 1;
    s.parking_brake = r.i32() == 1;
    s.engines_running_count = (0..4).map(|_| r.i32()).filter(|e| *e == 1).count() as u8;
    s.engines_running = s.engines_running_count > 0;
    s
}

/// A text value, None when empty.
fn text(data: &[u8], len: usize) -> Option<String> {
    Some(Reader::new(data).string(len).trim().to_string()).filter(|s| !s.is_empty())
}

/// Seconds after midnight, None when the simulator sends something else.
fn day_seconds(v: f64) -> Option<f64> {
    (0.0..=86_400.0).contains(&v).then_some(v)
}

/// Parse the cabin block (same order as the DEF_CABIN definition) into `cabin`.
pub fn parse_cabin(data: &[u8], cabin: &mut CabinState) {
    let mut r = Reader::new(data);
    cabin.indicated_altitude_ft = Some(r.f64());
    // PUSHBACK STATE: 0 straight, 1 left, 2 right, 3 no pushback.
    cabin.pushback = Some(r.i32() != 3);
    cabin.gear_down = Some(r.i32() == 1);
    cabin.strobe = Some(r.i32() == 1);
}

async fn session(opts: &MsfsOptions, tx: &mpsc::Sender<SimMessage>, pause: &mut mpsc::UnboundedReceiver<bool>, cancel: &CancellationToken, opened: &mut bool) -> anyhow::Result<()> {
    let sim = SimName::Msfs;
    let stream = connect(opts).await?;
    let (mut rd, mut wr) = tokio::io::split(stream);
    let mut send_id = 1u32;
    wr.write_all(&p::open("Kronos Flight Tracker", 0)).await?;

    let mut st = Session { pause: PauseWatch::default(), told_pause: None, cabin: CabinState::default(), aircraft: AircraftInfo::default(), last_on_ground: None, touchdown_wanted: None, last_touchdown_value: None, pending_touchdown: None };
    let open_deadline = tokio::time::sleep(Duration::from_secs(10));
    tokio::pin!(open_deadline);
    let mut traffic_tick = tokio::time::interval(Duration::from_secs(4));
    let mut traffic: Vec<AiAircraft> = Vec::new();
    let mut own_position: Option<(f64, f64)> = None;

    loop {
        let mut size = [0u8; 4];
        tokio::select! {
            _ = cancel.cancelled() => return Ok(()),
            _ = &mut open_deadline, if !*opened => anyhow::bail!("SimConnect did not answer"),
            _ = traffic_tick.tick(), if *opened => {
                let pk = p::request_data_on_sim_object_type(REQ_TRAFFIC, DEF_TRAFFIC, TRAFFIC_RADIUS_M, p::SIMOBJECT_TYPE_AIRCRAFT, send_id);
                send_id += 1;
                wr.write_all(&pk).await?;
                continue;
            }
            Some(on) = pause.recv(), if *opened => {
                let mut pk = p::transmit_client_event(SEND_PAUSE_SET, on as u32, send_id);
                send_id += 1;
                if !on {
                    pk.extend(p::transmit_client_event(SEND_PAUSE_OFF, 0, send_id));
                    send_id += 1;
                }
                wr.write_all(&pk).await?;
                continue;
            }
            r = rd.read_exact(&mut size) => { r?; }
        }
        let len = u32::from_le_bytes(size) as usize;
        if !(12..=1 << 20).contains(&len) {
            anyhow::bail!("invalid SimConnect message size {len}");
        }
        let mut body = vec![0u8; len - 4];
        rd.read_exact(&mut body).await?;
        let Some(msg) = p::decode(&body) else { continue };
        match msg {
            Recv::Open { application_name, .. } => {
                *opened = true;
                setup(&mut wr, &mut send_id).await?;
                let _ = tx.send(SimMessage::Connected { sim, description: format!("{application_name} (SimConnect)") }).await;
            }
            Recv::Quit => return Ok(()),
            Recv::Event { event_id: event @ (EVENT_PAUSE | EVENT_PAUSE_KINDS), data, .. } => {
                if event == EVENT_PAUSE {
                    st.pause.paused_event = data == 1;
                } else {
                    st.pause.kinds = data;
                }
                st.pause.said();
                // In the menu no samples come, so this is told by itself.
                tell_pause(&mut st, tx).await;
            }
            Recv::Event { .. } | Recv::Exception { .. } | Recv::Other(_) => {}
            Recv::SimObjectData { request_id, object_id, entry, out_of, data, .. } => match request_id {
                REQ_TRAFFIC => {
                    if entry <= 1 {
                        traffic.clear();
                    }
                    let a = parse_traffic(object_id, &data);
                    // The user's own aircraft is part of the list: leave it out.
                    let is_own = own_position.is_some_and(|(lat, lon)| distance_nm(lat, lon, a.latitude, a.longitude) < 0.02);
                    if !is_own && a.latitude.is_finite() && a.latitude != 0.0 {
                        traffic.push(a);
                    }
                    if entry >= out_of {
                        let _ = tx.send(SimMessage::Traffic { sim, aircraft: std::mem::take(&mut traffic) }).await;
                    }
                }
                REQ_MAIN => {
                    let mut sample = parse_main(&data, now_ms(), false);
                    sample.paused = st.pause.look(&sample).is_some();
                    tell_pause(&mut st, tx).await;
                    own_position = Some((sample.latitude, sample.longitude));
                    if st.last_on_ground == Some(false) && sample.on_ground {
                        st.touchdown_wanted = Some(Instant::now());
                    }
                    st.last_on_ground = Some(sample.on_ground);
                    sample.touchdown = st.pending_touchdown.take();
                    sample.cabin = st.cabin;
                    let _ = tx.send(SimMessage::Sample { sim, sample }).await;
                }
                REQ_CABIN => parse_cabin(&data, &mut st.cabin),
                REQ_SEATBELT => st.cabin.seatbelt_sign = Some(Reader::new(&data).i32() == 1),
                REQ_DOOR => st.cabin.door_open = Some(Reader::new(&data).f64() > 5.0),
                REQ_CLOCK => st.cabin.local_time_s = day_seconds(Reader::new(&data).f64()),
                REQ_AIRCRAFT | REQ_AIRLINE | REQ_LIVERY => {
                    match request_id {
                        REQ_AIRLINE => st.aircraft.airline = text(&data, 64),
                        REQ_LIVERY => st.aircraft.livery = text(&data, 256),
                        _ => {
                            let mut r = Reader::new(&data);
                            st.aircraft.title = r.string(256).trim().to_string();
                            st.aircraft.icao = parse_atc_model(&r.string(32));
                            st.aircraft.callsign = Some(r.string(32).trim().to_string()).filter(|s| !s.is_empty());
                        }
                    }
                    // Airline or livery may arrive before the aircraft itself.
                    if !st.aircraft.title.is_empty() {
                        let _ = tx.send(SimMessage::Aircraft { sim, info: st.aircraft.clone() }).await;
                    }
                }
                REQ_TOUCHDOWN => {
                    let mut r = Reader::new(&data);
                    let (fps, pitch, bank) = (r.f64(), r.f64(), r.f64());
                    // Only for a touchdown that just happened, not the stale
                    // value from the previous landing that arrives on connect.
                    let fresh = st.touchdown_wanted.is_some_and(|t| t.elapsed() < Duration::from_secs(2));
                    if fresh && Some(fps) != st.last_touchdown_value {
                        st.pending_touchdown = Some(Touchdown { vertical_speed_fpm: -fps.abs() * 60.0, pitch_deg: Some(-pitch), bank_deg: Some(bank) });
                        st.touchdown_wanted = None;
                    }
                    st.last_touchdown_value = Some(fps);
                }
                _ => {}
            },
        }
    }
}

async fn tell_pause(st: &mut Session, tx: &mpsc::Sender<SimMessage>) {
    if st.told_pause != st.pause.since {
        st.told_pause = st.pause.since;
        let _ = tx.send(SimMessage::Paused { sim: SimName::Msfs, since: st.pause.since }).await;
    }
}

/// Keep a SimConnect connection alive until cancelled. What comes in through
/// `pause` turns the active pause on and off.
pub async fn run(opts: MsfsOptions, tx: mpsc::Sender<SimMessage>, mut pause: mpsc::UnboundedReceiver<bool>, cancel: CancellationToken) {
    let sim = SimName::Msfs;
    while !cancel.is_cancelled() {
        let mut opened = false;
        let result = session(&opts, &tx, &mut pause, &cancel, &mut opened).await;
        // Meant for the simulator that is gone.
        while pause.try_recv().is_ok() {}
        if cancel.is_cancelled() {
            break;
        }
        if opened {
            let reason = match result {
                Ok(()) => "Simulator closed".to_string(),
                Err(e) => format!("Connection to the simulator was lost ({e})"),
            };
            let _ = tx.send(SimMessage::Disconnected { sim, reason }).await;
        }
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep(Duration::from_secs(5)) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atc_model_parsing() {
        assert_eq!(parse_atc_model("TT:ATCCOM.AC_MODEL A320.0.text").as_deref(), Some("A320"));
        assert_eq!(parse_atc_model("TT:ATCCOM.AC_MODEL_B738.0.text").as_deref(), Some("B738"));
        assert_eq!(parse_atc_model("C172").as_deref(), Some("C172"));
        assert_eq!(parse_atc_model("$$:Boeing 747-8"), None);
    }

    fn at(time: i64, lon: f64, speed: f64) -> SimSample {
        SimSample { time, latitude: 52.0, longitude: lon, altitude_ft: 9000.0, altitude_agl_ft: 9000.0, ground_speed_kt: speed, ..Default::default() }
    }

    #[test]
    fn an_aircraft_that_should_move_and_does_not_is_paused() {
        let mut w = PauseWatch::default();
        // 400 kt: 0.0018 degrees of longitude a second at this latitude is about 0.07 nm.
        let mut lon = 4.0;
        for i in 0..20 {
            lon += 0.0009;
            assert_eq!(w.look(&at(i * 500, lon, 400.0)), None);
        }
        // Active pause without a word: the position stands still at 9.5 s.
        for i in 20..40 {
            w.look(&at(i * 500, lon, 400.0));
        }
        assert_eq!(w.since, Some(9_500));
        // It says it runs while nothing moves, as some versions do: still paused.
        w.kinds = 0;
        w.said();
        for i in 40..50 {
            w.look(&at(i * 500, lon, 400.0));
        }
        assert!(w.since.is_some());
        // And the opposite: moving again, whatever it says.
        w.kinds = 4;
        w.said();
        for i in 50..60 {
            lon += 0.0009;
            w.look(&at(i * 500, lon, 400.0));
        }
        assert_eq!(w.since, None);
    }

    #[test]
    fn a_stop_without_samples_counts_from_the_last_one() {
        let mut w = PauseWatch::default();
        let mut lon = 4.0;
        for i in 0..10 {
            lon += 0.0009;
            w.look(&at(i * 500, lon, 400.0));
        }
        // Two minutes in the menu, then it is where it was.
        w.look(&at(124_500, lon + 0.0009, 400.0));
        assert!(w.since.is_some_and(|t| (2_500..=4_500).contains(&t)), "{:?}", w.since);
    }

    #[test]
    fn standing_at_the_gate_is_no_pause_unless_it_says_so() {
        let mut w = PauseWatch::default();
        let gate = |t| SimSample { on_ground: true, altitude_agl_ft: 0.0, ..at(t, 4.0, 0.0) };
        for i in 0..20 {
            assert_eq!(w.look(&gate(i * 500)), None);
        }
        w.kinds = 8;
        w.said();
        assert!(w.look(&gate(10_000)).is_some());
        w.kinds = 0;
        w.said();
        assert_eq!(w.look(&gate(10_500)), None);
    }

    #[test]
    fn main_block_parsing() {
        let mut data = Vec::new();
        for v in [52.3, 4.7, 1000.0, 990.0, 140.0, 138.0, -650.0, 241.0, -3.0, 1.5, 1.02, 10_000.0] {
            data.extend_from_slice(&f64::to_le_bytes(v));
        }
        for v in [0i32, 0, 1, 1, 0, 0] {
            data.extend_from_slice(&v.to_le_bytes());
        }
        let s = parse_main(&data, 1, false);
        assert_eq!(s.latitude, 52.3);
        assert_eq!(s.pitch_deg, 3.0);
        assert!(!s.on_ground && !s.parking_brake && s.engines_running);
        assert_eq!(s.engines_running_count, 2);
        assert!((s.fuel_kg.unwrap() - 4535.9237).abs() < 1e-6);
    }

    #[test]
    fn cabin_block_parsing() {
        let mut data = f64::to_le_bytes(10_120.0).to_vec();
        for v in [3i32, 1, 0] {
            data.extend_from_slice(&v.to_le_bytes());
        }
        let mut c = CabinState::default();
        parse_cabin(&data, &mut c);
        assert_eq!(c.indicated_altitude_ft, Some(10_120.0));
        assert_eq!((c.pushback, c.gear_down, c.strobe), (Some(false), Some(true), Some(false)));
        assert_eq!(c.seatbelt_sign, None);
    }

    #[test]
    fn airline_and_clock_parsing() {
        let mut data = b"TRANSAVIA".to_vec();
        data.resize(64, 0);
        assert_eq!(text(&data, 64).as_deref(), Some("TRANSAVIA"));
        assert_eq!(text(&[0u8; 64], 64), None);
        assert_eq!(day_seconds(52_200.0), Some(52_200.0));
        assert_eq!(day_seconds(-1.0), None);
        assert_eq!(day_seconds(f64::NAN), None);
    }
}
