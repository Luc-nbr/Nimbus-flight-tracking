//! X-Plane 11/12 over its built-in UDP interface (no plugin needed).
//! We subscribe to datarefs with RREF requests; X-Plane streams values back.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::time::{Duration, Instant};

use tokio::net::UdpSocket;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::types::{now_ms, AiAircraft, AircraftInfo, CabinState, SimMessage, SimName, SimSample};

const M_TO_FT: f64 = 3.28084;
const MS_TO_KT: f64 = 1.943844;

/// Main datarefs, streamed at the sample rate. Index = position in this list.
pub const MAIN_DATAREFS: [&str; 24] = [
    "sim/flightmodel/position/latitude",
    "sim/flightmodel/position/longitude",
    "sim/flightmodel/position/elevation",   // metres MSL
    "sim/flightmodel/position/y_agl",       // metres AGL
    "sim/flightmodel/position/groundspeed", // m/s
    "sim/flightmodel/position/indicated_airspeed",
    "sim/flightmodel/position/vh_ind_fpm",
    "sim/flightmodel/position/true_psi",
    "sim/flightmodel/position/true_theta",
    "sim/flightmodel/position/true_phi",
    "sim/flightmodel/failures/onground_any",
    "sim/flightmodel/forces/g_nrml",
    "sim/flightmodel/weight/m_fuel_total", // kg
    "sim/cockpit2/controls/parking_brake_ratio",
    "sim/flightmodel/engine/ENGN_running[0]",
    "sim/flightmodel/engine/ENGN_running[1]",
    "sim/flightmodel/engine/ENGN_running[2]",
    "sim/flightmodel/engine/ENGN_running[3]",
    "sim/time/paused",
    // Cabin state, for the cabin announcements.
    "sim/cockpit2/gauges/indicators/altitude_ft_pilot",
    "sim/cockpit2/controls/gear_handle_down",
    "sim/cockpit2/switches/strobe_lights_on",
    "sim/cockpit/switches/fasten_seat_belts", // 0 off, 1 auto, 2 on
    "sim/time/local_time_sec",                // after midnight
];

const IDX_LAT: i32 = 0;
const IDX_ENGINE0: i32 = 14;
const IDX_CABIN: usize = 19;
const ICAO_BASE: i32 = 100;
const ICAO_LEN: i32 = 8;
const NAME_BASE: i32 = 200;
const NAME_LEN: i32 = 40;
const TAIL_BASE: i32 = 300;
const TAIL_LEN: i32 = 10;

/// Other aircraft: X-Plane 12 TCAS targets (filled by X-Plane and by traffic
/// plugins such as SayIntentions or LiveTraffic), with the classic
/// multiplayer datarefs as a fallback for X-Plane 11. Index 0 is the user.
pub const TRAFFIC_SLOTS: i32 = 19;
const TCAS_BASE: i32 = 1000;
const MP_BASE: i32 = 1200;
const TCAS_FIELDS: [&str; 4] = ["lat", "lon", "ele", "psi"];
const MP_FIELDS: [&str; 4] = ["lat", "lon", "el", "psi"];

/// Traffic from the current value set, preferring TCAS slots that have data.
pub fn traffic_from(v: &HashMap<i32, f32>) -> Vec<AiAircraft> {
    let mut out = Vec::new();
    for slot in 1..=TRAFFIC_SLOTS {
        let read = |base: i32| {
            let g = |f: i32| v.get(&(base + slot * 4 + f)).map(|x| *x as f64);
            match (g(0), g(1), g(2), g(3)) {
                (Some(lat), Some(lon), Some(ele), psi) if lat != 0.0 || lon != 0.0 => Some((lat, lon, ele, psi.unwrap_or(0.0))),
                _ => None,
            }
        };
        if let Some((lat, lon, ele, psi)) = read(TCAS_BASE).or_else(|| read(MP_BASE)) {
            out.push(AiAircraft {
                id: format!("xp-{slot}"),
                callsign: None,
                model: None,
                latitude: lat,
                longitude: lon,
                altitude_ft: ele * M_TO_FT,
                heading_deg: (psi + 360.0) % 360.0,
                ground_speed_kt: 0.0,
                on_ground: false,
            });
        }
    }
    out
}

