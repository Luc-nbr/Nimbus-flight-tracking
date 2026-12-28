//! The pilot's other programs (charts, traffic, a head tracker): started by
//! hand, with Kronos Flight, or with the simulator. A program only gets on the
//! list through the file dialog of the system, never by a path from the window.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use nimbus_core::programs::{self, Moment, SimWatch, Started};
use nimbus_core::tracker::TrackerStatus;
use nimbus_core::types::SimName;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::shell::Shell;

/// How often to look whether the simulator runs.
const LOOK: Duration = Duration::from_secs(3);
/// By then an interrupted flight is back, and a simulator that runs was seen.
const SETTLE: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum When {
    /// As soon as the simulator starts.
    #[default]
    Simulator,
    /// Once it answers, minutes later: some programs need that.
    Connected,
    Kronos,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Program {
    id: u32,
    name: String,
    path: PathBuf,
    /// Starts by itself.
    on: bool,
    #[serde(default)]
    when: When,
    /// Ask it to close when the simulator closes.
    #[serde(default)]
    close: bool,
    #[serde(default)]
    args: String,
}

/// What the window may change.
#[derive(Deserialize)]
pub struct Changes {
    name: String,
    on: bool,
    when: When,
    close: bool,
    args: String,
}

/// What the window shows.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    #[serde(flatten)]
    program: Program,
    exists: bool,
    running: bool,
    /// Windows may be asking for administrator rights.
    starting: bool,
    /// Why it did not start the last time.
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    programs: Vec<Shown>,
    /// The simulator was open before Kronos Flight, so nothing starts with it.
    sim_ran_already: bool,
}

