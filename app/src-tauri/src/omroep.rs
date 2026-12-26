//! Omroep: cabin announcements. Follows the tracker's samples, decides when an
//! announcement is due (omroep_core::PhaseEngine) and tells the window, which
//! plays it through the PA sound. Also keeps the sound library and settings in
//! `<app data>/omroep/` and passes joystick buttons on.
//!
//! Events: `omroep://trigger` (an announcement is due), `omroep://telemetry`
//! (cabin phase, four times a second), `omroep://joy-devices`,
//! `omroep://joy-button` and `omroep://remote` (a Stream Deck key).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use nimbus_core::tracker::{Tracker, TrackerStatus};
use nimbus_core::{SimName, SimSample};
use tokio::sync::broadcast;
use omroep_core::joystick::{self, Device, JoyEvent, Joysticks};
use omroep_core::{PhaseEngine, Telemetry};
use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

/// Identifier of the stand-alone Omroep app; its data is copied over once.
const LEGACY_IDENTIFIER: &str = "nl.omroep.cabinpa";
const ALLOWED_EXT: &[&str] = &["mp3", "wav", "ogg", "oga", "opus", "webm", "m4a", "flac"];

pub struct Omroep {
    dir: PathBuf,
    engine: Mutex<PhaseEngine>,
    joysticks: Joysticks,
    /// The window's last PA state, for the Stream Deck (None until the PA started).
    remote: Mutex<Option<serde_json::Value>>,
}

/// The Stream Deck's way to the PA: commands become `omroep://remote` events
/// for the window, and the window's reported state is read back.
pub fn bridge(app: &AppHandle) -> nimbus_core::local_api::PaBridge {
    let send_app = app.clone();
    let state_app = app.clone();
    nimbus_core::local_api::PaBridge {
        send: std::sync::Arc::new(move |command| {
            let _ = send_app.emit("omroep://remote", command);
        }),
        state: std::sync::Arc::new(move || state_app.try_state::<Omroep>().and_then(|o| o.remote.lock().unwrap_or_else(|e| e.into_inner()).clone())),
    }
}

#[derive(Clone, Serialize)]
struct Trigger {
    phase: &'static str,
}

#[derive(Clone, Serialize)]
struct TelemetryEvent {
    /// Cabin phase key ("gate", "climb", …).
    key: &'static str,
    t: Telemetry,
}

impl Omroep {
    fn sounds(&self) -> Result<PathBuf, String> {
        let dir = self.dir.join("sounds");
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Ok(dir)
    }
}

/// Copy the stand-alone app's settings and sounds, once, when there is nothing here yet.
fn migrate(dir: &Path, data_dir: &Path) {
    let Some(legacy) = data_dir.parent().map(|p| p.join(LEGACY_IDENTIFIER)) else { return };
    if dir.join("config.json").exists() || !legacy.join("config.json").exists() {
        return;
    }
    let _ = fs::create_dir_all(dir.join("sounds"));
    let _ = fs::copy(legacy.join("config.json"), dir.join("config.json"));
    if let Ok(entries) = fs::read_dir(legacy.join("sounds")) {
        for e in entries.flatten() {
            if e.path().is_file() {
                let _ = fs::copy(e.path(), dir.join("sounds").join(e.file_name()));
            }
        }
    }
}

/// Create the state, copy old data, start the joystick reader and follow the tracker.
pub fn setup(app: &AppHandle, data_dir: &Path, tracker: &Tracker) {
    let dir = data_dir.join("omroep");
    let _ = fs::create_dir_all(dir.join("sounds"));
    migrate(&dir, data_dir);

    let handle = app.clone();
    let joysticks = joystick::spawn(move |event| {
        let _ = match event {
            JoyEvent::Devices(list) => handle.emit("omroep://joy-devices", list),
            JoyEvent::Button(b) => handle.emit("omroep://joy-button", b),
        };
    });
    app.manage(Omroep { dir, engine: Mutex::new(PhaseEngine::default()), joysticks, remote: Mutex::new(None) });
    follow(app.clone(), tracker.watch_status(), tracker.subscribe_samples());
}