/// RREF subscription packet: "RREF\0", freq (i32), index (i32), 400-byte path.
pub fn rref_request(freq_hz: i32, index: i32, dataref: &str) -> Vec<u8> {
    let mut buf = vec![0u8; 413];
    buf[..5].copy_from_slice(b"RREF\0");
    buf[5..9].copy_from_slice(&freq_hz.to_le_bytes());
    buf[9..13].copy_from_slice(&index.to_le_bytes());
    let path = dataref.as_bytes();
    let n = path.len().min(399);
    buf[13..13 + n].copy_from_slice(&path[..n]);
    buf
}

/// Parse an RREF response into (index, value) pairs.
pub fn parse_rref(msg: &[u8]) -> Option<Vec<(i32, f32)>> {
    if msg.len() < 5 || &msg[..4] != b"RREF" {
        return None;
    }
    Some(
        msg[5..]
            .chunks_exact(8)
            .map(|c| (i32::from_le_bytes(c[..4].try_into().unwrap()), f32::from_le_bytes(c[4..].try_into().unwrap())))
            .collect(),
    )
}

fn bytes_to_string(values: &HashMap<i32, f32>, base: i32, len: i32) -> String {
    let mut s = String::new();
    for i in 0..len {
        match values.get(&(base + i)) {
            Some(&c) if (1.0..256.0).contains(&c) => s.push(c as u8 as char),
            _ => break,
        }
    }
    s.trim().to_string()
}

/// Convert the current set of values into a sample.
pub fn to_sample(v: &HashMap<i32, f32>, time: i64) -> Option<SimSample> {
    let get = |i: usize| v.get(&(i as i32)).map(|&x| x as f64);
    let (lat, lon, elev) = (get(0)?, get(1)?, get(2)?);
    if lat == 0.0 && lon == 0.0 {
        return None; // no aircraft loaded yet
    }
    let engines = (0..4).filter(|i| v.get(&(IDX_ENGINE0 + i)).copied().unwrap_or(0.0) > 0.5).count() as u8;
    let flag = |i: usize| get(i).map(|x| x > 0.5);
    let cabin = CabinState {
        indicated_altitude_ft: get(IDX_CABIN),
        // X-Plane has no pushback of its own; tug add-ons use their own datarefs.
        pushback: None,
        gear_down: flag(IDX_CABIN + 1),
        strobe: flag(IDX_CABIN + 2),
        seatbelt_sign: flag(IDX_CABIN + 3),
        door_open: None,
        local_time_s: get(IDX_CABIN + 4).filter(|s| (0.0..=86_400.0).contains(s)),
    };
    Some(SimSample {
        time,
        latitude: lat,
        longitude: lon,
        altitude_ft: elev * M_TO_FT,
        altitude_agl_ft: get(3).unwrap_or(0.0) * M_TO_FT,
        ground_speed_kt: get(4).unwrap_or(0.0) * MS_TO_KT,
        indicated_airspeed_kt: get(5).unwrap_or(0.0),
        vertical_speed_fpm: get(6).unwrap_or(0.0),
        heading_deg: (get(7).unwrap_or(0.0) + 360.0) % 360.0,
        pitch_deg: get(8).unwrap_or(0.0),
        bank_deg: get(9).unwrap_or(0.0),
        on_ground: get(10).unwrap_or(0.0) > 0.5,
        g_force: get(11).unwrap_or(1.0),
        fuel_kg: get(12),
        parking_brake: get(13).unwrap_or(0.0) > 0.5,
        engines_running: engines > 0,
        engines_running_count: engines,
        paused: get(18).unwrap_or(0.0) > 0.5,
        touchdown: None,
        cabin,
    })
}

#[derive(Debug, Clone)]
pub struct XPlaneOptions {
    pub host: String,
    pub port: u16,
    pub rate_hz: i32,
}

impl Default for XPlaneOptions {
    fn default() -> Self {
        Self { host: "127.0.0.1".into(), port: 49000, rate_hz: 5 }
    }
}

