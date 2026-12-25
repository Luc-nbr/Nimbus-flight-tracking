//! A built-in demo flight (Amsterdam -> London Heathrow) generated with simple
//! flight physics. Lets pilots try Kronos Flight, and tests run, without a simulator.

use std::time::Duration;

use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::geo::{bearing_deg, destination, distance_nm, heading_diff};
use crate::types::{now_ms, AiAircraft, AircraftInfo, CabinState, SimMessage, SimName, SimSample, Touchdown};

#[derive(Debug, Clone, Copy)]
pub struct Airport {
    pub icao: &'static str,
    pub lat: f64,
    pub lon: f64,
    pub elevation_ft: f64,
    pub runway_heading: f64,
}

pub const EHAM: Airport = Airport { icao: "EHAM", lat: 52.3086, lon: 4.7639, elevation_ft: -11.0, runway_heading: 240.0 };
pub const EGLL: Airport = Airport { icao: "EGLL", lat: 51.4775, lon: -0.4614, elevation_ft: 83.0, runway_heading: 270.0 };

/// Airports the demo flight generator knows (approximate runway headings).
pub const DEMO_AIRPORTS: [Airport; 12] = [
    EHAM,
    EGLL,
    Airport { icao: "LFPG", lat: 49.0097, lon: 2.5479, elevation_ft: 392.0, runway_heading: 270.0 },
    Airport { icao: "EDDF", lat: 50.0333, lon: 8.5706, elevation_ft: 364.0, runway_heading: 250.0 },
    Airport { icao: "LEBL", lat: 41.2971, lon: 2.0785, elevation_ft: 12.0, runway_heading: 250.0 },
    Airport { icao: "LIRF", lat: 41.8003, lon: 12.2389, elevation_ft: 13.0, runway_heading: 160.0 },
    Airport { icao: "LOWW", lat: 48.1103, lon: 16.5697, elevation_ft: 600.0, runway_heading: 290.0 },
    Airport { icao: "EKCH", lat: 55.6181, lon: 12.6561, elevation_ft: 17.0, runway_heading: 220.0 },
    Airport { icao: "LSZH", lat: 47.4647, lon: 8.5492, elevation_ft: 1416.0, runway_heading: 140.0 },
    Airport { icao: "EIDW", lat: 53.4213, lon: -6.2701, elevation_ft: 242.0, runway_heading: 280.0 },
    Airport { icao: "LPPT", lat: 38.7813, lon: -9.1359, elevation_ft: 374.0, runway_heading: 20.0 },
    Airport { icao: "ENGM", lat: 60.1939, lon: 11.1004, elevation_ft: 681.0, runway_heading: 10.0 },
];

pub fn demo_airport(icao: &str) -> Option<Airport> {
    DEMO_AIRPORTS.iter().copied().find(|a| a.icao.eq_ignore_ascii_case(icao))
}

fn turn_toward(from: f64, to: f64, max_step: f64) -> f64 {
    (from + heading_diff(from, to).clamp(-max_step, max_step) + 360.0) % 360.0
}

struct Sim {
    dep: Airport,
    arr: Airport,
    out: Vec<SimSample>,
    lat: f64,
    lon: f64,
    alt: f64,
    gs: f64,
    ias: f64,
    vs: f64,
    hdg: f64,
    pitch: f64,
    bank: f64,
    g: f64,
    on_ground: bool,
    brake: bool,
    engines: bool,
    fuel: f64,
    touchdown: Option<Touchdown>,
    door_open: bool,
    seatbelt: bool,
    strobe: bool,
    gear_down: bool,
}

impl Sim {
    fn field_elevation(&self) -> f64 {
        let d_dep = distance_nm(self.lat, self.lon, self.dep.lat, self.dep.lon);
        let d_arr = distance_nm(self.lat, self.lon, self.arr.lat, self.arr.lon);
        if d_dep < d_arr { self.dep.elevation_ft } else { self.arr.elevation_ft }
    }