/// Feed every sample to the phase engine and send the announcements that are due.
fn follow(app: AppHandle, mut status: tokio::sync::watch::Receiver<TrackerStatus>, mut samples: broadcast::Receiver<(SimName, SimSample)>) {
    tauri::async_runtime::spawn(async move {
        let mut last_time: Option<i64> = None;
        let mut last_sim: Option<SimName> = None;
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        loop {
            let (sim, sample) = tokio::select! {
                changed = status.changed() => {
                    if changed.is_err() {
                        break;
                    }
                    let sim = status.borrow_and_update().sim;
                    if sim.is_none() && last_sim.is_some() {
                        // Disconnected: the next connection starts without edges against this one.
                        app.state::<Omroep>().engine.lock().unwrap_or_else(|e| e.into_inner()).forget_sample();
                        last_sim = None;
                        last_time = None;
                    }
                    continue;
                }
                got = samples.recv() => match got {
                    Ok(pair) => pair,
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                },
            };
            let state = app.state::<Omroep>();
            if Some(sim) != last_sim {
                // A new connection: no edges against the old one; a demo flight starts afresh.
                let mut engine = state.engine.lock().unwrap_or_else(|e| e.into_inner());
                if sim == SimName::Replay {
                    engine.reset();
                } else {
                    engine.forget_sample();
                    if let Some(f) = status.borrow().flight.as_ref().filter(|f| f.restored) {
                        engine.rejoin(f.summary.as_ref().is_some_and(|s| s.landing_at.is_some()));
                    }
                }
                last_sim = Some(sim);
                last_time = None;
            }
            if sample.paused || last_time == Some(sample.time) {
                continue;
            }
            // Simulated time between samples (the demo runs faster than real time).
            let dt = last_time.map_or(0.0, |t| ((sample.time - t) as f64 / 1000.0).clamp(0.0, 10.0));
            last_time = Some(sample.time);
            let t = omroep_core::telemetry(&sample);
            let (due, key) = {
                let mut engine = state.engine.lock().unwrap_or_else(|e| e.into_inner());
                (engine.update(&t, dt), engine.phase.key())
            };
            for phase in due {
                let _ = app.emit("omroep://trigger", Trigger { phase });
            }
            if last_emit.elapsed() >= Duration::from_millis(250) {
                last_emit = Instant::now();
                let _ = app.emit("omroep://telemetry", TelemetryEvent { key, t });
            }
        }
    });
}

/// Only plain file names this module made itself (no paths).
fn safe_file(name: &str) -> Result<&str, String> {
    let ok = !name.is_empty() && name.len() < 80 && !name.contains("..") && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-');
    if ok {
        Ok(name)
    } else {
        Err("Invalid file name.".into())
    }
}

#[tauri::command]
pub fn omroep_load_config(state: State<'_, Omroep>) -> Result<Option<serde_json::Value>, String> {
    let path = state.dir.join("config.json");
    if !path.exists() {
        return Ok(None);
    }
    let text = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    Ok(serde_json::from_str(&text).ok())
}

#[tauri::command]
pub fn omroep_save_config(state: State<'_, Omroep>, config: serde_json::Value) -> Result<(), String> {
    fs::create_dir_all(&state.dir).map_err(|e| e.to_string())?;
    let tmp = state.dir.join("config.json.tmp");
    let bytes = serde_json::to_vec_pretty(&config).map_err(|e| e.to_string())?;
    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    fs::rename(&tmp, state.dir.join("config.json")).map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct Imported {
    id: String,
    file: String,
}

static COUNTER: AtomicU32 = AtomicU32::new(0);

/// The raw bytes of an uploaded or recorded sound; the extension comes in the `x-ext` header.
#[tauri::command]
pub fn omroep_import_sound(state: State<'_, Omroep>, request: Request<'_>) -> Result<Imported, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected audio data.".into());
    };
    if bytes.is_empty() {
        return Err("The file is empty.".into());
    }
    let ext = request.headers().get("x-ext").and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    if !ALLOWED_EXT.contains(&ext.as_str()) {
        return Err(format!(".{ext} files are not supported."));
    }
    let millis = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let id = format!("s{:x}{:02x}", millis, COUNTER.fetch_add(1, Ordering::Relaxed) % 256);
    let file = format!("{id}.{ext}");
    fs::write(state.sounds()?.join(&file), bytes).map_err(|e| e.to_string())?;
    Ok(Imported { id, file })
}

#[tauri::command]
pub async fn omroep_read_sound(state: State<'_, Omroep>, file: String) -> Result<Response, String> {
    let file = safe_file(&file)?;
    let bytes = fs::read(state.sounds()?.join(file)).map_err(|e| format!("Could not read {file}: {e}"))?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub fn omroep_delete_sound(state: State<'_, Omroep>, file: String) -> Result<(), String> {
    let path = state.sounds()?.join(safe_file(&file)?);
    if path.exists() {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Open the folder with the sound library.
#[tauri::command]
pub fn omroep_open_folder(app: AppHandle, state: State<'_, Omroep>) -> Result<(), String> {
    let dir = state.sounds()?;
    app.opener().open_path(dir.display().to_string(), None::<&str>).map_err(|e| e.to_string())
}

/// Forget which announcements have played: the next flight starts from the gate.
/// The window reports the PA's state (recording, live, playing, phases) for the Stream Deck.
#[tauri::command]
pub fn omroep_publish_state(state: State<'_, Omroep>, pa: serde_json::Value) {
    *state.remote.lock().unwrap_or_else(|e| e.into_inner()) = Some(pa);
}

#[tauri::command]
pub fn omroep_reset_flight(state: State<'_, Omroep>) {
    state.engine.lock().unwrap_or_else(|e| e.into_inner()).reset();
}

/// The cabin phase right now.
#[tauri::command]
pub fn omroep_phase(state: State<'_, Omroep>) -> &'static str {
    state.engine.lock().unwrap_or_else(|e| e.into_inner()).phase.key()
}

#[tauri::command]
pub fn omroep_joy_devices(state: State<'_, Omroep>) -> Vec<Device> {
    state.joysticks.devices()
}
