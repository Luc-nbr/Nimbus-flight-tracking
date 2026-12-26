//! The flight in progress on disk (`active-flight.json`), saved every few
//! seconds, so a crash, a restart or an update of the app does not end it.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::recorder::RecorderState;
use crate::tracker::CurrentFlight;
use crate::types::AircraftInfo;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedFlight {
    /// Unix ms when the flight was last being tracked.
    pub seen_at: i64,
    pub aircraft: Option<AircraftInfo>,
    pub flight: CurrentFlight,
    pub recorder: RecorderState,
    /// Path points not handed to the upload queue yet.
    pub positions: Vec<Value>,
}

pub struct SavedFlightFile(PathBuf);

impl SavedFlightFile {
    pub fn new(data_dir: &Path) -> Self {
        Self(data_dir.join("active-flight.json"))
    }

    /// The saved flight; None when there is none (or the file is unreadable).
    pub async fn read(&self) -> Option<SavedFlight> {
        serde_json::from_slice(&tokio::fs::read(&self.0).await.ok()?).ok()
    }

    /// Written next to the file and then moved over it: a crash halfway keeps the old one.
    pub async fn write(&self, saved: &SavedFlight) -> bool {
        let Ok(bytes) = serde_json::to_vec(saved) else { return false };
        let tmp = self.0.with_extension("tmp");
        tokio::fs::write(&tmp, bytes).await.is_ok() && tokio::fs::rename(&tmp, &self.0).await.is_ok()
    }

    pub async fn remove(&self) {
        let _ = tokio::fs::remove_file(&self.0).await;
    }
}