    fn push(&mut self) {
        let agl = if self.on_ground { 0.0 } else { (self.alt - self.field_elevation()).max(0.0) };
        self.out.push(SimSample {
            time: 0,
            latitude: self.lat,
            longitude: self.lon,
            altitude_ft: self.alt,
            altitude_agl_ft: agl,
            ground_speed_kt: self.gs,
            indicated_airspeed_kt: self.ias,
            vertical_speed_fpm: self.vs,
            heading_deg: self.hdg,
            pitch_deg: self.pitch,
            bank_deg: self.bank,
            g_force: self.g,
            on_ground: self.on_ground,
            parking_brake: self.brake,
            engines_running: self.engines,
            engines_running_count: if self.engines { 2 } else { 0 },
            fuel_kg: Some(self.fuel),
            paused: false,
            touchdown: self.touchdown.take(),
            cabin: CabinState {
                indicated_altitude_ft: Some(self.alt),
                pushback: Some(false),
                gear_down: Some(self.gear_down),
                strobe: Some(self.strobe),
                seatbelt_sign: Some(self.seatbelt),
                door_open: Some(self.door_open),
                local_time_s: None,
            },
        });
        self.g = 1.0;
    }

    fn step(&mut self, n: usize, mut f: impl FnMut(&mut Sim)) {
        for _ in 0..n {
            f(self);
            (self.lat, self.lon) = destination(self.lat, self.lon, self.hdg, self.gs / 3600.0);
            self.alt += self.vs / 60.0;
            if self.engines {
                self.fuel -= if self.on_ground { 400.0 } else if self.alt > 15_000.0 { 2_300.0 } else { 3_200.0 } / 3600.0;
            }
            self.push();
        }
    }

    fn tas(&self) -> f64 {
        self.ias * (1.0 + self.alt / 1_000.0 * 0.018)
    }
}

