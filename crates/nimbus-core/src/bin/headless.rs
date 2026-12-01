//! Kronos Flight without a window: signs in and tracks flights from the terminal.
//! Used for automated end-to-end tests (with `--sim replay`) and handy on
//! machines without a desktop.
//!
//!   nimbus-headless --url <supabase url> --key <anon key> --email <e> --password <p>
//!                   [--sim auto|msfs|xplane|replay] [--speed 20] [--private]
//!                   [--from EHAM --to EGLL]   (demo route, with --sim replay)

use std::sync::Arc;
use std::time::Duration;

use nimbus_core::replay;
use nimbus_core::supabase::{spawn_refresher, Backend, BackendConfig};
use nimbus_core::tracker::{SimSelection, Tracker, TrackerSettings};

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned()
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let env = |k: &str| std::env::var(k).ok();
    let url = arg(&args, "--url").or(env("NIMBUS_SUPABASE_URL")).ok_or_else(|| anyhow::anyhow!("--url missing"))?;
    let key = arg(&args, "--key").or(env("NIMBUS_SUPABASE_ANON_KEY")).ok_or_else(|| anyhow::anyhow!("--key missing"))?;
    let email = arg(&args, "--email").or(env("NIMBUS_EMAIL")).ok_or_else(|| anyhow::anyhow!("--email missing"))?;
    let password = arg(&args, "--password").or(env("NIMBUS_PASSWORD")).ok_or_else(|| anyhow::anyhow!("--password missing"))?;
    let sim = arg(&args, "--sim").unwrap_or_else(|| "auto".into());
    let speed: f64 = arg(&args, "--speed").and_then(|s| s.parse().ok()).unwrap_or(20.0);

    let config = BackendConfig { url, anon_key: key };
    let backend = Backend::new(config.clone());
    let session = backend.sign_in(&email, &password).await.map_err(|e| anyhow::anyhow!("sign-in failed: {e}"))?;
    let profile = backend
        .select(&session.access_token, &format!("profiles?select=username,simbrief_username&id=eq.{}", session.user_id))
        .await?;
    let username = profile[0]["username"].as_str().unwrap_or("?").to_string();
    let simbrief = profile[0]["simbrief_username"].as_str().map(String::from);
    println!("Signed in as {username}");

    let settings = TrackerSettings {
        sim: match sim.as_str() {
            "msfs" => SimSelection::Msfs,
            "xplane" => SimSelection::Xplane,
            "replay" => SimSelection::Off,
            _ => SimSelection::Auto,
        },
        public_flights: !args.iter().any(|a| a == "--private"),
        simbrief_username: simbrief,
        ..Default::default()
    };
    let data_dir = std::env::var("NIMBUS_HOME").ok().map(Into::into);
    let tracker = Tracker::start(settings, Some(config), data_dir);
    tracker.auth.set(Some(session)).await;
    spawn_refresher(backend, Arc::clone(&tracker.auth));

    let mut logs = tracker.subscribe_logs();
    tokio::spawn(async move {
        while let Ok(l) = logs.recv().await {
            println!("[{}] {}", chrono::DateTime::from_timestamp_millis(l.time).unwrap().format("%H:%M:%S"), l.message);
        }
    });

    if sim == "replay" {
        let from = arg(&args, "--from").unwrap_or_else(|| "EHAM".into());
        let to = arg(&args, "--to").unwrap_or_else(|| "EGLL".into());
        let (Some(dep), Some(arr)) = (replay::demo_airport(&from), replay::demo_airport(&to)) else {
            anyhow::bail!("unknown demo airport; known: {:?}", replay::DEMO_AIRPORTS.iter().map(|a| a.icao).collect::<Vec<_>>());
        };
        tracker.start_demo_route(speed, dep, arr).await;
        let mut status = tracker.watch_status();
        // Wait for the demo to start and finish.
        let _ = tokio::time::timeout(Duration::from_secs(10), status.wait_for(|s| s.demo_running)).await;
        status.wait_for(|s| !s.demo_running).await?;
    } else {
        tokio::signal::ctrl_c().await?;
    }
    println!("Finishing uploads...");
    if tracker.shutdown().await {
        println!("All data uploaded.");
    } else {
        println!("Some uploads are still queued; they are sent next time the tracker runs.");
    }
    Ok(())
}
