//! What MSFS itself does with the buttons of a device. It keeps those choices as
//! readable files; Kronos Flight only looks at them: to warn when one button
//! would do two things, and to take those choices over as its own.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::Serialize;

use super::{function, functions, presets, Action, CustomKind, FunctionKind, Mode, Shape, Trigger};

/// One thing MSFS does with a button, axis or hat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Use {
    /// The product number of the device ("BB3D"); the files do not have its maker.
    pub pid: String,
    /// In our names: "b20", "x", "hat-up".
    pub control: String,
    /// "KEY_APU_STARTER"
    pub action: String,
    /// The pilot's name of that profile in MSFS.
    pub profile: String,
    /// Only MSFS itself can do this: cameras, menus.
    pub stays: bool,
}

/// One thing of MSFS, as Kronos does it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Taken {
    pub control: String,
    /// The button that has to be held.
    pub with: Option<String>,
    pub trigger: Trigger,
    pub action: Action,
    pub shape: Shape,
    pub repeat: bool,
    pub range: Option<[f64; 2]>,
}

/// A profile of MSFS that can be taken over.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Offer {
    pub pid: String,
    pub name: String,
    /// "AIRPLANE", "HELICOPTER", or nothing for the general ones.
    pub category: Option<String>,
    /// The newest of its kind: most likely the one MSFS uses.
    pub current: bool,
    /// When it was changed, in milliseconds since 1970.
    pub changed: u64,
    pub bindings: Vec<Taken>,
    /// What cannot be taken over.
    pub stays: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Found {
    pub uses: Vec<Use>,
    /// Newest first, without the empty ones.
    pub offers: Vec<Offer>,
    /// Every event that MSFS knows, without "KEY_".
    pub events: Vec<String>,
}

struct Profile {
    name: String,
    pid: String,
    category: Option<String>,
    /// When it was changed, in milliseconds since 1970.
    changed: u64,
    does: Vec<Does>,
    /// The curve of every axis that has one.
    curves: HashMap<String, Shape>,
}

#[derive(Debug, Clone, PartialEq)]
struct Does {
    /// In the order they are pressed; the last one does it.
    keys: Vec<String>,
    action: String,
    flag: u32,
}

/// Bits of the flag of an action.
const REPEATS: u32 = 1;
const REVERSED: u32 = 128;

/// Our name for a control from the words in the file ("Joystick Button 20").
fn control(info: &str) -> Option<String> {
    let s = info.trim();
    if let Some(n) = s.strip_prefix("Joystick Button ") {
        return n.trim().parse::<u16>().ok().map(|n| format!("b{n}"));
    }
    let s = s.replace(' ', "").to_ascii_lowercase();
    Some(
        match s.strip_prefix("joystick")? {
            "l-axisx" => "x",
            "l-axisy" => "y",
            "l-axisz" => "z",
            "r-axisx" => "rx",
            "r-axisy" => "ry",
            "r-axisz" => "rz",
            "sliderx" => "slider",
            "slidery" => "slider2",
            "povup" => "hat-up",
            "povright" => "hat-right",
            "povdown" => "hat-down",
            "povleft" => "hat-left",
            _ => return None,
        }
        .to_string(),
    )
}

/// The value of `name="..."` in a tag.
fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let mut from = 0;
    while let Some(i) = tag[from..].find(name) {
        let at = from + i;
        from = at + name.len();
        let before = tag[..at].chars().next_back();
        if let Some(rest) = tag[from..].strip_prefix("=\"") {
            if before.is_none_or(char::is_whitespace) {
                return rest.split('"').next();
            }
        }
    }
    None
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}

