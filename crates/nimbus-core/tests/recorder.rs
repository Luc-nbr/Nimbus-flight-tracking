use nimbus_core::recorder::{rate_landing, FlightRecorder, FlightStatus, FlightSummary, RecorderOutput};
use nimbus_core::replay::{generate_demo_flight, EGLL, EHAM};
use nimbus_core::{FlightEvent, FlightEventType, SimSample};

struct Run {
    rec: FlightRecorder,
    events: Vec<FlightEvent>,
    positions: usize,
    ended: Vec<FlightSummary>,
}

fn run(states: Vec<SimSample>) -> Run {
    let mut r = Run { rec: FlightRecorder::default(), events: vec![], positions: 0, ended: vec![] };
    for (i, mut s) in states.into_iter().enumerate() {
        s.time = 1_700_000_000_000 + i as i64 * 1000;
        for o in r.rec.update(s) {
            match o {
                RecorderOutput::Event(e) => r.events.push(e),
                RecorderOutput::Position(..) => r.positions += 1,
                RecorderOutput::Ended(s) => r.ended.push(s),
                RecorderOutput::Started(..) => {}
            }
        }
    }
    r
}

fn base() -> SimSample {
    SimSample {
        latitude: 52.0,
        longitude: 4.0,
        heading_deg: 90.0,
        g_force: 1.0,
        on_ground: true,
        parking_brake: true,
        engines_running: true,
        fuel_kg: Some(1000.0),
        ..Default::default()
    }
}

fn air(alt: f64, vs: f64) -> SimSample {
    SimSample {
        on_ground: false,
        parking_brake: false,
        altitude_ft: alt,
        altitude_agl_ft: alt,
        ground_speed_kt: 140.0,
        indicated_airspeed_kt: 140.0,
        vertical_speed_fpm: vs,
        ..base()
    }
}

fn ground(gs: f64) -> SimSample {
    SimSample { parking_brake: false, ground_speed_kt: gs, ..base() }
}

#[test]
fn demo_flight_is_one_completed_flight() {
    let r = run(generate_demo_flight(EHAM, EGLL));
    assert_eq!(r.ended.len(), 1);
    assert_eq!(r.ended[0].status, FlightStatus::Completed);
    assert_eq!(r.events.first().unwrap().kind, FlightEventType::FlightStarted);
    assert_eq!(r.events.last().unwrap().kind, FlightEventType::FlightCompleted);
}

#[test]
fn demo_flight_phases_in_order() {
    let r = run(generate_demo_flight(EHAM, EGLL));
    let phases: Vec<String> = r
        .events
        .iter()
        .filter(|e| e.kind == FlightEventType::Phase)
        .map(|e| e.data["to"].as_str().unwrap().to_string())
        .collect();
    let expected = ["taxi_out", "takeoff", "climb", "cruise", "descent", "approach", "landing", "taxi_in", "arrived"];
    let mut idx = 0;
    for p in expected {
        let at = phases[idx..].iter().position(|x| x == p).unwrap_or_else(|| panic!("{p} missing after {idx} in {phases:?}"));
        idx += at + 1;
    }
}

#[test]
fn demo_flight_times_and_landing() {
    let r = run(generate_demo_flight(EHAM, EGLL));
    let s = &r.ended[0];
    assert!(s.block_off_at.is_some());
    assert!(s.takeoff_at > s.block_off_at);
    assert!(s.landing_at > s.takeoff_at);
    assert!(s.block_on_at > s.landing_at);
    assert_eq!(s.landing_rate_fpm, Some(-132));
    assert_eq!(s.landing_g, Some(1.21));
    assert_eq!(s.bounces, 0);
    assert!(s.max_altitude_ft >= 24_000);
    assert!((190.0..260.0).contains(&s.distance_nm), "{}", s.distance_nm);
    assert!(s.fuel_used_kg.unwrap() > 1000.0);
    assert_eq!(r.events.iter().filter(|e| e.kind == FlightEventType::Touchdown).count(), 1);
    assert!((300..2000).contains(&r.positions), "{}", r.positions);
}

#[test]
fn cold_and_dark_does_not_start() {
    let r = run(vec![SimSample { engines_running: false, ..base() }; 30]);
    assert!(!r.rec.is_tracking());
}

