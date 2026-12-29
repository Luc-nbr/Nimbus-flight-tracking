//! How the app window behaves on this PC: closing to the system tray, starting
//! with Windows, and a log file for support. Kept apart from the tracker
//! settings because it is about the window, not about flights.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::logfile::LogFile;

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
    log: Arc<LogFile>,
    /// Nobody can see the window: it is in the tray or minimized.
    quiet: AtomicBool,
}

impl Shell {
    pub fn load(data_dir: &Path, log: Arc<LogFile>) -> Self {
        let path = data_dir.join("app.json");
        let settings = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Self { path, settings: Mutex::new(settings), log, quiet: AtomicBool::new(false) }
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

    pub fn log_file(&self) -> &LogFile {
        &self.log
    }

    /// One line in the log file.
    pub fn log(&self, message: &str) {
        self.log.write(log::Level::Info, "app", message);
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

/// The web view runs in processes of its own. When one falls over it goes in
/// the log, and a window that is left empty is loaded again: the flight itself
/// is kept here, in the program.
pub fn watch_web_view(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    #[cfg(windows)]
    let _ = w.with_webview(|view| {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2ProcessFailedEventArgs2, COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED, COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE, COREWEBVIEW2_PROCESS_FAILED_REASON,
        };
        use windows_core::Interface;
        let last = Mutex::new(None::<std::time::Instant>);
        let handler = webview2_com::ProcessFailedEventHandler::create(Box::new(move |core, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
            let mut code = 0;
            // SAFETY: called by the web view on its own thread, with arguments that live through the call.
            unsafe {
                args.ProcessFailedKind(&mut kind)?;
                if let Ok(more) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                    let _ = more.Reason(&mut reason);
                    let _ = more.ExitCode(&mut code);
                }
            }
            let what = match kind {
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => "The web view itself stopped",
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => "The process of the window stopped",
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => "The window does not answer",
                COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED => "The graphics process stopped",
                _ => "A helper process of the web view stopped",
            };
            log::error!("{what} (kind {}, reason {}, exit code {code:#x}).", kind.0, reason.0);
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                let mut last = last.lock().unwrap_or_else(|e| e.into_inner());
                // Not round and round.
                if last.is_none_or(|t| t.elapsed().as_secs() > 30) {
                    *last = Some(std::time::Instant::now());
                    log::info!("The window is loaded again.");
                    if let Some(core) = core {
                        // SAFETY: as above.
                        unsafe { core.Reload()? };
                    }
                }
            }
            Ok(())
        }));
        let mut token = 0;
        // SAFETY: on the thread of the window; the web view keeps the handler.
        unsafe {
            if let Ok(core) = view.controller().CoreWebView2() {
                let _ = core.add_ProcessFailed(&handler, &mut token);
            }
        }
    });
    #[cfg(not(windows))]
    let _ = w;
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
