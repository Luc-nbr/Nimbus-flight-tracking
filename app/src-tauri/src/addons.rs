//! Add-ons and flights in MSFS for the window: what is on, presets, and
//! starting the simulator with a flight that is ready to go.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use nimbus_core::addons::{self, Failure, Overview, PresetMode};
use nimbus_core::hangar::{self, Hangar};
use nimbus_core::msfs_flight::{self as msfs, Client, Flight, Model, Places, SimScreen, Stand, Start};
use nimbus_core::scenery;
use nimbus_core::simconnect::msfs::MsfsOptions;
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio_util::sync::CancellationToken;

use crate::scenery::Scenery;

/// A start of the simulator, with updates and a full library, may take this long.
const START_PATIENCE: Duration = Duration::from_secs(15 * 60);

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    /// Name of a preset: its add-ons.
    presets: BTreeMap<String, Vec<String>>,
    /// On in every preset.
    always: Vec<String>,
    /// The Community folder add-ons are switched on in, when there are more.
    community: Option<String>,
    /// Switched on by Kronos Flight for a flight: off again when the simulator closes.
    for_flight: Vec<ForFlight>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct ForFlight {
    path: String,
    /// The Community folder it was switched on in.
    community: String,
    /// The add-on with the same folder name that made room for it, and comes back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    instead: Option<String>,
}

/// What was read before, to show at once and while the simulator is off.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Known {
    hangar: hangar::Cache,
    models: Vec<Model>,
}

pub struct Addons {
    dir: PathBuf,
    settings: Mutex<Settings>,
    known: Mutex<Known>,
    /// Links are changed by one request at a time.
    busy: Mutex<()>,
    starting: Mutex<Option<CancellationToken>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn read<T: Default + serde::de::DeserializeOwned>(path: &Path) -> T {
    std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// Through a second file, so that a crash never leaves half a file with presets.
fn write<T: Serialize>(path: &Path, v: &T) -> Result<(), String> {
    let part = path.with_extension("part");
    std::fs::write(&part, serde_json::to_vec(v).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&part, path).map_err(|e| e.to_string())
}

/// What the window shows.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddonsState {
    #[serde(flatten)]
    overview: Overview,
    #[serde(flatten)]
    settings: Settings,
    /// The simulator reads its add-ons when it starts.
    sim_runs: bool,
    /// What did not work, of what was asked last.
    failed: Vec<Failure>,
}

impl Addons {
    pub fn load(data_dir: &Path) -> Arc<Self> {
        Arc::new(Self {
            settings: Mutex::new(read(&data_dir.join("addons.json"))),
            known: Mutex::new(read(&data_dir.join("hangar.json"))),
            dir: data_dir.to_path_buf(),
            busy: Mutex::new(()),
            starting: Mutex::new(None),
        })
    }

    fn save_known(&self) {
        // Only what can be read again: no reason to stop a flight for.
        let _ = write(&self.dir.join("hangar.json"), &*lock(&self.known));
    }

    /// Each airport in a file of its own: the ground plan of a large one is some 200 kB.
    fn airport_file(&self, icao: &str) -> PathBuf {
        self.dir.join("airports").join(format!("{icao}.json"))
    }

    fn save_places(&self, icao: &str, places: &Places) {
        let _ = std::fs::create_dir_all(self.dir.join("airports"));
        let _ = write(&self.airport_file(icao), places);
    }

    fn change(&self, f: impl FnOnce(&mut Settings)) -> Result<(), String> {
        let mut s = lock(&self.settings);
        let mut next = s.clone();
        f(&mut next);
        write(&self.dir.join("addons.json"), &next)?;
        *s = next;
        Ok(())
    }

    fn look(scenery: &Scenery) -> Overview {
        addons::overview(&scenery::used_folders(&scenery.settings()))
    }

    /// The chosen Community folder, or the plain one of the newest simulator.
    fn community(&self, now: &Overview) -> Option<String> {
        let chosen = lock(&self.settings).community.clone();
        let plain = |c: &&addons::Community| c.path.to_ascii_lowercase().ends_with("community");
        let newest = |c: &&addons::Community| c.sim.as_deref() == Some("MSFS 2024");
        now.communities
            .iter()
            .find(|c| Some(&c.path) == chosen.as_ref())
            .or_else(|| now.communities.iter().filter(newest).find(plain))
            .or_else(|| now.communities.iter().find(plain))
            .or(now.communities.first())
            .map(|c| c.path.clone())
    }

    fn state(&self, scenery: &Scenery, failed: Vec<Failure>) -> AddonsState {
        let overview = Self::look(scenery);
        let mut settings = lock(&self.settings).clone();
        settings.community = self.community(&overview);
        AddonsState { overview, settings, sim_runs: msfs::simulator_runs(), failed }
    }

