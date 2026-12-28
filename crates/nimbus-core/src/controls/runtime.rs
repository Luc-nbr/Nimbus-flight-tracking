//! Everything together: hears the devices, asks the engine what it means, and
//! has it sent. The app talks to it through [`Controls`].

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, mpsc, oneshot, watch};

use super::devices::{self, Device, Event};
use super::engine::{Do, Engine, Fire};
use super::keys::Combo;
use super::output::{self, FindTargets, Heard, Order, Outcome};
use super::panels::{self, Panels, Slot};
use super::ports::Ports;
use super::presets::{self, Label};
use super::script::{self, Program, Run, World};
use super::values::{place, Condition, Family, Place, Source};
use super::{function, Action, Config, CustomKind, FunctionKind, Input, KEYBOARD, STREAM_DECK};
use crate::tracker::TrackerStatus;
use crate::types::SimName;

/// What the screen is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    /// Not on the controls page.
    #[default]
    Off,
    /// Choosing: with Kronos Flight in front, a button only shows itself and does nothing.
    Setup,
    /// Trying out: everything works, and the page shows it.
    Try,
}

/// Something the page may want to show.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Notice {
    Devices { devices: Vec<Device> },
    Button { device: String, control: String, down: bool, first: bool },
    Axis { device: String, control: String, value: f64 },
    Did { binding: Option<String>, what: &'static str, problem: Option<String> },
    /// To be said aloud, whatever page is open.
    Say { text: String },
    Sound { file: String },
    /// Somebody else than the page changed the set-up: Claude.
    Changed { text: String },
}

#[derive(Debug, Clone, Serialize)]
pub struct State {
    pub config: Config,
    pub devices: Vec<Device>,
    /// The buttons that are pressed and the switches that are on.
    pub down: Vec<Input>,
    pub axes: Vec<AxisState>,
    pub panels: Vec<PanelState>,
    pub family: Option<Family>,
}

/// What is known about a panel that Kronos Flight recognises.
#[derive(Debug, Clone, Serialize)]
pub struct PanelState {
    pub device: String,
    /// What is printed at the buttons.
    pub labels: Vec<Label>,
    /// Lights, windows and lines that can be driven.
    pub slots: Vec<Slot>,
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AxisState {
    #[serde(flatten)]
    pub input: Input,
    pub value: f64,
}

#[derive(Default)]
struct Shared {
    config: Config,
    devices: Vec<Device>,
    down: HashSet<Input>,
    axes: HashMap<Input, f64>,
    stage: Stage,
    joysticks: Vec<Device>,
    others: Vec<Device>,
    /// Controls that a Stream Deck has used.
    keys: Vec<String>,
    problems: HashMap<String, String>,
    family: Option<Family>,
    /// What somebody outside wants to know, until when, and what it is.
    asked: HashMap<Source, (Instant, Option<f64>)>,
}

impl Shared {
    /// Everything that is connected, as one list.
    fn gather(&mut self) {
        let deck = (!self.keys.is_empty()).then(|| Device { key: STREAM_DECK.into(), name: "Stream Deck".into(), buttons: self.keys.clone(), ..Default::default() });
        self.devices = self.joysticks.iter().chain(&self.others).cloned().chain(deck).collect();
    }
}

/// Somebody who asks for a value keeps getting it for this long.
const ASKED: Duration = Duration::from_secs(4);
/// The cockpit of an aircraft needs a moment before it listens.
const SYNC_AFTER: Duration = Duration::from_secs(6);

enum Cmd {
    Config,
    Test { action: Action, value: Option<f64> },
    /// A button on the screen, or a key of a Stream Deck.
    Press { input: Input, down: bool },
    Sync,
    Asked,
    Stop(oneshot::Sender<()>),
}

pub struct Controls {
    path: PathBuf,
    shared: Arc<Mutex<Shared>>,
    cmds: mpsc::UnboundedSender<Cmd>,
    orders: mpsc::UnboundedSender<Order>,
    notices: broadcast::Sender<Notice>,
    listening: Arc<dyn Fn() + Send + Sync>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The saved list. One that cannot be read is put aside, not thrown away.
fn load(path: &PathBuf) -> Config {
    let Ok(text) = std::fs::read_to_string(path) else { return Config::default() };
    match serde_json::from_str::<Config>(&text).map_err(|e| e.to_string()).and_then(Config::check) {
        Ok(c) => c,
        Err(_) => {
            let _ = std::fs::rename(path, path.with_extension("unreadable.json"));
            Config::default()
        }
    }
}

impl Controls {
    /// Must be called inside a tokio runtime.
    pub fn start(path: PathBuf, status: watch::Receiver<TrackerStatus>, targets: FindTargets) -> Self {
        let config = load(&path);
        let used = config.profiles.iter().any(|p| !p.bindings.is_empty());
        let shared = Arc::new(Mutex::new(Shared { config, ..Default::default() }));
        let (cmds, cmd_rx) = mpsc::unbounded_channel();
        let (orders, order_rx) = mpsc::unbounded_channel();
        let (outcome_tx, outcome_rx) = mpsc::unbounded_channel();
        let (notices, _) = broadcast::channel(512);
        let (event_tx, event_rx) = mpsc::unbounded_channel();
        tokio::spawn(output::run(targets, order_rx, outcome_tx));
        let work = Work {
            shared: shared.clone(),
            orders: orders.clone(),
            notices: notices.clone(),
            engine: Engine::default(),
            started: Instant::now(),
            moved: HashMap::new(),
            keys: Vec::new(),
            mine: HashMap::new(),
            aircraft: (None, None),
            sim: None,
            values: Values::default(),
            runs: Vec::new(),
            panels: Panels::default(),
            ports: Ports::new({
                let tx = event_tx.clone();
                Arc::new(move |e| {
                    let _ = tx.send(e);
                })
            }),
            boards: HashMap::new(),
            sync_at: None,
        };
        tokio::spawn(work.run(event_rx, cmd_rx, outcome_rx, status));
        // Nobody who does not use this has a thread listening to devices.
        let once = std::sync::Once::new();
        let listening = Arc::new(move || {
            let tx = event_tx.clone();
            once.call_once(|| {
                devices::listen(move |e| {
                    let _ = tx.send(e);
                })
            });
        });
        if used {
            listening();
        }
        Self { path, shared, cmds, orders, notices, listening }
    }

