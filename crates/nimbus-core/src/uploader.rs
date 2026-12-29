//! Ordered, persistent upload queue. Every write for a flight goes through
//! here; the queue is saved to disk after each change, so a network outage,
//! a crash or closing the app mid-flight never loses recorded data: it is sent
//! as soon as the connection (or the app) is back.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{mpsc, Mutex, Notify};
use uuid::Uuid;

use crate::simbrief::{self, FlightPlan};
use crate::supabase::{ApiError, Auth, Backend};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    /// Insert a new flight. Departure airport and SimBrief plan are looked up
    /// at upload time, so a flight can start while offline.
    CreateFlight {
        id: Uuid,
        row: Value,
        start: [f64; 2],
        simbrief_username: Option<String>,
        /// A plan the pilot imported before the flight; used instead of looking one up.
        #[serde(default)]
        plan: Option<FlightPlan>,
    },
    /// Update a flight. `live` updates replace each other while queued.
    UpdateFlight { id: Uuid, row: Value, live: bool, arrival_lookup: Option<[f64; 2]> },
    Insert { table: String, rows: Value },
    /// Take a flight out of the logbook, with everything recorded of it.
    DeleteFlight { id: Uuid },
}

impl Op {
    /// For the log: which kind, how much, and of which flight.
    fn name(&self) -> String {
        match self {
            Op::CreateFlight { id, .. } => format!("new flight {id}"),
            Op::UpdateFlight { id, live, .. } => format!("{} of flight {id}", if *live { "live state" } else { "changes" }),
            Op::Insert { table, rows } => format!("{} row(s) for {table}", rows.as_array().map_or(1, Vec::len)),
            Op::DeleteFlight { id } => format!("removal of flight {id}"),
        }
    }
}

/// Results the tracker shows in the UI.
#[allow(clippy::large_enum_variant)] // short-lived channel messages, not stored
#[derive(Debug, Clone)]
pub enum UploadNotice {
    Departure { flight_id: Uuid, icao: Option<String> },
    Plan { flight_id: Uuid, plan: FlightPlan },
    Arrival { flight_id: Uuid, icao: Option<String> },
    Log(String),
}

pub struct Uploader {
    queue: Mutex<VecDeque<Op>>,
    wake: Notify,
    idle: Notify,
    path: Option<PathBuf>,
    backend: Mutex<Option<Backend>>,
    auth: Arc<Auth>,
    notices: mpsc::UnboundedSender<UploadNotice>,
}

impl Uploader {
    /// `path`: where the queue is persisted (None = memory only).
    pub fn new(path: Option<PathBuf>, auth: Arc<Auth>) -> (Arc<Self>, mpsc::UnboundedReceiver<UploadNotice>) {
        let saved: VecDeque<Op> = path
            .as_ref()
            .and_then(|p| std::fs::read(p).ok())
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let (tx, rx) = mpsc::unbounded_channel();
        let up = Arc::new(Self {
            queue: Mutex::new(saved),
            wake: Notify::new(),
            idle: Notify::new(),
            path,
            backend: Mutex::new(None),
            auth,
            notices: tx,
        });
        tokio::spawn(Arc::clone(&up).work());
        (up, rx)
    }

    pub async fn set_backend(&self, backend: Option<Backend>) {
        *self.backend.lock().await = backend;
        self.wake.notify_one();
    }

    pub async fn pending(&self) -> usize {
        self.queue.lock().await.len()
    }

    pub async fn push(&self, op: Op) {
        let mut q = self.queue.lock().await;
        if let Op::UpdateFlight { id, live: true, .. } = &op {
            // Only the newest live state matters. Keep index 0: it may be in flight.
            let id = *id;
            let first = q.pop_front();
            q.retain(|o| !matches!(o, Op::UpdateFlight { id: i, live: true, .. } if *i == id));
            if let Some(f) = first {
                q.push_front(f);
            }
        }
        q.push_back(op);
        self.persist(&q).await;
        drop(q);
        self.wake.notify_one();
    }

