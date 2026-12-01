//! Tauri shell around the Kronos Flight tracker. The React UI signs the pilot in
//! (Supabase) and hands the session to the tracker; the tracker streams its
//! status back as events.

mod oauth;

use std::path::PathBuf;

use nimbus_core::screenshots;
use nimbus_core::supabase::{BackendConfig, Session};
use nimbus_core::tracker::{Tracker, TrackerSettings, TrackerStatus};
use tauri::{Emitter, Manager, RunEvent, State};
use tauri_plugin_dialog::DialogExt;

struct AppState {
    tracker: Tracker,
    settings_path: PathBuf,
}

fn load_settings(path: &PathBuf) -> TrackerSettings {
    std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

#[tauri::command]
fn tracker_status(state: State<'_, AppState>) -> TrackerStatus {
    state.tracker.status()
}

#[tauri::command]
async fn set_session(state: State<'_, AppState>, url: String, anon_key: String, access_token: String, user_id: String) -> Result<(), String> {
    state.tracker.set_backend(Some(BackendConfig { url, anon_key })).await;
    state
        .tracker
        .auth
        .set(Some(Session { access_token, user_id, refresh_token: None, expires_at: None }))
        .await;
    Ok(())
}

#[tauri::command]
async fn clear_session(state: State<'_, AppState>) -> Result<(), String> {
    state.tracker.auth.set(None).await;
    Ok(())
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> TrackerSettings {
    load_settings(&state.settings_path)
}

#[tauri::command]
async fn save_settings(state: State<'_, AppState>, settings: TrackerSettings) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(&settings).map_err(|e| e.to_string())?;
    if let Some(dir) = state.settings_path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&state.settings_path, bytes).map_err(|e| e.to_string())?;
    state.tracker.set_settings(settings).await;
    Ok(())
}

#[tauri::command]
async fn start_demo(state: State<'_, AppState>, speed: f64) -> Result<(), String> {
    state.tracker.start_demo(speed).await;
    Ok(())
}

#[tauri::command]
async fn stop_demo(state: State<'_, AppState>) -> Result<(), String> {
    state.tracker.stop_demo().await;
    Ok(())
}

/// Latest SimBrief plan for a user (fetched here: the SimBrief API has no CORS headers).
#[tauri::command]
async fn fetch_simbrief(username: String) -> Result<Option<nimbus_core::simbrief::FlightPlan>, String> {
    let http = reqwest_client();
    nimbus_core::simbrief::fetch_latest(&http, &username).await.map_err(|e| e.to_string())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SimbriefImport {
    plan: Option<nimbus_core::simbrief::FlightPlan>,
    /// "attached" to the flight in progress, or "armed" for the next one.
    result: Option<nimbus_core::tracker::PlanImport>,
}

/// Fetch the pilot's latest SimBrief plan and attach it to the flight in
/// progress, or keep it for the next flight.
#[tauri::command]
async fn import_simbrief(state: State<'_, AppState>, username: String) -> Result<SimbriefImport, String> {
    let http = reqwest_client();
    let plan = nimbus_core::simbrief::fetch_latest(&http, username.trim()).await.map_err(|e| e.to_string())?;
    let Some(plan) = plan else { return Ok(SimbriefImport { plan: None, result: None }) };
    let result = state.tracker.import_plan(plan.clone()).await;
    Ok(SimbriefImport { plan: Some(plan), result })
}

/// Google / Discord sign-in: listen on 127.0.0.1 for the browser's redirect.
#[tauri::command]
async fn oauth_start(state: State<'_, oauth::OAuthLoopback>) -> Result<u16, String> {
    oauth::start(&state).await
}

/// Wait for the redirect; returns its query string (code or error).
#[tauri::command]
async fn oauth_finish(state: State<'_, oauth::OAuthLoopback>) -> Result<String, String> {
    oauth::finish(&state).await
}

fn reqwest_client() -> nimbus_core::reqwest::Client {
    nimbus_core::reqwest::Client::builder()
        .user_agent(concat!("nimbus/", env!("CARGO_PKG_VERSION")))
        .build()
        .expect("http client")
}

fn screenshot_dirs(state: &AppState) -> (TrackerSettings, Vec<PathBuf>) {
    let settings = load_settings(&state.settings_path);
    let dirs = screenshots::folders(&settings.screenshot_folders).into_iter().map(|f| PathBuf::from(f.path)).collect();
    (settings, dirs)
}

/// Folders searched for screenshots (found automatically, plus the pilot's own).
#[tauri::command]
fn screenshot_folders(state: State<'_, AppState>) -> Vec<screenshots::ScreenshotFolder> {
    screenshots::folders(&load_settings(&state.settings_path).screenshot_folders)
}

/// Screenshots saved since `since_ms` (Unix ms) in the watched folders; empty when detection is off.
#[tauri::command]
async fn find_screenshots(state: State<'_, AppState>, since_ms: i64) -> Result<Vec<screenshots::Screenshot>, String> {
    let (settings, dirs) = screenshot_dirs(&state);
    if !settings.screenshot_detection {
        return Ok(Vec::new());
    }
    let until = nimbus_core::now_ms() + 60_000;
    tauri::async_runtime::spawn_blocking(move || screenshots::find_between(&dirs, since_ms, until))
        .await
        .map_err(|e| e.to_string())
}

/// The bytes of one screenshot, only from a watched folder.
#[tauri::command]
async fn read_screenshot(state: State<'_, AppState>, path: String) -> Result<tauri::ipc::Response, String> {
    let (_, dirs) = screenshot_dirs(&state);
    let bytes = tauri::async_runtime::spawn_blocking(move || screenshots::read(std::path::Path::new(&path), &dirs))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Ask where to save, then write the text there. Returns the path, or None if cancelled.
#[tauri::command]
async fn save_text_file(app: tauri::AppHandle, default_name: String, contents: String) -> Result<Option<String>, String> {
    let Some(path) = app.dialog().file().set_file_name(&default_name).blocking_save_file() else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, contents).map_err(|e| e.to_string())?;
    Ok(Some(path.display().to_string()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(oauth::OAuthLoopback::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let settings_path = data_dir.join("settings.json");
            let settings = load_settings(&settings_path);
            // Tracker::start spawns tasks, so create it inside the async runtime.
            let tracker = tauri::async_runtime::block_on(async { Tracker::start(settings, None, Some(data_dir)) });

            let handle = app.handle().clone();
            let mut status = tracker.watch_status();
            tauri::async_runtime::spawn(async move {
                while status.changed().await.is_ok() {
                    let s = status.borrow_and_update().clone();
                    let _ = handle.emit("tracker://status", s);
                }
            });
            let handle = app.handle().clone();
            let mut logs = tracker.subscribe_logs();
            tauri::async_runtime::spawn(async move {
                loop {
                    match logs.recv().await {
                        Ok(line) => {
                            let _ = handle.emit("tracker://log", line);
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(_) => break,
                    }
                }
            });

            app.manage(AppState { tracker, settings_path });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            tracker_status,
            set_session,
            clear_session,
            get_settings,
            save_settings,
            start_demo,
            stop_demo,
            save_text_file,
            fetch_simbrief,
            import_simbrief,
            oauth_start,
            oauth_finish,
            screenshot_folders,
            find_screenshots,
            read_screenshot
        ])
        .build(tauri::generate_context!())
        .expect("error while building Kronos Flight");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            // Close the running flight and give uploads a chance to finish.
            let tracker = handle.state::<AppState>().tracker.clone();
            let _ = tauri::async_runtime::block_on(tracker.shutdown());
        }
    });
}
