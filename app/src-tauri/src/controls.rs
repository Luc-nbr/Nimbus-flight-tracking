//! The pilot's controls for the window. All of the work is in
//! `nimbus_core::controls`; this only passes it on.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use nimbus_core::controls::msfs_profiles::{self, Found};
use nimbus_core::controls::output::Targets;
use nimbus_core::controls::presets::{self, Usual};
use nimbus_core::controls::runtime::{Controls, PanelState, Stage, State as ControlsState};
use nimbus_core::controls::script::{self, Mistake};
use nimbus_core::controls::values::{self, Family, Named, Source};
use nimbus_core::controls::{functions, ports, Action, Config, Function, Input};
use nimbus_core::simconnect::msfs::MsfsOptions;
use nimbus_core::tracker::TrackerStatus;
use tauri::{AppHandle, Emitter, Manager, State};

/// Not open to pilots yet. While this is on, nothing reads the devices or does
/// anything for a button, and what a pilot saved stays as it is. The window has
/// the same switch (CONTROLS_LOCKED in src/shell/places.ts).
pub const LOCKED: bool = true;

pub fn setup(app: &AppHandle, data_dir: &Path, settings: PathBuf, status: tokio::sync::watch::Receiver<TrackerStatus>) -> Arc<Controls> {
    // Locked: a file that is not there, so an empty list; controls.json is left alone.
    let path = data_dir.join(if LOCKED { "controls.locked.json" } else { "controls.json" });
    // Asked again each time, so another address counts without a restart.
    let targets = Arc::new(move || {
        let s = crate::load_settings(&settings);
        Targets { msfs: MsfsOptions { host: (!s.msfs_host.is_empty()).then_some(s.msfs_host), port: Some(s.msfs_port) }, xplane: (s.xplane_host, s.xplane_port) }
    });
    let controls = Arc::new(tauri::async_runtime::block_on(async move { Controls::start(path, status, targets) }));
    let mut notices = controls.subscribe();
    app.manage(controls.clone());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        use tokio::sync::broadcast::error::RecvError;
        loop {
            match notices.recv().await {
                Ok(n) => drop(app.emit("controls", n)),
                Err(RecvError::Lagged(_)) => {}
                Err(RecvError::Closed) => return,
            }
        }
    });
    controls
}

type Shared<'a> = State<'a, Arc<Controls>>;

#[tauri::command]
pub fn controls_state(controls: Shared<'_>) -> ControlsState {
    controls.state()
}

#[tauri::command]
pub fn controls_functions() -> &'static [Function] {
    functions()
}

#[tauri::command]
pub async fn controls_save(controls: Shared<'_>, config: Config) -> Result<Config, String> {
    if LOCKED {
        return Err("The controls are not available yet.".into());
    }
    controls.save(config)
}

#[tauri::command]
pub fn controls_stage(controls: Shared<'_>, stage: Stage) {
    if !LOCKED {
        controls.stage(stage);
    }
}

#[tauri::command]
pub fn controls_test(controls: Shared<'_>, action: Action, value: Option<f64>) {
    if !LOCKED {
        controls.test(action, value);
    }
}

/// The controls in the cockpit of the current aircraft.
#[tauri::command]
pub async fn controls_inputs(controls: Shared<'_>) -> Result<Vec<String>, String> {
    controls.inputs().await
}

/// What MSFS itself does with every button.
#[tauri::command]
pub async fn controls_msfs() -> Result<Found, String> {
    tauri::async_runtime::spawn_blocking(msfs_profiles::find).await.map_err(|e| e.to_string())
}

/// Everything that a condition, a light or a text can look at.
#[tauri::command]
pub fn controls_values() -> &'static [Named] {
    values::values()
}

/// What these are now; keep asking for as long as they are on the screen.
#[tauri::command]
pub fn controls_look(controls: Shared<'_>, sources: Vec<Source>) -> Vec<Option<f64>> {
    controls.look(&sources)
}

#[tauri::command]
pub fn controls_press(controls: Shared<'_>, input: Input, down: bool) {
    if !LOCKED {
        controls.press(input, down);
    }
}

#[tauri::command]
pub fn controls_sync(controls: Shared<'_>) {
    controls.sync();
}

/// The sound file of one of the pilot's buttons.
#[tauri::command]
pub async fn controls_sound(controls: Shared<'_>, file: String) -> Result<tauri::ipc::Response, String> {
    controls.sound(&file).map(tauri::ipc::Response::new)
}

/// The first mistake in a script, if there is one.
#[tauri::command]
pub fn controls_script(text: String) -> Option<Mistake> {
    script::compile(&text).err()
}

/// What the buttons of a panel usually do, in this kind of aircraft.
#[tauri::command]
pub fn controls_usual(device: String, family: Option<Family>) -> Vec<Usual> {
    presets::usual(&device, family)
}

#[tauri::command]
pub async fn controls_panels(controls: Shared<'_>) -> Result<(Vec<PanelState>, bool), String> {
    Ok(controls.panels())
}

/// The serial ports, for a board of the pilot's own.
#[tauri::command]
pub async fn controls_ports() -> Vec<String> {
    ports::serial_ports()
}