async fn subscribe(socket: &UdpSocket, target: SocketAddr, freq: i32) {
    for (i, r) in MAIN_DATAREFS.iter().enumerate() {
        let _ = socket.send_to(&rref_request(freq, i as i32, r), target).await;
    }
    let slow = if freq == 0 { 0 } else { 1 };
    for i in 0..ICAO_LEN {
        let _ = socket.send_to(&rref_request(slow, ICAO_BASE + i, &format!("sim/aircraft/view/acf_ICAO[{i}]")), target).await;
    }
    for i in 0..NAME_LEN {
        let _ = socket.send_to(&rref_request(slow, NAME_BASE + i, &format!("sim/aircraft/view/acf_ui_name[{i}]")), target).await;
    }
    for i in 0..TAIL_LEN {
        let _ = socket.send_to(&rref_request(slow, TAIL_BASE + i, &format!("sim/aircraft/view/acf_tailnum[{i}]")), target).await;
    }
    for slot in 1..=TRAFFIC_SLOTS {
        for (f, name) in TCAS_FIELDS.iter().enumerate() {
            let r = format!("sim/cockpit2/tcas/targets/position/{name}[{slot}]");
            let _ = socket.send_to(&rref_request(slow, TCAS_BASE + slot * 4 + f as i32, &r), target).await;
        }
        for (f, name) in MP_FIELDS.iter().enumerate() {
            let r = format!("sim/multiplayer/position/plane{slot}_{name}");
            let _ = socket.send_to(&rref_request(slow, MP_BASE + slot * 4 + f as i32, &r), target).await;
        }
    }
}