/// Read one file; none when it is something else.
fn parse(text: &str, events: &mut BTreeSet<String>) -> Option<Profile> {
    let device = text.find("<Device ")?;
    let tag = &text[device..device + text[device..].find('>')?];
    let pid = format!("{:04X}", attr(tag, "ProductID")?.parse::<u32>().ok()?);
    let name = text.find("<FriendlyName").and_then(|i| {
        let rest = &text[i..];
        let open = rest.find('>')?;
        (!rest[..open].ends_with('/')).then(|| rest[open + 1..].split('<').next().unwrap_or_default().trim())
    });
    let category = text.find("<AircraftInfo").and_then(|i| attr(text[i..].split('>').next()?, "CategoryName")).map(str::to_string);
    let mut does = Vec::new();
    for part in text[device..].split("<Action ").skip(1) {
        let part = part.split("</Action>").next().unwrap_or(part);
        let tag = part.split('>').next().unwrap_or_default();
        let Some(action) = attr(tag, "ActionName") else { continue };
        let flag = attr(tag, "Flag").and_then(|f| f.parse().ok()).unwrap_or(0);
        if let Some(e) = action.strip_prefix("KEY_") {
            events.insert(e.to_string());
        }
        for place in ["Primary", "Secondary"] {
            let Some(inside) = part.split(&format!("<{place}>")).nth(1).and_then(|s| s.split(&format!("</{place}>")).next()) else { continue };
            // One key that is not known makes it something else.
            let keys: Option<Vec<_>> = inside.split("<KEY ").skip(1).map(|k| attr(k.split('>').next()?, "Information").and_then(control)).collect();
            if let Some(keys) = keys.filter(|k| !k.is_empty()) {
                does.push(Does { keys, action: action.to_string(), flag });
            }
        }
    }
    let mut curves = HashMap::new();
    for part in text[device..].split("<Axis ").skip(1) {
        let tag = part.split('>').next().unwrap_or_default();
        let Some(axis) = attr(tag, "AxisName").and_then(axis) else { continue };
        let percent = |name| attr(tag, name).and_then(|v| v.trim().parse::<f64>().ok()).filter(|v| v.is_finite()).unwrap_or(0.0) / 100.0;
        // Below zero is calmer in MSFS; Kronos has it the other way around.
        let curve = -(percent("AxisSensitivy") + percent("AxisSensitivyMinus")) * 50.0;
        let plain = Shape::default();
        let shape = Shape { reverse: false, deadzone: percent("AxisDeadZone").clamp(0.0, 0.5), ends: percent("AxisOutDeadZone").clamp(plain.ends, 0.4), curve: (curve.round() / 100.0).clamp(-1.0, 1.0) };
        if shape != plain {
            curves.insert(axis.to_string(), shape);
        }
    }
    Some(Profile { name: unescape(name.unwrap_or_default()).trim().to_string(), pid, category, changed: 0, does, curves })
}

fn axis(name: &str) -> Option<&'static str> {
    Some(match name {
        "X" => "x",
        "Y" => "y",
        "Z" => "z",
        "rX" => "rx",
        "rY" => "ry",
        "rZ" => "rz",
        "SliderX" => "slider",
        "SliderY" => "slider2",
        _ => return None,
    })
}

fn is_axis(control: &str) -> bool {
    !control.starts_with("hat") && !control.strip_prefix('b').is_some_and(|n| n.parse::<u16>().is_ok())
}

/// Cameras, menus and the like: MSFS does not let another program do these.
fn stays(event: &str) -> bool {
    const PARTS: [&str; 17] = ["CAMERA", "VIEW", "FREELOOK", "CHASE_", "COCKPIT_RESET", "MENU_", "SR_", "GUI_", "TRACKING", "_VR", "_PC_", "FLIGHT_PHASE", "NARRATOR", "PHOTO", "DRONE", "REPLAY", "INTERACTION"];
    PARTS.iter().any(|p| event.contains(p))
}