/// Generate the whole demo flight at one sample per second (times start at 0).
pub fn generate_demo_flight(dep: Airport, arr: Airport) -> Vec<SimSample> {
    let cruise_ft = 24_000.0;
    let runway_start = destination(dep.lat, dep.lon, (dep.runway_heading + 180.0) % 360.0, 0.9);
    let gate = destination(runway_start.0, runway_start.1, (dep.runway_heading + 90.0) % 360.0, 0.6);
    let threshold = destination(arr.lat, arr.lon, (arr.runway_heading + 180.0) % 360.0, 1.0);
    let faf = destination(threshold.0, threshold.1, (arr.runway_heading + 180.0) % 360.0, 10.0);

    let mut s = Sim {
        dep,
        arr,
        out: Vec::new(),
        lat: gate.0,
        lon: gate.1,
        alt: dep.elevation_ft,
        gs: 0.0,
        ias: 0.0,
        vs: 0.0,
        hdg: bearing_deg(gate.0, gate.1, runway_start.0, runway_start.1),
        pitch: 0.0,
        bank: 0.0,
        g: 1.0,
        on_ground: true,
        brake: true,
        engines: false,
        fuel: 6_200.0,
        touchdown: None,
        door_open: true,
        seatbelt: true,
        strobe: false,
        gear_down: true,
    };
    let none = |_: &mut Sim| {};

    // Boarding, doors closed, engine start, release brakes.
    s.step(10, none);
    s.door_open = false;
    s.step(10, none);
    s.engines = true;
    s.step(30, none);
    s.brake = false;

    // Taxi to the runway.
    while distance_nm(s.lat, s.lon, runway_start.0, runway_start.1) > 0.02 {
        s.step(1, |s| {
            s.hdg = turn_toward(s.hdg, bearing_deg(s.lat, s.lon, runway_start.0, runway_start.1), 20.0);
            s.gs = (s.gs + 2.0).min(16.0);
            s.ias = s.gs;
        });
    }
    s.gs = 0.0;
    s.ias = 0.0;
    s.step(15, |s| s.hdg = turn_toward(s.hdg, dep.runway_heading, 10.0));
    s.strobe = true;

    // Takeoff roll and rotation.
    while s.ias < 150.0 {
        s.step(1, |s| {
            s.ias += 4.0;
            s.gs = s.ias;
        });
    }
    s.on_ground = false;
    s.pitch = 12.0;
    s.vs = 1_800.0;
    s.step(1, none);

    // Climb, turning toward the destination once above 1500 ft.
    while s.alt < cruise_ft {
        s.step(1, |s| {
            let target_speed = if s.alt < 10_000.0 { 250.0 } else { 290.0 };
            s.ias = (s.ias + 1.0).min(target_speed);
            s.vs = if s.alt < 10_000.0 { 2_400.0 } else { 1_800.0 };
            s.pitch = 8.0;
            s.gs = s.tas();
            let height = s.alt - dep.elevation_ft;
            if height > 500.0 {
                s.gear_down = false;
            }
            if s.alt > 12_000.0 {
                s.seatbelt = false;
            }
            if s.alt - dep.elevation_ft > 1_500.0 {
                let next = turn_toward(s.hdg, bearing_deg(s.lat, s.lon, faf.0, faf.1), 3.0);
                s.bank = (heading_diff(s.hdg, next) * 8.0).clamp(-25.0, 25.0);
                s.hdg = next;
            }
        });
    }
    s.vs = 0.0;
    s.pitch = 2.0;
    s.bank = 0.0;

    // Cruise to the top of descent.
    let tod = |alt: f64| (alt - (arr.elevation_ft + 3_000.0)) / 1_000.0 * 3.2 + 12.0;
    while distance_nm(s.lat, s.lon, faf.0, faf.1) > tod(s.alt) {
        s.step(1, |s| {
            s.ias = 280.0;
            s.gs = s.tas();
            s.hdg = turn_toward(s.hdg, bearing_deg(s.lat, s.lon, faf.0, faf.1), 3.0);
        });
    }

    // Descent to the final approach fix; the seatbelt sign goes on early in the descent.
    while distance_nm(s.lat, s.lon, faf.0, faf.1) > 1.0 {
        s.step(1, |s| {
            let target = arr.elevation_ft + 3_000.0;
            s.vs = if s.alt > target + 50.0 { -1_900.0 } else { 0.0 };
            s.ias = if s.alt > 10_000.0 { 280.0 } else { (s.ias - 1.0).max(180.0) };
            s.pitch = if s.vs < 0.0 { -1.0 } else { 2.0 };
            if s.alt < 20_000.0 {
                s.seatbelt = true;
            }
            s.gs = s.tas();
            s.hdg = turn_toward(s.hdg, bearing_deg(s.lat, s.lon, faf.0, faf.1), 3.0);
        });
    }

    // Final approach on a 3 degree glide path.
    s.gear_down = true;
    while distance_nm(s.lat, s.lon, threshold.0, threshold.1) > 0.05 {
        s.step(1, |s| {
            let d = distance_nm(s.lat, s.lon, threshold.0, threshold.1);
            s.ias = (s.ias - 1.0).max(140.0);
            s.gs = s.ias;
            let glide_alt = arr.elevation_ft + 50.0 + d * 318.0;
            s.vs = ((glide_alt - s.alt) * 60.0 / 20.0 - s.gs * 5.3).clamp(-1_000.0, 0.0);
            s.pitch = 3.0;
            s.hdg = turn_toward(s.hdg, bearing_deg(s.lat, s.lon, threshold.0, threshold.1), 3.0);
        });
    }

    // Flare and touchdown.
    s.hdg = arr.runway_heading;
    while s.alt - arr.elevation_ft > 2.0 {
        s.step(1, |s| {
            let height = s.alt - arr.elevation_ft;
            s.vs = if height > 30.0 { -700.0 } else { -132.0 };
            s.pitch = if height > 30.0 { 3.0 } else { 5.0 };
            s.ias = (s.ias - 1.0).max(132.0);
            s.gs = s.ias;
        });
    }
    s.alt = arr.elevation_ft;
    s.on_ground = true;
    s.vs = 0.0;
    s.pitch = 4.3;
    s.g = 1.21;
    s.touchdown = Some(Touchdown { vertical_speed_fpm: -132.0, pitch_deg: Some(4.3), bank_deg: Some(0.6) });
    s.push();
    s.pitch = 0.0;

    // Rollout and taxi to the gate.
    s.strobe = false;
    while s.gs > 15.0 {
        s.step(1, |s| {
            s.gs = (s.gs - 3.5).max(15.0);
            s.ias = s.gs;
        });
    }
    let gate = destination(s.lat, s.lon, (arr.runway_heading + 270.0) % 360.0, 0.5);
    while distance_nm(s.lat, s.lon, gate.0, gate.1) > 0.02 {
        s.step(1, |s| {
            s.hdg = turn_toward(s.hdg, bearing_deg(s.lat, s.lon, gate.0, gate.1), 20.0);
            s.gs = 15.0;
            s.ias = 15.0;
        });
    }
    s.gs = 0.0;
    s.ias = 0.0;
    s.step(5, none);
    s.brake = true;
    s.step(15, none);
    s.engines = false;
    s.step(5, none);
    s.door_open = true;
    s.step(15, none);
    s.out
}