    /// Switch what `what` gives (on, off) for the add-ons as they are now.
    fn switch(&self, scenery: &Scenery, what: impl FnOnce(&Overview, &str, &Settings) -> (Vec<String>, Vec<String>)) -> Result<AddonsState, String> {
        let _one = lock(&self.busy);
        let now = Self::look(scenery);
        let community = self.community(&now).ok_or("No Community folder of a simulator was found on this PC.")?;
        let settings = lock(&self.settings).clone();
        let (on, off) = what(&now, &community, &settings);
        let failed = addons::switch(&now, &community, &on, &off);
        Ok(self.state(scenery, failed))
    }

    /// The pilot decided about these: they stay as they are when the simulator closes.
    fn keep(&self, decided: impl Fn(&str) -> bool) -> Result<(), String> {
        if lock(&self.settings).for_flight.iter().any(|f| decided(&f.path)) {
            self.change(|x| x.for_flight.retain(|f| !decided(&f.path)))?;
        }
        Ok(())
    }

    /// Switch on what a flight needs, and remember what was off before. How many that were.
    fn switch_on_for_flight(&self, scenery: &Scenery, needs: &HashSet<String>) -> Result<(usize, Vec<Failure>), String> {
        let mut count = 0;
        let state = self.switch(scenery, |now, community, _| {
            let on: Vec<String> = now.addons.iter().filter(|x| x.library && needs.contains(&x.path) && !x.on_in.iter().any(|c| c == community)).map(|x| x.path.clone()).collect();
            count = on.len();
            let made_room = addons::in_the_way(now, community, &on);
            for path in &on {
                log::info!("Switching on for the flight: {path}");
            }
            // Before they are on: then a crash cannot leave them on for good.
            // Not saved is no reason to stop a flight for.
            let _ = self.change(|x| {
                for path in &on {
                    let instead = made_room.iter().find(|(p, _)| p == path).map(|(_, other)| other.clone());
                    // Two flights in a row: what was on before the first one comes back.
                    let before = instead.as_ref().and_then(|i| x.for_flight.iter().position(|f| &f.path == i && f.community == community));
                    let instead = before.map_or(instead, |at| x.for_flight.remove(at).instead);
                    let f = ForFlight { path: path.clone(), community: community.to_string(), instead };
                    if !x.for_flight.iter().any(|y| y.path == f.path && y.community == f.community) {
                        x.for_flight.push(f);
                    }
                }
            });
            (on, made_room.into_iter().map(|(_, other)| other).collect())
        })?;
        Ok((count, state.failed))
    }

    /// Switch off what was switched on for a flight, and nothing else. How many went off, and what did not.
    fn switch_off_after_flight(&self, scenery: &Scenery) -> (usize, Vec<Failure>) {
        let _one = lock(&self.busy);
        let settings = lock(&self.settings).clone();
        if settings.for_flight.is_empty() {
            return (0, Vec::new());
        }
        let (off, failed, left) = off_after_flight(&Self::look(scenery), &settings);
        // What did not work is tried again the next time.
        let _ = self.change(|x| x.for_flight = left);
        (off, failed)
    }
}

/// How many went off, what did not and why, and what is left to do.
fn off_after_flight(now: &Overview, settings: &Settings) -> (usize, Vec<Failure>, Vec<ForFlight>) {
    let (mut off, mut failed, mut left) = (0, Vec::new(), Vec::new());
    for f in &settings.for_flight {
        let on = now.addons.iter().any(|a| a.library && a.path == f.path && a.on_in.contains(&f.community));
        let come_back = || f.instead.as_ref().map(|i| addons::switch(now, &f.community, std::slice::from_ref(i), &[]));
        if settings.always.contains(&f.path) {
            continue;
        }
        if !on {
            // It never got on, or is off already: nothing may stand in the way of the other one.
            come_back();
            continue;
        }
        let wrong = addons::switch(now, &f.community, &[], std::slice::from_ref(&f.path));
        if wrong.is_empty() {
            off += 1;
            failed.extend(come_back().unwrap_or_default());
        } else {
            failed.extend(wrong);
            left.push(f.clone());
        }
    }
    (off, failed, left)
}

/// The simulator is closed and no flight waits for it: what was switched on for
/// the flight goes off again. False when a flight is being prepared, which needs them.
pub fn flight_is_over(app: &tauri::AppHandle) -> bool {
    let addons = app.state::<Arc<Addons>>();
    if lock(&addons.starting).is_some() {
        return false;
    }
    undo_flight(app, "The simulator closed");
    true
}

/// Whether an add-on that could not be switched on keeps the flight from
/// starting: only the aircraft itself. Without a livery or a scenery there is
/// still a flight, and MSFS says at the end when it misses something.
fn stops_flight<'a>(failed: &'a [Failure], aircraft_addon: Option<&str>) -> Option<&'a Failure> {
    let folder = Path::new(aircraft_addon?).file_name()?.to_string_lossy();
    failed.iter().find(|f| f.name == folder)
}