    /// Wait until everything is uploaded, up to `timeout`. Returns true when empty.
    pub async fn drain(&self, timeout: Duration) -> bool {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            if self.queue.lock().await.is_empty() {
                return true;
            }
            if tokio::time::Instant::now() >= deadline {
                return false;
            }
            let _ = tokio::time::timeout(Duration::from_millis(250), self.idle.notified()).await;
        }
    }

    async fn persist(&self, q: &VecDeque<Op>) {
        let Some(path) = &self.path else { return };
        let Ok(bytes) = serde_json::to_vec(q) else { return };
        let tmp = path.with_extension("tmp");
        if tokio::fs::write(&tmp, bytes).await.is_ok() {
            let _ = tokio::fs::rename(&tmp, path).await;
        }
    }

    async fn work(self: Arc<Self>) {
        let mut backoff = Duration::from_secs(1);
        let mut attempts = 0u32;
        loop {
            let op = self.queue.lock().await.front().cloned();
            let Some(op) = op else {
                self.idle.notify_waiters();
                self.wake.notified().await;
                continue;
            };
            let backend = self.backend.lock().await.clone();
            let session = self.auth.get().await;
            let (Some(backend), Some(session)) = (backend, session) else {
                // Not configured or signed out: keep the data and wait.
                tokio::select! {
                    _ = self.wake.notified() => {}
                    _ = self.auth.changed(Duration::from_secs(30)) => {}
                }
                continue;
            };

            match self.run(&backend, &session.access_token, &op).await {
                Ok(()) => {
                    if !matches!(op, Op::UpdateFlight { live: true, .. }) || attempts > 0 {
                        log::debug!("Uploaded: {}{}", op.name(), if attempts > 0 { format!(" (after {attempts} failed tries)") } else { String::new() });
                    }
                    let mut q = self.queue.lock().await;
                    q.pop_front();
                    self.persist(&q).await;
                    backoff = Duration::from_secs(1);
                    attempts = 0;
                }
                Err(e) => {
                    attempts += 1;
                    log::warn!("Upload of {} failed, try {attempts}: {e}", op.name());
                    if !e.is_transient() && attempts >= 3 {
                        let _ = self.notices.send(UploadNotice::Log(format!("Upload dropped: {e}")));
                        let mut q = self.queue.lock().await;
                        q.pop_front();
                        self.persist(&q).await;
                        attempts = 0;
                        continue;
                    }
                    if attempts == 1 || attempts.is_multiple_of(10) {
                        let _ = self.notices.send(UploadNotice::Log(format!("Upload paused ({e}); will retry")));
                    }
                    if matches!(e, ApiError::Unauthorized) {
                        // The app refreshes the session; wait for the new token.
                        self.auth.changed(backoff.max(Duration::from_secs(5))).await;
                    } else {
                        tokio::time::sleep(backoff).await;
                    }
                    backoff = (backoff * 2).min(Duration::from_secs(30));
                }
            }
        }
    }

    async fn run(&self, b: &Backend, token: &str, op: &Op) -> Result<(), ApiError> {
        match op {
            Op::CreateFlight { id, row, start, simbrief_username, plan } => {
                let departure = b.nearest_airport(token, start[1], start[0]).await?;
                let _ = self.notices.send(UploadNotice::Departure { flight_id: *id, icao: departure.clone() });
                let mut row = row.clone();
                row["id"] = json!(id);
                row["departure_icao"] = json!(departure);
                if let Some(plan) = plan {
                    // Imported by the pilot: used as is.
                    apply_plan(&mut row, plan);
                    let _ = self.notices.send(UploadNotice::Plan { flight_id: *id, plan: plan.clone() });
                } else if let Some(user) = simbrief_username {
                    match simbrief::fetch_latest(b.http(), user).await {
                        Ok(Some(plan)) if simbrief::plan_matches(&plan, departure.as_deref(), crate::now_ms()) => {
                            apply_plan(&mut row, &plan);
                            let _ = self.notices.send(UploadNotice::Plan { flight_id: *id, plan });
                        }
                        Ok(_) => {}
                        Err(e) => {
                            let _ = self.notices.send(UploadNotice::Log(format!("SimBrief plan not loaded: {e}")));
                        }
                    }
                }
                match b.insert(token, "flights", &row).await {
                    Err(ApiError::Conflict) => Ok(()), // inserted before; the response was lost
                    r => r,
                }
            }
            Op::UpdateFlight { id, row, arrival_lookup, .. } => {
                let mut row = row.clone();
                if let Some([lon, lat]) = arrival_lookup {
                    let arrival = b.nearest_airport(token, *lat, *lon).await?;
                    let _ = self.notices.send(UploadNotice::Arrival { flight_id: *id, icao: arrival.clone() });
                    row["arrival_icao"] = json!(arrival);
                }
                b.update(token, "flights", "id", &id.to_string(), &row).await
            }
            Op::Insert { table, rows } => b.insert(token, table, rows).await,
            Op::DeleteFlight { id } => b.delete(token, "flights", "id", &id.to_string()).await,
        }
    }
}

/// Copy flight plan fields onto a flights row (plan wins over sim data).
pub fn apply_plan(row: &mut Value, plan: &FlightPlan) {
    let set = |row: &mut Value, k: &str, v: Value| {
        if !v.is_null() {
            row[k] = v;
        }
    };
    let ts = |s: Option<i64>| s.and_then(|t| chrono::DateTime::from_timestamp(t, 0)).map(|d| json!(d.to_rfc3339()));
    set(row, "callsign", json!(plan.callsign));
    set(row, "flight_number", json!(plan.flight_number));
    set(row, "aircraft_icao", json!(plan.aircraft_icao));
    set(row, "registration", json!(plan.registration));
    row["planned_departure_icao"] = json!(plan.origin);
    row["planned_arrival_icao"] = json!(plan.destination);
    row["planned_route"] = json!(plan.route);
    row["planned_distance_nm"] = json!(plan.distance_nm);
    row["planned_path"] = json!(plan.path);
    row["scheduled_out_at"] = ts(plan.sched_out).unwrap_or(Value::Null);
    row["scheduled_in_at"] = ts(plan.sched_in).unwrap_or(Value::Null);
    row["planned_cruise_ft"] = json!(plan.cruise_altitude_ft.map(|v| v.round() as i64));
    row["planned_toc_nm"] = json!(plan.toc_nm);
    row["planned_tod_nm"] = json!(plan.tod_nm);
}