    pub fn state(&self) -> State {
        let s = lock(&self.shared);
        State {
            panels: known_panels(&s),
            family: s.family,
            config: s.config.clone(),
            devices: s.devices.clone(),
            down: s.down.iter().cloned().collect(),
            axes: s.axes.iter().map(|(i, v)| AxisState { input: i.clone(), value: *v }).collect(),
        }
    }

    pub fn save(&self, config: Config) -> Result<Config, String> {
        let config = config.check()?;
        let text = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
        let part = self.path.with_extension("json.part");
        std::fs::write(&part, text).and_then(|()| std::fs::rename(&part, &self.path)).map_err(|e| format!("Your controls could not be saved: {e}"))?;
        lock(&self.shared).config = config.clone();
        let _ = self.cmds.send(Cmd::Config);
        (self.listening)();
        Ok(config)
    }

    /// The same for Claude: the page hears of it, so it does not go on with the old one.
    pub fn change(&self, config: Config, text: &str) -> Result<Config, String> {
        let config = self.save(config)?;
        let _ = self.notices.send(Notice::Changed { text: text.into() });
        Ok(config)
    }

    /// From now on, also when nothing is set up yet.
    pub fn listen(&self) {
        (self.listening)();
    }

    pub fn stage(&self, stage: Stage) {
        lock(&self.shared).stage = stage;
        if stage != Stage::Off {
            (self.listening)();
        }
    }

    /// Do this once, without a button. A lever goes to `value` (0..1, or -1..1).
    pub fn test(&self, action: Action, value: Option<f64>) {
        let _ = self.cmds.send(Cmd::Test { action, value });
    }

    /// Press a button without touching it: on the screen, or with a Stream Deck.
    pub fn press(&self, input: Input, down: bool) {
        if input.device == STREAM_DECK {
            let mut s = lock(&self.shared);
            if input.control.len() <= 40 && s.keys.len() < 500 && !s.keys.contains(&input.control) {
                s.keys.push(input.control.clone());
                s.gather();
                let devices = s.devices.clone();
                drop(s);
                let _ = self.notices.send(Notice::Devices { devices });
            }
        }
        let _ = self.cmds.send(Cmd::Press { input, down });
    }

    /// What is known about the panels now, and whether SimAppPro of WinWing is
    /// running: then two programs write to the same displays.
    pub fn panels(&self) -> (Vec<PanelState>, bool) {
        (known_panels(&lock(&self.shared)), rival())
    }

    /// A text with the values filled in: "{altitude} ft".
    pub fn text(&self, text: &str) -> String {
        struct Told(HashMap<Source, Option<f64>>);
        impl World for Told {
            fn get(&mut self, s: &Source) -> Option<f64> {
                self.0.get(s).copied().flatten()
            }
            fn set(&mut self, _: &str, _: f64) {}
            fn act(&mut self, _: Action, _: Do) {}
        }
        let all = script::sources_in(text);
        let values = self.look(&all);
        script::fill(text, &mut Told(all.into_iter().zip(values).collect()))
    }

    /// Make the cockpit the same as the switches now.
    pub fn sync(&self) {
        let _ = self.cmds.send(Cmd::Sync);
    }

    /// What these are now. The first time nothing is known yet; ask again a moment later.
    pub fn look(&self, sources: &[Source]) -> Vec<Option<f64>> {
        let mut s = lock(&self.shared);
        let until = Instant::now() + ASKED;
        let mut new = false;
        let out = sources
            .iter()
            .take(200)
            .map(|x| {
                let e = s.asked.entry(x.clone()).or_insert_with(|| {
                    new = true;
                    (until, None)
                });
                e.0 = until;
                e.1
            })
            .collect();
        drop(s);
        if new {
            let _ = self.cmds.send(Cmd::Asked);
        }
        out
    }

    /// The sound file of a button, and nothing else on this computer.
    pub fn sound(&self, file: &str) -> Result<Vec<u8>, String> {
        fn has(a: &Action, file: &str) -> bool {
            match a {
                Action::Sound { file: f } => f == file,
                Action::Steps { steps } => steps.iter().any(|s| has(&s.action, file)),
                // Written as play "file" in it.
                Action::Script { text } => text.contains(&format!("\"{file}\"")),
                _ => false,
            }
        }
        const SOUNDS: [&str; 6] = ["mp3", "wav", "ogg", "m4a", "flac", "opus"];
        let path = std::path::Path::new(file);
        let known = lock(&self.shared).config.profiles.iter().flat_map(|p| &p.bindings).any(|b| has(&b.action, file));
        let sound = path.extension().and_then(|e| e.to_str()).is_some_and(|e| SOUNDS.contains(&e.to_ascii_lowercase().as_str()));
        if !known || !sound {
            return Err("This is not a sound of one of your buttons.".into());
        }
        if std::fs::metadata(path).is_ok_and(|m| m.len() > 30 << 20) {
            return Err("This sound file is too large.".into());
        }
        std::fs::read(path).map_err(|_| format!("“{file}” could not be opened."))
    }