/// Pause X-Plane, or let it run again.
pub async fn set_paused(host: &str, port: u16, on: bool) -> anyhow::Result<()> {
    let to = tokio::net::lookup_host((host, port)).await?.next().ok_or_else(|| anyhow::anyhow!("cannot resolve {host}"))?;
    let socket = UdpSocket::bind(if to.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" }).await?;
    let command = if on { "sim/operation/pause_on" } else { "sim/operation/pause_off" };
    socket.send_to(&crate::controls::output::xplane_command(command), to).await?;
    Ok(())
}

/// Run the X-Plane connection until cancelled. Keeps asking X-Plane for data
/// until it answers, and notices when it goes quiet (sim closed).
pub async fn run(opts: XPlaneOptions, tx: mpsc::Sender<SimMessage>, cancel: CancellationToken) -> anyhow::Result<()> {
    let sim = SimName::Xplane;
    let target: SocketAddr = tokio::net::lookup_host((opts.host.as_str(), opts.port))
        .await?
        .next()
        .ok_or_else(|| anyhow::anyhow!("cannot resolve {}", opts.host))?;
    let socket = UdpSocket::bind(if target.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" }).await?;
    let mut values: HashMap<i32, f32> = HashMap::new();
    let mut connected = false;
    let mut last_packet = Instant::now();
    let mut aircraft_key = String::new();
    let mut buf = vec![0u8; 4096];
    let mut watchdog = tokio::time::interval(Duration::from_secs(5));
    let mut traffic_tick = tokio::time::interval(Duration::from_secs(3));

    subscribe(&socket, target, opts.rate_hz).await;
    loop {
        tokio::select! {
            _ = cancel.cancelled() => {
                subscribe(&socket, target, 0).await; // ask X-Plane to stop streaming
                return Ok(());
            }
            _ = traffic_tick.tick(), if connected => {
                let aircraft = traffic_from(&values);
                let _ = tx.send(SimMessage::Traffic { sim, aircraft }).await;
            }
            _ = watchdog.tick() => {
                if connected && last_packet.elapsed() > Duration::from_secs(10) {
                    connected = false;
                    aircraft_key.clear();
                    values.clear();
                    let _ = tx.send(SimMessage::Disconnected { sim, reason: "X-Plane stopped sending data".into() }).await;
                }
                if !connected {
                    subscribe(&socket, target, opts.rate_hz).await;
                }
            }
            res = socket.recv_from(&mut buf) => {
                let Ok((n, _)) = res else { continue };
                let Some(pairs) = parse_rref(&buf[..n]) else { continue };
                last_packet = Instant::now();
                if !connected {
                    connected = true;
                    let _ = tx.send(SimMessage::Connected { sim, description: format!("X-Plane at {target}") }).await;
                }
                let has_main = pairs.iter().any(|(i, _)| *i == IDX_LAT);
                values.extend(pairs);

                let title = bytes_to_string(&values, NAME_BASE, NAME_LEN);
                let icao = bytes_to_string(&values, ICAO_BASE, ICAO_LEN);
                let tail = bytes_to_string(&values, TAIL_BASE, TAIL_LEN);
                let key = format!("{title}|{icao}|{tail}");
                if !title.is_empty() && key != aircraft_key {
                    aircraft_key = key;
                    let info = AircraftInfo {
                        title,
                        icao: (!icao.is_empty()).then_some(icao),
                        callsign: (!tail.is_empty()).then_some(tail),
                        ..Default::default()
                    };
                    let _ = tx.send(SimMessage::Aircraft { sim, info }).await;
                }
                if has_main {
                    if let Some(sample) = to_sample(&values, now_ms()) {
                        let _ = tx.send(SimMessage::Sample { sim, sample }).await;
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_packet_layout() {
        let p = rref_request(5, 3, "sim/flightmodel/position/latitude");
        assert_eq!(p.len(), 413);
        assert_eq!(&p[..5], b"RREF\0");
        assert_eq!(i32::from_le_bytes(p[5..9].try_into().unwrap()), 5);
        assert_eq!(i32::from_le_bytes(p[9..13].try_into().unwrap()), 3);
        assert_eq!(&p[13..46], b"sim/flightmodel/position/latitude");
        assert_eq!(p[46], 0);
    }

    #[test]
    fn parses_response_into_sample() {
        let entries: [(usize, f32); 13] = [
            (0, 52.3),
            (1, 4.76),
            (2, 1000.0),
            (3, 995.0),
            (4, 100.0),
            (5, 180.0),
            (6, -700.0),
            (7, -90.0),
            (10, 0.0),
            (11, 1.02),
            (12, 4000.0),
            (15, 1.0),
            (23, 30_600.0),
        ];
        let mut msg = b"RREF,".to_vec();
        for (i, v) in entries {
            msg.extend_from_slice(&(i as i32).to_le_bytes());
            msg.extend_from_slice(&v.to_le_bytes());
        }
        let values: HashMap<i32, f32> = parse_rref(&msg).unwrap().into_iter().collect();
        let s = to_sample(&values, 123).unwrap();
        assert!((s.latitude - 52.3).abs() < 1e-4);
        assert!((s.altitude_ft - 3280.84).abs() < 0.1);
        assert!((s.ground_speed_kt - 194.38).abs() < 0.1);
        assert!((s.heading_deg - 270.0).abs() < 1e-6);
        assert!(s.engines_running);
        assert_eq!(s.engines_running_count, 1);
        assert!(!s.on_ground);
        assert_eq!(s.fuel_kg, Some(4000.0));
        assert_eq!(s.cabin.seatbelt_sign, None);
        assert_eq!(s.cabin.local_time_s, Some(30_600.0));
    }

    #[test]
    fn traffic_prefers_tcas_and_skips_empty_slots() {
        let mut v = HashMap::new();
        // slot 1 via TCAS, slot 2 only via multiplayer, slot 3 empty
        for (f, val) in [52.0f32, 4.0, 1000.0, 90.0].into_iter().enumerate() {
            v.insert(TCAS_BASE + 4 + f as i32, val);
        }
        for (f, val) in [51.0f32, 3.0, 300.0, -10.0].into_iter().enumerate() {
            v.insert(MP_BASE + 8 + f as i32, val);
        }
        for f in 0..4 {
            v.insert(TCAS_BASE + 12 + f, 0.0);
        }
        let t = traffic_from(&v);
        assert_eq!(t.len(), 2);
        assert_eq!(t[0].id, "xp-1");
        assert!((t[0].altitude_ft - 3280.84).abs() < 0.1);
        assert_eq!(t[1].heading_deg, 350.0);
    }

    #[test]
    fn rejects_other_packets() {
        assert!(parse_rref(b"DATA*xxxx").is_none());
    }

    #[test]
    fn reads_byte_array_strings() {
        let mut v = HashMap::new();
        for (i, c) in "A320".chars().enumerate() {
            v.insert(ICAO_BASE + i as i32, c as u32 as f32);
        }
        assert_eq!(bytes_to_string(&v, ICAO_BASE, ICAO_LEN), "A320");
    }
}