#[test]
fn no_new_flight_right_after_arrival_with_engines_on() {
    let mut states = generate_demo_flight(EHAM, EGLL);
    states.truncate(states.len() - 20); // ends parked, engines on
    let parked = states.last().unwrap().clone();
    states.extend(std::iter::repeat_n(parked, 60));
    let r = run(states);
    assert_eq!(r.ended.len(), 1);
    assert!(!r.rec.is_tracking());
}

#[test]
fn bounce_is_counted_and_first_touchdown_kept() {
    let mut states = vec![ground(10.0); 10];
    states.extend((0..10).map(|i| ground(60.0 + i as f64 * 9.0)));
    states.extend(std::iter::repeat_n(air(300.0, -400.0), 60));
    states.push(SimSample { altitude_agl_ft: 5.0, ..air(5.0, -350.0) });
    states.push(SimSample { g_force: 1.6, ..ground(130.0) });
    states.push(air(4.0, 100.0));
    states.push(air(2.0, -100.0));
    states.extend(std::iter::repeat_n(ground(60.0), 20));
    let r = run(states);
    let s = r.rec.summary().unwrap();
    assert_eq!(s.landing_rate_fpm, Some(-400));
    assert_eq!(s.landing_g, Some(1.6));
    assert_eq!(s.bounces, 1);
}

#[test]
fn ground_bumps_on_takeoff_roll_are_ignored() {
    let mut states = vec![ground(50.0); 10];
    states.push(SimSample { altitude_agl_ft: 1.0, ground_speed_kt: 80.0, ..air(1.0, 0.0) });
    states.extend(std::iter::repeat_n(ground(85.0), 5));
    let r = run(states);
    let s = r.rec.summary().unwrap();
    assert!(s.takeoff_at.is_none());
    assert!(s.landing_at.is_none());
}

#[test]
fn teleports_do_not_add_distance() {
    let mut states = vec![ground(10.0); 5];
    states.push(SimSample { latitude: 40.0, longitude: -70.0, ..ground(10.0) });
    assert!(run(states).rec.summary().unwrap().distance_nm < 1.0);
}

#[test]
fn a_teleport_ends_the_flight_unless_switched_off() {
    let mut states = vec![ground(10.0); 5];
    states.push(SimSample { latitude: 40.0, longitude: -70.0, ..ground(10.0) });
    let r = run(states.clone());
    assert_eq!(r.ended.len(), 1);
    assert_eq!(r.ended[0].status, FlightStatus::Aborted);
    let end = r.events.iter().find(|e| e.kind == FlightEventType::FlightAborted).unwrap();
    assert_eq!(end.data["reason"], "teleport");
    assert!((end.latitude - 52.0).abs() < 0.01, "ends where the aircraft was, not where it went");

    let mut rec = FlightRecorder::default();
    rec.set_end_on_teleport(false);
    for (i, mut s) in states.into_iter().enumerate() {
        s.time = 1_700_000_000_000 + i as i64 * 1000;
        rec.update(s);
    }
    assert!(rec.is_tracking());
}

#[test]
fn auto_end_off_keeps_the_flight_at_the_gate() {
    let mut rec = FlightRecorder::default();
    rec.set_auto_end(false);
    let mut ended = false;
    let mut block_on = false;
    for (i, mut s) in generate_demo_flight(EHAM, EGLL).into_iter().enumerate() {
        s.time = 1_700_000_000_000 + i as i64 * 1000;
        for o in rec.update(s) {
            match o {
                RecorderOutput::Ended(_) => ended = true,
                RecorderOutput::Event(e) if e.kind == FlightEventType::BlockOn => block_on = true,
                _ => {}
            }
        }
    }
    assert!(block_on, "on-blocks is still recorded");
    assert!(!ended && rec.is_tracking(), "the pilot ends it");
    let out = rec.finish(1_800_000_000_000);
    assert!(out.iter().any(|o| matches!(o, RecorderOutput::Ended(s) if s.status == FlightStatus::Completed)));
}

#[test]
fn start_on_connect_starts_cold_and_dark_and_waits() {
    let mut rec = FlightRecorder::default();
    rec.set_start_on_connect(true);
    let cold = SimSample { engines_running: false, time: 1_700_000_000_000, ..base() };
    assert!(rec.update(cold.clone()).iter().any(|o| matches!(o, RecorderOutput::Started(..))));
    for i in 1..300 {
        let out = rec.update(SimSample { time: cold.time + i * 1000, ..cold.clone() });
        assert!(!out.iter().any(|o| matches!(o, RecorderOutput::Ended(..))));
    }
    assert!(rec.is_tracking());
}

