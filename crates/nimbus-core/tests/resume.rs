//! A flight outlives the app: the tracker is killed or closed mid-flight and a
//! new one carries the same flight on. An imitation X-Plane keeps flying meanwhile.

use std::net::{SocketAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use nimbus_core::now_ms;
use nimbus_core::recorder::FlightStatus;
use nimbus_core::tracker::{SimSelection, Tracker, TrackerSettings, TrackerStatus};
use serde_json::Value;

/// (latitude, longitude, height in metres, ground speed in m/s, on the ground)
type Place = (f32, f32, f32, f32, bool);
const CRUISE: Place = (52.0, 5.0, 3000.0, 200.0, false);

struct FakeSim {
    port: u16,
    place: Arc<Mutex<Place>>,
    stop: Arc<AtomicBool>,
}

impl FakeSim {
    fn start(place: Place) -> Self {
        let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
        socket.set_read_timeout(Some(Duration::from_millis(100))).unwrap();
        let port = socket.local_addr().unwrap().port();
        let (place, stop) = (Arc::new(Mutex::new(place)), Arc::new(AtomicBool::new(false)));
        let (p, s) = (Arc::clone(&place), Arc::clone(&stop));
        std::thread::spawn(move || {
            let mut client: Option<SocketAddr> = None;
            let mut sent = Instant::now();
            let mut buf = [0u8; 512];
            while !s.load(Ordering::Relaxed) {
                if let Ok((n, from)) = socket.recv_from(&mut buf) {
                    if n == 413 {
                        client = Some(from);
                    }
                }
                let Some(to) = client.filter(|_| sent.elapsed() > Duration::from_millis(100)) else { continue };
                sent = Instant::now();
                let (lat, lon, agl, gs, ground) = *p.lock().unwrap();
                let mut msg = b"RREF,".to_vec();
                let values = [(0, lat), (1, lon), (2, agl), (3, agl), (4, gs), (10, if ground { 1.0 } else { 0.0 }), (11, 1.0), (12, 5000.0), (14, 1.0), (200, 65.0)];
                for (i, v) in values {
                    msg.extend_from_slice(&(i as i32).to_le_bytes());
                    msg.extend_from_slice(&v.to_le_bytes());
                }
                let _ = socket.send_to(&msg, to);
            }
        });
        Self { port, place, stop }
    }

    fn settings(&self) -> TrackerSettings {
        TrackerSettings { sim: SimSelection::Xplane, xplane_port: self.port, ..Default::default() }
    }
}

impl Drop for FakeSim {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// One run of the app: its own runtime, so it can be killed like a crash does.
struct App {
    rt: tokio::runtime::Runtime,
    tracker: Tracker,
}

impl App {
    fn open(settings: TrackerSettings, dir: &Path) -> Self {
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
        let tracker = rt.block_on(async { Tracker::start(settings, None, Some(dir.to_path_buf())) });
        Self { rt, tracker }
    }

    fn wait(&self, what: &str, ok: impl Fn(&TrackerStatus) -> bool) -> TrackerStatus {
        let until = Instant::now() + Duration::from_secs(20);
        loop {
            let s = self.tracker.status();
            if ok(&s) {
                return s;
            }
            assert!(Instant::now() < until, "waited for: {what}");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// Everything stops at once, nothing is closed.
    fn crash(self) {
        self.rt.shutdown_background();
        std::thread::sleep(Duration::from_millis(300));
    }

    fn quit(self) {
        self.rt.block_on(self.tracker.shutdown());
    }
}

struct Dir(PathBuf);

impl Dir {
    fn new() -> Self {
        let d = std::env::temp_dir().join(format!("kronos-resume-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        Self(d)
    }

    fn file(&self) -> PathBuf {
        self.0.join("active-flight.json")
    }

    fn json(&self, name: &str) -> Value {
        serde_json::from_slice(&std::fs::read(self.0.join(name)).unwrap()).unwrap()
    }

    /// As if the app stopped this long before it did.
    fn age(&self, minutes: i64) {
        let mut v = self.json("active-flight.json");
        let seen = v["seenAt"].as_i64().unwrap() - minutes * 60_000;
        v["seenAt"] = seen.into();
        v["recorder"]["last"]["time"] = seen.into();
        std::fs::write(self.file(), serde_json::to_vec(&v).unwrap()).unwrap();
    }

    /// Kinds of events, and how many flights were made, in everything queued for upload.
    fn uploads(&self) -> (Vec<String>, usize) {
        let q = self.json("upload-queue.json");
        let ops = q.as_array().unwrap();
        let events = ops.iter().filter(|o| o["table"] == "flight_events").map(|o| o["rows"]["type"].as_str().unwrap().to_string()).collect();
        (events, ops.iter().filter(|o| o["op"] == "create_flight").count())
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn flying(s: &TrackerStatus) -> bool {
    s.flight.as_ref().is_some_and(|f| f.paused_at.is_none() && f.sample.is_some())
}

fn saved_after(dir: &Dir, t: i64) {
    let until = Instant::now() + Duration::from_secs(15);
    while !dir.file().exists() || dir.json("active-flight.json")["seenAt"].as_i64().unwrap() < t {
        assert!(Instant::now() < until, "flight not saved");
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[test]
fn a_free_flight_stays_out_of_the_logbook_until_it_is_started() {
    let (sim, dir) = (FakeSim::start((52.0, 5.0, 0.0, 0.0, true)), Dir::new());
    let app = App::open(sim.settings(), &dir.0);
    app.rt.block_on(app.tracker.hold_recording(true));
    app.wait("the simulator sends data", |s| s.sample.is_some());
    // Airborne: by itself this would have started a flight long ago.
    *sim.place.lock().unwrap() = CRUISE;
    std::thread::sleep(Duration::from_secs(4));
    assert!(app.tracker.status().flight.is_none());
    app.rt.block_on(app.tracker.start_flight()).unwrap();
    app.wait("the flight starts", flying);
    app.crash();
}

#[test]
fn a_crash_does_not_end_the_flight() {
    let (sim, dir) = (FakeSim::start(CRUISE), Dir::new());
    let app = App::open(sim.settings(), &dir.0);
    let id = app.wait("the flight starts", flying).flight.unwrap().id;
    saved_after(&dir, now_ms());
    app.crash();

    // Ten minutes without the app, in which the aircraft flew 55 nm on.
    dir.age(10);
    *sim.place.lock().unwrap() = (52.0, 6.5, 3000.0, 200.0, false);
    let app = App::open(sim.settings(), &dir.0);
    let f = app.wait("the flight carries on", flying).flight.unwrap();
    let s = f.summary.unwrap();
    assert_eq!(f.id, id);
    assert!(f.restored);
    assert_eq!(s.status, FlightStatus::Active);
    assert!((600_000..640_000).contains(&s.untracked_ms), "{}", s.untracked_ms);
    assert!((54.0..57.0).contains(&s.distance_nm), "{}", s.distance_nm);
    let (events, flights) = dir.uploads();
    assert_eq!(flights, 1);
    assert!(!events.iter().any(|e| e == "flight_aborted"), "{events:?}");

    // Ended by the pilot: nothing left to carry on.
    app.rt.block_on(app.tracker.end_flight()).unwrap();
    assert!(!dir.file().exists());
    app.crash();
}

#[test]
fn away_for_too_long_ends_the_flight_where_it_was() {
    let (sim, dir) = (FakeSim::start(CRUISE), Dir::new());
    let app = App::open(sim.settings(), &dir.0);
    let id = app.wait("the flight starts", flying).flight.unwrap().id;
    saved_after(&dir, now_ms());
    app.crash();

    dir.age(16);
    let seen = dir.json("active-flight.json")["seenAt"].as_i64().unwrap();
    let app = App::open(sim.settings(), &dir.0);
    let f = app.wait("the old flight ended", |s| s.last_flight.is_some() || s.flight.as_ref().is_some_and(|f| f.id != id));
    if let Some(f) = f.last_flight {
        assert_eq!(f.id, id);
        assert!(f.ended_while_away);
        assert_eq!(f.summary.unwrap().ended_at, Some(seen));
    }
    assert!(dir.uploads().0.iter().any(|e| e == "flight_aborted"));
    app.crash();
}

#[test]
fn an_unfinished_flight_is_deleted_only_when_the_pilot_wants_that() {
    let run = |delete_unfinished: bool| {
        let (sim, dir) = (FakeSim::start(CRUISE), Dir::new());
        // By hand only: no next flight starts while this one is looked at.
        let app = App::open(TrackerSettings { delete_unfinished, auto_start: false, ..sim.settings() }, &dir.0);
        app.wait("the simulator sends data", |s| s.sample.is_some());
        app.rt.block_on(app.tracker.start_flight()).unwrap();
        let id = app.wait("the flight starts", flying).flight.unwrap().id;
        app.rt.block_on(app.tracker.end_flight()).unwrap();
        assert_eq!(app.tracker.status().last_flight.is_none(), delete_unfinished);
        let queue = dir.json("upload-queue.json");
        let ops = queue.as_array().unwrap();
        let deletes: Vec<_> = ops.iter().filter(|o| o["op"] == "delete_flight").collect();
        assert_eq!(deletes.len(), usize::from(delete_unfinished));
        if delete_unfinished {
            // Last, so nothing of the flight comes after it.
            assert_eq!(ops.last().unwrap()["op"], "delete_flight");
            assert_eq!(deletes[0]["id"], id.to_string());
        }
        app.crash();
    };
    std::thread::scope(|s| {
        s.spawn(|| run(true));
        s.spawn(|| run(false));
    });
}

#[test]
fn a_simulator_crash_pauses_the_flight_for_a_while() {
    let (sim, dir) = (FakeSim::start(CRUISE), Dir::new());
    let settings = sim.settings();
    let app = App::open(settings.clone(), &dir.0);
    let id = app.wait("the flight starts", flying).flight.unwrap().id;
    drop(sim);
    let f = app.wait("the flight pauses", |s| s.flight.as_ref().is_some_and(|f| f.paused_at.is_some())).flight.unwrap();
    let left = f.waits_until.unwrap() - now_ms();
    assert!((14 * 60_000..=15 * 60_000).contains(&left), "{left}");
    // Kronos Flight goes down as well and comes back: the same flight, still waiting.
    app.crash();
    dir.age(14);
    let app = App::open(settings, &dir.0);
    let f = app.wait("the flight still waits", |s| s.flight.is_some()).flight.unwrap();
    assert_eq!(f.id, id);
    assert!(f.paused_at.is_some() && f.waits_until.unwrap() - now_ms() > 14 * 60_000);
    app.crash();
}

#[test]
#[ignore = "waits for more than a minute"]
fn a_simulator_that_stays_away_ends_the_flight() {
    let (sim, dir) = (FakeSim::start(CRUISE), Dir::new());
    let app = App::open(TrackerSettings { resume_minutes: 1, ..sim.settings() }, &dir.0);
    let id = app.wait("the flight starts", flying).flight.unwrap().id;
    drop(sim);
    let paused = app.wait("the flight pauses", |s| s.flight.as_ref().is_some_and(|f| f.paused_at.is_some())).flight.unwrap().paused_at;
    std::thread::sleep(Duration::from_secs(50));
    assert!(app.tracker.status().flight.is_some(), "still waiting");
    let f = app.wait("the flight ends", |s| s.last_flight.is_some()).last_flight.unwrap();
    assert_eq!(f.id, id);
    assert!(f.ended_while_away);
    assert_eq!(f.summary.unwrap().ended_at, paused);
    assert!(!dir.file().exists());
    app.crash();
}

#[test]
fn quitting_keeps_the_flight_unless_that_is_off() {
    let run = |resume_minutes: u32| {
        let (sim, dir) = (FakeSim::start(CRUISE), Dir::new());
        let settings = TrackerSettings { resume_minutes, ..sim.settings() };
        let app = App::open(settings.clone(), &dir.0);
        let id = app.wait("the flight starts", flying).flight.unwrap().id;
        app.quit();
        assert_eq!(dir.file().exists(), resume_minutes > 0);
        assert_eq!(dir.uploads().0.iter().any(|e| e == "flight_aborted"), resume_minutes == 0);
        if resume_minutes > 0 {
            let app = App::open(settings, &dir.0);
            assert_eq!(app.wait("the flight carries on", flying).flight.unwrap().id, id);
            app.crash();
        }
    };
    std::thread::scope(|s| {
        s.spawn(|| run(15));
        s.spawn(|| run(0));
    });
}