    /// The controls in the cockpit of the current aircraft in MSFS.
    pub async fn inputs(&self) -> Result<Vec<String>, String> {
        let (tx, rx) = oneshot::channel();
        let _ = self.orders.send(Order::Inputs(tx));
        rx.await.unwrap_or_else(|_| Err("Kronos Flight is closing.".into()))
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Notice> {
        self.notices.subscribe()
    }

    /// Let go of every key and of X-Plane's axes.
    pub async fn stop(&self) {
        let (tx, rx) = oneshot::channel();
        if self.cmds.send(Cmd::Stop(tx)).is_ok() {
            let _ = tokio::time::timeout(Duration::from_millis(800), rx).await;
        }
    }
}

struct Key {
    input: Input,
    combo: Combo,
    down: bool,
}

struct Work {
    shared: Arc<Mutex<Shared>>,
    orders: mpsc::UnboundedSender<Order>,
    notices: broadcast::Sender<Notice>,
    engine: Engine,
    started: Instant,
    /// Levers that moved since the last tick; some report a thousand times a second.
    moved: HashMap<Input, f64>,
    keys: Vec<Key>,
    /// Keys that we press ourselves, and until when: those are not the pilot's.
    mine: HashMap<String, u64>,
    aircraft: (Option<String>, Option<String>),
    sim: Option<SimName>,
    values: Values,
    runs: Vec<(Option<String>, Run)>,
    panels: Panels,
    ports: Ports,
    /// What boards asked for, and what they were told.
    boards: HashMap<String, BTreeMap<String, Option<String>>>,
    sync_at: Option<Instant>,
}

fn known_panels(s: &Shared) -> Vec<PanelState> {
    let panel = |d: &Device| {
        let (labels, slots) = (presets::labels(&d.key), panels::slots(&d.key));
        (!labels.is_empty() || !slots.is_empty()).then(|| PanelState { device: d.key.clone(), labels, slots, problem: s.problems.get(&d.key).cloned() })
    };
    s.devices.iter().filter_map(panel).collect()
}

#[cfg(windows)]
fn rival() -> bool {
    crate::programs::processes().iter().any(|(_, name)| name.eq_ignore_ascii_case("SimAppPro.exe"))
}

#[cfg(not(windows))]
fn rival() -> bool {
    false
}

/// What is known about the aircraft, and the pilot's own variables.
#[derive(Default)]
struct Values {
    /// Where to find what is looked at, in this aircraft.
    places: HashMap<Source, (Place, f64)>,
    known: HashMap<Place, f64>,
    own: HashMap<String, f64>,
    watched: (Vec<Place>, Option<Family>, bool),
}

impl Values {
    fn get(&self, s: &Source, shared: &Mutex<Shared>) -> Option<f64> {
        match s {
            Source::Own { name } => Some(self.own.get(name).copied().unwrap_or(0.0)),
            Source::Button { input } => Some(lock(shared).down.contains(input) as u8 as f64),
            _ => {
                let (place, by) = self.places.get(s)?;
                self.known.get(place).map(|v| v * by)
            }
        }
    }
}

/// Looks at the values, and leaves what must be done for later.
struct Hands<'a> {
    values: &'a mut Values,
    shared: &'a Mutex<Shared>,
    todo: Vec<(Action, Do)>,
}

impl World for Hands<'_> {
    fn get(&mut self, s: &Source) -> Option<f64> {
        self.values.get(s, self.shared)
    }
    fn set(&mut self, name: &str, value: f64) {
        self.values.own.insert(name.to_string(), value);
    }
    fn act(&mut self, action: Action, what: Do) {
        self.todo.push((action, what));
    }
}

/// Where the simulator says how many engines there are.
fn engines(sim: SimName) -> Option<Source> {
    match sim {
        SimName::Msfs => Some(Source::Variable { name: "NUMBER OF ENGINES".into(), unit: "number".into() }),
        SimName::Xplane => Some(Source::Dataref { name: "sim/aircraft/engine/acf_num_engines".into() }),
        SimName::Replay => None,
    }
}

/// Which program the pilot is in.
#[derive(PartialEq, Clone, Copy)]
enum Front {
    Us,
    Simulator,
    Other,
}

impl Work {
    async fn run(
        mut self,
        mut events: mpsc::UnboundedReceiver<Event>,
        mut cmds: mpsc::UnboundedReceiver<Cmd>,
        mut heard: mpsc::UnboundedReceiver<Heard>,
        mut status: watch::Receiver<TrackerStatus>,
    ) {
        self.refresh();
        let mut tick = tokio::time::interval(Duration::from_millis(12));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut slow = tokio::time::interval(Duration::from_millis(100));
        slow.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut tracker = true;
        loop {
            let busy = !self.moved.is_empty() || !self.keys.is_empty() || !self.runs.is_empty() || self.engine.busy();
            let watching = self.sync_at.is_some() || !self.boards.is_empty() || {
                let s = lock(&self.shared);
                !s.asked.is_empty() || s.config.panels.iter().any(|p| p.on)
            };
            tokio::select! {
                e = events.recv() => match e {
                    Some(e) => self.event(e),
                    None => return,
                },
                c = cmds.recv() => match c {
                    None => return,
                    Some(Cmd::Config) => {
                        // Nothing of X-Plane stays with us when its lever has no function any more.
                        let _ = self.orders.send(Order::GiveBack(None));
                        self.refresh();
                    }
                    Some(Cmd::Test { action, value }) => self.test(action, value),
                    Some(Cmd::Press { input, down }) => self.pressed(input, down, false, true),
                    Some(Cmd::Sync) => self.sync(),
                    Some(Cmd::Asked) => self.watch(),
                    Some(Cmd::Stop(done)) => {
                        let fires = self.engine.let_go();
                        self.fire(fires);
                        self.panels.close();
                        let _ = self.orders.send(Order::GiveBack(Some(done)));
                    }
                },
                Some(h) = heard.recv() => match h {
                    Heard::Outcome(o) => self.outcome(o),
                    Heard::Value(p, v) => drop(self.values.known.insert(p, v)),
                    Heard::Screen(i, data) => if let Some(s) = self.panels.screens.get_mut(i) { *s = Some(data) },
                    Heard::Lost => {
                        self.values.known.clear();
                        self.panels.screens = [None, None];
                    }
                },
                changed = status.changed(), if tracker => match changed {
                    Err(_) => tracker = false,
                    Ok(()) => {
                        let (sim, aircraft) = {
                            let s = status.borrow_and_update();
                            let a = s.aircraft.as_ref();
                            (s.sim, (a.and_then(|a| a.icao.clone()), a.map(|a| a.title.clone())))
                        };
                        if sim != self.sim {
                            self.sim = sim;
                            let _ = self.orders.send(Order::Sim(sim));
                            self.watch();
                        }
                        if aircraft != self.aircraft {
                            self.aircraft = aircraft;
                            let _ = self.orders.send(Order::Aircraft);
                            self.panels.screens = [None, None];
                            self.runs.clear();
                            self.refresh();
                            let start = self.aircraft.1.is_some() && lock(&self.shared).config.sync;
                            self.sync_at = start.then(|| Instant::now() + SYNC_AFTER);
                        }
                    }
                },
                _ = tick.tick(), if busy => self.tick(),
                _ = slow.tick(), if watching => self.slow_tick(),
            }
        }
    }