#[test]
fn engines_off_before_takeoff_aborts() {
    let mut states = vec![base(); 5];
    states.extend(std::iter::repeat_n(SimSample { engines_running: false, ..base() }, 120));
    assert_eq!(run(states).ended[0].status, FlightStatus::Aborted);
}

#[test]
fn finish_aborts_airborne_flight() {
    let mut r = run(vec![air(5000.0, 0.0)]);
    let out = r.rec.finish(0);
    assert!(out.iter().any(|o| matches!(o, RecorderOutput::Ended(s) if s.status == FlightStatus::Aborted)));
}

#[test]
fn manual_start_waits_cold_and_dark_and_auto_start_can_be_off() {
    let cold = SimSample { engines_running: false, time: 1_700_000_000_000, ..base() };
    let mut rec = FlightRecorder::default();
    rec.set_auto_start(false);
    assert!(rec.start_now().is_empty(), "no sample yet");
    assert!(rec.update(cold.clone()).is_empty());
    // Engines on with auto start off: still no flight.
    assert!(rec.update(SimSample { time: cold.time + 1000, ..base() }).is_empty());
    assert!(!rec.is_tracking());
    let out = rec.start_now();
    assert!(out.iter().any(|o| matches!(o, RecorderOutput::Started(..))));
    // Standing cold and dark for five minutes does not abort a flight started by hand.
    for i in 0..300 {
        let out = rec.update(SimSample { time: cold.time + 2000 + i * 1000, ..cold.clone() });
        assert!(!out.iter().any(|o| matches!(o, RecorderOutput::Ended(..))));
    }
    assert!(rec.is_tracking());
    assert!(rec.start_now().is_empty(), "already running");
}

#[test]
fn go_around_is_detected() {
    let mut states = vec![ground(10.0); 5];
    states.extend((0..10).map(|i| ground(60.0 + i as f64 * 9.0)));
    states.extend((0..120).map(|i| air(200.0 + i as f64 * 40.0, 2400.0))); // climb to ~5000
    states.extend((0..200).map(|i| air(5000.0 - i as f64 * 20.0, -1200.0))); // approach to ~1000
    states.extend((0..60).map(|i| air(1000.0 + i as f64 * 25.0, 1500.0))); // go around
    let r = run(states);
    assert!(r.events.iter().any(|e| e.kind == FlightEventType::GoAround));
}

#[test]
fn landing_ratings() {
    assert_eq!(rate_landing(Some(-40)), "butter");
    assert_eq!(rate_landing(Some(-150)), "smooth");
    assert_eq!(rate_landing(Some(-250)), "firm");
    assert_eq!(rate_landing(Some(-450)), "hard");
    assert_eq!(rate_landing(Some(-900)), "very hard");
}

/// Interrupted after `before`, back `minutes` later at `after`: the outputs from then on.
fn resume(before: Vec<SimSample>, minutes: i64, after: Vec<SimSample>) -> Run {
    let mut r = run(before);
    let last = r.rec.last_sample().unwrap().time;
    // Through JSON, like a new run of the app does.
    let state = serde_json::to_string(&r.rec.snapshot().expect("a flight")).unwrap();
    r.rec = FlightRecorder::default();
    r.rec.restore(serde_json::from_str(&state).unwrap());
    r.events.clear();
    for (i, mut s) in after.into_iter().enumerate() {
        s.time = last + minutes * 60_000 + i as i64 * 1000;
        for o in r.rec.update(s) {
            match o {
                RecorderOutput::Event(e) => r.events.push(e),
                RecorderOutput::Position(..) => r.positions += 1,
                RecorderOutput::Ended(s) => r.ended.push(s),
                RecorderOutput::Started(..) => panic!("a new flight"),
            }
        }
    }
    r
}

fn at(lon: f64, s: SimSample) -> SimSample {
    SimSample { longitude: lon, ..s }
}

const T0: i64 = 1_700_000_000_000;