/// How Kronos does the same.
fn take(d: &Does, curves: &HashMap<String, Shape>) -> Option<Vec<Taken>> {
    let event = d.action.strip_prefix("KEY_")?;
    if stays(event) || d.keys.len() > 2 {
        return None;
    }
    // A lever with a button: the lever does it, whichever is named first.
    let lever = d.keys.iter().position(|k| is_axis(k));
    let last = lever.unwrap_or(d.keys.len() - 1);
    let control = d.keys[last].clone();
    let with = d.keys.iter().enumerate().find(|(i, _)| *i != last).map(|(_, k)| k.clone());
    let one = |trigger, action| Taken { control: control.clone(), with: with.clone(), trigger, action, shape: Shape::default(), repeat: false, range: None };
    let function = |id: &str, mode| Action::Function { id: id.into(), mode };
    let custom = |value| Action::Custom { kind: CustomKind::Event, name: event.into(), value, add: false };
    let moves = event.starts_with("AXIS_") || event.contains("_AXIS_") || (event.starts_with("THROTTLE") && event.ends_with("_SET"));
    if lever.is_some() != moves {
        return None;
    }
    if moves {
        let event = if event == "AXIS_SPOILER_SET" { "SPOILERS_SET" } else { event };
        let f = functions().iter().find(|f| f.msfs.as_ref().is_some_and(|n| n.set == [event]));
        let mut t = one(Trigger::Press, f.map_or_else(|| custom(0.0), |f| function(&f.id, Mode::Toggle)));
        t.shape = curves.get(&control).copied().unwrap_or_default();
        // A stick counts the same in both; a throttle, brake or flap lever is the
        // other way around in MSFS: there the start of the travel is full.
        let centre = f.map_or(event.contains("CYCLIC") || event.contains("TRIM"), |f| f.centre);
        t.shape.reverse = (d.flag & REVERSED != 0) == centre;
        if f.is_none() {
            t.range = Some([if event.starts_with("AXIS_") || event.contains("_AXIS_") { -16383.0 } else { 0.0 }, 16383.0]);
        }
        return Some(vec![t]);
    }
    let known = functions().iter().filter(|f| f.kind != FunctionKind::Axis).find_map(|f| {
        let n = f.msfs.as_ref()?;
        let is = |e: &Option<String>, name: &str| e.as_deref() == Some(name);
        if is(&n.press, event) || is(&n.toggle, event) {
            Some(function(&f.id, Mode::Toggle))
        } else if is(&n.on, event) {
            Some(function(&f.id, Mode::On))
        } else if is(&n.off, event) {
            Some(function(&f.id, Mode::Off))
        } else if is(&n.on, &format!("{event}:1")) || (f.id == "parking-brake" && event == "PARKING_BRAKE_SET") {
            Some(function(&f.id, Mode::Follow))
        } else {
            None
        }
    });
    if known.is_none() && (event.ends_with("_SET") || event.starts_with("SET_") || event.ends_with("_HOLD")) {
        // On for as long as the button is.
        return Some(vec![one(Trigger::Press, custom(1.0)), one(Trigger::Release, custom(0.0))]);
    }
    let mut t = one(Trigger::Press, known.unwrap_or_else(|| custom(0.0)));
    t.repeat = d.flag & REPEATS != 0;
    Some(vec![t])
}

/// Engines 1 and 2 on one lever are one function here.
fn together(mut all: Vec<Taken>) -> Vec<Taken> {
    let id = |t: &Taken| if let Action::Function { id, .. } = &t.action { Some(id.clone()) } else { None };
    for (both, parts) in [("throttle-12", ["throttle-1", "throttle-2"]), ("throttle-34", ["throttle-3", "throttle-4"])] {
        while let Some((i, j)) = all.iter().enumerate().find_map(|(i, a)| {
            let j = all.iter().position(|b| id(a).as_deref() == Some(parts[0]) && id(b).as_deref() == Some(parts[1]) && (&a.control, &a.with, a.shape) == (&b.control, &b.with, b.shape))?;
            Some((i, j))
        }) {
            all[i].action = Action::Function { id: both.into(), mode: Mode::Toggle };
            all.remove(j);
        }
    }
    // On and off with the same press is switching over.
    let mode = |t: &Taken| if let Action::Function { id, mode } = &t.action { Some((id.clone(), *mode)) } else { None };
    while let Some((i, j)) = all.iter().enumerate().find_map(|(i, a)| {
        let (id, _) = mode(a).filter(|m| m.1 == Mode::On)?;
        let j = all.iter().position(|b| mode(b) == Some((id.clone(), Mode::Off)) && (&a.control, &a.with) == (&b.control, &b.with))?;
        Some((i, j))
    }) {
        let (id, _) = mode(&all[i]).expect("just found");
        all[i].action = Action::Function { id, mode: Mode::Toggle };
        all.remove(j);
    }
    all
}

