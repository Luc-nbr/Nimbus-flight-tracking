//! The tracker runtime: listens to the simulators, feeds the recorder and
//! queues uploads. The app talks to it through [`Tracker`]: send settings and
//! commands, read [`TrackerStatus`] and log lines.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{broadcast, mpsc, oneshot, watch};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::recorder::{FlightRecorder, FlightSummary, RecorderOutput};
use crate::simbrief::FlightPlan;
use crate::simconnect::{self, MsfsOptions};
use crate::supabase::{Auth, Backend, BackendConfig};
use crate::types::*;
use crate::uploader::{Op, UploadNotice, Uploader};
use crate::xplane::{self, XPlaneOptions};
use crate::replay;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum SimSelection {
    /// MSFS and X-Plane at the same time; the first one that sends data wins.
    #[default]
    Auto,
    Msfs,
    Xplane,
    Off,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TrackerSettings {
    pub sim: SimSelection,
    pub xplane_host: String,
    pub xplane_port: u16,
    /// Remote SimConnect server; empty = local named pipe (Windows).
    pub msfs_host: String,
    pub msfs_port: u16,
    pub public_flights: bool,
    pub simbrief_username: Option<String>,
    /// Offer screenshots taken during a flight for that flight.
    pub screenshot_detection: bool,
    /// Extra folders to look in, besides the ones found automatically.
    pub screenshot_folders: Vec<String>,
    /// Start a flight by itself when the engines start or the aircraft moves.
    /// Off: only the pilot's Start button starts one.
    pub auto_start: bool,
    /// With auto start: start as soon as the simulator is in a flight, even cold and dark.
    pub start_on_connect: bool,
    /// End the flight by itself once parked after landing.
    pub auto_end: bool,
    /// End the flight when the aircraft is moved to another place.
    pub end_on_teleport: bool,
    /// Keep the flight when the simulator closes or crashes; it carries on
    /// when the same flight is loaded again.
    pub pause_on_disconnect: bool,
}

impl TrackerSettings {
    fn apply(&self, r: &mut FlightRecorder) {
        r.set_auto_start(self.auto_start);
        r.set_start_on_connect(self.start_on_connect);
        r.set_auto_end(self.auto_end);
        r.set_end_on_teleport(self.end_on_teleport);
    }
}

impl Default for TrackerSettings {
    fn default() -> Self {
        Self {
            sim: SimSelection::Auto,
            xplane_host: "127.0.0.1".into(),
            xplane_port: 49000,
            msfs_host: String::new(),
            msfs_port: 500,
            public_flights: true,
            simbrief_username: None,
            screenshot_detection: true,
            screenshot_folders: Vec::new(),
            auto_start: true,
            start_on_connect: false,
            auto_end: true,
            end_on_teleport: true,
            pause_on_disconnect: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CurrentFlight {
    pub id: Uuid,
    pub summary: Option<FlightSummary>,
    pub sample: Option<SimSample>,
    pub departure: Option<String>,
    pub arrival: Option<String>,
    pub plan: Option<FlightPlan>,
    /// Unix ms when the simulator went away with this flight still running;
    /// it carries on when the same flight is loaded again.
    pub paused_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrackerStatus {
    pub sim: Option<SimName>,
    pub sim_description: Option<String>,
    pub aircraft: Option<AircraftInfo>,
    /// Latest sample even when no flight is running (shows your aircraft on the map).
    pub sample: Option<SimSample>,
    pub flight: Option<CurrentFlight>,
    /// The flight that just ended, until the next one starts.
    pub last_flight: Option<CurrentFlight>,
    pub pending_uploads: usize,
    pub signed_in: bool,
    pub demo_running: bool,
    /// Other aircraft in the simulator (AI traffic, SayIntentions, multiplayer).
    pub ai_traffic: Vec<AiAircraft>,
    /// Unix ms of the last traffic update, so the UI can show its age.
    pub ai_traffic_at: Option<i64>,
    /// A flight plan the pilot imported, waiting for the next flight.
    pub armed_plan: Option<FlightPlan>,
    /// SayIntentions.AI detected on this PC (its local flight.json answered).
    pub say_intentions: Option<crate::sayintentions::SayIntentionsState>,
    /// The pilot pressed Start before the simulator sent data: the flight
    /// starts as soon as it does.
    pub start_waiting: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogLine {
    pub time: i64,
    pub message: String,
}

enum Command {
    Settings(TrackerSettings),
    Backend(Option<BackendConfig>),
    StartDemo(f64, Option<(replay::Airport, replay::Airport)>),
    StopDemo,
    ImportPlan(FlightPlan, oneshot::Sender<PlanImport>),
    StartFlight(oneshot::Sender<Result<(), String>>),
    CancelStart,
    EndFlight(oneshot::Sender<Result<(), String>>),
    Shutdown(oneshot::Sender<bool>),
}

/// What happened to a plan the pilot imported.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PlanImport {
    /// Attached to the flight in progress.
    Attached,
    /// Kept for the next flight.
    Armed,
}

/// Handle to the running tracker. Cheap to clone.
#[derive(Clone)]
pub struct Tracker {
    cmd: mpsc::Sender<Command>,
    status: watch::Receiver<TrackerStatus>,
    logs: broadcast::Sender<LogLine>,
    samples: broadcast::Sender<(SimName, SimSample)>,
    pub auth: Arc<Auth>,
}

impl Tracker {
    /// Start the tracker. `data_dir` holds the upload queue so nothing is
    /// lost between runs.
    pub fn start(settings: TrackerSettings, backend: Option<BackendConfig>, data_dir: Option<PathBuf>) -> Self {
        let auth = Arc::new(Auth::default());
        let (cmd_tx, cmd_rx) = mpsc::channel(32);
        let (status_tx, status_rx) = watch::channel(TrackerStatus::default());
        let (log_tx, _) = broadcast::channel(256);
        let (sample_tx, _) = broadcast::channel(256);
        let queue_path = data_dir.map(|d| {
            let _ = std::fs::create_dir_all(&d);
            d.join("upload-queue.json")
        });
        let (uploader, notices) = Uploader::new(queue_path, Arc::clone(&auth));
        let mut recorder = FlightRecorder::default();
        settings.apply(&mut recorder);
        let runtime = Runtime {
            settings,
            backend,
            auth: Arc::clone(&auth),
            uploader,
            notices,
            status: status_tx,
            logs: log_tx.clone(),
            samples: sample_tx.clone(),
            recorder,
            active_sim: None,
            sim_description: None,
            aircraft: None,
            flight: None,
            last_flight: None,
            positions: Vec::new(),
            live_dirty: false,
            sims_cancel: CancellationToken::new(),
            demo_cancel: None,
            ai_traffic: Vec::new(),
            ai_traffic_at: None,
            say_intentions: None,
            armed_plan: None,
            start_waiting: None,
        };
        tokio::spawn(runtime.run(cmd_rx));
        Self { cmd: cmd_tx, status: status_rx, logs: log_tx, samples: sample_tx, auth }
    }

    pub fn status(&self) -> TrackerStatus {
        self.status.borrow().clone()
    }

    pub fn watch_status(&self) -> watch::Receiver<TrackerStatus> {
        self.status.clone()
    }

    pub fn subscribe_logs(&self) -> broadcast::Receiver<LogLine> {
        self.logs.subscribe()
    }

    /// Every sample from the active simulator, as it arrives (the status only
    /// carries the latest one, twice a second).
    pub fn subscribe_samples(&self) -> broadcast::Receiver<(SimName, SimSample)> {
        self.samples.subscribe()
    }

    pub async fn set_settings(&self, s: TrackerSettings) {
        let _ = self.cmd.send(Command::Settings(s)).await;
    }

    pub async fn set_backend(&self, b: Option<BackendConfig>) {
        let _ = self.cmd.send(Command::Backend(b)).await;
    }

    pub async fn start_demo(&self, speed: f64) {
        let _ = self.cmd.send(Command::StartDemo(speed, None)).await;
    }

    /// Demo flight between two of [`replay::DEMO_AIRPORTS`].
    pub async fn start_demo_route(&self, speed: f64, dep: replay::Airport, arr: replay::Airport) {
        let _ = self.cmd.send(Command::StartDemo(speed, Some((dep, arr)))).await;
    }

    /// Attach a flight plan to the flight in progress, or keep it for the next flight.
    pub async fn import_plan(&self, plan: FlightPlan) -> Option<PlanImport> {
        let (tx, rx) = oneshot::channel();
        self.cmd.send(Command::ImportPlan(plan, tx)).await.ok()?;
        rx.await.ok()
    }

    pub async fn stop_demo(&self) {
        let _ = self.cmd.send(Command::StopDemo).await;
    }

    /// Cancel the flight before it started: no longer start it when the
    /// simulator comes, and drop the plan kept for it.
    pub async fn cancel_start(&self) {
        let _ = self.cmd.send(Command::CancelStart).await;
    }

    /// Start a flight now (the pilot pressed Start), at the aircraft's current
    /// position; with no simulator (data) yet, as soon as it sends data.
    pub async fn start_flight(&self) -> Result<(), String> {
        let (tx, rx) = oneshot::channel();
        self.cmd.send(Command::StartFlight(tx)).await.map_err(|_| "The tracker is not running.".to_string())?;
        rx.await.unwrap_or_else(|_| Err("The tracker is not running.".into()))
    }

    /// End the flight in progress now: completed when it has landed, else aborted.
    pub async fn end_flight(&self) -> Result<(), String> {
        let (tx, rx) = oneshot::channel();
        self.cmd.send(Command::EndFlight(tx)).await.map_err(|_| "The tracker is not running.".to_string())?;
        rx.await.unwrap_or_else(|_| Err("The tracker is not running.".into()))
    }

    /// Close the current flight and wait (up to 15 s) for uploads to finish.
    /// Returns false when some uploads are still queued (they are kept on disk).
    pub async fn shutdown(&self) -> bool {
        let (tx, rx) = oneshot::channel();
        if self.cmd.send(Command::Shutdown(tx)).await.is_err() {
            return false;
        }
        rx.await.unwrap_or(false)
    }
}

struct Runtime {
    settings: TrackerSettings,
    backend: Option<BackendConfig>,
    auth: Arc<Auth>,
    uploader: Arc<Uploader>,
    notices: mpsc::UnboundedReceiver<UploadNotice>,
    status: watch::Sender<TrackerStatus>,
    logs: broadcast::Sender<LogLine>,
    samples: broadcast::Sender<(SimName, SimSample)>,
    recorder: FlightRecorder,
    active_sim: Option<SimName>,
    sim_description: Option<String>,
    aircraft: Option<AircraftInfo>,
    flight: Option<CurrentFlight>,
    last_flight: Option<CurrentFlight>,
    positions: Vec<Value>,
    live_dirty: bool,
    sims_cancel: CancellationToken,
    demo_cancel: Option<CancellationToken>,
    ai_traffic: Vec<AiAircraft>,
    ai_traffic_at: Option<i64>,
    say_intentions: Option<crate::sayintentions::SayIntentionsState>,
    armed_plan: Option<FlightPlan>,
    /// Start pressed before the simulator sent data: when (Unix ms), so the
    /// flight starts once the aircraft is known (or after a few seconds of data).
    start_waiting: Option<i64>,
}

fn iso(t: Option<i64>) -> Value {
    t.and_then(chrono::DateTime::from_timestamp_millis).map(|d| json!(d.to_rfc3339())).unwrap_or(Value::Null)
}

fn summary_row(s: &FlightSummary) -> Value {
    json!({
        "status": s.status.as_str(),
        "phase": s.phase.as_str(),
        "block_off_at": iso(s.block_off_at),
        "takeoff_at": iso(s.takeoff_at),
        "landing_at": iso(s.landing_at),
        "block_on_at": iso(s.block_on_at),
        "ended_at": iso(s.ended_at),
        "distance_nm": (s.distance_nm * 10.0).round() / 10.0,
        "max_altitude_ft": s.max_altitude_ft,
        "fuel_used_kg": s.fuel_used_kg,
        "landing_rate_fpm": s.landing_rate_fpm,
        "landing_g": s.landing_g,
        "landing_pitch_deg": s.landing_pitch_deg,
        "landing_bank_deg": s.landing_bank_deg,
        "landing_speed_kt": s.landing_speed_kt,
        "bounces": s.bounces,
    })
}

impl Runtime {
    fn log(&self, message: impl Into<String>) {
        let _ = self.logs.send(LogLine { time: now_ms(), message: message.into() });
    }

    fn spawn_sims(&mut self, tx: &mpsc::Sender<SimMessage>) {
        self.sims_cancel.cancel();
        self.sims_cancel = CancellationToken::new();
        let s = &self.settings;
        if matches!(s.sim, SimSelection::Auto | SimSelection::Xplane) {
            let opts = XPlaneOptions { host: s.xplane_host.clone(), port: s.xplane_port, rate_hz: 5 };
            let (tx, c) = (tx.clone(), self.sims_cancel.clone());
            let logs = self.logs.clone();
            tokio::spawn(async move {
                if let Err(e) = xplane::run(opts, tx, c).await {
                    let _ = logs.send(LogLine { time: now_ms(), message: format!("X-Plane listener stopped: {e}") });
                }
            });
        }
        let msfs_possible = cfg!(windows) || !s.msfs_host.is_empty();
        if matches!(s.sim, SimSelection::Msfs) || (s.sim == SimSelection::Auto && msfs_possible) {
            let opts = MsfsOptions {
                host: (!s.msfs_host.is_empty()).then(|| s.msfs_host.clone()),
                port: Some(s.msfs_port),
            };
            tokio::spawn(simconnect::run(opts, tx.clone(), self.sims_cancel.clone()));
        }
    }

    async fn run(mut self, mut cmd: mpsc::Receiver<Command>) {
        let (sim_tx, mut sim_rx) = mpsc::channel::<SimMessage>(1024);
        self.uploader.set_backend(self.backend.clone().map(Backend::new)).await;
        self.spawn_sims(&sim_tx);
        let mut live_tick = tokio::time::interval(Duration::from_secs(3));
        let mut pos_tick = tokio::time::interval(Duration::from_secs(10));
        let mut status_tick = tokio::time::interval(Duration::from_millis(500));
        let mut si_tick = tokio::time::interval(Duration::from_secs(20));
        let si_http = reqwest::Client::builder().timeout(Duration::from_secs(2)).no_proxy().build().expect("http client");

        loop {
            tokio::select! {
                Some(c) = cmd.recv() => match c {
                    Command::Settings(s) => {
                        let sims_changed = s.sim != self.settings.sim || s.xplane_host != self.settings.xplane_host
                            || s.xplane_port != self.settings.xplane_port || s.msfs_host != self.settings.msfs_host
                            || s.msfs_port != self.settings.msfs_port;
                        s.apply(&mut self.recorder);
                        self.settings = s;
                        if sims_changed && self.active_sim != Some(SimName::Replay) {
                            self.disconnect_active(now_ms(), "Simulator settings changed").await;
                            self.spawn_sims(&sim_tx);
                        }
                    }
                    Command::Backend(b) => {
                        self.backend = b.clone();
                        self.uploader.set_backend(b.map(Backend::new)).await;
                    }
                    Command::StartDemo(speed, route) => {
                        if self.recorder.is_tracking() {
                            self.log("Finish your current flight before starting the demo.");
                        } else {
                            self.sims_cancel.cancel();
                            self.disconnect_active(now_ms(), "Switching to the demo flight").await;
                            let c = CancellationToken::new();
                            self.demo_cancel = Some(c.clone());
                            let (dep, arr) = route.unwrap_or((replay::EHAM, replay::EGLL));
                            tokio::spawn(replay::run_route(dep, arr, speed, sim_tx.clone(), c));
                        }
                    }
                    Command::StopDemo => {
                        if let Some(c) = self.demo_cancel.take() { c.cancel(); }
                    }
                    Command::ImportPlan(plan, reply) => {
                        let _ = reply.send(self.import_plan(plan).await);
                    }
                    Command::CancelStart => {
                        // Cancel the flight that has not started yet: no waiting for the
                        // simulator, and its plan is not used for the next flight.
                        let waiting = self.start_waiting.take().is_some();
                        let plan = self.armed_plan.take();
                        if waiting || plan.is_some() {
                            self.log(match plan {
                                Some(p) => format!("Flight {} → {} cancelled.", p.origin, p.destination),
                                None => "Flight cancelled.".to_string(),
                            });
                            self.publish().await;
                        }
                    }
                    Command::StartFlight(reply) => {
                        let r = if self.recorder.is_tracking() {
                            Err("A flight is already running.".to_string())
                        } else if self.active_sim.is_none() {
                            self.start_waiting = Some(now_ms());
                            self.log("Flight ready: it starts as soon as your simulator is running.");
                            self.publish().await;
                            Ok(())
                        } else {
                            let out = self.recorder.start_now();
                            if out.is_empty() {
                                self.start_waiting = Some(now_ms());
                                self.log("Flight ready: it starts as soon as the simulator sends data.");
                                self.publish().await;
                                Ok(())
                            } else {
                                self.start_waiting = None;
                                self.handle_outputs(out).await;
                                self.log("Flight started by hand.");
                                self.publish().await;
                                Ok(())
                            }
                        };
                        let _ = reply.send(r);
                    }
                    Command::EndFlight(reply) => {
                        let r = if self.recorder.is_tracking() {
                            let out = self.recorder.finish(now_ms());
                            self.handle_outputs(out).await;
                            self.publish().await;
                            Ok(())
                        } else {
                            Err("No flight is running.".to_string())
                        };
                        let _ = reply.send(r);
                    }
                    Command::Shutdown(done) => {
                        self.sims_cancel.cancel();
                        if let Some(c) = self.demo_cancel.take() { c.cancel(); }
                        self.disconnect_active(now_ms(), "Kronos Flight is closing").await;
                        self.flush_positions().await;
                        let ok = self.uploader.drain(Duration::from_secs(15)).await;
                        if !ok { self.log("Some uploads are still waiting; they continue next time you open Kronos Flight."); }
                        let _ = done.send(ok);
                        return;
                    }
                },
                Some(m) = sim_rx.recv() => self.on_sim(m, &sim_tx).await,
                Some(n) = self.notices.recv() => self.on_notice(n),
                _ = live_tick.tick() => self.push_live().await,
                _ = pos_tick.tick() => self.flush_positions().await,
                _ = status_tick.tick() => self.publish().await,
                _ = si_tick.tick(), if self.active_sim.is_some_and(|s| s != SimName::Replay) => {
                    self.say_intentions = crate::sayintentions::probe(&si_http).await;
                }
            }
        }
    }

    async fn disconnect_active(&mut self, time: i64, reason: &str) {
        if self.active_sim.take().is_some() {
            self.log(format!("Disconnected: {reason}"));
        }
        self.ai_traffic.clear();
        self.ai_traffic_at = None;
        self.say_intentions = None;
        self.sim_description = None;
        let out = self.recorder.finish(time);
        self.handle_outputs(out).await;
    }

    /// The simulator went away mid-flight: keep the flight, wait for it to come back.
    async fn pause_active(&mut self, reason: &str) {
        self.active_sim = None;
        self.ai_traffic.clear();
        self.ai_traffic_at = None;
        self.say_intentions = None;
        self.sim_description = None;
        self.flush_positions().await;
        if let Some(f) = self.flight.as_mut() {
            f.paused_at = Some(now_ms());
        }
        self.log(format!("Disconnected: {reason}. Flight paused: load it again in the simulator and it carries on."));
    }

    async fn on_sim(&mut self, m: SimMessage, sim_tx: &mpsc::Sender<SimMessage>) {
        match m {
            SimMessage::Connected { sim, description } => {
                if self.active_sim.is_none() || self.active_sim == Some(sim) {
                    self.active_sim = Some(sim);
                    self.log(format!("Connected: {description}"));
                    self.sim_description = Some(description);
                }
            }
            SimMessage::Disconnected { sim, reason } => {
                if self.active_sim == Some(sim) {
                    if self.settings.pause_on_disconnect && sim != SimName::Replay && self.recorder.is_tracking() {
                        self.pause_active(&reason).await;
                    } else {
                        self.disconnect_active(now_ms(), &reason).await;
                    }
                    self.aircraft = None;
                    if sim == SimName::Replay {
                        self.demo_cancel = None;
                        self.spawn_sims(sim_tx); // back to listening for real sims
                    }
                }
            }
            SimMessage::Aircraft { sim, info } => {
                if self.active_sim != Some(sim) {
                    return;
                }
                let changed = self.aircraft.as_ref().map(|a| &a.title) != Some(&info.title);
                if changed {
                    self.log(format!("Aircraft: {}", info.title));
                    if let Some(f) = &self.flight {
                        self.uploader
                            .push(Op::UpdateFlight {
                                id: f.id,
                                row: json!({ "aircraft_title": info.title, "aircraft_icao": info.icao }),
                                live: false,
                                arrival_lookup: None,
                            })
                            .await;
                    }
                }
                self.aircraft = Some(info);
            }
            SimMessage::Traffic { sim, aircraft } => {
                if self.active_sim == Some(sim) {
                    self.ai_traffic = aircraft;
                    self.ai_traffic_at = Some(now_ms());
                }
            }
            SimMessage::Sample { sim, sample } => {
                if self.active_sim.is_none() {
                    self.active_sim = Some(sim);
                }
                if self.active_sim != Some(sim) {
                    return;
                }
                let _ = self.samples.send((sim, sample.clone()));
                if self.flight.as_mut().and_then(|f| f.paused_at.take()).is_some() {
                    self.log("Simulator back: the paused flight carries on (it ends by itself if you are somewhere else now).");
                }
                let out = self.recorder.update(sample.clone());
                self.handle_outputs(out).await;
                // Start pressed before the simulator ran: start now that it does, once
                // the aircraft is known (its registration goes on the flight), or
                // after 15 s of data from a simulator that does not say.
                if let Some(since) = self.start_waiting {
                    if self.recorder.is_tracking() {
                        self.start_waiting = None;
                    } else if self.aircraft.is_some() || now_ms() - since > 15_000 {
                        let out = self.recorder.start_now();
                        if !out.is_empty() {
                            self.start_waiting = None;
                            self.handle_outputs(out).await;
                            self.log("Flight started: your simulator is running.");
                            self.publish().await;
                        }
                    }
                }
                if let Some(f) = self.flight.as_mut() {
                    f.summary = self.recorder.summary().cloned();
                    f.sample = Some(sample);
                    self.live_dirty = true;
                }
            }
        }
    }

    async fn handle_outputs(&mut self, out: Vec<RecorderOutput>) {
        for o in out {
            match o {
                RecorderOutput::Started(summary, sample) => {
                    let id = Uuid::new_v4();
                    let a = self.aircraft.clone().unwrap_or_default();
                    let row = json!({
                        "sim": self.active_sim.map(|s| s.as_str()).unwrap_or("other"),
                        "is_public": self.settings.public_flights,
                        "aircraft_title": (!a.title.is_empty()).then(|| a.title.chars().take(128).collect::<String>()),
                        "aircraft_icao": a.icao,
                        "callsign": a.callsign,
                        "started_at": iso(Some(summary.started_at)),
                        "phase": summary.phase.as_str(),
                        "latitude": sample.latitude,
                        "longitude": sample.longitude,
                    });
                    self.uploader
                        .push(Op::CreateFlight {
                            id,
                            row,
                            start: [sample.longitude, sample.latitude],
                            simbrief_username: self.settings.simbrief_username.clone().filter(|s| !s.is_empty()),
                            plan: self.armed_plan.take(),
                        })
                        .await;
                    self.positions.clear();
                    self.flight = Some(CurrentFlight { id, summary: Some(summary), sample: Some(sample), ..Default::default() });
                    self.last_flight = None;
                    self.log("Flight started.");
                }
                RecorderOutput::Event(e) => {
                    let Some(f) = &self.flight else { continue };
                    match e.kind {
                        FlightEventType::Takeoff => self.log("Takeoff."),
                        FlightEventType::Touchdown => self.log(format!(
                            "Touchdown: {} fpm, {} G ({}).",
                            e.data["verticalSpeedFpm"], e.data["gForce"], e.data["rating"].as_str().unwrap_or("")
                        )),
                        FlightEventType::Bounce => self.log("Bounce."),
                        FlightEventType::GoAround => self.log("Go-around."),
                        _ => {}
                    }
                    if matches!(e.kind, FlightEventType::Phase | FlightEventType::Touchdown | FlightEventType::Takeoff) {
                        self.live_dirty = true;
                    }
                    let row = json!({
                        "flight_id": f.id,
                        "occurred_at": iso(Some(e.time)),
                        "type": e.kind,
                        "data": e.data,
                        "latitude": e.latitude,
                        "longitude": e.longitude,
                    });
                    self.uploader.push(Op::Insert { table: "flight_events".into(), rows: row }).await;
                }
                RecorderOutput::Position(s, phase) => {
                    let Some(f) = &self.flight else { continue };
                    self.positions.push(json!({
                        "flight_id": f.id,
                        "recorded_at": iso(Some(s.time)),
                        "latitude": s.latitude,
                        "longitude": s.longitude,
                        "altitude_ft": s.altitude_ft.round() as i64,
                        "altitude_agl_ft": s.altitude_agl_ft.round() as i64,
                        "ground_speed_kt": (s.ground_speed_kt * 10.0).round() / 10.0,
                        "indicated_airspeed_kt": (s.indicated_airspeed_kt * 10.0).round() / 10.0,
                        "vertical_speed_fpm": s.vertical_speed_fpm.round() as i64,
                        "heading_deg": (s.heading_deg * 10.0).round() / 10.0,
                        "on_ground": s.on_ground,
                        "phase": phase.as_str(),
                    }));
                }
                RecorderOutput::Ended(summary) => {
                    self.flush_positions().await;
                    let Some(mut f) = self.flight.take() else { continue };
                    let last = self.recorder.last_sample().cloned();
                    let arrival_lookup = summary.landing_at.and(last.as_ref().map(|s| [s.longitude, s.latitude]));
                    self.uploader
                        .push(Op::UpdateFlight { id: f.id, row: summary_row(&summary), live: false, arrival_lookup })
                        .await;
                    self.log(match summary.landing_rate_fpm {
                        Some(r) => format!("Flight {}: {:.0} nm, landing {r} fpm.", summary.status.as_str(), summary.distance_nm),
                        None => format!("Flight {}: {:.0} nm.", summary.status.as_str(), summary.distance_nm),
                    });
                    f.summary = Some(summary);
                    self.last_flight = Some(f);
                }
            }
        }
    }

    async fn push_live(&mut self) {
        if !self.live_dirty {
            return;
        }
        self.live_dirty = false;
        let Some(f) = &self.flight else { return };
        let (Some(s), Some(sample)) = (&f.summary, &f.sample) else { return };
        let mut row = summary_row(s);
        row["latitude"] = json!(sample.latitude);
        row["longitude"] = json!(sample.longitude);
        row["altitude_ft"] = json!(sample.altitude_ft.round() as i64);
        row["heading_deg"] = json!(sample.heading_deg.round());
        row["ground_speed_kt"] = json!(sample.ground_speed_kt.round());
        row["vertical_speed_fpm"] = json!(sample.vertical_speed_fpm.round() as i64);
        self.uploader.push(Op::UpdateFlight { id: f.id, row, live: true, arrival_lookup: None }).await;
    }

    async fn flush_positions(&mut self) {
        if self.positions.is_empty() {
            return;
        }
        let rows = Value::Array(std::mem::take(&mut self.positions));
        self.uploader.push(Op::Insert { table: "flight_positions".into(), rows }).await;
    }

    fn target(&mut self, id: Uuid) -> Option<&mut CurrentFlight> {
        if self.flight.as_ref().is_some_and(|f| f.id == id) {
            self.flight.as_mut()
        } else {
            self.last_flight.as_mut().filter(|f| f.id == id)
        }
    }

    /// A plan the pilot imported: onto the flight in progress, or kept for the next one.
    async fn import_plan(&mut self, plan: FlightPlan) -> PlanImport {
        let Some(id) = self.flight.as_ref().map(|f| f.id) else {
            self.log(format!("Flight plan {} → {} ready for your next flight.", plan.origin, plan.destination));
            self.armed_plan = Some(plan);
            return PlanImport::Armed;
        };
        let mut row = json!({});
        crate::uploader::apply_plan(&mut row, &plan);
        self.log(format!("Flight plan {} → {} attached to this flight.", plan.origin, plan.destination));
        if let Some(f) = self.flight.as_mut() {
            f.plan = Some(plan);
        }
        self.uploader.push(Op::UpdateFlight { id, row, live: false, arrival_lookup: None }).await;
        PlanImport::Attached
    }

    fn on_notice(&mut self, n: UploadNotice) {
        match n {
            UploadNotice::Departure { flight_id, icao } => {
                if let Some(f) = self.target(flight_id) {
                    f.departure = icao;
                }
            }
            UploadNotice::Plan { flight_id, plan } => {
                self.log(format!("SimBrief plan {} → {} attached.", plan.origin, plan.destination));
                if let Some(f) = self.target(flight_id) {
                    f.plan = Some(plan);
                }
            }
            UploadNotice::Arrival { flight_id, icao } => {
                if let Some(f) = self.target(flight_id) {
                    f.arrival = icao;
                }
            }
            UploadNotice::Log(m) => self.log(m),
        }
    }

    async fn publish(&mut self) {
        let pending = self.uploader.pending().await;
        let signed_in = self.auth.get().await.is_some();
        let status = TrackerStatus {
            sim: self.active_sim,
            sim_description: self.sim_description.clone(),
            aircraft: self.aircraft.clone(),
            sample: self.recorder.last_sample().cloned().filter(|_| self.active_sim.is_some()),
            flight: self.flight.clone(),
            last_flight: self.last_flight.clone(),
            pending_uploads: pending,
            signed_in,
            demo_running: self.demo_cancel.is_some(),
            ai_traffic: self.ai_traffic.clone(),
            ai_traffic_at: self.ai_traffic_at,
            armed_plan: self.armed_plan.clone(),
            say_intentions: self.say_intentions.clone(),
            start_waiting: self.start_waiting.is_some(),
        };
        let _ = self.status.send(status);
    }
}