    fn now(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }

    /// The bindings of this aircraft, when they are others than before.
    fn refresh(&mut self) {
        let (active, midi, boards) = {
            let mut s = lock(&self.shared);
            s.family = self.aircraft.1.as_deref().and_then(Family::of);
            (s.config.active(self.aircraft.0.as_deref(), self.aircraft.1.as_deref()), s.config.midi && s.config.on, s.config.boards.clone())
        };
        self.ports.set(midi, &boards);
        self.boards.retain(|b, _| boards.contains(b));
        if active == self.engine.bindings() {
            return self.watch();
        }
        self.keys.clear();
        for b in active.iter().filter(|b| b.input.device == KEYBOARD) {
            if self.keys.iter().all(|k| k.input != b.input) {
                if let Some(combo) = Combo::parse(&b.input.control) {
                    let down = combo.key_down();
                    self.keys.push(Key { input: b.input.clone(), combo, down });
                }
            }
        }
        let fires = self.engine.set(active);
        self.fire(fires);
        // The levers are where they were, and may work as soon as they move.
        let axes = lock(&self.shared).axes.clone();
        for (i, v) in axes {
            self.engine.axis(&i, v, 0);
        }
        self.watch();
    }

    /// Have the simulator tell everything that somebody looks at, and nothing more.
    fn watch(&mut self) {
        let mut all: HashSet<Source> = HashSet::new();
        for b in self.engine.bindings() {
            all.extend(b.when.iter().map(|c| c.source.clone()));
            all.extend(script::sources_of(&b.action));
        }
        all.extend(self.boards.values().flat_map(|b| b.keys()).map(|n| script::source(n)));
        if self.two_levers() {
            all.extend(self.sim.and_then(engines));
        }
        let (family, screens) = {
            let s = lock(&self.shared);
            let shows = s.config.shows(self.aircraft.0.as_deref(), self.aircraft.1.as_deref());
            let mut screens = false;
            for p in s.config.panels.iter().filter(|p| p.on && s.devices.iter().any(|d| d.key == p.device)) {
                all.extend(panels::sources(&p.device, &shows));
                screens |= panels::slots(&p.device).iter().any(|s| s.kind == panels::Kind::Text);
            }
            all.extend(s.asked.keys().cloned());
            (s.family, screens && matches!(s.family, Some(Family::Ng3 | Family::B777)))
        };
        self.values.places = match self.sim {
            Some(sim) => all.into_iter().filter_map(|s| Some((s.clone(), place(&s, sim, family)?))).collect(),
            None => HashMap::new(),
        };
        let mut places: Vec<Place> = self.values.places.values().map(|p| p.0.clone()).collect::<HashSet<_>>().into_iter().collect();
        // The same order every time, so that nothing is asked again for nothing.
        places.sort_by_cached_key(|p| format!("{p:?}"));
        let want = (places, family, screens);
        if want != self.values.watched {
            self.values.known.retain(|p, _| want.0.contains(p));
            self.values.watched = want.clone();
            let _ = self.orders.send(Order::Watch { places: want.0, family, screens });
        }
    }

