//! How the app window behaves on this PC: closing to the system tray, starting
//! with Windows, and a log file for support. Kept apart from the tracker
//! settings because it is about the window, not about flights.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

/// Passed by the Windows login entry, so the app starts in the tray.
pub const MINIMIZED_ARG: &str = "--minimized";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ShellSettings {
    /// The close button hides the window to the tray; the tracker keeps running.
    pub close_to_tray: bool,
    /// Start Kronos Flight (in the tray) when you sign in to Windows.
    pub start_at_login: bool,
    /// Claude may set up the controls (claude.rs).
    pub claude: bool,
}

impl Default for ShellSettings {
    fn default() -> Self {
        Self { close_to_tray: true, start_at_login: false, claude: false }
    }
}

pub struct Shell {
    path: PathBuf,
    settings: Mutex<ShellSettings>,
    log: Mutex<Option<std::fs::File>>,
    log_path: PathBuf,
    /// Nobody can see the window: it is in the tray or minimized.
    quiet: AtomicBool,
}

/// Start a new log file once it passes this size (the old one is kept as .old).
const LOG_LIMIT: u64 = 2 * 1024 * 1024;

impl Shell {
    pub fn load(data_dir: &Path) -> Self {
        let path = data_dir.join("app.json");
        let settings = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let log_dir = data_dir.join("logs");
        let _ = std::fs::create_dir_all(&log_dir);
        let log_path = log_dir.join("kronos-flight.log");
        Self { path, settings: Mutex::new(settings), log: Mutex::new(None), log_path, quiet: AtomicBool::new(false) }
    }

    pub fn settings(&self) -> ShellSettings {
        self.settings.lock().unwrap().clone()
    }

    pub fn save(&self, s: ShellSettings) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(&s).map_err(|e| e.to_string())?;
        std::fs::write(&self.path, bytes).map_err(|e| e.to_string())?;
        *self.settings.lock().unwrap() = s;
        Ok(())
    }

    pub fn quiet(&self) -> bool {
        self.quiet.load(Ordering::Relaxed)
    }

    pub fn log_path(&self) -> &Path {
        &self.log_path
    }

    /// Append one line to the log file, with the time in UTC.
    pub fn log(&self, message: &str) {
        let mut guard = self.log.lock().unwrap();
        if guard.is_none() {
            if std::fs::metadata(&self.log_path).is_ok_and(|m| m.len() > LOG_LIMIT) {
                let _ = std::fs::rename(&self.log_path, self.log_path.with_extension("log.old"));
            }
            *guard = std::fs::OpenOptions::new().create(true).append(true).open(&self.log_path).ok();
        }
        let Some(file) = guard.as_mut() else { return };
        let time = chrono::Utc::now().format("%Y-%m-%d %H:%M:%SZ");
        if writeln!(file, "{time}  {message}").is_err() {
            *guard = None;
            return;
        }
        if file.metadata().is_ok_and(|m| m.len() > LOG_LIMIT) {
            *guard = None; // rotate on the next line
        }
    }
}

/// Show and focus the main window (from the tray or a second launch).
pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Call when the window may have been hidden, minimized or opened. While nobody
/// can see it the web view is asked to use little memory (it keeps running: the
/// tracker and the cabin announcements go on) and the map lets its tiles go
/// (app/src/lib/mapMemory.ts), so the simulator gets the memory.
pub fn update_quiet(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let Some(shell) = app.try_state::<std::sync::Arc<Shell>>() else { return };
    let quiet = !w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false);
    if shell.quiet.swap(quiet, Ordering::Relaxed) == quiet {
        return;
    }
    let _ = app.emit("window://quiet", quiet);
    #[cfg(windows)]
    let _ = w.with_webview(move |view| {
        use webview2_com::Microsoft::Web::WebView2::Win32::{COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL, ICoreWebView2_19};
        use windows_core::Interface;
        let level = if quiet { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
        // An older WebView2 without this setting just keeps its normal use.
        unsafe {
            if let Ok(core) = view.controller().CoreWebView2().and_then(|c| c.cast::<ICoreWebView2_19>()) {
                let _ = core.SetMemoryUsageTargetLevel(level);
            }
        }
    });
}

/// The tray icon: click to open, menu to open or quit.
pub fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Kronos Flight", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Kronos Flight", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Kronos Flight")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}