#[test]
fn gap_in_cruise_counts_time_and_distance() {
    let r = resume(vec![air(30_000.0, 0.0); 60], 10, vec![at(4.6, SimSample { ground_speed_kt: 140.0, ..air(30_000.0, 0.0) }); 30]);
    let s = r.rec.summary().unwrap();
    assert!(r.rec.is_tracking() && r.ended.is_empty());
    assert_eq!(s.untracked_ms, 600_000);
    assert_eq!(s.started_at, T0);
    assert!((21.0..23.0).contains(&s.distance_nm), "{}", s.distance_nm);
    assert!(r.events.is_empty(), "{:?}", r.events);
}

#[test]
fn takeoff_in_the_gap_is_estimated() {
    let r = resume(vec![base(); 60], 12, vec![at(4.3, air(10_000.0, 1500.0)); 30]);
    let s = r.rec.summary().unwrap();
    let (gone, back) = (T0 + 59_000, T0 + 59_000 + 12 * 60_000);
    assert_eq!(s.block_off_at, Some(gone));
    assert_eq!(s.takeoff_at, Some(back - 5 * 60_000)); // 10,000 ft at 2000 fpm
    let takeoff = r.events.iter().find(|e| e.kind == FlightEventType::Takeoff).unwrap();
    assert_eq!(takeoff.data["estimated"], true);
    assert_eq!(s.phase.as_str(), "climb");
}

#[test]
fn landing_in_the_gap_has_no_landing_rate() {
    let mut before = vec![ground(10.0); 5];
    before.extend((0..60).map(|i| air(200.0 + i as f64 * 40.0, 2400.0)));
    before.extend(vec![air(3000.0, -700.0); 60]);
    // Back at the gate, engines off: the flight ends by itself, completed.
    let r = resume(before, 9, vec![at(4.15, SimSample { engines_running: false, ..base() }); 30]);
    let s = &r.ended[0];
    assert_eq!(s.status, FlightStatus::Completed);
    assert_eq!(s.landing_rate_fpm, None);
    assert_eq!(s.landing_at, Some(T0 + 124_000 + 2 * 60_000)); // 3000 ft at 1500 fpm
    assert!(s.block_on_at.is_some());
    assert!(s.distance_nm > 5.0, "{}", s.distance_nm);
    let down: Vec<_> = r.events.iter().filter(|e| e.kind == FlightEventType::Touchdown).collect();
    assert_eq!(down.len(), 1);
    assert_eq!(down[0].data.get("verticalSpeedFpm"), None);
}

/// Seen with MSFS 2024: at 0, 90 and off the ground, engines and all.
#[test]
fn the_simulator_menu_starts_no_flight() {
    let menu = SimSample { latitude: -0.0001, longitude: 90.0, altitude_ft: 228.0, altitude_agl_ft: 228.0, on_ground: false, ..base() };
    let loading = SimSample { on_ground: false, ..base() };
    let mut rec = FlightRecorder::default();
    rec.set_start_on_connect(true);
    for (i, s) in [vec![menu; 60], vec![loading; 5]].concat().into_iter().enumerate() {
        assert!(rec.update(SimSample { time: T0 + i as i64 * 1000, ..s }).is_empty());
        assert!(rec.start_now().is_empty(), "not by hand either");
    }
    // At the gate it does start.
    rec.update(SimSample { time: T0 + 70_000, engines_running: false, ..base() });
    assert!(rec.is_tracking());
    assert_eq!(rec.summary().unwrap().started_at, T0 + 70_000);
}

#[test]
fn the_simulator_menu_does_not_end_an_interrupted_flight() {
    let menu = SimSample { latitude: 0.0004, longitude: 0.014, ..base() };
    let mut after = vec![menu; 120];
    after.extend(vec![at(60.0, base()); 5]); // another place for a moment while loading
    after.extend(vec![air(30_000.0, 0.0); 10]);
    let r = resume(vec![air(30_000.0, 0.0); 60], 5, after);
    assert!(r.rec.is_tracking() && r.ended.is_empty() && !r.rec.is_interrupted());
}

#[test]
fn another_flight_loaded_after_the_gap_ends_the_old_one() {
    // 110 nm away at a gate, 10 minutes after standing at another gate.
    let r = resume(vec![base(); 60], 10, vec![at(7.0, base()); 25]);
    assert_eq!(r.ended.len(), 1);
    assert_eq!(r.ended[0].status, FlightStatus::Aborted);
    assert_eq!(r.ended[0].ended_at, Some(T0 + 59_000));
}

