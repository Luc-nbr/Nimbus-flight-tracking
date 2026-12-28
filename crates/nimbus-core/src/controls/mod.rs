//! The pilot's own controls: buttons, levers and keys that Kronos Flight turns
//! into functions of the simulator.
//!
//! [`devices`] reads joysticks, throttles and pedals in the background (it only
//! listens, so the simulator keeps them too), [`engine`] decides what a press or
//! a movement means, [`output`] sends that to MSFS or X-Plane, and [`runtime`]
//! ties them together. [`msfs_profiles`] looks up what MSFS itself does with the
//! same button, so nothing happens twice. [`values`] is what Kronos can look at
//! in the simulator, [`script`] does several things in a row, and [`panels`]
//! drives lights and displays on the hardware.

pub mod devices;
pub mod engine;
pub mod keys;
pub mod msfs_profiles;
pub mod output;
pub mod panels;
pub mod ports;
pub mod presets;
pub mod runtime;
pub mod script;
pub mod values;

use std::collections::HashSet;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use values::{Condition, Source};

/// The device name of the keyboard; its controls are combinations like "Ctrl+KeyG".
pub const KEYBOARD: &str = "keyboard";
/// The device name of the keys of a Stream Deck.
pub const STREAM_DECK: &str = "streamdeck";
/// The profile that every aircraft uses.
pub const ALL: &str = "all";

/// A button, axis or key.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Input {
    /// "VID:PID" (with "#2" for a second one of the same), or [`KEYBOARD`].
    pub device: String,
    /// "b12", "hat-up", "x", "slider", or a key combination.
    pub control: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Trigger {
    #[default]
    Press,
    Double,
    Long,
    Release,
}