pub struct Programs {
    file: PathBuf,
    list: Mutex<Vec<Program>>,
    errors: Mutex<BTreeMap<u32, String>>,
    /// Being started now, so nothing is started twice.
    starting: Mutex<BTreeSet<u32>>,
    /// What Kronos Flight started itself, and so may ask to close.
    started: Mutex<BTreeMap<u32, Started>>,
    sim_ran_already: AtomicBool,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Programs {
    pub fn load(data_dir: &Path) -> Arc<Self> {
        let file = data_dir.join("programs.json");
        let list = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Arc::new(Self {
            file,
            list: Mutex::new(list),
            errors: Mutex::default(),
            starting: Mutex::default(),
            started: Mutex::default(),
            sim_ran_already: AtomicBool::new(false),
        })
    }

    /// Through a second file, so that a crash never leaves half a list.
    fn change(&self, f: impl FnOnce(&mut Vec<Program>)) -> Result<(), String> {
        let mut list = lock(&self.list);
        let mut next = list.clone();
        f(&mut next);
        let part = self.file.with_extension("part");
        std::fs::write(&part, serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        std::fs::rename(&part, &self.file).map_err(|e| e.to_string())?;
        *list = next;
        Ok(())
    }

    fn add(&self, paths: Vec<PathBuf>) -> Result<(), String> {
        self.change(|list| {
            for path in paths {
                if list.iter().any(|p| p.path == path) {
                    continue;
                }
                let id = list.iter().map(|p| p.id).max().unwrap_or(0) + 1;
                let name = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
                list.push(Program { id, name, path, on: true, when: When::default(), close: false, args: String::new() });
            }
        })
    }

    /// Whether each of these runs, started by Kronos Flight or not.
    fn running(&self, list: &[Program]) -> Vec<bool> {
        let by_file = programs::running(&list.iter().map(|p| p.path.as_path()).collect::<Vec<_>>());
        let started = lock(&self.started);
        list.iter().zip(by_file).map(|(p, runs)| runs || started.get(&p.id).is_some_and(Started::runs)).collect()
    }

    fn overview(&self) -> Overview {
        let list = lock(&self.list).clone();
        let running = self.running(&list);
        let (errors, starting) = (lock(&self.errors).clone(), lock(&self.starting).clone());
        let shown = |(program, running): (Program, bool)| Shown {
            exists: program.path.exists(),
            running,
            starting: starting.contains(&program.id),
            error: errors.get(&program.id).cloned(),
            program,
        };
        Overview { programs: list.into_iter().zip(running).map(shown).collect(), sim_ran_already: self.sim_ran_already.load(Ordering::Relaxed) }
    }

    /// Start it, unless it runs already. Each on a thread of its own: Windows may
    /// ask for administrator rights, and the others do not wait for the answer.
    fn start(self: &Arc<Self>, p: Program, shell: &Arc<Shell>) {
        if !lock(&self.starting).insert(p.id) {
            return;
        }
        let (me, shell) = (Arc::clone(self), Arc::clone(shell));
        std::thread::spawn(move || {
            if !me.running(std::slice::from_ref(&p))[0] {
                match programs::start(&p.path, &p.args) {
                    Ok(started) => {
                        lock(&me.errors).remove(&p.id);
                        lock(&me.started).insert(p.id, started);
                        shell.log(&format!("Started {}.", p.name));
                    }
                    Err(e) => {
                        shell.log(&format!("{} could not be started: {e}", p.name));
                        lock(&me.errors).insert(p.id, e.to_string());
                    }
                }
            }
            lock(&me.starting).remove(&p.id);
        });
    }

    /// What starts by itself at this moment.
    fn due(&self, when: When) -> Vec<Program> {
        lock(&self.list).iter().filter(|p| p.on && p.when == when).cloned().collect()
    }

    fn start_all(self: &Arc<Self>, when: When, shell: &Arc<Shell>) {
        for p in self.due(when) {
            self.start(p, shell);
        }
    }

    /// The simulator closed: ask what Kronos Flight started to close as well.
    fn close_all(&self, shell: &Shell) {
        let list: Vec<Program> = lock(&self.list).iter().filter(|p| p.close).cloned().collect();
        let started = lock(&self.started);
        for p in list {
            let Some(s) = started.get(&p.id).filter(|s| s.runs()) else { continue };
            shell.log(&if s.close() { format!("Asked {} to close.", p.name) } else { format!("{} has no window to close, so it stays open.", p.name) });
        }
    }
}

/// Start the programs that go with Kronos Flight now, and follow the simulator
/// for the others and for the add-ons of a flight.
pub fn setup(app: &AppHandle, data_dir: &Path, status: tokio::sync::watch::Receiver<TrackerStatus>) {
    let programs = Programs::load(data_dir);
    let shell = Arc::clone(&app.state::<Arc<Shell>>());
    app.manage(Arc::clone(&programs));
    let app = app.clone();
    programs.start_all(When::Kronos, &shell);
    std::thread::spawn(move || {
        let mut watch = SimWatch::default();
        let begin = Instant::now();
        // Also at the start: the simulator may have closed while Kronos Flight was closed.
        let mut tidy = true;
        // MSFS was asked which aircraft it has, this time that it runs.
        let mut asked = false;
        loop {
            // A demo flight is not a simulator.
            let connected = status.borrow().sim.is_some_and(|s| s != SimName::Replay);
            let runs = programs::any_simulator_runs();
            for moment in watch.look(Instant::now(), runs, connected) {
                match moment {
                    Moment::Started => programs.start_all(When::Simulator, &shell),
                    Moment::Connected => programs.start_all(When::Connected, &shell),
                    Moment::Closed => {
                        programs.close_all(&shell);
                        tidy = true;
                    }
                }
            }
            if status.borrow().sim == Some(SimName::Msfs) {
                if !std::mem::replace(&mut asked, true) {
                    crate::addons::learn_models(&app);
                }
            } else if !runs {
                asked = false;
            }
            // After a crash the flight waits: the pilot needs its aircraft to carry on.
            let waits = status.borrow().flight.is_some();
            if runs || connected {
                tidy = false;
            } else if tidy && !waits && begin.elapsed() > SETTLE && crate::addons::flight_is_over(&app) {
                tidy = false;
            }
            programs.sim_ran_already.store(watch.ran_already(), Ordering::Relaxed);
            std::thread::sleep(LOOK);
        }
    });
}

async fn background(programs: State<'_, Arc<Programs>>, work: impl FnOnce(&Arc<Programs>) -> Result<(), String> + Send + 'static) -> Result<Overview, String> {
    let p = Arc::clone(&programs);
    tauri::async_runtime::spawn_blocking(move || work(&p).map(|()| p.overview())).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn programs_state(programs: State<'_, Arc<Programs>>) -> Result<Overview, String> {
    background(programs, |_| Ok(())).await
}

/// Ask which programs, and put them on the list.
#[tauri::command]
pub async fn programs_add(app: AppHandle, programs: State<'_, Arc<Programs>>) -> Result<Overview, String> {
    background(programs, move |p| {
        let mut dialog = app.dialog().file().set_title("Choose a program");
        if cfg!(windows) {
            dialog = dialog.add_filter("Programs", &["exe", "bat", "cmd", "lnk", "url", "appref-ms"]);
        }
        let Some(files) = dialog.blocking_pick_files() else { return Ok(()) };
        p.add(files.into_iter().filter_map(|f| f.into_path().ok()).collect())
    })
    .await
}

#[tauri::command]
pub async fn programs_change(programs: State<'_, Arc<Programs>>, id: u32, to: Changes) -> Result<Overview, String> {
    background(programs, move |p| {
        p.change(|list| {
            if let Some(x) = list.iter_mut().find(|x| x.id == id) {
                if !to.name.trim().is_empty() {
                    x.name = to.name.trim().to_string();
                }
                x.on = to.on;
                x.when = to.when;
                x.close = to.close;
                x.args = to.args.trim().to_string();
            }
        })
    })
    .await
}

/// Take it off the list. The program itself stays on the PC, and open if it is.
#[tauri::command]
pub async fn programs_remove(programs: State<'_, Arc<Programs>>, id: u32) -> Result<Overview, String> {
    background(programs, move |p| {
        p.change(|list| list.retain(|x| x.id != id))?;
        // The next program on the list may get its number.
        lock(&p.errors).remove(&id);
        lock(&p.started).remove(&id);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn programs_start(programs: State<'_, Arc<Programs>>, shell: State<'_, Arc<Shell>>, id: u32) -> Result<Overview, String> {
    let shell = Arc::clone(&shell);
    background(programs, move |p| {
        let program = lock(&p.list).iter().find(|x| x.id == id).cloned().ok_or("This program is not on the list any more.")?;
        p.start(program, &shell);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_list() {
        let dir = std::env::temp_dir().join(format!("kronos-programs-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = Programs::load(&dir);
        p.add(vec!["/tools/Charts.exe".into(), "/tools/Traffic.exe".into(), "/tools/Charts.exe".into()]).unwrap();
        p.change(|l| l[1].when = When::Connected).unwrap();
        p.change(|l| l.retain(|x| x.id != 1)).unwrap();
        p.add(vec!["/tools/Radio.exe".into()]).unwrap();
        let again: Vec<_> = lock(&Programs::load(&dir).list).iter().map(|x| (x.id, x.name.clone(), x.on, x.when)).collect();
        assert_eq!(again, [(2, "Traffic".into(), true, When::Connected), (3, "Radio".into(), true, When::Simulator)]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn only_what_is_on_starts_by_itself() {
        let dir = std::env::temp_dir().join(format!("kronos-programs-due-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = Programs::load(&dir);
        p.add(vec!["/tools/A.exe".into(), "/tools/B.exe".into(), "/tools/C.exe".into()]).unwrap();
        p.change(|l| {
            l[1].on = false;
            l[2].when = When::Kronos;
        })
        .unwrap();
        let names = |w| p.due(w).into_iter().map(|x| x.name).collect::<Vec<_>>();
        assert_eq!((names(When::Simulator), names(When::Connected), names(When::Kronos)), (vec!["A".to_string()], vec![], vec!["C".to_string()]));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
