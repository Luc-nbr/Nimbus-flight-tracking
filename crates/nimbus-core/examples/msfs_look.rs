//! Shows what Kronos Flight finds of the add-ons and in a running MSFS 2024.
//! Only looks: `cargo run -p nimbus-core --example msfs_look -- EHAM`

use std::time::{Duration, Instant};

use nimbus_core::{addons, hangar, msfs_flight, scenery, simconnect::msfs::MsfsOptions};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let icao = std::env::args().nth(1).unwrap_or_else(|| "EHAM".into());
    let t = Instant::now();
    let now = addons::overview(&scenery::folders(&Default::default()));
    println!("{} add-ons in {:?}: {} on, {} in the library, {} without layout.json, {} broken links", now.addons.len(), t.elapsed(), now.addons.iter().filter(|a| !a.on_in.is_empty()).count(), now.addons.iter().filter(|a| a.library).count(), now.addons.iter().filter(|a| a.no_layout).count(), now.broken.len());
    for c in &now.communities {
        println!("  {} ({:?})", c.path.rsplit('\\').next().unwrap_or_default(), c.sim);
    }
    let t = Instant::now();
    let mut cache = hangar::Cache::new();
    let h = hangar::hangar(&now.addons, &mut cache);
    println!("{} aircraft and {} liveries in {:?}", h.aircraft.len(), h.liveries.len(), t.elapsed());
    let t = Instant::now();
    hangar::hangar(&now.addons, &mut cache);
    println!("again in {:?}", t.elapsed());
    for (title, livery) in [("737-800 PAX BW HD", Some("MSFS24_GIA_PKGFF_2026")), ("FNX_320_CFM_SL", None)] {
        println!("{title} needs {:?}", hangar::needed(&now.addons, &h, title, livery).iter().map(|p| p.rsplit('\\').next().unwrap_or_default().to_string()).collect::<Vec<_>>());
    }
    println!("simulator runs: {}", msfs_flight::simulator_runs());
    let mut c = msfs_flight::Client::open(&MsfsOptions::default(), Duration::from_secs(10)).await?;
    println!("screen: {:?}", c.screen().await?);
    let models = c.models().await?;
    let titles: std::collections::HashSet<_> = models.iter().map(|m| &m.aircraft).collect();
    println!("{} models; {} of our {} aircraft are among them", models.len(), h.aircraft.iter().filter(|a| titles.contains(&a.title)).count(), h.aircraft.len());
    let known = |m: &&msfs_flight::Model| h.aircraft.iter().any(|a| a.title == m.aircraft);
    let folder = |m: &&msfs_flight::Model| h.liveries.iter().any(|l| l.name == m.livery);
    println!("liveries of our aircraft: {}, folder found for {}", models.iter().filter(known).filter(|m| !m.livery.is_empty()).count(), models.iter().filter(known).filter(folder).count());
    let places = c.places(&icao).await?;
    println!("{icao}: {} stands, runways {:?}", places.stands.len(), places.runways.iter().map(|r| r.name.as_str()).collect::<Vec<_>>());
    for s in places.stands.iter().step_by(places.stands.len() / 6 + 1) {
        println!("  {} ({}, {:.0} m) {:.5} {:.5} {:.0}°", s.name, s.kind, s.radius_m, s.latitude, s.longitude, s.heading);
    }
    println!("XXXX: {:?}", c.places("XXXX").await.map_err(|e| e.to_string()).map(|p| p.stands.len()));
    Ok(())
}
