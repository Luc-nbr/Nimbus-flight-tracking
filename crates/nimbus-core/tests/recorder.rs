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