/// A few simulated AI aircraft around the demo flight, so the sim-traffic
/// layer can be tried without a simulator.
pub fn demo_traffic(own: &SimSample, step: usize) -> Vec<AiAircraft> {
    let t = step as f64;
    let specs = [("KLM1394", "B738", 25.0, 4.0, 2_000.0, 0.0), ("EZY82TC", "A320", 160.0, 9.0, -3_000.0, 180.0), ("BAW5MN", "A321", 300.0, 14.0, 1_000.0, 90.0)];
    specs
        .iter()
        .enumerate()
        .map(|(n, &(callsign, model, bearing, dist, dalt, dhdg))| {
            let b = (bearing + t * 0.05 * (n as f64 + 1.0)) % 360.0;
            let (lat, lon) = destination(own.latitude, own.longitude, b, dist);
            AiAircraft {
                id: format!("demo-ai-{n}"),
                callsign: Some(callsign.into()),
                model: Some(model.into()),
                latitude: lat,
                longitude: lon,
                altitude_ft: (own.altitude_ft + dalt).max(0.0),
                heading_deg: (own.heading_deg + dhdg) % 360.0,
                ground_speed_kt: own.ground_speed_kt.max(140.0),
                on_ground: false,
            }
        })
        .collect()
}

/// Play the demo flight into the tracker. `speed` is time acceleration (10 =
/// a 47 minute flight in under 5 minutes). Timestamps are anchored so the
/// flight ends when playback ends: durations look real, nothing is in the future.
pub async fn run(speed: f64, tx: mpsc::Sender<SimMessage>, cancel: CancellationToken) {
    run_route(EHAM, EGLL, speed, tx, cancel).await
}

/// Like [`run`], between any two demo airports.
pub async fn run_route(dep: Airport, arr: Airport, speed: f64, tx: mpsc::Sender<SimMessage>, cancel: CancellationToken) {
    let states = generate_demo_flight(dep, arr);
    let speed = speed.clamp(1.0, 500.0);
    let step = Duration::from_secs_f64(1.0 / speed);
    let real_end = now_ms() + (states.len() as f64 * 1000.0 / speed) as i64;
    let virtual_start = real_end - states.len() as i64 * 1000;
    let sim = SimName::Replay;

    let _ = tx
        .send(SimMessage::Connected { sim, description: format!("Demo flight {} → {} at {speed}x", dep.icao, arr.icao) })
        .await;
    let _ = tx
        .send(SimMessage::Aircraft {
            sim,
            info: AircraftInfo { title: "Kronos Flight Demo A320neo".into(), icao: Some("A20N".into()), callsign: Some("KRF204".into()), ..Default::default() },
        })
        .await;

    let mut ticker = tokio::time::interval(step);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Burst);
    for (i, mut sample) in states.into_iter().enumerate() {
        tokio::select! {
            _ = cancel.cancelled() => {
                let _ = tx.send(SimMessage::Disconnected { sim, reason: "Demo flight stopped".into() }).await;
                return;
            }
            _ = ticker.tick() => {}
        }
        sample.time = virtual_start + i as i64 * 1000;
        if i % 3 == 0 {
            let aircraft = demo_traffic(&sample, i);
            let _ = tx.send(SimMessage::Traffic { sim, aircraft }).await;
        }
        if tx.send(SimMessage::Sample { sim, sample }).await.is_err() {
            return;
        }
    }
    let _ = tx.send(SimMessage::Disconnected { sim, reason: "Demo flight finished".into() }).await;
}