/// A panel with a place for on and one for off: each does only that. MSFS often
/// has something that switches over there, and that ends up the wrong way around.
fn on_and_off(pid: &str, mut all: Vec<Taken>) -> Vec<Taken> {
    // The panels with names are all of WinWing.
    let labels = presets::labels(&format!("4098:{pid}"));
    for on in &labels {
        let Some(what) = on.name.strip_suffix(" on") else { continue };
        let Some(off) = labels.iter().find(|l| l.name.strip_suffix(" off") == Some(what)) else { continue };
        let at = |control: &str| all.iter().position(|t| t.control == control && t.with.is_none() && t.trigger == Trigger::Press);
        let (Some(i), Some(j)) = (at(&on.control), at(&off.control)) else { continue };
        let id = match (&all[i].action, &all[j].action) {
            (Action::Function { id: a, .. }, Action::Function { id: b, .. }) if a == b => a.clone(),
            _ => continue,
        };
        if function(&id).and_then(|f| f.msfs.as_ref()).is_some_and(|n| n.on.is_some() && n.off.is_some()) {
            all[i].action = Action::Function { id: id.clone(), mode: Mode::On };
            all[j].action = Action::Function { id, mode: Mode::Off };
        }
    }
    all
}

fn offers(profiles: &[Profile]) -> Vec<Offer> {
    let mut kinds = BTreeSet::new();
    let mut out: Vec<Offer> = Vec::new();
    for p in profiles {
        let current = kinds.insert((&p.pid, &p.category));
        let (mut bindings, mut left) = (Vec::new(), Vec::new());
        for d in &p.does {
            match take(d, &p.curves) {
                Some(t) => bindings.extend(t.into_iter().filter(|t| !bindings.contains(t)).collect::<Vec<_>>()),
                None if !left.contains(&d.action) => left.push(d.action.clone()),
                None => {}
            }
        }
        let offer = Offer { pid: p.pid.clone(), name: p.name.clone(), category: p.category.clone(), current, changed: p.changed, bindings: on_and_off(&p.pid, together(bindings)), stays: left };
        // MSFS keeps old copies of the same one.
        if !offer.bindings.is_empty() && !out.iter().any(|o| o.pid == offer.pid && o.category == offer.category && o.bindings == offer.bindings) {
            out.push(offer);
        }
    }
    out
}

/// The files of this pilot, wherever MSFS 2024 and 2020 keep them, newest first.
fn files() -> Vec<(SystemTime, PathBuf)> {
    let mut dirs = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        for p in ["Microsoft.Limitless_8wekyb3d8bbwe", "Microsoft.FlightSimulator_8wekyb3d8bbwe"] {
            dirs.push(PathBuf::from(&local).join("Packages").join(p).join("SystemAppData").join("wgs"));
        }
    }
    for steam in ["ProgramFiles(x86)", "ProgramFiles"].into_iter().filter_map(std::env::var_os) {
        for user in std::fs::read_dir(PathBuf::from(steam).join("Steam").join("userdata")).into_iter().flatten().flatten() {
            dirs.extend(["2537590", "1250410"].map(|app| user.path().join(app).join("remote")));
        }
    }
    // The simulator that is played now is the one that was changed last.
    let mut all: Vec<(SystemTime, PathBuf)> = Vec::new();
    for d in dirs {
        walk(&d, 4, &mut all);
    }
    all.sort_by(|a, b| b.0.cmp(&a.0));
    all.truncate(400);
    all
}

fn walk(dir: &Path, deep: u8, out: &mut Vec<(SystemTime, PathBuf)>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(m) = e.metadata() else { continue };
        if m.is_dir() && deep > 0 {
            walk(&e.path(), deep - 1, out);
        } else if m.is_file() && (2_000..8_000_000).contains(&m.len()) {
            out.push((m.modified().unwrap_or(SystemTime::UNIX_EPOCH), e.path()));
        }
    }
}

/// The newest profile of every device counts: one for aeroplanes and one general one.
/// MSFS does not write down which of several it uses.
fn newest(profiles: Vec<Profile>, events: BTreeSet<String>) -> Found {
    let offers = offers(&profiles);
    let mut chosen: BTreeMap<(String, bool), Profile> = BTreeMap::new();
    for p in profiles {
        if p.category.as_deref().is_none_or(|c| c == "AIRPLANE") {
            chosen.entry((p.pid.clone(), p.category.is_some())).or_insert(p);
        }
    }
    let mut uses = Vec::new();
    for p in chosen.into_values() {
        for d in p.does {
            // A combination only does something together with the other button.
            if let [control] = d.keys.as_slice() {
                uses.push(Use { pid: p.pid.clone(), control: control.clone(), stays: take(&d, &p.curves).is_none(), action: d.action, profile: p.name.clone() });
            }
        }
    }
    Found { uses, offers, events: events.into_iter().collect() }
}