fn undo_flight(app: &tauri::AppHandle, why: &str) {
    let shell = app.state::<Arc<crate::shell::Shell>>();
    let (off, failed) = app.state::<Arc<Addons>>().switch_off_after_flight(&app.state::<Arc<Scenery>>());
    if off > 0 {
        shell.log(&format!("{why}: {off} add-on(s) of the flight switched off."));
        let _ = app.emit("addons-changed", ());
    }
    for f in failed {
        shell.log(&format!("{} could not be switched off: {}.", f.name, f.reason));
    }
}

type Both<'a> = (State<'a, Arc<Addons>>, State<'a, Arc<Scenery>>);

async fn background<T: Send + 'static>((addons, scenery): Both<'_>, work: impl FnOnce(&Addons, &Scenery) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let (a, s) = (Arc::clone(&addons), Arc::clone(&scenery));
    tauri::async_runtime::spawn_blocking(move || work(&a, &s)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn addons_state(addons: State<'_, Arc<Addons>>, scenery: State<'_, Arc<Scenery>>) -> Result<AddonsState, String> {
    background((addons, scenery), |a, s| Ok(a.state(s, Vec::new()))).await
}

#[tauri::command]
pub async fn addons_switch(addons: State<'_, Arc<Addons>>, scenery: State<'_, Arc<Scenery>>, on: Vec<String>, off: Vec<String>) -> Result<AddonsState, String> {
    background((addons, scenery), move |a, s| {
        a.keep(|p| on.iter().chain(&off).any(|x| x == p))?;
        a.switch(s, |now, community, _| {
            let room = addons::in_the_way(now, community, &on).into_iter().map(|(_, other)| other);
            let off = off.into_iter().chain(room).collect();
            (on, off)
        })
    })
    .await
}

/// What was switched on for a flight stays on when the simulator closes.
#[tauri::command]
pub async fn addons_keep(addons: State<'_, Arc<Addons>>, scenery: State<'_, Arc<Scenery>>) -> Result<AddonsState, String> {
    background((addons, scenery), |a, s| {
        a.keep(|_| true)?;
        Ok(a.state(s, Vec::new()))
    })
    .await
}

/// Which Community folder add-ons are switched on in.
#[tauri::command]
pub async fn addons_community(addons: State<'_, Arc<Addons>>, scenery: State<'_, Arc<Scenery>>, path: String) -> Result<AddonsState, String> {
    background((addons, scenery), move |a, s| {
        a.change(|x| x.community = Some(path))?;
        Ok(a.state(s, Vec::new()))
    })
    .await
}

/// Keep an add-on on in every preset, or not any more.
#[tauri::command]
pub async fn addons_always(addons: State<'_, Arc<Addons>>, scenery: State<'_, Arc<Scenery>>, paths: Vec<String>, always: bool) -> Result<AddonsState, String> {
    background((addons, scenery), move |a, s| {
        a.change(|x| {
            x.always.retain(|p| !paths.contains(p));
            if always {
                x.always.extend(paths);
            }
        })?;
        Ok(a.state(s, Vec::new()))
    })
    .await
}

/// Save what is on now (of the library) under a name, in place of a preset with that name.
#[tauri::command]
pub async fn addons_preset_save(addons: State<'_, Arc<Addons>>, scenery: State<'_, Arc<Scenery>>, name: String) -> Result<AddonsState, String> {
    background((addons, scenery), move |a, s| {
        let name = name.trim().to_string();
        if name.is_empty() {
            return Err("Give the preset a name.".into());
        }
        let now = Addons::look(s);
        let community = a.community(&now).unwrap_or_default();
        let on = now.addons.iter().filter(|x| x.library && x.on_in.contains(&community)).map(|x| x.path.clone()).collect();
        a.change(|x| {
            x.presets.insert(name, on);
        })?;
        Ok(a.state(s, Vec::new()))
    })
    .await
}

#[tauri::command]
pub async fn addons_preset_rename(addons: State<'_, Arc<Addons>>, scenery: State<'_, Arc<Scenery>>, from: String, to: String) -> Result<AddonsState, String> {
    background((addons, scenery), move |a, s| {
        let to = to.trim().to_string();
        if to.is_empty() || (to != from && lock(&a.settings).presets.contains_key(&to)) {
            return Err(if to.is_empty() { "Give the preset a name.".into() } else { format!("There is already a preset called {to}.") });
        }
        a.change(|x| {
            if let Some(p) = x.presets.remove(&from) {
                x.presets.insert(to, p);
            }
        })?;
        Ok(a.state(s, Vec::new()))
    })
    .await
}

#[tauri::command]
pub async fn addons_preset_delete(addons: State<'_, Arc<Addons>>, scenery: State<'_, Arc<Scenery>>, name: String) -> Result<AddonsState, String> {
    background((addons, scenery), move |a, s| {
        a.change(|x| {
            x.presets.remove(&name);
        })?;
        Ok(a.state(s, Vec::new()))
    })
    .await
}

#[tauri::command]
pub async fn addons_preset_apply(addons: State<'_, Arc<Addons>>, scenery: State<'_, Arc<Scenery>>, name: String, mode: PresetMode) -> Result<AddonsState, String> {
    background((addons, scenery), move |a, s| {
        let preset = lock(&a.settings).presets.get(&name).cloned().ok_or("This preset does not exist any more.")?;
        a.keep(|p| mode == PresetMode::Only || preset.iter().any(|x| x == p))?;
        a.switch(s, |now, community, settings| addons::preset_change(now, community, &preset, &settings.always, mode))
    })
    .await
}

/// Remove links in Community that lead nowhere.
#[tauri::command]
pub async fn addons_remove_broken(addons: State<'_, Arc<Addons>>, scenery: State<'_, Arc<Scenery>>, paths: Vec<String>) -> Result<AddonsState, String> {
    background((addons, scenery), move |a, s| {
        let _one = lock(&a.busy);
        let failed = addons::remove_broken(&Addons::look(s), &paths);
        Ok(a.state(s, failed))
    })
    .await
}

/// Show an add-on's folder in Explorer.
#[tauri::command]
pub async fn addons_open(app: tauri::AppHandle, addons: State<'_, Arc<Addons>>, scenery: State<'_, Arc<Scenery>>, path: String) -> Result<(), String> {
    let wanted = path.clone();
    let known = background((addons, scenery), move |_, s| Ok(Addons::look(s).addons.iter().any(|a| a.path == wanted))).await?;
    if !known {
        return Err("This add-on is not there any more.".into());
    }
    app.opener().open_path(path, None::<&str>).map_err(|e| e.to_string())
}

/// What a flight can be made of.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlightChoices {
    #[serde(flatten)]
    hangar: Hangar,
    /// The simulator's own list, from the last time it ran.
    models: Vec<Model>,
}

