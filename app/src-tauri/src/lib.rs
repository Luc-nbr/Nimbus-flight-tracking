//! Tauri shell around the Kronos Flight tracker. The React UI signs the pilot in
//! (Supabase) and hands the session to the tracker; the tracker streams its
//! status back as events.

mod addons;
mod claude;
mod controls;
mod logfile;
mod oauth;
mod omroep;
mod programs;
mod scenery;
mod shell;

use std::path::PathBuf;
use std::sync::Arc;

use nimbus_core::local_api as api;
use nimbus_core::receipts;
use nimbus_core::receipts::printer::{self as printing, PrinterSettings, Printing};
use nimbus_core::screenshots;
use nimbus_core::supabase::{BackendConfig, Session};
use nimbus_core::tracker::{Tracker, TrackerSettings, TrackerStatus};
use shell::{Shell, ShellSettings};
use tauri::{Emitter, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

struct AppState {
    tracker: Tracker,
    settings_path: PathBuf,
    printing: Arc<Printing>,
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

/// Start a flight now, without waiting for the engines or taxiing.
#[tauri::command]
async fn start_flight(state: State<'_, AppState>) -> Result<(), String> {
    state.tracker.start_flight().await
}

/// Cancel the flight before it started (and the plan kept for it).
#[tauri::command]
async fn cancel_start(state: State<'_, AppState>) -> Result<(), String> {
    state.tracker.cancel_start().await;
    Ok(())
}

/// Fly without the logbook, or no longer.
#[tauri::command]
async fn hold_recording(state: State<'_, AppState>, on: bool) -> Result<(), String> {
    state.tracker.hold_recording(on).await;
    Ok(())
}

/// Pause the simulator (the active pause in MSFS), or let it fly on.
#[tauri::command]
async fn set_paused(state: State<'_, AppState>, on: bool) -> Result<(), String> {
    state.tracker.set_paused(on).await
}

/// End the flight in progress now.
#[tauri::command]
async fn end_flight(state: State<'_, AppState>) -> Result<(), String> {
    state.tracker.end_flight().await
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

/// A flight plan the pilot made by hand: attached to the flight in progress,
/// or kept for the next flight, like an imported SimBrief plan.
#[tauri::command]
async fn attach_plan(state: State<'_, AppState>, mut plan: nimbus_core::simbrief::FlightPlan) -> Result<Option<nimbus_core::tracker::PlanImport>, String> {
    let code = |s: &str| s.trim().to_ascii_uppercase();
    plan.origin = code(&plan.origin);
    plan.destination = code(&plan.destination);
    let valid = |s: &str| (3..=4).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric());
    if !valid(&plan.origin) || !valid(&plan.destination) {
        return Err("Departure and destination need an ICAO code, like EHAM.".into());
    }
    Ok(state.tracker.import_plan(plan).await)
}

/// A page of FsHub's API for the import of a pilot's flights (fetched here: it
/// has no CORS headers). Only the pilot's own details and flights.
#[tauri::command]
async fn fshub(path: String, token: String) -> Result<serde_json::Value, String> {
    if !fshub_path(&path) {
        return Err("Not a page of FsHub that Kronos Flight reads.".into());
    }
    let http = reqwest_client();
    for _ in 0..4 {
        let answer = http
            .get(format!("https://fshub.io/api/v3/{path}"))
            .header("X-Pilot-Token", token.as_str())
            .header("Accept", "application/json")
            .timeout(std::time::Duration::from_secs(30))
            .send()
            .await
            .map_err(|e| if e.is_builder() { "This is not a valid access token.".to_string() } else { "Could not reach FsHub. Check your internet connection.".to_string() })?;
        match answer.status().as_u16() {
            200 => return answer.json().await.map_err(|_| "FsHub gave an answer Kronos Flight cannot read.".to_string()),
            401 | 403 => return Err("FsHub does not accept this access token. Create a new one and paste all of it.".into()),
            // Too many questions in a short time: wait as long as FsHub asks.
            429 => {
                let wait = answer.headers().get("retry-after").and_then(|v| v.to_str().ok()?.parse::<u64>().ok()).unwrap_or(20);
                tokio::time::sleep(std::time::Duration::from_secs(wait.clamp(1, 60))).await;
            }
            code => return Err(format!("FsHub cannot give your flights now (error {code}). Try again later.")),
        }
    }
    Err("FsHub is too busy now. Try again in a few minutes.".into())
}

fn fshub_path(path: &str) -> bool {
    let number = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if path == "user" {
        return true;
    }
    let Some((pilot, query)) = path.strip_prefix("pilot/").and_then(|p| p.split_once("/flight?limit=")) else { return false };
    number(pilot) && query.split_once("&cursor=").is_some_and(|(limit, cursor)| number(limit) && number(cursor))
}

#[cfg(test)]
mod fshub_tests {
    #[test]
    fn reads_only_the_pilot_and_their_flights() {
        assert!(super::fshub_path("user"));
        assert!(super::fshub_path("pilot/2/flight?limit=100&cursor=0"));
        for other in ["", "airline/1/pirep/2/approve", "../v2/user", "pilot/2/flight", "pilot/x/flight?limit=1&cursor=0", "pilot/2/flight?limit=1&cursor=0&x=1"] {
            assert!(!super::fshub_path(other), "{other}");
        }
    }
}

/// The latest surface wind (METAR) at these airports, for the runways in use on the map.
#[tauri::command]
async fn airport_winds(icaos: Vec<String>) -> Vec<receipts::wx::AirportWind> {
    receipts::wx::fetch_winds(&reqwest_client(), &icaos).await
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

// ---------------------------------------------------------------- printer

#[tauri::command]
async fn printer_settings(state: State<'_, AppState>) -> Result<PrinterSettings, String> {
    Ok(state.printing.settings().await)
}

#[tauri::command]
async fn printer_save_settings(state: State<'_, AppState>, settings: PrinterSettings) -> Result<(), String> {
    state.printing.save(settings).await
}

/// The SimBrief username from the pilot's profile, for printing without the app open on that screen.
#[tauri::command]
async fn printer_set_simbrief(state: State<'_, AppState>, username: Option<String>) -> Result<(), String> {
    state.printing.set_simbrief_username(username).await
}

#[tauri::command]
async fn printer_list() -> Result<printing::PrinterList, String> {
    tauri::async_runtime::spawn_blocking(printing::list_printers).await.map_err(|e| e.to_string())
}

/// The slips for `request` (a document, a pack, "all" or "phase"), for the on-screen preview.
#[tauri::command]
async fn printer_preview(state: State<'_, AppState>, request: String) -> Result<printing::Prepared, String> {
    let docs = resolve(&state, &request)?;
    state.printing.prepare(&docs).await
}

#[tauri::command]
async fn printer_print(app: tauri::AppHandle, state: State<'_, AppState>, request: String) -> Result<Vec<String>, String> {
    let docs = resolve(&state, &request)?;
    let result = state.printing.print(&docs).await;
    api::notify(&api_for(&app, &state), "app", &docs, &result);
    Ok(result?.receipts.into_iter().map(|r| r.title).collect())
}

/// The sample flight in a style that is not saved yet, for the style preview.
#[tauri::command]
async fn printer_sample(state: State<'_, AppState>, request: String, style: receipts::SlipStyle, paper_mm: u32) -> Result<printing::Prepared, String> {
    let docs = receipts::resolve(&request, None).ok_or_else(|| format!("Unknown document \"{request}\"."))?;
    Ok(state.printing.sample(&docs, style, paper_mm).await)
}

/// Print the sample flight in the saved style.
#[tauri::command]
async fn printer_print_sample(state: State<'_, AppState>, request: String) -> Result<(), String> {
    let docs = receipts::resolve(&request, None).ok_or_else(|| format!("Unknown document \"{request}\"."))?;
    state.printing.print_sample(&docs).await
}

#[tauri::command]
async fn printer_test(state: State<'_, AppState>) -> Result<(), String> {
    state.printing.print_test().await
}

/// Open the folder for the pilot's own airline logos (KLM.png, …).
#[tauri::command]
async fn printer_open_logos(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let dir = state.printing.logo_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener().open_path(dir.display().to_string(), None::<&str>).map_err(|e| e.to_string())
}

/// Open the bundled Stream Deck plugin: the Stream Deck app installs it.
#[tauri::command]
async fn streamdeck_install(app: tauri::AppHandle) -> Result<(), String> {
    let file = app
        .path()
        .resolve("resources/com.kronosflight.flight.streamDeckPlugin", tauri::path::BaseDirectory::Resource)
        .map_err(|e| e.to_string())?;
    if !file.exists() {
        return Err("The Stream Deck plugin is not included in this build.".into());
    }
    app.opener().open_path(file.display().to_string(), None::<&str>).map_err(|e| format!("Could not open the plugin. Is the Stream Deck app installed? ({e})"))
}

/// Print jobs are shown in the window as "printer://job" events.
fn emitter(app: &tauri::AppHandle) -> api::Notify {
    let app = app.clone();
    Arc::new(move |body| {
        let _ = app.emit("printer://job", body);
    })
}

fn api_for(app: &tauri::AppHandle, state: &AppState) -> api::Api {
    api::Api { printing: state.printing.clone(), tracker: state.tracker.clone(), notify: Some(emitter(app)), pa: None, controls: None, claude: None }
}

fn resolve(state: &AppState, request: &str) -> Result<Vec<receipts::DocKind>, String> {
    let phase = state.tracker.status().flight.and_then(|f| f.summary).map(|s| s.phase);
    receipts::resolve(request, phase).ok_or_else(|| format!("Unknown document \"{request}\"."))
}

/// Print the papers the pilot chose for the start of the flight and for each
/// phase of flight by themselves, once per moment per flight.
fn auto_print(handle: tauri::AppHandle, mut status: tokio::sync::watch::Receiver<TrackerStatus>) {
    tauri::async_runtime::spawn(async move {
        // The flight (id as text) and phase last seen, and the moments printed per flight.
        let mut seen: Option<(String, Option<nimbus_core::FlightPhase>)> = None;
        let mut printed: Vec<(String, String)> = Vec::new();
        while status.changed().await.is_ok() {
            let s = status.borrow_and_update().clone();
            let Some(f) = s.flight.as_ref() else {
                seen = None;
                continue;
            };
            let id = f.id.to_string();
            let phase = f.summary.as_ref().map(|x| x.phase);
            let started = seen.as_ref().is_none_or(|(i, _)| *i != id);
            let changed = started || seen.as_ref().is_some_and(|(_, p)| *p != phase);
            seen = Some((id.clone(), phase));
            // Carried on after the app was closed: its papers so far were printed then.
            if !changed || s.demo_running || (started && f.restored) {
                continue;
            }
            let state = handle.state::<AppState>();
            let settings = state.printing.settings().await;
            let moments = phase.map(|p| printing::auto_docs(&settings, started, p)).unwrap_or_default();
            let due: Vec<(String, Vec<receipts::DocKind>)> = moments.into_iter().filter(|(key, _)| !printed.iter().any(|(i, k)| *i == id && k == key)).collect();
            if due.is_empty() {
                continue;
            }
            printed.extend(due.iter().map(|(k, _)| (id.clone(), k.clone())));
            let api = api_for(&handle, &state);
            // In order, one job after the other (the printer lock keeps them apart).
            tauri::async_runtime::spawn(async move {
                for (_, docs) in due {
                    let result = api.printing.print(&docs).await;
                    api::notify(&api, "auto", &docs, &result);
                }
            });
        }
    });
}

pub(crate) fn reqwest_client() -> nimbus_core::reqwest::Client {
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

/// Window behaviour on this PC (tray, start with Windows), with the real
/// start-with-Windows state from the system.
#[tauri::command]
fn app_settings(app: tauri::AppHandle, shell: State<'_, Arc<Shell>>) -> ShellSettings {
    let mut s = shell.settings();
    if let Ok(on) = app.autolaunch().is_enabled() {
        s.start_at_login = on;
    }
    s
}

#[tauri::command]
fn app_save_settings(app: tauri::AppHandle, shell: State<'_, Arc<Shell>>, settings: ShellSettings) -> Result<(), String> {
    let launcher = app.autolaunch();
    let r = if settings.start_at_login { launcher.enable() } else { launcher.disable() };
    r.map_err(|e| format!("Windows did not accept the change: {e}"))?;
    shell.save(settings)
}

/// True while the window is in the tray or minimized (changes come as "window://quiet").
#[tauri::command]
fn window_quiet(shell: State<'_, Arc<Shell>>) -> bool {
    shell.quiet()
}

/// Open the log file in the default text editor.
#[tauri::command]
fn open_log_file(app: tauri::AppHandle, shell: State<'_, Arc<Shell>>) -> Result<(), String> {
    shell.log("Log file opened.");
    app.opener().open_path(shell.log_file().path().display().to_string(), None::<&str>).map_err(|e| e.to_string())
}

#[derive(serde::Deserialize)]
struct WindowLog {
    time: i64,
    level: String,
    area: String,
    message: String,
}

/// What the window did (app/src/lib/log.ts), in the log file.
#[tauri::command]
fn app_log(shell: State<'_, Arc<Shell>>, entries: Vec<WindowLog>) {
    for e in entries {
        let time = chrono::DateTime::from_timestamp_millis(e.time).unwrap_or_else(chrono::Utc::now);
        shell.log_file().write_at(time, e.level.parse().unwrap_or(log::Level::Info), &e.area, &e.message);
    }
}

/// Everything to look into a problem, in one file where the pilot wants it:
/// `details` of the window, this PC and the log. False when cancelled.
#[tauri::command]
async fn save_log_report(app: tauri::AppHandle, shell: State<'_, Arc<Shell>>, details: String) -> Result<bool, String> {
    let name = format!("kronos-flight-report-{}.txt", chrono::Local::now().format("%Y-%m-%d-%H%M"));
    let Some(path) = app.dialog().file().set_file_name(&name).blocking_save_file() else { return Ok(false) };
    let path = path.into_path().map_err(|e| e.to_string())?;
    let mut report = format!("{details}\n{}\n\n", this_pc()).into_bytes();
    report.extend(shell.log_file().report());
    std::fs::write(&path, report).map_err(|e| e.to_string())?;
    shell.log("Report saved.");
    Ok(true)
}

#[derive(serde::Serialize)]
struct ReportParts {
    details: String,
    log: String,
}

/// What goes along with a bug report: `details` of the window with this PC added, and the end of the log.
#[tauri::command]
async fn bug_report(shell: State<'_, Arc<Shell>>, details: String) -> Result<ReportParts, String> {
    let file = shell.log_file();
    let processor = nimbus_core::pc::processor().unwrap_or_else(|| "unknown".into());
    let details = file.without_secrets(&format!("{details}\nPC: {}\nProcessor: {processor}", this_pc()));
    // Far more than a day of flying, and small once it is packed.
    Ok(ReportParts { details, log: file.tail(3_000_000) })
}

fn this_pc() -> String {
    let memory = memory_line().unwrap_or_else(|| "memory unknown".into());
    format!("{}, {} processor threads, WebView2 {}, {memory}", nimbus_core::pc::system(), std::thread::available_parallelism().map_or(0, |n| n.get()), tauri::webview_version().unwrap_or_else(|_| "unknown".into()))
}

fn memory_line() -> Option<String> {
    nimbus_core::pc::memory().map(|m| format!("{:.1} of {:.0} GB memory free, {:.1} GB left to ask for", m.free, m.total, m.to_ask))
}

/// What changed in the tracker, for the log: the parts it does not tell itself.
fn changes(was: &TrackerStatus, now: &TrackerStatus) -> Vec<String> {
    let mut out = Vec::new();
    let phase = |s: &TrackerStatus| s.flight.as_ref().and_then(|f| f.summary.as_ref()).map(|x| x.phase);
    let flight = |s: &TrackerStatus| s.flight.as_ref().map(|f| f.id);
    if flight(was) != flight(now) {
        out.push(flight(now).map_or("No flight in progress.".into(), |id| format!("Flight {id}.")));
    }
    if let (Some(p), true) = (phase(now), phase(was) != phase(now)) {
        let at = now.sample.as_ref().map(|s| format!(" at {:.0} ft, {:.0} kt, {:.3} {:.3}", s.altitude_ft, s.ground_speed_kt, s.latitude, s.longitude)).unwrap_or_default();
        out.push(format!("Phase {p:?}{at}."));
    }
    if was.signed_in != now.signed_in {
        out.push(if now.signed_in { "Signed in." } else { "Signed out." }.into());
    }
    if (was.pending_uploads > 20) != (now.pending_uploads > 20) {
        out.push(format!("{} uploads are waiting.", now.pending_uploads));
    }
    out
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

/// The same for a picture: its bytes as they are, the name in the `x-name` header.
#[tauri::command]
async fn save_picture(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<Option<String>, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("Expected a picture.".into()) };
    let name = request.headers().get("x-name").and_then(|v| v.to_str().ok()).unwrap_or("kronos-flight.png");
    let Some(path) = app.dialog().file().set_file_name(name).add_filter("Picture", &["png"]).blocking_save_file() else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(Some(path.display().to_string()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // A second launch (or the Windows login entry while running) opens the window that is already there.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| shell::show_main(app)))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec![shell::MINIMIZED_ARG])))
        .manage(oauth::OAuthLoopback::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            // First: from here on everything is written down.
            let log_file = logfile::LogFile::new(&data_dir);
            log_file.listen();
            let shell = Arc::new(Shell::load(&data_dir, log_file));
            shell.log(&format!("Kronos Flight {} started. {}.", app.package_info().version, this_pc()));
            // Still there from the last time: that run did not come to its end.
            let running = data_dir.join("logs").join("running");
            if running.exists() {
                log::warn!("The last time, Kronos Flight did not close normally (a crash, or the PC went off).");
            }
            let _ = std::fs::write(&running, "");
            let settings_path = data_dir.join("settings.json");
            let settings = load_settings(&settings_path);
            // Tracker::start spawns tasks, so create it inside the async runtime.
            let tracker = tauri::async_runtime::block_on(async { Tracker::start(settings, None, Some(data_dir.clone())) });

            // Tray and start-with-Windows.
            shell::build_tray(app.handle())?;
            shell::watch_web_view(app.handle());
            let minimized = std::env::args().any(|a| a == shell::MINIMIZED_ARG);
            if minimized && shell.settings().close_to_tray {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            app.manage(shell.clone());
            shell::update_quiet(app.handle());

            let handle = app.handle().clone();
            let mut status = tracker.watch_status();
            let file = shell.clone();
            tauri::async_runtime::spawn(async move {
                let mut was = TrackerStatus::default();
                while status.changed().await.is_ok() {
                    let s = status.borrow_and_update().clone();
                    for line in changes(&was, &s) {
                        file.log_file().write(log::Level::Info, "tracker", &line);
                    }
                    was = s.clone();
                    let _ = handle.emit("tracker://status", s);
                }
            });
            // How the PC is doing: a map or a flight that goes wrong is often short of memory.
            tauri::async_runtime::spawn(async {
                let mut every = tokio::time::interval(std::time::Duration::from_secs(300));
                every.tick().await;
                loop {
                    every.tick().await;
                    if let Some(m) = memory_line() {
                        log::debug!("{m}");
                    }
                }
            });
            let handle = app.handle().clone();
            let mut logs = tracker.subscribe_logs();
            tauri::async_runtime::spawn(async move {
                loop {
                    match logs.recv().await {
                        Ok(line) => {
                            shell.log_file().write(log::Level::Info, "tracker", &line.message);
                            let _ = handle.emit("tracker://log", line);
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(_) => break,
                    }
                }
            });

            // Receipt printer, its automatic prints and the Stream Deck API.
            let printing = Printing::load(data_dir.clone(), reqwest_client());
            auto_print(app.handle().clone(), tracker.watch_status());
            let notify = emitter(app.handle());
            let own_controls = controls::setup(app.handle(), &data_dir, settings_path.clone(), tracker.watch_status());
            tauri::async_runtime::spawn(api::serve(api::Api {
                printing: printing.clone(),
                tracker: tracker.clone(),
                notify: Some(notify),
                pa: Some(omroep::bridge(app.handle())),
                claude: (!controls::LOCKED).then(|| claude::tools(app.handle(), own_controls.clone(), tracker.watch_status())),
                controls: (!controls::LOCKED).then_some(own_controls),
            }));

            // Cabin announcements (Omroep): follows the tracker, reads joystick buttons.
            omroep::setup(app.handle(), &data_dir, &tracker);

            app.manage(scenery::Scenery::load(&data_dir));
            app.manage(addons::Addons::load(&data_dir));
            programs::setup(app.handle(), &data_dir, tracker.watch_status());
            app.manage(AppState { tracker, settings_path, printing });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            tracker_status,
            set_session,
            clear_session,
            get_settings,
            save_settings,
            start_flight,
            cancel_start,
            hold_recording,
            end_flight,
            set_paused,
            save_text_file,
            save_picture,
            fetch_simbrief,
            fshub,
            import_simbrief,
            attach_plan,
            airport_winds,
            oauth_start,
            oauth_finish,
            screenshot_folders,
            find_screenshots,
            read_screenshot,
            printer_settings,
            printer_save_settings,
            printer_set_simbrief,
            printer_list,
            printer_preview,
            printer_print,
            printer_test,
            printer_sample,
            printer_print_sample,
            printer_open_logos,
            streamdeck_install,
            app_settings,
            app_save_settings,
            window_quiet,
            open_log_file,
            app_log,
            save_log_report,
            bug_report,
            omroep::omroep_load_config,
            omroep::omroep_save_config,
            omroep::omroep_import_sound,
            omroep::omroep_read_sound,
            omroep::omroep_delete_sound,
            omroep::omroep_open_folder,
            omroep::omroep_reset_flight,
            omroep::omroep_publish_state,
            omroep::omroep_phase,
            omroep::omroep_joy_devices,
            addons::addons_state,
            addons::addons_switch,
            addons::addons_community,
            addons::addons_always,
            addons::addons_keep,
            addons::addons_preset_save,
            addons::addons_preset_rename,
            addons::addons_preset_delete,
            addons::addons_preset_apply,
            addons::addons_remove_broken,
            addons::addons_open,
            addons::flight_choices,
            addons::flight_places,
            addons::flight_preload,
            addons::flight_image,
            addons::flight_needs,
            addons::flight_start,
            addons::flight_start_cancel,
            claude::claude_state,
            claude::claude_switch,
            claude::claude_connect,
            controls::controls_state,
            controls::controls_functions,
            controls::controls_save,
            controls::controls_stage,
            controls::controls_test,
            controls::controls_inputs,
            controls::controls_msfs,
            controls::controls_values,
            controls::controls_look,
            controls::controls_press,
            controls::controls_sync,
            controls::controls_sound,
            controls::controls_script,
            controls::controls_usual,
            controls::controls_panels,
            controls::controls_ports,
            programs::programs_state,
            programs::programs_add,
            programs::programs_change,
            programs::programs_remove,
            programs::programs_start,
            scenery::scenery_state,
            scenery::scenery_scan,
            scenery::scenery_save,
            scenery::scenery_image,
            scenery::scenery_open
        ])
        .on_window_event(|window, event| {
            // Closing the window keeps tracking in the tray, unless switched off.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && window.state::<Arc<Shell>>().settings().close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            // Hidden, minimized or opened again: each comes with one of these.
            if matches!(event, WindowEvent::CloseRequested { .. } | WindowEvent::Resized(_) | WindowEvent::Focused(_)) {
                shell::update_quiet(window.app_handle());
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Kronos Flight");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            // Keep the running flight for the next run and give uploads a chance to finish.
            let tracker = handle.state::<AppState>().tracker.clone();
            // No key stays down and X-Plane gets its axes back.
            tauri::async_runtime::block_on(handle.state::<Arc<nimbus_core::controls::runtime::Controls>>().stop());
            let _ = tauri::async_runtime::block_on(tracker.shutdown());
            handle.state::<Arc<Shell>>().log("Kronos Flight closed.");
            if let Ok(dir) = handle.path().app_data_dir() {
                let _ = std::fs::remove_file(dir.join("logs").join("running"));
            }
        }
    });
}
