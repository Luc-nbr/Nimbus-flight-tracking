//! Minimal Supabase client: GoTrue auth and PostgREST calls, always with the
//! pilot's own access token so row level security applies.

use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{Notify, RwLock};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Session {
    pub access_token: String,
    pub user_id: String,
    /// Only set when this process manages its own session (headless mode).
    pub refresh_token: Option<String>,
    /// Unix seconds.
    pub expires_at: Option<i64>,
}

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("network error: {0}")]
    Network(String),
    #[error("not signed in or session expired")]
    Unauthorized,
    #[error("already exists")]
    Conflict,
    #[error("server error {0}: {1}")]
    Server(u16, String),
    #[error("rejected ({0}): {1}")]
    Rejected(u16, String),
}

impl ApiError {
    /// Worth retrying later without changing anything.
    pub fn is_transient(&self) -> bool {
        matches!(self, ApiError::Network(_) | ApiError::Server(..) | ApiError::Unauthorized)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BackendConfig {
    pub url: String,
    pub anon_key: String,
}

/// Session holder shared between the app (which owns sign-in and token
/// refresh in the UI) and the uploader.
#[derive(Default)]
pub struct Auth {
    session: RwLock<Option<Session>>,
    changed: Notify,
}

impl Auth {
    pub async fn get(&self) -> Option<Session> {
        self.session.read().await.clone()
    }
    pub async fn set(&self, session: Option<Session>) {
        *self.session.write().await = session;
        self.changed.notify_waiters();
    }
    /// Wait until the session changes (or the timeout passes).
    pub async fn changed(&self, timeout: Duration) {
        let _ = tokio::time::timeout(timeout, self.changed.notified()).await;
    }
}

#[derive(Clone)]
pub struct Backend {
    pub config: BackendConfig,
    http: reqwest::Client,
}

fn map_err(e: reqwest::Error) -> ApiError {
    ApiError::Network(e.to_string())
}

impl Backend {
    pub fn new(config: BackendConfig) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .user_agent(concat!("nimbus-tracker/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("http client");
        Self { config: BackendConfig { url: config.url.trim_end_matches('/').to_string(), ..config }, http }
    }

    pub fn http(&self) -> &reqwest::Client {
        &self.http
    }

    async fn check(res: reqwest::Response) -> Result<reqwest::Response, ApiError> {
        let status = res.status().as_u16();
        if res.status().is_success() {
            return Ok(res);
        }
        let body = res.text().await.unwrap_or_default();
        Err(match status {
            401 => ApiError::Unauthorized,
            403 if body.contains("JWT") => ApiError::Unauthorized,
            409 => ApiError::Conflict,
            500..=599 => ApiError::Server(status, body),
            _ => ApiError::Rejected(status, body),
        })
    }

    async fn token_request(&self, grant: &str, body: Value) -> Result<Session, ApiError> {
        let res = self
            .http
            .post(format!("{}/auth/v1/token", self.config.url))
            .query(&[("grant_type", grant)])
            .header("apikey", &self.config.anon_key)
            .json(&body)
            .send()
            .await
            .map_err(map_err)?;
        let v: Value = Self::check(res).await?.json().await.map_err(map_err)?;
        Ok(Session {
            access_token: v["access_token"].as_str().unwrap_or_default().to_string(),
            refresh_token: v["refresh_token"].as_str().map(String::from),
            user_id: v["user"]["id"].as_str().unwrap_or_default().to_string(),
            expires_at: v["expires_at"].as_i64(),
        })
    }

    pub async fn sign_in(&self, email: &str, password: &str) -> Result<Session, ApiError> {
        self.token_request("password", serde_json::json!({ "email": email, "password": password })).await
    }

    pub async fn refresh(&self, refresh_token: &str) -> Result<Session, ApiError> {
        self.token_request("refresh_token", serde_json::json!({ "refresh_token": refresh_token })).await
    }

    fn rest(&self, method: reqwest::Method, path: &str, token: &str) -> reqwest::RequestBuilder {
        self.http
            .request(method, format!("{}/rest/v1/{}", self.config.url, path))
            .header("apikey", &self.config.anon_key)
            .bearer_auth(token)
    }

    pub async fn insert(&self, token: &str, table: &str, rows: &Value) -> Result<(), ApiError> {
        let res = self
            .rest(reqwest::Method::POST, table, token)
            .header("Prefer", "return=minimal")
            .json(rows)
            .send()
            .await
            .map_err(map_err)?;
        Self::check(res).await.map(|_| ())
    }

    /// PATCH rows where `column = value`.
    pub async fn update(&self, token: &str, table: &str, column: &str, value: &str, body: &Value) -> Result<(), ApiError> {
        let res = self
            .rest(reqwest::Method::PATCH, table, token)
            .query(&[(column, format!("eq.{value}"))])
            .header("Prefer", "return=minimal")
            .json(body)
            .send()
            .await
            .map_err(map_err)?;
        Self::check(res).await.map(|_| ())
    }

    /// DELETE rows where `column = value`.
    pub async fn delete(&self, token: &str, table: &str, column: &str, value: &str) -> Result<(), ApiError> {
        let res = self
            .rest(reqwest::Method::DELETE, table, token)
            .query(&[(column, format!("eq.{value}"))])
            .header("Prefer", "return=minimal")
            .send()
            .await
            .map_err(map_err)?;
        Self::check(res).await.map(|_| ())
    }

    pub async fn rpc(&self, token: &str, function: &str, args: &Value) -> Result<Value, ApiError> {
        let res = self
            .rest(reqwest::Method::POST, &format!("rpc/{function}"), token)
            .json(args)
            .send()
            .await
            .map_err(map_err)?;
        Self::check(res).await?.json().await.map_err(map_err)
    }

    /// GET with a raw PostgREST query string, e.g. `profiles?select=username&id=eq.X`.
    pub async fn select(&self, token: &str, path_and_query: &str) -> Result<Value, ApiError> {
        let res = self.rest(reqwest::Method::GET, path_and_query, token).send().await.map_err(map_err)?;
        Self::check(res).await?.json().await.map_err(map_err)
    }

    /// ICAO of the nearest airport within 5 nm.
    pub async fn nearest_airport(&self, token: &str, lat: f64, lon: f64) -> Result<Option<String>, ApiError> {
        let v = self.rpc(token, "nearest_airport", &serde_json::json!({ "lat": lat, "lon": lon, "max_nm": 5 })).await?;
        Ok(v.get(0).and_then(|r| r["ident"].as_str()).map(String::from))
    }
}

/// Keeps a self-managed session fresh (headless mode only; in the app the
/// UI refreshes and hands over new tokens).
pub fn spawn_refresher(backend: Backend, auth: Arc<Auth>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        loop {
            let Some(s) = auth.get().await else { return };
            let (Some(rt), Some(exp)) = (s.refresh_token.clone(), s.expires_at) else { return };
            let wait = (exp - chrono::Utc::now().timestamp() - 60).max(5) as u64;
            tokio::time::sleep(Duration::from_secs(wait)).await;
            match backend.refresh(&rt).await {
                Ok(new) => auth.set(Some(new)).await,
                Err(_) => tokio::time::sleep(Duration::from_secs(10)).await,
            }
        }
    })
}