/// A connection to a simulator that is ready to answer, or none.
async fn connected() -> Option<Client> {
    Client::open(&MsfsOptions::default(), Duration::from_secs(4)).await.ok()
}

/// MSFS runs: ask which aircraft it has, once it is done loading. Its own and
/// those from the Marketplace are in files only it can read.
pub fn learn_models(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let addons = Arc::clone(&app.state::<Arc<Addons>>());
        while msfs::simulator_runs() {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let Ok(mut sim) = Client::open(&MsfsOptions::default(), Duration::from_secs(180)).await else { continue };
            let mut menu_since = None;
            while let Ok(screen) = sim.screen().await {
                let ready = match screen {
                    SimScreen::Menu => sim.menu_is_quiet(menu_since.get_or_insert_with(Instant::now).elapsed()),
                    SimScreen::Flight => true,
                    SimScreen::Loading => {
                        menu_since = None;
                        false
                    }
                };
                if ready {
                    let Ok(models) = sim.models().await else { break };
                    if models.is_empty() {
                        break;
                    }
                    let new = lock(&addons.known).models != models;
                    if new {
                        lock(&addons.known).models = models;
                        addons.save_known();
                        let _ = app.emit("models-changed", ());
                    }
                    return;
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    });
}

#[tauri::command]
pub async fn flight_choices(addons: State<'_, Arc<Addons>>, scenery: State<'_, Arc<Scenery>>) -> Result<FlightChoices, String> {
    let keep = Arc::clone(&addons);
    if let Some(mut sim) = connected().await {
        if let Some(models) = sim.models().await.ok().filter(|m| !m.is_empty()) {
            lock(&keep.known).models = models;
        }
    }
    background((addons, scenery), |a, s| {
        let now = Addons::look(s);
        let mut cache = std::mem::take(&mut lock(&a.known).hangar);
        let hangar = hangar::hangar(&now.addons, &mut cache);
        let models = {
            let mut known = lock(&a.known);
            known.hangar = cache;
            known.models.clone()
        };
        a.save_known();
        Ok(FlightChoices { hangar, models })
    })
    .await
}

/// The stands and runways of an airport: from the simulator, or as it gave them before.
#[tauri::command]
pub async fn flight_places(addons: State<'_, Arc<Addons>>, icao: String) -> Result<Option<Places>, String> {
    let Some(icao) = airport_code(&icao) else { return Ok(None) };
    if let Some(mut sim) = connected().await {
        if let Ok(places) = sim.places(&icao).await {
            addons.save_places(&icao, &places);
            return Ok(Some(places));
        }
    }
    Ok(std::fs::read(addons.airport_file(&icao)).ok().and_then(|b| serde_json::from_slice(&b).ok()))
}

/// The code of an airport, safe as the name of a file.
fn airport_code(icao: &str) -> Option<String> {
    let icao = icao.trim().to_uppercase();
    ((2..=5).contains(&icao.len()) && icao.bytes().all(|b| b.is_ascii_alphanumeric())).then_some(icao)
}

/// Keep the ground plans of these airports, so a stand can be chosen before the
/// simulator runs the next time. Quietly: one after the other, only new ones.
#[tauri::command]
pub async fn flight_preload(addons: State<'_, Arc<Addons>>, icaos: Vec<String>) -> Result<usize, String> {
    let new: Vec<String> = icaos.iter().filter_map(|i| airport_code(i)).filter(|i| !addons.airport_file(i).exists()).take(150).collect();
    let mut count = 0;
    if new.is_empty() {
        return Ok(count);
    }
    let Some(mut sim) = connected().await else { return Ok(count) };
    for icao in new {
        match sim.places(&icao).await {
            Ok(places) => {
                addons.save_places(&icao, &places);
                count += 1;
            }
            // An airport it does not know, or a simulator that went away.
            Err(_) if sim.screen().await.is_err() => break,
            Err(_) => {}
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    Ok(count)
}

/// A picture of an aircraft or livery, only one that was found in an add-on.
#[tauri::command]
pub async fn flight_image(addons: State<'_, Arc<Addons>>, path: String) -> Result<tauri::ipc::Response, String> {
    let known = lock(&addons.known).hangar.values().any(|(_, h)| h.aircraft.iter().map(|a| &a.image).chain(h.liveries.iter().map(|l| &l.image)).any(|i| i.as_ref() == Some(&path)));
    if !known {
        return Err("This picture is not part of an add-on.".into());
    }
    std::fs::read(path).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

/// The add-ons an aircraft needs, whether on or off now.
#[tauri::command]
pub async fn flight_needs(addons: State<'_, Arc<Addons>>, scenery: State<'_, Arc<Scenery>>, aircraft: String, livery: Option<String>) -> Result<Vec<String>, String> {
    background((addons, scenery), move |a, s| {
        let now = Addons::look(s);
        let mut cache = lock(&a.known).hangar.clone();
        let hangar = hangar::hangar(&now.addons, &mut cache);
        Ok(hangar::needed(&now.addons, &hangar, &aircraft, livery.as_deref()))
    })
    .await
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlightRequest {
    aircraft: String,
    livery: String,
    tail: String,
    airport: String,
    /// Empty: Kronos Flight chooses a stand.
    start: Option<Wish>,
    /// Add-ons that must be on.
    needs: Vec<String>,
    /// The weather, the date and the time.
    #[serde(default)]
    conditions: msfs::Conditions,
}

/// The place the pilot asked for, by its name: "G 12", or runway "18C".
#[derive(Debug, Clone, Deserialize)]
pub struct Wish {
    runway: bool,
    name: String,
    /// Where it is, when it was chosen from another map than the simulator's: that may have another name for it.
    #[serde(default)]
    near: Option<(f64, f64)>,
}

/// What came of it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Ready {
    /// "stand G 12", "runway 18C".
    place: String,
    /// The place that was asked for, when the airport does not have it.
    missing: Option<String>,
    /// Add-ons that could not be switched on, and why.
    without: Vec<Failure>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum Step {
    Addons,
    Simulator,
    Menu,
    Flight,
}

/// A stand where most aircraft fit: the smallest gate of 30 m or more, else the largest place there is.
fn any_stand(places: &Places) -> Option<Stand> {
    let size = |s: &&Stand| (s.radius_m * 100.0) as i64;
    let roomy = |kind: &'static str| places.stands.iter().filter(move |s| s.kind == kind && s.radius_m >= 30.0).min_by_key(size);
    roomy("gate").or_else(|| roomy("ramp")).or_else(|| places.stands.iter().filter(|s| s.kind != "military").max_by_key(size)).cloned()
}

/// Metres between two places on one airport.
fn metres(a: (f64, f64), b: (f64, f64)) -> f64 {
    let north = (b.0 - a.0) * 111_200.0;
    let east = (b.1 - a.1) * 111_320.0 * a.0.to_radians().cos();
    north.hypot(east)
}

/// Within this distance it is the same stand, whatever it is called.
const SAME_STAND_M: f64 = 150.0;

/// The place to start: as the simulator has it now, with the sceneries that are on.
fn place(places: &Places, wish: Option<&Wish>) -> Option<(Start, Ready)> {
    let same = |a: &str, b: &str| {
        let plain = |s: &str| s.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_uppercase().trim_start_matches('0').to_string();
        plain(a) == plain(b)
    };
    let stand = |s: Stand| (format!("stand {}", s.name), Start::Stand(s));
    let runway = |r: msfs::RunwayStart| (format!("runway {}", r.name), Start::Runway(r));
    // The place, and whether it is the one that was asked for.
    let found = wish.and_then(|w| {
        if w.runway {
            return places.runways.iter().find(|r| same(&r.name, &w.name)).map(|r| (runway(r.clone()), true));
        }
        let far = |s: &Stand| w.near.map(|at| metres(at, (s.latitude, s.longitude)));
        if let Some(s) = places.stands.iter().find(|s| same(&s.name, &w.name) && far(s).is_none_or(|m| m < 2.0 * SAME_STAND_M)) {
            return Some((stand(s.clone()), true));
        }
        let parking = places.stands.iter().filter(|s| ["gate", "ramp", "dock", "cargo", "military"].contains(&s.kind.as_str()));
        let (s, m) = parking.filter_map(|s| Some((s, far(s)?))).min_by(|a, b| a.1.total_cmp(&b.1))?;
        Some((stand(s.clone()), m < SAME_STAND_M))
    });
    let missing = wish.filter(|_| !matches!(found, Some((_, true)))).map(|w| w.name.clone());
    let (place, start) = found.map(|(p, _)| p).or_else(|| any_stand(places).map(stand)).or_else(|| places.runways.first().cloned().map(runway))?;
    Some((start, Ready { place, missing, without: Vec::new() }))
}

/// Everything up to the button "Ready to fly" of the simulator.
async fn start_flight(app: &tauri::AppHandle, addons: Arc<Addons>, scenery: Arc<Scenery>, r: FlightRequest) -> Result<Ready, String> {
    let step = |s: Step| {
        let _ = app.emit("msfs-start", s);
    };
    step(Step::Addons);
    let running = tauri::async_runtime::spawn_blocking(msfs::simulator_runs).await.map_err(|e| e.to_string())?;
    if running {
        // Before any add-on is touched: a flight that is going on is never replaced.
        if let Some(mut sim) = connected().await {
            if sim.screen().await.map_err(|e| e.to_string())? == SimScreen::Flight {
                return Err("There is a flight open in the simulator. Go back to its main menu first.".into());
            }
        }
    }
    let (needs, a, s) = (r.needs.clone(), Arc::clone(&addons), Arc::clone(&scenery));
    let (missing, failed) = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        a.switch_on_for_flight(&s, &needs.into_iter().collect())
    })
    .await
    .map_err(|e| e.to_string())??;
    for f in &failed {
        log::warn!("{} could not be switched on for the flight: {}.", f.name, f.reason);
    }
    let own = lock(&addons.known).hangar.values().flat_map(|(_, h)| &h.aircraft).find(|a| a.title == r.aircraft).map(|a| a.addon.clone());
    if let Some(f) = stops_flight(&failed, own.as_deref()) {
        if !running {
            undo_flight(app, "The flight was not started");
        }
        return Err(format!("{} could not be switched on: {}.", f.name, f.reason));
    }
    // What cannot be switched on is no reason to restart for.
    if running && missing > failed.len() {
        return Err("The add-ons for this flight are on now, but the simulator only sees them after a restart. Close it and press Start again.".into());
    }
    if !running {
        step(Step::Simulator);
        msfs::start_simulator().map_err(|e| {
            undo_flight(app, "The simulator did not start");
            e.to_string()
        })?;
    }

    let begin = Instant::now();
    step(Step::Menu);
    let mut sim = loop {
        if begin.elapsed() > START_PATIENCE {
            return Err("The simulator did not reach its main menu.".into());
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
        // It accepts a connection more than a minute before it answers.
        let Ok(mut sim) = Client::open(&MsfsOptions::default(), Duration::from_secs(180)).await else { continue };
        let mut menu_since = None;
        let mut quiet = false;
        while let Ok(screen) = sim.screen().await {
            match screen {
                SimScreen::Menu => quiet = sim.menu_is_quiet(menu_since.get_or_insert_with(Instant::now).elapsed()),
                SimScreen::Flight => return Err("There is a flight open in the simulator. Go back to its main menu first.".into()),
                SimScreen::Loading => menu_since = None,
            }
            if quiet || begin.elapsed() > START_PATIENCE {
                break;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        if quiet {
            break sim;
        }
    };

    step(Step::Flight);
    if let Ok(models) = sim.models().await {
        let there = models.iter().any(|m| m.aircraft == r.aircraft);
        lock(&addons.known).models = models;
        addons.save_known();
        if !there {
            return Err(format!("The simulator does not have the aircraft {}.", r.aircraft));
        }
    }
    let places = sim.places(&r.airport).await.map_err(|e| e.to_string())?;
    let (start, mut ready) = place(&places, r.start.as_ref()).ok_or("This airport has no place to start.")?;
    ready.without = failed;
    let file = addons.dir.join("Kronos Flight.flt");
    let flight = Flight { aircraft: r.aircraft, livery: r.livery, tail: r.tail, airport: r.airport.clone(), start, altitude_m: places.altitude_m, conditions: r.conditions };
    if let Some(icao) = airport_code(&r.airport) {
        addons.save_places(&icao, &places);
    }
    msfs::write_flight(&file, &flight).map_err(|e| e.to_string())?;
    let aircraft = sim.load(&file).await.map_err(|e| e.to_string())?;
    if aircraft != 1 {
        app.state::<Arc<crate::shell::Shell>>().log(&format!("The stand was empty after loading ({aircraft} aircraft got ready), so the flight was loaded again."));
    }
    Ok(ready)
}

/// Get the simulator ready with this flight; nothing when it was cancelled. Tells how far it is with "msfs-start" events.
#[tauri::command]
pub async fn flight_start(app: tauri::AppHandle, addons: State<'_, Arc<Addons>>, scenery: State<'_, Arc<Scenery>>, flight: FlightRequest) -> Result<Option<Ready>, String> {
    let stop = CancellationToken::new();
    {
        let mut starting = lock(&addons.starting);
        if starting.is_some() {
            return Err("A flight is being prepared already.".into());
        }
        *starting = Some(stop.clone());
    }
    let done = tokio::select! {
        r = start_flight(&app, Arc::clone(&addons), Arc::clone(&scenery), flight) => r.map(Some),
        () = stop.cancelled() => Ok(None),
    };
    *lock(&addons.starting) = None;
    done
}

/// Stop preparing. The simulator itself is left running.
#[tauri::command]
pub fn flight_start_cancel(addons: State<'_, Arc<Addons>>) {
    if let Some(t) = lock(&addons.starting).as_ref() {
        t.cancel();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_codes_of_airports_become_files() {
        assert_eq!(airport_code(" eham ").as_deref(), Some("EHAM"));
        assert_eq!(airport_code("..\\x"), None);
        assert_eq!(airport_code("a/b"), None);
    }

    #[test]
    fn only_the_aircraft_itself_stops_a_flight() {
        let failed = [Failure { name: "plane-liveries".into(), reason: "x".into() }, Failure { name: "plane".into(), reason: "y".into() }];
        assert_eq!(stops_flight(&failed[..1], Some("C:/Library/plane")), None);
        assert_eq!(stops_flight(&failed, Some("C:/Library/plane")).unwrap().reason, "y");
        assert_eq!(stops_flight(&failed, None), None);
    }

    /// In folders made for this test, never in those of a simulator on this PC.
    #[test]
    fn only_what_was_switched_on_for_the_flight_goes_off() {
        use nimbus_core::scenery::{FolderKind, SceneryFolder};
        let root = std::env::temp_dir().join(format!("kronos-for-flight-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("Community")).unwrap();
        for name in ["plane", "eham", "tool", "mine"] {
            let dir = root.join("Library").join(name);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("manifest.json"), "{}").unwrap();
        }
        let folder = |name: &str, kind| SceneryFolder { path: root.join(name).display().to_string(), kind, sim: None, custom: false, off: false, exists: true };
        let see = || addons::overview(&[folder("Community", FolderKind::Community), folder("Library", FolderKind::Library)]);
        let on = |o: &Overview| o.addons.iter().filter(|a| !a.on_in.is_empty()).map(|a| a.name.clone()).collect::<Vec<_>>();
        let community = root.join("Community").display().to_string();
        let now = see();
        let path = |name: &str| now.addons.iter().find(|a| a.name == name).unwrap().path.clone();
        assert_eq!(addons::switch(&now, &community, &["plane", "eham", "tool", "mine"].map(path), &[]), []);

        // "mine" was on already; the pilot has "tool" always on since; "gone" left the library.
        let for_flight = [path("plane"), path("eham"), path("tool"), "gone".into()].map(|path| ForFlight { path, community: community.clone(), instead: None }).to_vec();
        let settings = Settings { for_flight, always: vec![path("tool")], ..Default::default() };
        assert_eq!(off_after_flight(&see(), &settings), (2, vec![], vec![]));
        assert_eq!(on(&see()), ["mine", "tool"]);
        assert!(root.join("Library/plane/manifest.json").is_file(), "only the link goes");

        // Another add-on with the same folder name made room for the flight: it is back afterwards.
        let other = root.join("Library/other/mine");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("manifest.json"), "{}").unwrap();
        let now = see();
        let mine = now.addons.iter().find(|a| a.name == "mine" && !a.on_in.is_empty()).unwrap().path.clone();
        let twin = now.addons.iter().find(|a| a.name == "mine" && a.on_in.is_empty()).unwrap().path.clone();
        assert_eq!(addons::switch(&now, &community, &[twin.clone()], &[mine.clone()]), []);
        let settings = Settings { for_flight: vec![ForFlight { path: twin, community: community.clone(), instead: Some(mine.clone()) }], ..Default::default() };
        assert_eq!(off_after_flight(&see(), &settings), (1, vec![], vec![]));
        assert_eq!(see().addons.iter().filter(|a| a.name == "mine" && !a.on_in.is_empty()).map(|a| a.path.clone()).collect::<Vec<_>>(), [mine]);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn what_the_pilot_decides_stays() {
        let dir = std::env::temp_dir().join(format!("kronos-keep-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = Addons::load(&dir);
        a.change(|x| x.for_flight = ["a", "b"].map(|p| ForFlight { path: p.into(), community: "c".into(), instead: None }).to_vec()).unwrap();
        a.keep(|p| p == "a").unwrap();
        // Also after a restart of Kronos Flight.
        let left: Vec<_> = lock(&Addons::load(&dir).settings).for_flight.iter().map(|f| f.path.clone()).collect();
        assert_eq!(left, ["b"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn chooses_a_stand_that_is_large_enough() {
        let stand = |name: &str, kind: &str, radius_m: f64| Stand { name: name.into(), code: "GATE_A".into(), number: 1, suffix: "NONE".into(), kind: kind.into(), latitude: 0.0, longitude: 0.0, heading: 0.0, radius_m, x: 0.0, y: 0.0 };
        let places = |stands: Vec<Stand>| Places { stands, ..Default::default() };
        let pick = |p: Places| any_stand(&p).map(|s| s.name);
        assert_eq!(pick(places(vec![stand("A 1", "gate", 18.0), stand("A 2", "gate", 40.0), stand("A 3", "gate", 33.0), stand("R 1", "ramp", 30.0)])).as_deref(), Some("A 3"));
        assert_eq!(pick(places(vec![stand("P 1", "ramp", 10.0), stand("P 2", "ramp", 14.0), stand("M 1", "military", 50.0)])).as_deref(), Some("P 2"));
        assert_eq!(pick(places(vec![])), None);
    }

    #[test]
    fn starts_where_the_pilot_asked() {
        let stand = Stand { name: "G 12".into(), code: "GATE_G".into(), number: 12, suffix: "NONE".into(), kind: "gate".into(), latitude: 0.0, longitude: 0.0, heading: 0.0, radius_m: 40.0, x: 0.0, y: 0.0 };
        let runway = msfs::RunwayStart { name: "04".into(), number: 4, designator: "NONE".into(), latitude: 0.0, longitude: 0.0, heading: 40.0, altitude_m: 0.0 };
        let places = Places { altitude_m: 0.0, stands: vec![Stand { name: "A 1".into(), radius_m: 30.0, ..stand.clone() }, stand], runways: vec![runway], ..Default::default() };
        let go = |runway: bool, name: &str| place(&places, Some(&Wish { runway, name: name.into(), near: None })).unwrap().1;
        assert_eq!(go(false, "g12"), Ready { place: "stand G 12".into(), missing: None, without: vec![] });
        assert_eq!(go(true, "4"), Ready { place: "runway 04".into(), missing: None, without: vec![] });
        assert_eq!(go(false, "Z 99"), Ready { place: "stand A 1".into(), missing: Some("Z 99".into()), without: vec![] });
        assert_eq!(place(&places, None).unwrap().1.place, "stand A 1");
        assert!(place(&Places::default(), None).is_none());
    }

    #[test]
    fn finds_the_stand_under_another_name() {
        let at = |name: &str, kind: &str, latitude: f64| Stand { name: name.into(), code: "GATE_G".into(), number: 1, suffix: "NONE".into(), kind: kind.into(), latitude, longitude: 4.76, heading: 0.0, radius_m: 40.0, x: 0.0, y: 0.0 };
        let places = Places { stands: vec![at("Gate 7", "gate", 52.3000), at("Parking 8", "ramp", 52.3100), at("Fuel", "fuel", 52.3101)], ..Default::default() };
        let go = |name: &str, near: f64| place(&places, Some(&Wish { runway: false, name: name.into(), near: Some((near, 4.76)) })).unwrap().1;
        // Called differently, but the same place.
        assert_eq!(go("D 12", 52.3101), Ready { place: "stand Parking 8".into(), missing: None, without: vec![] });
        // The same name elsewhere on the airport is not the one that was chosen.
        assert_eq!(go("Gate 7", 52.3099).place, "stand Parking 8");
        // Nothing there: the nearest, and say so.
        assert_eq!(go("D 12", 52.3060), Ready { place: "stand Parking 8".into(), missing: Some("D 12".into()), without: vec![] });
    }
}