/// Look it all up; takes a moment, there are many files.
pub fn find() -> Found {
    let mut events = BTreeSet::new();
    let mut profiles = Vec::new();
    for (changed, f) in files() {
        let Ok(bytes) = std::fs::read(&f) else { continue };
        let head = String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]);
        if head.contains("<Device ") {
            let changed = changed.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
            profiles.extend(parse(&String::from_utf8_lossy(&bytes), &mut events).map(|p| Profile { changed, ..p }));
        }
    }
    newest(profiles, events)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = r#"<?xml version="1.0"?><DefaultInput><Version Num="1"/>
<FriendlyName PlatformAvailability="3" Locked="0">Stick &amp; me</FriendlyName>
<Device DeviceName="Joystick - HOTAS Warthog" GUID="{A}" ProductID="1026" CompositeID="0">
<AircraftInfo CategoryName="AIRPLANE"/>
<Context ContextName="AIRCRAFT">
<Action ActionName="KEY_APU_STARTER" Flag="2"><Primary><KEY Information="Joystick Button 20">19</KEY></Primary></Action>
<Action ActionName="KEY_AXIS_ELEVATOR_SET" Flag="0"><Primary><KEY Information="Joystick L-Axis Y ">1042</KEY></Primary><Secondary><KEY Information="JoystickPov Left">259</KEY></Secondary></Action>
<Action ActionName="KEY_TOGGLE_X" Flag="2"><Primary><KEY Information="Joystick Button 14">13</KEY><KEY Information="Joystick R-Axis X ">770</KEY></Primary></Action>
<Action ActionName="KEY_NOT_USED" Flag="2"/>
</Context></Device></DefaultInput>"#;

    #[test]
    fn reads_a_profile() {
        let mut events = BTreeSet::new();
        let p = parse(FILE, &mut events).unwrap();
        assert_eq!((p.name.as_str(), p.pid.as_str(), p.category.as_deref()), ("Stick & me", "0402", Some("AIRPLANE")));
        let does: Vec<(String, &str)> = p.does.iter().map(|d| (d.keys.join("+"), d.action.as_str())).collect();
        assert_eq!(does, [("b20".into(), "KEY_APU_STARTER"), ("y".into(), "KEY_AXIS_ELEVATOR_SET"), ("hat-left".into(), "KEY_AXIS_ELEVATOR_SET"), ("b14+rx".into(), "KEY_TOGGLE_X")]);
        assert!(events.contains("NOT_USED"));
    }

    #[test]
    fn a_profile_without_a_name() {
        let text = FILE.replace(r#"Locked="0">Stick &amp; me</FriendlyName>"#, r#"Locked="0"/>"#);
        assert_eq!(parse(&text, &mut BTreeSet::new()).unwrap().name, "");
        assert!(parse("<nothing/>", &mut BTreeSet::new()).is_none());
    }

    fn does(keys: &[&str], action: &str, flag: u32) -> Does {
        Does { keys: keys.iter().map(|k| k.to_string()).collect(), action: action.into(), flag }
    }

    fn took(keys: &[&str], event: &str, flag: u32) -> Vec<Taken> {
        take(&does(keys, &format!("KEY_{event}"), flag), &HashMap::new()).unwrap_or_default()
    }

    #[test]
    fn buttons_become_functions() {
        let action = |event: &str| took(&["b1"], event, 2).remove(0).action;
        let f = |id: &str, mode| Action::Function { id: id.into(), mode };
        assert_eq!(action("GEAR_TOGGLE"), f("gear", Mode::Toggle));
        assert_eq!(action("GEAR_DOWN"), f("gear", Mode::On));
        assert_eq!(action("FLAPS_INCR"), f("flaps-down", Mode::Toggle));
        // These follow the switch.
        assert_eq!(action("ENGINE_MASTER_1_SET"), f("master-1", Mode::Follow));
        assert_eq!(action("PARKING_BRAKE_SET"), f("parking-brake", Mode::Follow));
        assert!(took(&["b1"], "ELEV_TRIM_UP", 1)[0].repeat && !took(&["b1"], "ELEV_TRIM_UP", 2)[0].repeat);
        // What Kronos has no name for keeps the name of MSFS.
        assert_eq!(action("FLAPS_4"), Action::Custom { kind: CustomKind::Event, name: "FLAPS_4".into(), value: 0.0, add: false });
        let hold = took(&["b42"], "THROTTLE_REVERSE_THRUST_HOLD", 2);
        let is: Vec<_> = hold.iter().map(|t| (t.trigger, if let Action::Custom { value, .. } = t.action { value } else { -1.0 })).collect();
        assert_eq!(is, [(Trigger::Press, 1.0), (Trigger::Release, 0.0)]);
    }

    #[test]
    fn levers_keep_their_direction() {
        let reversed = |event: &str, flag| took(&["rx"], event, flag)[0].shape.reverse;
        assert_eq!([reversed("AXIS_AILERONS_SET", 4), reversed("AXIS_AILERONS_SET", 132)], [false, true]);
        assert_eq!([reversed("THROTTLE1_AXIS_SET_EX1", 4), reversed("THROTTLE1_AXIS_SET_EX1", 132)], [true, false]);
        assert_eq!([reversed("AXIS_LEFT_BRAKE_SET", 4), reversed("AXIS_LEFT_BRAKE_SET", 132)], [true, false]);
        let named = |event: &str| took(&["slider"], event, 132).remove(0);
        assert_eq!(named("AXIS_SPOILER_SET").action, Action::Function { id: "spoilers-axis".into(), mode: Mode::Toggle });
        assert_eq!(named("THROTTLE1_SET").range, Some([0.0, 16383.0]));
        assert_eq!(named("AXIS_COLLECTIVE_SET").range, Some([-16383.0, 16383.0]));
    }

    #[test]
    fn combinations_and_what_stays() {
        let t = took(&["b14", "b20"], "GEAR_TOGGLE", 2).remove(0);
        assert_eq!((t.control.as_str(), t.with.as_deref()), ("b20", Some("b14")));
        let t = took(&["rx", "b14"], "THROTTLE1_AXIS_SET_EX1", 4).remove(0);
        assert_eq!((t.control.as_str(), t.with.as_deref()), ("rx", Some("b14")));
        for (keys, event) in [(&["b1"], "COCKPIT_QUICKVIEW3"), (&["b1"], "MENU_SR_BACK"), (&["rx"], "CHASE_FREELOOK_HRZ_SET"), (&["rx"], "GEAR_TOGGLE"), (&["b1"], "AXIS_ELEVATOR_SET")] {
            assert!(took(keys, event, 2).is_empty(), "{event}");
        }
    }

    #[test]
    fn a_profile_to_take_over() {
        let axes = r#"<Axes><Axis AxisName="Y" AxisSensitivy="-40" AxisSensitivyMinus="-20" AxisNeutral="0" AxisDeadZone="5" AxisOutDeadZone="-25" AxisResponseRate="-1"/></Axes><Context "#;
        let p = parse(&FILE.replace("<Context ", axes), &mut BTreeSet::new()).unwrap();
        let old = parse(&FILE.replace("Stick &amp; me", "Copy"), &mut BTreeSet::new()).unwrap();
        let found = newest(vec![p, old], BTreeSet::new());
        let o = &found.offers[0];
        assert!(o.current && !found.offers[1].current);
        assert_eq!(o.bindings.iter().map(|b| b.control.as_str()).collect::<Vec<_>>(), ["b20", "y"]);
        assert_eq!(o.bindings[1].shape, Shape { reverse: false, deadzone: 0.05, ends: 0.01, curve: 0.3 });
        // An axis on a hat, and a button on an axis.
        assert_eq!(o.stays, ["KEY_AXIS_ELEVATOR_SET", "KEY_TOGGLE_X"]);
    }

    #[test]
    fn up_and_down_on_one_button() {
        let does = vec![does(&["b18"], "KEY_GEAR_DOWN", 2), does(&["b18"], "KEY_GEAR_UP", 2)];
        let p = Profile { name: "Yoke".into(), pid: "0409".into(), category: None, changed: 0, does, curves: HashMap::new() };
        let all = offers(&[p]).remove(0).bindings;
        assert_eq!(all.iter().map(|t| &t.action).collect::<Vec<_>>(), [&Action::Function { id: "gear".into(), mode: Mode::Toggle }]);
    }

    #[test]
    fn a_place_for_on_and_one_for_off() {
        let modes = |pid: &str| {
            let does = vec![does(&["b30"], "KEY_PARKING_BRAKE_SET", 2), does(&["b29"], "KEY_PARKING_BRAKES", 2), does(&["b1"], "KEY_ENGINE_MASTER_1_SET", 2)];
            let p = Profile { name: "Throttle".into(), pid: pid.into(), category: None, changed: 0, does, curves: HashMap::new() };
            let mode = |t: &Taken| if let Action::Function { mode, .. } = t.action { mode } else { panic!() };
            offers(&[p]).remove(0).bindings.iter().map(mode).collect::<Vec<_>>()
        };
        // The master has nothing on its place for off, so it still follows.
        assert_eq!(modes("B920"), [Mode::On, Mode::Off, Mode::Follow]);
        // Of another device nobody knows what is printed on it.
        assert_eq!(modes("0402"), [Mode::Follow, Mode::Toggle, Mode::Follow]);
    }

    #[test]
    fn four_engines_on_two_levers() {
        let does = [("rx", 1), ("rx", 2), ("ry", 3), ("ry", 4)].map(|(k, n)| does(&[k], &format!("KEY_THROTTLE{n}_AXIS_SET_EX1"), 132)).to_vec();
        let p = Profile { name: "A380".into(), pid: "B920".into(), category: Some("AIRPLANE".into()), changed: 0, does, curves: HashMap::new() };
        let all = offers(&[p]).remove(0).bindings;
        let is: Vec<_> = all.iter().map(|t| (t.control.as_str(), &t.action)).collect();
        let f = |id: &str| Action::Function { id: id.into(), mode: Mode::Toggle };
        assert_eq!(is, [("rx", &f("throttle-12")), ("ry", &f("throttle-34"))]);
    }

    #[test]
    fn the_newest_counts_and_helicopters_do_not() {
        let p = |name: &str, category: Option<&str>| Profile { name: name.into(), pid: "0402".into(), category: category.map(str::to_string), changed: 0, does: vec![does(&["b1"], name, 2)], curves: HashMap::new() };
        let list = vec![p("new", Some("AIRPLANE")), p("old", Some("AIRPLANE")), p("heli", Some("HELICOPTER")), p("general", None)];
        let names: Vec<_> = newest(list, BTreeSet::new()).uses.into_iter().map(|u| u.profile).collect();
        assert_eq!(names, ["general", "new"]);
    }

    /// By hand: cargo test -p nimbus-core this_pc -- --ignored --nocapture
    #[test]
    #[ignore]
    fn profiles_on_this_pc() {
        let f = find();
        println!("{} uses, {} events", f.uses.len(), f.events.len());
        for o in &f.offers {
            println!("{} {:?} {:?} current {}: {} taken, stays {:?}", o.pid, o.name, o.category, o.current, o.bindings.len(), o.stays);
            for b in o.bindings.iter().filter(|_| o.current) {
                println!("   {} {:?} {:?} {:?} reverse {}", b.control, b.with, b.trigger, b.action, b.shape.reverse);
            }
        }
        // Everything on offer can also be saved, and comes back the same.
        for o in &f.offers {
            let mut c = crate::controls::Config::default();
            for (i, t) in o.bindings.iter().enumerate() {
                let mut b = crate::controls::tests::binding(&i.to_string(), &t.control, t.action.clone());
                (b.trigger, b.shape, b.repeat, b.range, b.from_msfs) = (t.trigger, t.shape.clone(), t.repeat, t.range, true);
                c.profiles[0].bindings.push(b);
            }
            let back: crate::controls::Config = serde_json::from_str(&serde_json::to_string(&c).unwrap()).unwrap();
            assert_eq!(back.check().unwrap().profiles[0].bindings, c.profiles[0].bindings, "{:?}", o.name);
        }
        for u in f.uses.iter().step_by(25) {
            println!("{u:?}");
        }
    }
}