    /// What does not have to be at once: displays, boards, and who asked for something.
    fn slow_tick(&mut self) {
        let now = Instant::now();
        let (setups, shows, paths, fewer) = {
            let mut s = lock(&self.shared);
            let before = s.asked.len();
            s.asked.retain(|_, (until, _)| *until > now);
            let fewer = s.asked.len() < before;
            let setups = if s.config.on { s.config.panels.clone() } else { Vec::new() };
            let paths: HashMap<String, String> = s.joysticks.iter().map(|d| (d.key.clone(), d.path.clone())).collect();
            (setups, s.config.shows(self.aircraft.0.as_deref(), self.aircraft.1.as_deref()), paths, fewer)
        };
        if fewer {
            self.watch();
        }
        let asked: Vec<Source> = lock(&self.shared).asked.keys().cloned().collect();
        let values: Vec<Option<f64>> = asked.iter().map(|a| self.values.get(a, &self.shared)).collect();
        {
            let mut s = lock(&self.shared);
            for (a, v) in asked.iter().zip(values) {
                if let Some(e) = s.asked.get_mut(a) {
                    e.1 = v;
                }
            }
        }
        let mut hands = Hands { values: &mut self.values, shared: &self.shared, todo: Vec::new() };
        self.panels.update(&setups, &paths, &shows, &mut hands);
        for (board, names) in &mut self.boards {
            for (name, told) in names {
                let of = script::source(name);
                let text = hands.get(&of).map(|v| script::told(&of, v));
                if text != *told {
                    self.ports.send(board, format!("{name}={}", text.as_deref().unwrap_or("")));
                    *told = text;
                }
            }
        }
        lock(&self.shared).problems = self.panels.problems();
        if self.sync_at.is_some_and(|t| now >= t) {
            self.sync();
        }
    }

    /// The cockpit gets the position of the switches.
    fn sync(&mut self) {
        self.sync_at = None;
        let fires = {
            let s = lock(&self.shared);
            // Of a Stream Deck and of MIDI nobody knows how they are.
            self.engine.positions(&|d| s.joysticks.iter().any(|x| x.key == d) || s.config.boards.iter().any(|b| b == d), &|i| s.down.contains(i))
        };
        self.fire(fires);
    }

    fn notice(&self, n: Notice) {
        if lock(&self.shared).stage != Stage::Off {
            let _ = self.notices.send(n);
        }
    }

    fn event(&mut self, e: Event) {
        match e {
            Event::Ask { device, name } => {
                let names = self.boards.entry(device).or_default();
                if names.len() < 100 {
                    names.insert(name, None);
                    self.watch();
                }
            }
            Event::Devices(_) | Event::Others(_) => {
                let (gone, devices): (Vec<String>, Vec<Device>) = {
                    let mut s = lock(&self.shared);
                    let before = s.devices.clone();
                    match e {
                        Event::Devices(d) => s.joysticks = d,
                        Event::Others(d) => s.others = d,
                        _ => {}
                    }
                    s.gather();
                    let gone = before.iter().filter(|d| s.devices.iter().all(|n| n.key != d.key)).map(|d| d.key.clone()).collect::<Vec<_>>();
                    s.down.retain(|i| !gone.contains(&i.device));
                    s.axes.retain(|i, _| !gone.contains(&i.device));
                    (gone, s.devices.clone())
                };
                // A board that was started again asks again.
                self.boards.retain(|b, _| !gone.contains(b));
                for d in gone {
                    let fires = self.engine.forget(&d);
                    self.fire(fires);
                }
                self.notice(Notice::Devices { devices });
                self.watch();
            }
            Event::Axis { input, value } => {
                self.moved.insert(input, value);
            }
            Event::Button { input, down, first } => self.pressed(input, down, first, false),
        }
    }

    /// `screen`: pressed on purpose for its function, also while choosing.
    fn pressed(&mut self, input: Input, down: bool, first: bool, screen: bool) {
        {
            let mut s = lock(&self.shared);
            if down {
                s.down.insert(input.clone());
            } else {
                s.down.remove(&input);
            }
        }
        if screen && input.device != STREAM_DECK {
            let fires = self.engine.button(&input, down, self.now());
            self.fire(fires);
        } else {
            self.button(&input, down, first);
        }
        self.notice(Notice::Button { device: input.device, control: input.control, down, first });
    }

    fn button(&mut self, input: &Input, down: bool, first: bool) {
        let choosing = lock(&self.shared).stage == Stage::Setup && front() == Front::Us;
        // What began before the page was in front still ends.
        if first || (choosing && !(!down && self.engine.under_way(input))) {
            self.engine.note(input, down);
            return;
        }
        let fires = self.engine.button(input, down, self.now());
        self.fire(fires);
    }

    fn tick(&mut self) {
        for (input, value) in std::mem::take(&mut self.moved) {
            let fires = self.engine.axis(&input, value, self.now());
            self.fire(fires);
            self.notice(Notice::Axis { device: input.device.clone(), control: input.control.clone(), value });
            lock(&self.shared).axes.insert(input, value);
        }
        self.look_at_keys();
        let fires = self.engine.tick(self.now());
        self.fire(fires);
        self.go_on();
    }

    /// Macros and scripts of which the wait is over.
    fn go_on(&mut self) {
        let now = self.now();
        for (binding, mut run) in std::mem::take(&mut self.runs) {
            if run.wake > now {
                self.runs.push((binding, run));
                continue;
            }
            let mut hands = Hands { values: &mut self.values, shared: &self.shared, todo: Vec::new() };
            let more = run.go(now, &mut hands);
            let todo = std::mem::take(&mut hands.todo);
            for (action, what) in todo {
                self.act(binding.clone(), action, what);
            }
            match more {
                Ok(true) => self.runs.push((binding, run)),
                Ok(false) => {}
                Err(problem) => self.outcome(Outcome { binding, what: Do::Tap, problem: Some(problem) }),
            }
        }
    }

    fn holds(&mut self, when: &[Condition]) -> Result<bool, String> {
        script::holds(when, &mut Hands { values: &mut self.values, shared: &self.shared, todo: Vec::new() })
    }

