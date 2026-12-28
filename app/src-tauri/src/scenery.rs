//! Installed sceneries for the window: the folders, the last scan (kept on
//! disk, so the map is gold straight away) and a new scan in the background.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use nimbus_core::scenery::{self, SceneryFolder, SceneryPackage, SceneryScan, ScenerySettings};
use serde::{Deserialize, Serialize};
use tauri::State;
use tauri_plugin_opener::OpenerExt;

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Stored {
    settings: ScenerySettings,
    scan: SceneryScan,
}

pub struct Scenery {
    path: PathBuf,
    stored: Mutex<Stored>,
    /// One scan at a time.
    busy: Mutex<()>,
}

/// What the window shows.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneryState {
    folders: Vec<SceneryFolder>,
    packages: Vec<SceneryPackage>,
    scanned_at_ms: Option<i64>,
    community_only: bool,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Scenery {
    pub fn load(data_dir: &Path) -> Arc<Self> {
        let path = data_dir.join("scenery.json");
        let stored = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Arc::new(Self { path, stored: Mutex::new(stored), busy: Mutex::new(()) })
    }

    pub fn settings(&self) -> ScenerySettings {
        lock(&self.stored).settings.clone()
    }

    fn save(&self, s: &Stored) -> Result<(), String> {
        let bytes = serde_json::to_vec(s).map_err(|e| e.to_string())?;
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(&self.path, bytes).map_err(|e| e.to_string())
    }

    fn state(&self) -> SceneryState {
        let (settings, packages, scanned_at_ms) = {
            let s = lock(&self.stored);
            (s.settings.clone(), s.scan.packages.clone(), s.scan.scanned_at_ms)
        };
        SceneryState { folders: scenery::folders(&settings), packages, scanned_at_ms, community_only: settings.community_only }
    }

    fn scan(&self) -> Result<SceneryState, String> {
        let _one = lock(&self.busy);
        let (settings, before) = {
            let s = lock(&self.stored);
            (s.settings.clone(), s.scan.clone())
        };
        let scan = scenery::scan(&scenery::used_folders(&settings), &before, nimbus_core::now_ms());
        {
            let mut s = lock(&self.stored);
            s.scan = scan;
            self.save(&s)?;
        }
        Ok(self.state())
    }
}

async fn background<T: Send + 'static>(state: &State<'_, Arc<Scenery>>, work: impl FnOnce(&Scenery) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let s = Arc::clone(state);
    tauri::async_runtime::spawn_blocking(move || work(&s)).await.map_err(|e| e.to_string())?
}

/// The folders and the last scan, without searching.
#[tauri::command]
pub async fn scenery_state(state: State<'_, Arc<Scenery>>) -> Result<SceneryState, String> {
    background(&state, |s| Ok(s.state())).await
}

#[tauri::command]
pub async fn scenery_scan(state: State<'_, Arc<Scenery>>) -> Result<SceneryState, String> {
    background(&state, Scenery::scan).await
}

/// Save which folders to search, and search them.
#[tauri::command]
pub async fn scenery_save(state: State<'_, Arc<Scenery>>, settings: ScenerySettings) -> Result<SceneryState, String> {
    background(&state, move |s| {
        {
            let mut stored = lock(&s.stored);
            stored.settings = settings;
            s.save(&stored)?;
        }
        s.scan()
    })
    .await
}

/// A package's picture (only of a package from the last scan).
#[tauri::command]
pub async fn scenery_image(state: State<'_, Arc<Scenery>>, path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = background(&state, move |s| {
        // Only what the picture needs, not the whole scan.
        let one = SceneryScan { packages: lock(&s.stored).scan.packages.iter().filter(|p| p.path == path).cloned().collect(), ..Default::default() };
        scenery::image(&one, &path).map_err(|e| e.to_string())
    })
    .await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Show a package's folder in Explorer (only of a package from the last scan).
#[tauri::command]
pub async fn scenery_open(app: tauri::AppHandle, state: State<'_, Arc<Scenery>>, path: String) -> Result<(), String> {
    let known = lock(&state.stored).scan.packages.iter().any(|p| p.path == path);
    if !known {
        return Err("This scenery is not in the list any more. Scan again.".into());
    }
    app.opener().open_path(path, None::<&str>).map_err(|e| e.to_string())
}