/// What a button does with something that is on or off.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Toggle,
    On,
    Off,
    /// On while the switch is on, off when it goes off.
    Follow,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CustomKind {
    /// An event of MSFS by its name.
    Event,
    /// A control of the aircraft's own cockpit in MSFS (an input event).
    Input,
    /// A variable of MSFS, also of the aircraft itself ("L:...").
    Variable,
    /// A command of X-Plane.
    Command,
    /// A dataref of X-Plane.
    Dataref,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Action {
    /// One of [`functions`].
    Function {
        id: String,
        #[serde(default)]
        mode: Mode,
    },
    /// A key for the program in front, held for as long as the button is.
    Keys { keys: String },
    Custom {
        kind: CustomKind,
        name: String,
        #[serde(default)]
        value: f64,
        /// Add the value to what it is now, for a variable that counts.
        #[serde(default)]
        add: bool,
    },
    /// Several things after each other.
    Steps { steps: Vec<Step> },
    /// Something of the pilot's own, that conditions and scripts can look at.
    Own {
        name: String,
        change: Change,
        #[serde(default)]
        value: f64,
    },
    /// Read a text aloud. "{altitude}" in it becomes the altitude.
    Say { text: String },
    /// Play a sound file.
    Sound { file: String },
    Script { text: String },
    /// Nothing: in the profile of an aircraft, to switch off what the button does elsewhere.
    Nothing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Change {
    #[default]
    Set,
    Add,
    /// From 0 to 1 and back.
    Flip,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Step {
    /// Milliseconds before it.
    #[serde(default)]
    pub wait: u32,
    /// Skipped when these do not hold.
    #[serde(default)]
    pub when: Vec<Condition>,
    pub action: Action,
}

/// The longest macro, and the longest wait in one.
pub const MOST_STEPS: usize = 40;
pub const LONGEST_WAIT: u32 = 60_000;

/// How the travel of a lever becomes the value for the simulator.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Shape {
    pub reverse: bool,
    /// Part of the travel around the middle that does nothing, 0..0.5.
    pub deadzone: f64,
    /// Part at both ends that already counts as the end, 0..0.4.
    pub ends: f64,
    /// -1..1; above zero it is calmer around the middle (or at the start).
    pub curve: f64,
}

impl Default for Shape {
    fn default() -> Self {
        // Few levers reach the last bit of their range.
        Self { reverse: false, deadzone: 0.0, ends: 0.01, curve: 0.0 }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Binding {
    pub id: String,
    #[serde(flatten)]
    pub input: Input,
    /// The name of the device when it was chosen, for when it is not connected.
    #[serde(default)]
    pub device_name: String,
    #[serde(default)]
    pub trigger: Trigger,
    /// Only while this other button is held.
    #[serde(default)]
    pub with: Option<Input>,
    pub action: Action,
    #[serde(default)]
    pub shape: Shape,
    /// Again and again for as long as it is held.
    #[serde(default)]
    pub repeat: bool,
    /// Only when all of these hold.
    #[serde(default)]
    pub when: Vec<Condition>,
    /// For a dial: this many times when it turns fast. 0 and 1 are always once.
    #[serde(default)]
    pub faster: u8,
    /// Part of the travel of a lever (0..1) that works like a button.
    #[serde(default)]
    pub zone: Option<[f64; 2]>,
    /// The values at both ends of a lever, for a variable or event of the pilot's own choice.
    #[serde(default)]
    pub range: Option<[f64; 2]>,
    /// Taken over from MSFS: it rests while [`Config::take_over`] is off.
    #[serde(default)]
    pub from_msfs: bool,
}

/// What a light or a display of a panel shows instead of what it always does.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Show {
    pub device: String,
    /// The light, window or line.
    pub slot: String,
    /// Nothing: it stays dark.
    #[serde(default)]
    pub source: Option<Source>,
    /// When a light is on.
    #[serde(default)]
    pub is: values::Compare,
    #[serde(default)]
    pub value: f64,
    /// For a line of a screen; "{altitude}" becomes the altitude.
    #[serde(default)]
    pub text: String,
}

/// A panel of which Kronos drives the lights and displays.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PanelSetup {
    pub device: String,
    pub on: bool,
    /// Percent.
    #[serde(default = "most")]
    pub backlight: u8,
    #[serde(default = "most")]
    pub screen: u8,
    #[serde(default = "most")]
    pub lights: u8,
}

fn most() -> u8 {
    80
}

/// The aircraft a profile is for: by type, or by its name in the simulator.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct AircraftMatch {
    #[serde(default)]
    pub icao: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Profile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub aircraft: AircraftMatch,
    /// Other aircraft that use the same buttons.
    #[serde(default)]
    pub also: Vec<AircraftMatch>,
    #[serde(default)]
    pub bindings: Vec<Binding>,
    #[serde(default)]
    pub shows: Vec<Show>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Config {
    #[serde(default = "yes")]
    pub on: bool,
    /// The first one is for every aircraft.
    pub profiles: Vec<Profile>,
    /// At the start of a flight the cockpit gets the position of the pilot's switches.
    #[serde(default)]
    pub sync: bool,
    /// Kronos does what MSFS did with the pilot's devices.
    #[serde(default, rename = "takeOver")]
    pub take_over: bool,
    #[serde(default)]
    pub panels: Vec<PanelSetup>,
    /// Listen to MIDI devices; only then, because others cannot use them meanwhile.
    #[serde(default)]
    pub midi: bool,
    /// The ports ("COM4") of the pilot's own Arduino boards.
    #[serde(default)]
    pub boards: Vec<String>,
}

fn yes() -> bool {
    true
}

impl Default for Config {
    fn default() -> Self {
        Self { on: true, profiles: vec![Profile { id: ALL.into(), name: "All aircraft".into(), ..Default::default() }], sync: false, take_over: false, panels: Vec::new(), midi: false, boards: Vec::new() }
    }
}

impl Config {
    /// The profile of this aircraft: its exact name goes before its type.
    pub fn profile_for(&self, icao: Option<&str>, title: Option<&str>) -> Option<&Profile> {
        let same = |a: &Option<String>, b: Option<&str>| a.as_deref().zip(b).is_some_and(|(a, b)| a.trim().eq_ignore_ascii_case(b.trim()));
        let find = |fits: &dyn Fn(&AircraftMatch) -> bool| self.profiles.iter().filter(|p| p.id != ALL).find(|p| std::iter::once(&p.aircraft).chain(&p.also).any(fits));
        find(&|a| same(&a.title, title)).or_else(|| find(&|a| a.title.is_none() && same(&a.icao, icao)))
    }

    /// What counts in this aircraft: a control that its own profile uses does not do what it does elsewhere.
    pub fn active(&self, icao: Option<&str>, title: Option<&str>) -> Vec<Binding> {
        if !self.on {
            return Vec::new();
        }
        let counts = |b: &&Binding| self.take_over || !b.from_msfs;
        let own: Vec<&Binding> = self.profile_for(icao, title).map(|p| p.bindings.iter().filter(counts).collect()).unwrap_or_default();
        let taken: HashSet<&Input> = own.iter().map(|b| &b.input).collect();
        let all = self.profiles.iter().filter(|p| p.id == ALL).flat_map(|p| &p.bindings).filter(counts).filter(|b| !taken.contains(&b.input));
        own.iter().copied().chain(all).filter(|b| b.action != Action::Nothing).cloned().collect()
    }

    /// What the lights and displays show in this aircraft; its own profile goes first.
    pub fn shows(&self, icao: Option<&str>, title: Option<&str>) -> Vec<Show> {
        let own = self.profile_for(icao, title).map(|p| p.shows.as_slice()).unwrap_or_default();
        let all = self.profiles.iter().filter(|p| p.id == ALL).flat_map(|p| &p.shows);
        let mut seen = HashSet::new();
        own.iter().chain(all).filter(|s| seen.insert((&s.device, &s.slot))).cloned().collect()
    }

    /// Check a list from outside (a file from another pilot, an older version) before it is used.
    pub fn check(mut self) -> Result<Self, String> {
        if !self.profiles.iter().any(|p| p.id == ALL) {
            self.profiles.insert(0, Config::default().profiles.remove(0));
        }
        self.profiles.sort_by_key(|p| p.id != ALL);
        let mut profiles = HashSet::new();
        let mut bindings = HashSet::new();
        for p in &mut self.profiles {
            if !profiles.insert(p.id.clone()) {
                return Err(format!("There are two profiles with the same number ({}).", p.name));
            }
            for b in &mut p.bindings {
                if b.id.is_empty() || !bindings.insert(b.id.clone()) {
                    return Err("Two buttons have the same number.".into());
                }
                if b.input.device.is_empty() || b.input.control.is_empty() {
                    return Err("A function has no button.".into());
                }
                check_action(&b.action, true)?;
                check_conditions(&b.when)?;
                b.faster = b.faster.min(20);
                b.zone = b.zone.map(|[low, high]| [tidy(low.min(high), 0.0, 1.0), tidy(high.max(low), 0.0, 1.0)]);
                b.range = b.range.filter(|r| r.iter().all(|v| v.is_finite()));
                let s = &mut b.shape;
                s.deadzone = tidy(s.deadzone, 0.0, 0.5);
                s.ends = tidy(s.ends, 0.0, 0.4);
                s.curve = tidy(s.curve, -1.0, 1.0);
            }
            for s in &p.shows {
                check_text(&s.text)?;
                if let Some(source) = &s.source {
                    check_source(source)?;
                }
            }
        }
        for p in &mut self.panels {
            (p.backlight, p.screen, p.lights) = (p.backlight.min(100), p.screen.min(100), p.lights.min(100));
        }
        self.boards.retain(|b| b.strip_prefix("COM").is_some_and(|n| n.parse::<u16>().is_ok()));
        Ok(self)
    }
}

/// Goes to the simulator as it is, in a field of a fixed length.
fn check_name(name: &str) -> Result<(), String> {
    let bad = name.trim().is_empty() || name.len() > 200 || name.chars().any(char::is_control);
    if bad { Err("A function of the simulator has no valid name or value.".into()) } else { Ok(()) }
}

fn check_text(text: &str) -> Result<(), String> {
    if text.len() > 500 { Err("A text is longer than 500 characters.".into()) } else { Ok(()) }
}

fn check_source(s: &Source) -> Result<(), String> {
    match s {
        Source::Variable { name, unit } if unit.len() > 60 => check_name(name).and(Err("A variable has no valid unit.".into())),
        Source::Variable { name, .. } | Source::Dataref { name } | Source::Own { name } => check_name(name),
        Source::Value { id } if values::value(id).is_none() => Err(format!("Kronos cannot look at “{id}”.")),
        _ => Ok(()),
    }
}

fn check_conditions(list: &[Condition]) -> Result<(), String> {
    for c in list {
        check_source(&c.source)?;
        if !c.value.is_finite() {
            return Err("A condition has no valid number.".into());
        }
    }
    Ok(())
}

/// `whole`: by itself, and not a part of something larger.
fn check_action(a: &Action, whole: bool) -> Result<(), String> {
    match a {
        Action::Custom { name, value, .. } | Action::Own { name, value, .. } => {
            check_name(name)?;
            if value.is_finite() { Ok(()) } else { Err("A function of the simulator has no valid name or value.".into()) }
        }
        Action::Say { text } => check_text(text),
        Action::Script { text } if whole => {
            if text.len() > 20_000 {
                return Err("A script is too long.".into());
            }
            // A script with a mistake is kept: the pilot may still be working on it.
            Ok(())
        }
        Action::Steps { steps } if whole => {
            if steps.len() > MOST_STEPS || steps.iter().any(|s| s.wait > LONGEST_WAIT) {
                return Err(format!("At most {MOST_STEPS} steps, with at most a minute before each."));
            }
            steps.iter().try_for_each(|s| check_conditions(&s.when).and_then(|()| check_action(&s.action, false)))
        }
        Action::Script { .. } | Action::Steps { .. } => Err("Steps cannot be put inside steps.".into()),
        _ => Ok(()),
    }
}

fn tidy(v: f64, low: f64, high: f64) -> f64 {
    if v.is_finite() { v.clamp(low, high) } else { 0.0 }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FunctionKind {
    /// Does one thing.
    Button,
    /// Is on or off.
    Switch,
    /// Follows a lever.
    Axis,
}

/// What a function is called in one simulator. An event may have a value: "NAME:1".
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Names {
    pub press: Option<String>,
    pub toggle: Option<String>,
    pub on: Option<String>,
    pub off: Option<String>,
    /// For an axis: everything that gets the value.
    pub set: Vec<String>,
    /// The values at both ends (MSFS).
    pub range: Option<[f64; 2]>,
    /// The dataref that hands this control over to us (X-Plane).
    pub take: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Function {
    pub id: String,
    pub name: String,
    pub group: String,
    pub kind: FunctionKind,
    /// Other words a pilot may look for.
    #[serde(default)]
    pub words: String,
    /// Makes sense to go on while the button is held.
    #[serde(default)]
    pub repeat: bool,
    /// What on and off are called.
    #[serde(default)]
    pub states: Option<[String; 2]>,
    /// What the ends of an axis are called.
    #[serde(default)]
    pub ends: Option<[String; 2]>,
    /// Rests in the middle.
    #[serde(default)]
    pub centre: bool,
    #[serde(default)]
    pub msfs: Option<Names>,
    #[serde(default)]
    pub xplane: Option<Names>,
}

/// Every function a pilot can choose by name.
pub fn functions() -> &'static [Function] {
    static ALL: OnceLock<Vec<Function>> = OnceLock::new();
    ALL.get_or_init(|| serde_json::from_str(include_str!("functions.json")).expect("functions.json"))
}

pub fn function(id: &str) -> Option<&'static Function> {
    functions().iter().find(|f| f.id == id)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub fn binding(id: &str, control: &str, action: Action) -> Binding {
        Binding {
            id: id.into(),
            input: Input { device: "044F:0402".into(), control: control.into() },
            device_name: "Stick".into(),
            trigger: Trigger::Press,
            with: None,
            action,
            shape: Shape::default(),
            repeat: false,
            when: Vec::new(),
            faster: 0,
            zone: None,
            range: None,
            from_msfs: false,
        }
    }

    pub fn does(id: &str) -> Action {
        Action::Function { id: id.into(), mode: Mode::Toggle }
    }

    fn two_profiles() -> Config {
        let mut c = Config::default();
        c.profiles[0].bindings = vec![binding("1", "b1", does("gear")), binding("2", "b2", does("beacon")), binding("3", "b3", does("strobes"))];
        c.profiles.push(Profile {
            id: "a320".into(),
            name: "A320".into(),
            aircraft: AircraftMatch { icao: Some("A20N".into()), title: None },
            bindings: vec![binding("4", "b1", does("toga")), binding("5", "b3", Action::Nothing)],
            ..Default::default()
        });
        c
    }

    #[test]
    fn an_aircraft_changes_only_its_own_buttons() {
        let c = two_profiles();
        let ids = |icao: Option<&str>| c.active(icao, None).iter().map(|b| b.id.clone()).collect::<Vec<_>>();
        assert_eq!(ids(None), ["1", "2", "3"]);
        assert_eq!(ids(Some("C172")), ["1", "2", "3"]);
        // Button 1 does something else, button 3 nothing at all, button 2 the same as always.
        assert_eq!(ids(Some("a20n")), ["4", "2"]);
    }

    #[test]
    fn an_exact_aircraft_goes_before_its_type() {
        let mut c = two_profiles();
        c.profiles.push(Profile {
            id: "fenix".into(),
            name: "Fenix".into(),
            aircraft: AircraftMatch { icao: Some("A20N".into()), title: Some("FenixA320".into()) },
            ..Default::default()
        });
        assert_eq!(c.profile_for(Some("A20N"), Some("FenixA320")).unwrap().id, "fenix");
        assert_eq!(c.profile_for(Some("A20N"), Some("Other A320")).unwrap().id, "a320");
    }

    #[test]
    fn several_aircraft_share_a_profile() {
        let mut c = two_profiles();
        c.profiles[1].also = vec![AircraftMatch { icao: Some("B738".into()), title: None }, AircraftMatch { icao: None, title: Some("My A321".into()) }];
        let of = |c: &Config, icao, title| c.profile_for(icao, title).map(|p| p.id.clone());
        assert_eq!(of(&c, Some("b738"), Some("PMDG 737")).unwrap(), "a320");
        assert_eq!(of(&c, Some("A21N"), Some("My A321")).unwrap(), "a320");
        assert_eq!(of(&c, Some("C172"), None), None);
        // The exact aircraft still goes first, wherever it is.
        c.profiles.push(Profile { id: "own".into(), name: "Own".into(), aircraft: AircraftMatch { icao: None, title: Some("PMDG 737".into()) }, ..Default::default() });
        assert_eq!(of(&c, Some("B738"), Some("PMDG 737")).unwrap(), "own");
        assert_eq!(c.active(Some("B738"), None).len(), 2);
    }

    #[test]
    fn what_came_from_msfs_can_be_switched_off() {
        let mut c = two_profiles();
        c.profiles[1].bindings[0].from_msfs = true;
        c.profiles[0].bindings[1].from_msfs = true;
        let ids = |c: &Config| c.active(Some("A20N"), None).iter().map(|b| b.id.clone()).collect::<Vec<_>>();
        // The button then does again what it does in every aircraft.
        assert_eq!(ids(&c), ["1"]);
        c.take_over = true;
        assert_eq!(ids(&c), ["4", "2"]);
    }

    #[test]
    fn nothing_works_when_it_is_switched_off() {
        let mut c = two_profiles();
        c.on = false;
        assert!(c.active(Some("A20N"), None).is_empty());
    }

    #[test]
    fn a_list_is_saved_and_read_the_same() {
        let c = two_profiles();
        let text = serde_json::to_string(&c).unwrap();
        assert_eq!(serde_json::from_str::<Config>(&text).unwrap().check().unwrap(), c);
    }

    #[test]
    fn a_strange_file_is_refused_or_made_safe() {
        let mut twice = two_profiles();
        twice.profiles[1].bindings[0].id = "1".into();
        assert!(twice.check().is_err());

        let mut wild = two_profiles();
        wild.profiles.remove(0);
        wild.profiles[0].bindings[0].shape.deadzone = 40.0;
        wild.profiles[0].bindings[0].shape.curve = f64::NAN;
        let ok = wild.check().unwrap();
        assert_eq!(ok.profiles[0].id, ALL);
        assert_eq!(ok.profiles[1].bindings[0].shape.deadzone, 0.5);
        assert_eq!(ok.profiles[1].bindings[0].shape.curve, 0.0);
    }

    /// A file of before conditions, macros and panels existed.
    #[test]
    fn an_older_file_still_works() {
        let old = r#"{"on":true,"profiles":[{"id":"all","name":"All aircraft","bindings":[{"id":"1","device":"044F:0402","control":"b1","deviceName":"Stick","trigger":"press","with":null,"action":{"type":"custom","kind":"variable","name":"L:X","value":1},"shape":{"reverse":false,"deadzone":0,"ends":0.01,"curve":0},"repeat":false}]}]}"#;
        let c = serde_json::from_str::<Config>(old).unwrap().check().unwrap();
        let b = &c.profiles[0].bindings[0];
        assert!(b.when.is_empty() && b.zone.is_none() && !c.sync && c.panels.is_empty());
        assert_eq!(b.action, Action::Custom { kind: CustomKind::Variable, name: "L:X".into(), value: 1.0, add: false });
    }

    #[test]
    fn macros_have_limits() {
        let with = |action| {
            let mut c = Config::default();
            c.profiles[0].bindings = vec![binding("1", "b1", action)];
            c.check()
        };
        let step = |wait, action| Step { wait, when: vec![], action };
        assert!(with(Action::Steps { steps: vec![step(500, does("gear")), step(0, Action::Say { text: "Gear".into() })] }).is_ok());
        assert!(with(Action::Steps { steps: vec![step(LONGEST_WAIT + 1, does("gear"))] }).is_err());
        assert!(with(Action::Steps { steps: vec![step(0, Action::Steps { steps: vec![] })] }).is_err());
        assert!(with(Action::Steps { steps: vec![step(0, Action::Custom { kind: CustomKind::Event, name: " ".into(), value: 0.0, add: false })] }).is_err());
    }

    #[test]
    fn an_aircraft_has_its_own_displays() {
        let show = |slot: &str, text: &str| Show { device: "4098:BC1D".into(), slot: slot.into(), source: None, is: Default::default(), value: 0.0, text: text.into() };
        let mut c = two_profiles();
        c.profiles[0].shows = vec![show("speed", "all"), show("heading", "all")];
        c.profiles[1].shows = vec![show("speed", "own")];
        let texts = |icao: Option<&str>| c.shows(icao, None).into_iter().map(|s| s.text).collect::<Vec<_>>();
        assert_eq!(texts(None), ["all", "all"]);
        assert_eq!(texts(Some("A20N")), ["own", "all"]);
    }

    #[test]
    fn every_function_is_complete() {
        let mut seen = HashSet::new();
        for f in functions() {
            assert!(seen.insert(&f.id), "{} is there twice", f.id);
            assert!(f.msfs.is_some() || f.xplane.is_some(), "{} does nothing", f.id);
            assert_eq!(f.kind == FunctionKind::Switch, f.states.is_some(), "{}", f.id);
            assert_eq!(f.kind == FunctionKind::Axis, f.ends.is_some(), "{}", f.id);
            for n in [&f.msfs, &f.xplane].into_iter().flatten() {
                match f.kind {
                    FunctionKind::Button => assert!(n.press.is_some(), "{}", f.id),
                    FunctionKind::Switch => assert!(n.toggle.is_some(), "{}", f.id),
                    FunctionKind::Axis => assert!(!n.set.is_empty(), "{}", f.id),
                }
            }
        }
    }
}