    /// Only the keys that have a function are looked at, and only in the simulator:
    /// somebody who types a message must not lower the gear.
    fn look_at_keys(&mut self) {
        let now = self.now();
        self.mine.retain(|_, until| *until > now);
        let mut place = None;
        for i in 0..self.keys.len() {
            let down = self.keys[i].combo.key_down();
            if down == self.keys[i].down {
                continue;
            }
            self.keys[i].down = down;
            let input = self.keys[i].input.clone();
            if !down {
                if self.engine.under_way(&input) {
                    let fires = self.engine.button(&input, false, now);
                    self.fire(fires);
                } else {
                    self.engine.note(&input, false);
                }
                continue;
            }
            let place = *place.get_or_insert_with(front);
            let here = place == Front::Simulator || (place == Front::Us && lock(&self.shared).stage == Stage::Try);
            let k = &self.keys[i].combo;
            if here && k.held_with() && !self.mine.contains_key(&k.key) {
                let fires = self.engine.button(&input, true, now);
                self.fire(fires);
            }
        }
    }

    fn fire(&mut self, fires: Vec<Fire>) {
        for mut f in fires {
            // A key that went down always comes up again.
            let release = f.what == Do::Up && matches!(f.action, Action::Keys { .. });
            if !f.when.is_empty() && !release {
                match self.holds(&f.when) {
                    Ok(true) => {}
                    Ok(false) => {
                        self.notice(Notice::Did { binding: Some(f.binding), what: "held", problem: None });
                        continue;
                    }
                    Err(problem) => {
                        self.outcome(Outcome { binding: Some(f.binding), what: f.what, problem: Some(problem) });
                        continue;
                    }
                }
            }
            // Something that adds, adds more at once.
            let times = match &mut f.action {
                Action::Custom { value, add: true, .. } | Action::Own { value, change: super::Change::Add, .. } => {
                    *value *= f.times as f64;
                    1
                }
                Action::Function { .. } | Action::Custom { .. } | Action::Keys { .. } => f.times,
                _ => 1,
            };
            for _ in 0..times {
                self.act(Some(f.binding.clone()), f.action.clone(), f.what.clone());
            }
        }
    }

    /// One lever for engines 1 and 2, and another one for 3 and 4.
    fn two_levers(&self) -> bool {
        ["throttle-12", "throttle-34"].iter().all(|n| self.engine.bindings().iter().any(|b| matches!(&b.action, Action::Function { id, .. } if id == n)))
    }

    /// Those two levers have one engine each in an aircraft with two: the second
    /// lever would do nothing there, and the first one everything.
    fn one_engine_each(&self, action: Action) -> Action {
        let Action::Function { id, mode } = &action else { return action };
        let one = match id.as_str() {
            "throttle-12" => "throttle-1",
            "throttle-34" => "throttle-2",
            _ => return action,
        };
        let two = self.sim.and_then(engines).and_then(|s| self.values.get(&s, &self.shared)).is_some_and(|n| n.round() == 2.0);
        if two && self.two_levers() { Action::Function { id: one.into(), mode: *mode } } else { action }
    }

    /// Really do it.
    fn act(&mut self, binding: Option<String>, action: Action, what: Do) {
        let problem = match action {
            Action::Keys { keys } => self.keys(&keys, &what).err(),
            Action::Own { name, change, value } => {
                let now = self.values.own.get(&name).copied().unwrap_or(0.0);
                let v = if let Do::Value(v) = what { v } else { script::change(now, change, value) };
                self.values.own.insert(name, v);
                None
            }
            Action::Say { text } => {
                let text = script::fill(&text, &mut Hands { values: &mut self.values, shared: &self.shared, todo: Vec::new() });
                let _ = self.notices.send(Notice::Say { text });
                None
            }
            Action::Sound { file } => {
                let _ = self.notices.send(Notice::Sound { file });
                None
            }
            Action::Steps { steps } => {
                self.start(&binding, Program::steps(&steps));
                None
            }
            Action::Script { text } => match script::compile(&text) {
                Ok(p) => {
                    self.start(&binding, p);
                    None
                }
                Err(m) => Some(format!("Line {} of the script: {}", m.line, m.text)),
            },
            Action::Custom { kind, name, value, add: true } => match self.added(kind, &name, value) {
                Ok(value) => {
                    let _ = self.orders.send(Order::Send { binding, action: Action::Custom { kind, name, value, add: false }, what: Do::Tap });
                    return;
                }
                Err(e) => Some(e),
            },
            action => {
                let action = self.one_engine_each(action);
                let _ = self.orders.send(Order::Send { binding, action, what });
                return;
            }
        };
        self.outcome(Outcome { binding, what, problem });
    }

    /// Pressing again begins again.
    fn start(&mut self, binding: &Option<String>, program: Program) {
        if binding.is_some() {
            self.runs.retain(|r| r.0 != *binding);
        }
        self.runs.push((binding.clone(), Run::new(program)));
        self.go_on();
    }

    /// The variable with this added. It counts at once, for a dial that is faster than the simulator.
    fn added(&mut self, kind: CustomKind, name: &str, value: f64) -> Result<f64, String> {
        let name = name.trim().to_string();
        let source = if kind == CustomKind::Dataref { Source::Dataref { name: name.clone() } } else { Source::Variable { name: name.clone(), unit: String::new() } };
        let now = self.values.get(&source, &self.shared).ok_or_else(|| format!("“{name}” is not known in this aircraft."))?;
        if let Some((place, _)) = self.values.places.get(&source).cloned() {
            self.values.known.insert(place, now + value);
        }
        Ok(now + value)
    }

