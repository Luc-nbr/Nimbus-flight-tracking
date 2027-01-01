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

use crate::recorder::{FlightRecorder, FlightStatus, FlightSummary, RecorderOutput};
use crate::saved_flight::{SavedFlight, SavedFlightFile};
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
    /// when the same flight is loaded again within `resume_minutes`.
    pub pause_on_disconnect: bool,
    /// Kronos Flight itself closed or crashed mid-flight: opened again within this
    /// many minutes (at most [`MAX_RESUME_MINUTES`]) the flight carries on; 0 = never.
    pub resume_minutes: u32,
    /// Take a flight that ended without a landing out of the logbook.
    pub delete_unfinished: bool,
}

/// Longest time a flight waits for Kronos Flight or the simulator to come back.
/// (The server closes flights it has not heard of for 30 minutes.)
pub const MAX_RESUME_MINUTES: u32 = 15;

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
            resume_minutes: MAX_RESUME_MINUTES,
            delete_unfinished: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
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
    /// Taken over from an earlier run of the app, which closed or crashed mid-flight.
    #[serde(default)]
    pub restored: bool,
    /// Paused: until when (Unix ms) the flight waits for the simulator.
    #[serde(default)]
    pub waits_until: Option<i64>,
    /// Ended because Kronos Flight or the simulator stayed away for too long.
    #[serde(default)]
    pub ended_while_away: bool,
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
    /// The pilot wants this flight kept out of the logbook.
    pub unrecorded: bool,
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
    HoldRecording(bool),
    EndFlight(oneshot::Sender<Result<(), String>>),
    Pause(bool, oneshot::Sender<Result<(), String>>),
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
        let saved_flight = data_dir.as_ref().map(|d| SavedFlightFile::new(d));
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
            msfs_pause: None,
            demo_cancel: None,
            ai_traffic: Vec::new(),
            ai_traffic_at: None,
            say_intentions: None,
            armed_plan: None,
            start_waiting: None,
            unrecorded: false,
            saved_flight,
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

    /// Do not record what is flown from here: no flight starts by itself until the
    /// pilot starts one or the simulator closes.
    pub async fn hold_recording(&self, on: bool) {
        let _ = self.cmd.send(Command::HoldRecording(on)).await;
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

    /// Pause the simulator where it is (the active pause in MSFS), or let it fly on.
    /// The status says so once the simulator did it.
    pub async fn set_paused(&self, on: bool) -> Result<(), String> {
        let (tx, rx) = oneshot::channel();
        self.cmd.send(Command::Pause(on, tx)).await.map_err(|_| "The tracker is not running.".to_string())?;
        rx.await.unwrap_or_else(|_| Err("The tracker is not running.".into()))
    }

    /// The app closes: keep the flight in progress for the next run (or end it, when
    /// that is switched off) and wait (up to 15 s) for uploads to finish.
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
    /// Turns the active pause of MSFS on and off.
    msfs_pause: Option<mpsc::UnboundedSender<bool>>,
    demo_cancel: Option<CancellationToken>,
    ai_traffic: Vec<AiAircraft>,
    ai_traffic_at: Option<i64>,
    say_intentions: Option<crate::sayintentions::SayIntentionsState>,
    armed_plan: Option<FlightPlan>,
    /// Start pressed before the simulator sent data: when (Unix ms), so the
    /// flight starts once the aircraft is known (or after a few seconds of data).
    start_waiting: Option<i64>,
    /// Flying without the logbook, see [`Tracker::hold_recording`].
    unrecorded: bool,
    /// The flight in progress on disk, for when the app closes or crashes.
    saved_flight: Option<SavedFlightFile>,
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
        "paused_seconds": (s.paused_ms as f64 / 1000.0).round() as i64,
        "paused_air_seconds": (s.paused_air_ms as f64 / 1000.0).round() as i64,
        "paused_since": iso(s.pause_started_at),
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
            let (pause_tx, pause_rx) = mpsc::unbounded_channel();
            self.msfs_pause = Some(pause_tx);
            let s = &self.settings;
            let opts = MsfsOptions {
                host: (!s.msfs_host.is_empty()).then(|| s.msfs_host.clone()),
                port: Some(s.msfs_port),
            };
            tokio::spawn(simconnect::run(opts, tx.clone(), pause_rx, self.sims_cancel.clone()));
        }
    }

    async fn run(mut self, mut cmd: mpsc::Receiver<Command>) {
        let (sim_tx, mut sim_rx) = mpsc::channel::<SimMessage>(1024);
        self.uploader.set_backend(self.backend.clone().map(Backend::new)).await;
        self.restore_flight().await;
        self.spawn_sims(&sim_tx);
        let mut save_tick = tokio::time::interval(Duration::from_secs(5));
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
                        self.hold_recording(self.unrecorded);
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
                    Command::HoldRecording(on) => {
                        self.hold_recording(on);
                        if on {
                            self.start_waiting = None;
                            self.log("This flight is not recorded.");
                        }
                        self.publish().await;
                    }
                    Command::StartFlight(reply) => {
                        self.hold_recording(false);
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
                    Command::Pause(on, reply) => {
                        let _ = reply.send(self.set_paused(on).await);
                    }
                    Command::Shutdown(done) => {
                        self.sims_cancel.cancel();
                        if let Some(c) = self.demo_cancel.take() { c.cancel(); }
                        if !self.keep_for_next_run().await {
                            self.disconnect_active(now_ms(), "Kronos Flight is closing").await;
                        }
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
                _ = save_tick.tick() => {
                    // Paused: saved when that happened, and nothing changes while it waits.
                    if self.flight.as_ref().is_some_and(|f| f.paused_at.is_none()) {
                        self.save_flight().await;
                    } else {
                        self.end_when_waited_too_long().await;
                    }
                }
                _ = si_tick.tick(), if self.active_sim.is_some_and(|s| s != SimName::Replay) => {
                    self.say_intentions = crate::sayintentions::probe(&si_http).await;
                }
            }
        }
    }

    async fn set_paused(&mut self, on: bool) -> Result<(), String> {
        let done = match self.active_sim {
            None => return Err("The simulator is not running.".into()),
            Some(SimName::Replay) => return Err("The demo flight cannot be paused.".into()),
            Some(SimName::Msfs) => self.msfs_pause.as_ref().is_some_and(|p| p.send(on).is_ok()),
            Some(SimName::Xplane) => xplane::set_paused(&self.settings.xplane_host, self.settings.xplane_port, on).await.is_ok(),
        };
        if !done {
            return Err("The simulator does not listen.".into());
        }
        self.log(if on { "Asked the simulator to pause." } else { "Asked the simulator to fly on." });
        Ok(())
    }

    /// The pause as the recorder has it now, in the flight that is shown and sent.
    fn show_pause(&mut self) {
        if let (Some(f), Some(s)) = (self.flight.as_mut(), self.recorder.summary()) {
            let was = f.summary.as_ref().and_then(|x| x.pause_started_at);
            f.summary = Some(s.clone());
            self.live_dirty = true;
            let is = s.pause_started_at;
            if was.is_some() != is.is_some() {
                self.log(if is.is_some() { "Paused: the flight time stands still." } else { "No longer paused." });
            }
        }
    }

    fn hold_recording(&mut self, on: bool) {
        self.unrecorded = on;
        self.recorder.set_auto_start(self.settings.auto_start && !on);
    }

    async fn disconnect_active(&mut self, time: i64, reason: &str) {
        if self.active_sim.take().is_some() {
            self.log(format!("Disconnected: {reason}"));
            self.hold_recording(false);
        }
        self.ai_traffic.clear();
        self.ai_traffic_at = None;
        self.say_intentions = None;
        self.sim_description = None;
        let out = self.recorder.finish(time);
        self.handle_outputs(out).await;
    }

    /// Save the flight in progress, so the next run can carry it on after a crash.
    /// Returns false when there is nothing to save (or nowhere to save it).
    async fn save_flight(&self) -> bool {
        if self.active_sim == Some(SimName::Replay) {
            return false;
        }
        let (Some(file), Some(flight), Some(recorder)) = (&self.saved_flight, &self.flight, self.recorder.snapshot()) else { return false };
        file.write(&SavedFlight {
            seen_at: flight.paused_at.unwrap_or_else(now_ms),
            aircraft: self.aircraft.clone(),
            flight: flight.clone(),
            recorder,
            positions: self.positions.clone(),
        })
        .await
    }

    /// The app closes mid-flight (quit, or restarting for an update): leave the flight
    /// as it is. Returns false when it should end now.
    async fn keep_for_next_run(&mut self) -> bool {
        let parked = self.recorder.summary().is_some_and(|s| s.phase == FlightPhase::Arrived);
        if self.settings.resume_minutes == 0 || parked {
            return false;
        }
        self.push_live().await;
        self.flush_positions().await;
        if !self.save_flight().await {
            return false;
        }
        self.log(format!("Kronos Flight is closing: the flight carries on when you open it again within {} minutes.", self.resume_minutes()));
        true
    }

    fn resume_minutes(&self) -> u32 {
        self.settings.resume_minutes.min(MAX_RESUME_MINUTES)
    }

    /// From now on: how long a flight waits for the simulator (with waiting for
    /// Kronos Flight switched off, still the longest time).
    fn wait_for_sim_until(&self) -> i64 {
        let minutes = if self.resume_minutes() == 0 { MAX_RESUME_MINUTES } else { self.resume_minutes() };
        now_ms() + i64::from(minutes) * 60_000
    }

    /// Paused, and the simulator did not come back in time: end the flight where it was.
    async fn end_when_waited_too_long(&mut self) {
        // A connected simulator is still loading, or paused: the pilot is there.
        if self.active_sim.is_some() {
            return;
        }
        let Some(f) = self.flight.as_mut() else { return };
        let (Some(paused_at), Some(until)) = (f.paused_at, f.waits_until) else { return };
        if now_ms() < until {
            return;
        }
        f.ended_while_away = true;
        self.log("The simulator did not come back in time: the flight ends where it was last tracked.");
        self.aircraft = None;
        let out = self.recorder.finish(paused_at);
        self.handle_outputs(out).await;
        self.publish().await;
    }

    /// The last run stopped mid-flight: carry that flight on, or end it at the last
    /// moment it was tracked when that is too long ago.
    async fn restore_flight(&mut self) {
        let Some(file) = &self.saved_flight else { return };
        let Some(saved) = file.read().await else { return };
        let away_ms = (now_ms() - saved.seen_at).max(0);
        let away_min = (away_ms + 30_000) / 60_000;
        self.recorder.restore(saved.recorder);
        self.positions = saved.positions;
        self.flight = Some(CurrentFlight { paused_at: Some(saved.seen_at), restored: true, ..saved.flight });
        if self.resume_minutes() == 0 || away_ms > i64::from(self.resume_minutes()) * 60_000 {
            self.log(format!("Kronos Flight was closed for {away_min} min during a flight: the flight ends where it was last tracked."));
            if let Some(f) = self.flight.as_mut() {
                f.ended_while_away = true;
            }
            let out = self.recorder.finish(saved.seen_at);
            self.handle_outputs(out).await;
        } else {
            self.aircraft = saved.aircraft;
            // The pilot is back: from here the usual time to get the simulator going.
            let until = self.wait_for_sim_until();
            if let Some(f) = self.flight.as_mut() {
                f.waits_until = Some(until);
            }
            self.log(format!("Kronos Flight was closed for {away_min} min during a flight: waiting for the simulator to carry it on."));
        }
        self.publish().await;
    }

    /// The simulator went away mid-flight: keep the flight, wait for it to come back.
    async fn pause_active(&mut self, reason: &str) {
        self.active_sim = None;
        self.ai_traffic.clear();
        self.ai_traffic_at = None;
        self.say_intentions = None;
        self.sim_description = None;
        self.flush_positions().await;
        let until = self.wait_for_sim_until();
        if let Some(f) = self.flight.as_mut() {
            f.paused_at.get_or_insert(now_ms());
            f.waits_until = Some(until);
        }
        self.recorder.interrupt();
        self.save_flight().await;
        let minutes = (until - now_ms() + 30_000) / 60_000;
        self.log(format!("Disconnected: {reason}. Flight paused: load it again in the simulator within {minutes} minutes and it carries on."));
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
            SimMessage::Paused { sim, since } => {
                if self.active_sim == Some(sim) && self.recorder.is_tracking() && !self.recorder.is_interrupted() {
                    self.recorder.set_paused(since, now_ms());
                    self.show_pause();
                    self.publish().await;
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
                let out = self.recorder.update(sample.clone());
                self.handle_outputs(out).await;
                if self.recorder.is_interrupted() {
                    return; // still loading, in the menu or paused: not back in the flight yet
                }
                if let Some(since) = self.flight.as_mut().and_then(|f| f.paused_at.take()) {
                    let untracked = |s: Option<&FlightSummary>| s.map_or(0, |s| s.untracked_ms);
                    let counted = untracked(self.recorder.summary()) > untracked(self.flight.as_ref().and_then(|f| f.summary.as_ref()));
                    if let Some(f) = self.flight.as_mut() {
                        f.waits_until = None;
                    }
                    let minutes = (sample.time - since + 30_000) / 60_000;
                    self.log(format!("Back in the flight: it carries on, with the {minutes} min in between {}.", if counted { "counted" } else { "left out, it was paused" }));
                }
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
                self.show_pause();
                if let Some(f) = self.flight.as_mut() {
                    f.sample = Some(sample);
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
                    self.save_flight().await;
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
                    if self.settings.delete_unfinished && summary.status == FlightStatus::Aborted {
                        // After everything else of this flight in the queue.
                        self.uploader.push(Op::DeleteFlight { id: f.id }).await;
                        self.log("Not finished, so it is deleted from your logbook, as you chose in Settings.");
                        self.last_flight = None;
                    } else {
                        f.summary = Some(summary);
                        self.last_flight = Some(f);
                    }
                    if let Some(file) = &self.saved_flight {
                        file.remove().await;
                    }
                }
            }
        }
    }

    async fn push_live(&mut self) {
        // Paused nothing changes, but the flight is still there.
        if !self.live_dirty && !(self.recorder.is_paused() && self.active_sim.is_some()) {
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
        self.save_flight().await;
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
            unrecorded: self.unrecorded,
        };
        let _ = self.status.send(status);
    }
}