#[test]
fn a_whole_flight_survives_being_interrupted_anywhere() {
    // The demo flight, killed for four minutes at every fifth part of the way.
    let whole = generate_demo_flight(EHAM, EGLL);
    let expected = run(whole.clone()).ended[0].clone();
    for part in 1..10 {
        let cut = whole.len() * part / 10;
        let r = resume(whole[..cut].to_vec(), 4, whole[(cut + 240).min(whole.len() - 20)..].to_vec());
        let s = r.ended.first().unwrap_or_else(|| panic!("part {part}: not ended"));
        assert_eq!(s.status, FlightStatus::Completed, "part {part}");
        let near = |a: Option<i64>, b: Option<i64>| (a.unwrap() - b.unwrap()).abs() <= 5 * 60_000;
        assert!(near(s.takeoff_at, expected.takeoff_at) && near(s.landing_at, expected.landing_at), "part {part}");
        assert!((s.distance_nm - expected.distance_nm).abs() < 12.0, "part {part}: {} / {}", s.distance_nm, expected.distance_nm);
    }
}

/// Feeds samples one second apart, with room for pauses in between.
struct Clock {
    rec: FlightRecorder,
    t: i64,
}

impl Clock {
    fn fly(&mut self, seconds: i64, s: SimSample) {
        for _ in 0..seconds {
            self.t += 1000;
            self.rec.update(SimSample { time: self.t, ..s.clone() });
        }
    }

    /// Paused this long: X-Plane keeps sending samples, MSFS may send nothing at all.
    fn pause(&mut self, seconds: i64, samples: bool) {
        self.rec.set_paused(Some(self.t), self.t);
        assert!(self.rec.is_paused());
        if samples {
            let s = SimSample { paused: true, ..self.rec.last_sample().unwrap().clone() };
            self.fly(seconds, s);
        } else {
            self.t += seconds * 1000;
        }
        assert!(self.rec.is_paused());
    }
}

#[test]
fn a_pause_does_not_count_in_the_flight_time() {
    let mut c = Clock { rec: FlightRecorder::default(), t: 1_700_000_000_000 };
    c.fly(5, ground(0.0));
    // Before the flight leaves the gate a pause does not matter.
    c.pause(600, true);
    c.fly(60, ground(15.0));
    assert_eq!(c.rec.summary().unwrap().paused_ms, 0);
    c.pause(100, false);
    c.fly(60, air(3000.0, 1500.0));
    let at = c.rec.summary().unwrap().distance_nm;
    c.pause(1000, true);
    c.fly(60, air(3000.0, 0.0));
    let s = c.rec.summary().unwrap();
    assert_eq!(s.distance_nm, at);
    // Until the first sample after it, a second later.
    assert!((1_100_000..=1_102_000).contains(&s.paused_ms), "{}", s.paused_ms);
    assert!((1_000_000..=1_001_000).contains(&s.paused_air_ms), "{}", s.paused_air_ms);
    assert_eq!(s.pause_started_at, None);

    // Ended while paused: that pause does not count either.
    c.pause(50, false);
    let before = c.rec.summary().unwrap().paused_ms;
    c.rec.finish(c.t);
    assert_eq!(c.rec.summary().unwrap().paused_ms, before + 50_000);
}

#[test]
fn a_pause_goes_on_while_the_app_is_away() {
    let mut c = Clock { rec: FlightRecorder::default(), t: 1_700_000_000_000 };
    c.fly(10, ground(15.0));
    c.fly(60, air(9000.0, 0.0));
    c.pause(10, true);
    let saved = serde_json::to_string(&c.rec.snapshot().unwrap()).unwrap();
    let mut rec = FlightRecorder::default();
    rec.restore(serde_json::from_str(&saved).unwrap());
    let mut c = Clock { rec, t: c.t + 3_600_000 };
    c.fly(5, air(9000.0, 0.0));
    let s = c.rec.summary().unwrap();
    assert_eq!((s.status, s.untracked_ms), (FlightStatus::Active, 0));
    assert!((3_610_000..=3_612_000).contains(&s.paused_ms), "{}", s.paused_ms);
}