    fn keys(&mut self, keys: &str, what: &Do) -> Result<(), String> {
        const TAP: Duration = Duration::from_millis(50);
        let combo = Combo::parse(keys).ok_or("There is no such key.")?;
        let now = self.now();
        let ok = match what {
            Do::Down => {
                self.mine.insert(combo.key.clone(), u64::MAX);
                combo.send(true)
            }
            Do::Up => {
                self.mine.insert(combo.key.clone(), now + 150);
                combo.send(false)
            }
            _ => {
                self.mine.insert(combo.key.clone(), now + 250);
                let ok = combo.send(true);
                tokio::spawn(async move {
                    tokio::time::sleep(TAP).await;
                    combo.send(false);
                });
                ok
            }
        };
        if ok { Ok(()) } else { Err("Windows did not let the key through.".into()) }
    }

    fn test(&mut self, action: Action, value: Option<f64>) {
        if matches!(action, Action::Keys { .. }) {
            let problem = Some("A key goes to the program in front. Press your button in the simulator to try it.".to_string());
            return self.outcome(Outcome { binding: None, what: Do::Tap, problem });
        }
        if !matches!(action, Action::Function { .. } | Action::Custom { add: false, .. }) {
            // What it looks at is not watched yet, when it is not saved.
            for s in script::sources_of(&action) {
                let known = self.values.places.contains_key(&s);
                lock(&self.shared).asked.entry(s).or_insert((Instant::now() + ASKED, None));
                if !known {
                    self.watch();
                }
            }
            return self.act(None, action, Do::Tap);
        }
        let axis = matches!(&action, Action::Function { id, .. } if function(id).is_some_and(|f| f.kind == FunctionKind::Axis));
        let what = match (&action, value) {
            (_, Some(v)) if axis => Do::Value(v),
            (Action::Function { mode: super::Mode::On | super::Mode::Follow, .. }, _) => Do::On,
            (Action::Function { mode: super::Mode::Off, .. }, _) => Do::Off,
            _ => Do::Tap,
        };
        let _ = self.orders.send(Order::Send { binding: None, action, what });
    }

    fn outcome(&self, o: Outcome) {
        let what = match o.what {
            Do::Value(_) => "value",
            Do::On => "on",
            Do::Off => "off",
            Do::Up => "up",
            Do::Down | Do::Tap => "",
        };
        self.notice(Notice::Did { binding: o.binding, what, problem: o.problem });
    }
}

#[cfg(windows)]
fn front() -> Front {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    let mut buf = [0u16; 1024];
    // SAFETY: ask which program the window in front belongs to; the handle is closed again.
    let len = unsafe {
        let mut pid = 0;
        GetWindowThreadProcessId(GetForegroundWindow(), &mut pid);
        if pid == std::process::id() {
            return Front::Us;
        }
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return Front::Other;
        }
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut len);
        CloseHandle(h);
        if ok == 0 { 0 } else { len as usize }
    };
    if is_simulator(&String::from_utf16_lossy(&buf[..len])) { Front::Simulator } else { Front::Other }
}

#[cfg(not(windows))]
fn front() -> Front {
    Front::Other
}

/// By the name of its program file.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_simulator(path: &str) -> bool {
    let file = path.rsplit(['\\', '/']).next().unwrap_or_default().to_ascii_lowercase();
    file.starts_with("flightsimulator") || file.starts_with("x-plane")
}

#[cfg(test)]
mod tests {
    use super::super::tests::{binding, does};
    use super::super::{AircraftMatch, Profile, Step};
    use super::*;
    use crate::types::AircraftInfo;

    #[test]
    fn simulators_by_their_file() {
        assert!(is_simulator(r"C:\XboxGames\Microsoft Flight Simulator 2024\Content\FlightSimulator2024.exe"));
        assert!(is_simulator(r"D:\X-Plane 12\X-Plane.exe"));
        assert!(!is_simulator(r"C:\Program Files\Discord\Discord.exe"));
    }

    fn folder(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("kronos-controls-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_broken_file_is_kept_aside() {
        let d = folder("broken");
        let path = d.join("controls.json");
        assert_eq!(load(&path), Config::default());
        std::fs::write(&path, "{ half").unwrap();
        assert_eq!(load(&path), Config::default());
        assert!(d.join("controls.unreadable.json").exists());
        std::fs::remove_dir_all(d).unwrap();
    }

    /// From a press to the message at X-Plane, and another aircraft with another function.
    #[tokio::test]
    async fn a_press_reaches_the_simulator_and_follows_the_aircraft() {
        let sim = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let port = sim.local_addr().unwrap().port();
        let targets: FindTargets = Arc::new(move || output::Targets { xplane: ("127.0.0.1".into(), port), ..Default::default() });
        let mut config = Config::default();
        config.profiles[0].bindings = vec![binding("1", "b1", does("gear"))];
        // The horn of the pilot: a macro, that only sounds when the count of its own is one.
        let mut horn = binding("3", "b2", Action::Steps {
            steps: vec![
                Step { wait: 0, when: vec![], action: Action::Own { name: "horn".into(), change: super::super::Change::Flip, value: 0.0 } },
                Step { wait: 50, when: vec![], action: Action::Say { text: "Horn {horn}".into() } },
            ],
        });
        horn.when = vec![Condition { source: Source::Own { name: "horn".into() }, is: Default::default(), value: 0.0 }];
        config.profiles[0].bindings.push(horn);
        config.profiles.push(Profile {
            id: "c172".into(),
            name: "Cessna".into(),
            aircraft: AircraftMatch { icao: Some("C172".into()), title: None },
            bindings: vec![binding("2", "b1", does("parking-brake"))],
            ..Default::default()
        });
        let shared = Arc::new(Mutex::new(Shared { config, stage: Stage::Try, ..Default::default() }));
        let (orders, order_rx) = mpsc::unbounded_channel();
        let (outcome_tx, outcome_rx) = mpsc::unbounded_channel();
        let (notices, mut heard) = broadcast::channel(64);
        let (events, event_rx) = mpsc::unbounded_channel();
        let ports = Ports::new(Arc::new(|_| {}));
        let (_cmds, cmd_rx) = mpsc::unbounded_channel::<Cmd>();
        let (status, status_rx) = watch::channel(TrackerStatus::default());
        tokio::spawn(output::run(targets, order_rx, outcome_tx));
        let work = Work { shared, orders, notices, engine: Engine::default(), started: Instant::now(), moved: HashMap::new(), keys: vec![], mine: HashMap::new(), aircraft: (None, None), sim: None, values: Values::default(), runs: vec![], panels: Panels::default(), ports, boards: HashMap::new(), sync_at: None };
        tokio::spawn(work.run(event_rx, cmd_rx, outcome_rx, status_rx));

        let press = |down| Event::Button { input: Input { device: "044F:0402".into(), control: "b1".into() }, down, first: false };
        let mut buf = [0u8; 600];
        for (icao, want) in [("A20N", "landing_gear_toggle"), ("C172", "brakes_toggle_max")] {
            status.send_modify(|s| {
                s.sim = Some(SimName::Xplane);
                s.aircraft = Some(AircraftInfo { icao: Some(icao.into()), title: icao.into(), ..Default::default() });
            });
            tokio::time::sleep(Duration::from_millis(100)).await;
            events.send(press(true)).ok();
            let n = tokio::time::timeout(Duration::from_secs(5), sim.recv(&mut buf)).await.unwrap().unwrap();
            let got = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(got.contains(want), "{icao}: {got}");
            events.send(press(false)).ok();
        }
        // The page heard the press, and that it was sent.
        let mut did = false;
        while let Ok(n) = heard.try_recv() {
            did |= matches!(n, Notice::Did { problem: None, .. });
        }
        assert!(did);

        // The first press runs the macro; at the second its condition no longer holds.
        for _ in 0..2 {
            for down in [true, false] {
                events.send(Event::Button { input: Input { device: "044F:0402".into(), control: "b2".into() }, down, first: false }).ok();
            }
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
        let (mut said, mut held) = (vec![], 0);
        while let Ok(n) = heard.try_recv() {
            match n {
                Notice::Say { text } => said.push(text),
                Notice::Did { what: "held", .. } => held += 1,
                _ => {}
            }
        }
        assert_eq!((said, held), (vec!["Horn 1".to_string()], 1));
    }

    #[tokio::test]
    async fn two_levers_for_two_engines() {
        let (orders, mut sent) = mpsc::unbounded_channel();
        let mut work = Work { shared: Default::default(), orders, notices: broadcast::channel(8).0, engine: Engine::default(), started: Instant::now(), moved: HashMap::new(), keys: vec![], mine: HashMap::new(), aircraft: (None, None), sim: None, values: Values::default(), runs: vec![], panels: Panels::default(), ports: Ports::new(Arc::new(|_| {})), boards: HashMap::new(), sync_at: None };
        let (left, right) = (binding("l", "x", does("throttle-12")), binding("r", "y", does("throttle-34")));
        for sim in [SimName::Msfs, SimName::Xplane] {
            for (levers, count, want) in [
                (vec![left.clone(), right.clone()], Some(2.0), ["throttle-1", "throttle-2"]),
                (vec![left.clone(), right.clone()], Some(4.0), ["throttle-12", "throttle-34"]),
                (vec![left.clone(), right.clone()], None, ["throttle-12", "throttle-34"]),
                // One lever alone keeps both engines.
                (vec![left.clone()], Some(2.0), ["throttle-12", "throttle-34"]),
            ] {
                let both = levers.len() == 2;
                work.sim = Some(sim);
                work.engine.set(levers);
                work.watch();
                let at = work.values.places.get(&engines(sim).unwrap()).cloned();
                assert_eq!(at.is_some(), both);
                work.values.known.clear();
                if let (Some((place, _)), Some(n)) = (at, count) {
                    work.values.known.insert(place, n);
                }
                while sent.try_recv().is_ok() {}
                let got = ["throttle-12", "throttle-34"].map(|id| {
                    work.act(None, does(id), Do::Value(0.5));
                    match sent.try_recv() {
                        Ok(Order::Send { action: Action::Function { id, .. }, .. }) => id,
                        _ => panic!("nothing was sent"),
                    }
                });
                assert_eq!(got, want, "{sim:?} {count:?}");
            }
        }
    }

    #[tokio::test]
    async fn only_its_own_sounds_can_be_opened() {
        let d = folder("sound");
        let (mine, other) = (d.join("a.wav"), d.join("b.wav"));
        std::fs::write(&mine, "RIFF").unwrap();
        std::fs::write(&other, "RIFF").unwrap();
        let (_tx, status) = watch::channel(TrackerStatus::default());
        let c = Controls::start(d.join("controls.json"), status, Arc::new(Default::default));
        let mut config = Config::default();
        config.profiles[0].bindings = vec![binding("1", "b1", Action::Sound { file: mine.display().to_string() })];
        lock(&c.shared).config = config;
        assert_eq!(c.sound(&mine.display().to_string()).unwrap(), b"RIFF");
        assert!(c.sound(&other.display().to_string()).is_err());
        std::fs::remove_dir_all(d).unwrap();
    }
}
