//! Lights and displays on the hardware: which there are, what they show by
//! themselves, and what the pilot wants them to show instead. [`winwing`] makes
//! the messages, [`write`] sends them.

pub mod winwing;
pub mod write;

use std::collections::HashMap;

use serde::Serialize;

use super::script::{fill, source, sources_in, World};
use super::values::{Condition, Source};
use super::{Input, PanelSetup, Show};
use winwing::{Baro, Cell, Color, Fcu, Packet, Pap3, Window, COLUMNS, EMPTY, ROWS};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Light,
    Number,
    Text,
}

/// One light, window or line.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Slot {
    pub id: String,
    pub name: String,
    pub kind: Kind,
    /// The value it shows by itself, or the text of a line. Empty: nothing.
    pub shows: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Part {
    Fcu,
    /// The display panel of an Airbus: left or right.
    Efis { right: bool },
    Pap3,
    /// A CDU by its number, and whether it is one of a Boeing.
    Cdu { id: u8, boeing: bool },
    Throttle,
}

fn parts(device: &str) -> &'static [Part] {
    const LEFT: Part = Part::Efis { right: false };
    const RIGHT: Part = Part::Efis { right: true };
    // A second one of the same has "#2" behind it.
    match device.split('#').next().unwrap_or_default() {
        "4098:BB10" => &[Part::Fcu],
        "4098:BC1D" => &[Part::Fcu, LEFT],
        "4098:BC1E" => &[Part::Fcu, RIGHT],
        "4098:BA01" => &[Part::Fcu, LEFT, RIGHT],
        "4098:BF0F" => &[Part::Pap3],
        "4098:BB36" | "4098:BB3E" | "4098:BB3A" => &[Part::Cdu { id: 0x32, boeing: false }],
        "4098:BB35" | "4098:BB39" | "4098:BB3D" => &[Part::Cdu { id: 0x31, boeing: true }],
        "4098:BB38" | "4098:BB40" | "4098:BB3C" => &[Part::Cdu { id: 0x34, boeing: true }],
        "4098:BB37" | "4098:BB3F" | "4098:BB3B" => &[Part::Cdu { id: 0x33, boeing: true }],
        "4098:B920" => &[Part::Throttle],
        _ => &[],
    }
}

/// Whether this is the CDU of the first officer.
fn second(device: &str) -> usize {
    matches!(device.split('#').next(), Some("4098:BB3E" | "4098:BB3D" | "4098:BB40" | "4098:BB3F")) as usize
}

/// What a CDU shows without anything else: the flight. "|" puts the rest at the right.
const PAGE: [&str; ROWS] = [
    "KRONOS FLIGHT",
    "ALTITUDE|SPEED",
    "{altitude} FT|{airspeed} KT",
    "HEADING|GROUND SPEED",
    "{heading}°|{ground_speed} KT",
    "VERTICAL SPEED|MACH",
    "{vertical_speed} FPM|{mach}",
    "WIND|OUTSIDE",
    "{wind_from}° {wind_speed} KT|{temperature}°C",
    "FUEL|QNH",
    "{fuel} KG|{baro}",
    "COM 1|SQUAWK",
    "{com1}|{squawk}",
    "",
];

type Light = (&'static str, &'static str, u8, &'static str);

const FCU: [Light; 6] = [("loc", "LOC", 3, "ap_loc"), ("ap1", "AP1", 5, "ap"), ("ap2", "AP2", 7, "ap2"), ("athr", "A/THR", 9, "at"), ("exped", "EXPED", 11, "ap_flc"), ("appr", "APPR", 13, "ap_app")];
const EFIS: [(&str, &str, u8); 7] = [("fd", "FD", 3), ("ls", "LS", 4), ("cstr", "CSTR", 5), ("wpt", "WPT", 6), ("vord", "VOR.D", 7), ("ndb", "NDB", 8), ("arpt", "ARPT", 9)];
const PAP3: [Light; 17] = [
    ("n1", "N1", 3, "ap_n1"),
    ("spd", "SPEED", 4, "ap_spd"),
    ("vnav", "VNAV", 5, "ap_vnav"),
    ("lvlchg", "LVL CHG", 6, "ap_flc"),
    ("hdgsel", "HDG SEL", 7, "ap_hdg"),
    ("lnav", "LNAV", 8, "ap_nav"),
    ("vorloc", "VOR LOC", 9, "ap_loc"),
    ("app", "APP", 10, "ap_app"),
    ("althld", "ALT HLD", 11, "ap_alt"),
    ("vsmode", "V/S", 12, "ap_vs"),
    ("cmda", "CMD A", 13, "ap"),
    ("cwsa", "CWS A", 14, "ap_cws_a"),
    ("cmdb", "CMD B", 15, "ap2"),
    ("cwsb", "CWS B", 16, "ap_cws_b"),
    ("atarm", "A/T ARM", 17, "at"),
    ("ma1", "MA, left", 18, "fd"),
    ("ma2", "MA, right", 19, "fd2"),
];
const BOEING_CDU: [Light; 5] = [("call", "CALL", 3, "cdu_call"), ("fail", "FAIL", 4, "cdu_fail"), ("msg", "MSG", 5, "cdu_msg"), ("ofst", "OFST", 6, "cdu_ofst"), ("exec", "EXEC", 7, "cdu_exec")];
const AIRBUS_CDU: [Light; 9] = [
    ("fail", "FAIL", 8, "cdu_fail"),
    ("fm", "FM", 9, ""),
    ("mcdu", "MCDU", 10, ""),
    ("menu", "MENU", 11, ""),
    ("fm1", "FM1", 12, ""),
    ("ind", "IND", 13, ""),
    ("rdy", "RDY", 14, ""),
    ("status", "STATUS", 15, ""),
    ("fm2", "FM2", 16, ""),
];
const THROTTLE: [Light; 4] = [("fault1", "Engine 1 FAULT", 3, ""), ("fire1", "Engine 1 FIRE", 4, "fire_1"), ("fault2", "Engine 2 FAULT", 5, ""), ("fire2", "Engine 2 FIRE", 6, "fire_2")];

fn lights(p: Part) -> Vec<(String, String, u8, String)> {
    let own = |list: &[Light]| list.iter().map(|(i, n, l, v)| (i.to_string(), n.to_string(), *l, v.to_string())).collect();
    match p {
        Part::Fcu => own(&FCU),
        Part::Pap3 => own(&PAP3),
        Part::Cdu { boeing: true, .. } => own(&BOEING_CDU),
        Part::Cdu { .. } => own(&AIRBUS_CDU),
        Part::Throttle => own(&THROTTLE),
        Part::Efis { right } => EFIS
            .iter()
            .map(|(id, name, led)| {
                let value = match (*id, right) {
                    ("fd", false) => "fd".into(),
                    ("fd", true) => "fd2".into(),
                    (id, r) => format!("efis_{id}_{}", if r { 2 } else { 1 }),
                };
                (format!("{}-{id}", side(right)), format!("{name}, {}", side(right)), *led, value)
            })
            .collect(),
    }
}

fn side(right: bool) -> &'static str {
    if right { "right" } else { "left" }
}

fn windows(p: Part) -> Vec<(String, String, &'static str)> {
    let own = |list: &[(&str, &str, &'static str)]| list.iter().map(|(i, n, v)| (i.to_string(), n.to_string(), *v)).collect();
    const SHARED: [(&str, &str, &str); 4] = [("speed", "Speed window", "ap_speed"), ("heading", "Heading window", "ap_heading"), ("altitude", "Altitude window", "ap_altitude"), ("vs", "Vertical speed window", "ap_vspeed")];
    match p {
        Part::Fcu => own(&SHARED),
        Part::Pap3 => own(&[&SHARED[..], &[("course1", "Course window, left", "course_1"), ("course2", "Course window, right", "course_2")]].concat()),
        Part::Efis { right } => vec![(format!("{}-baro", side(right)), format!("Altimeter window, {}", side(right)), if right { "baro_right" } else { "baro" })],
        Part::Throttle => own(&[("trim", "Trim window", "rudder_trim")]),
        Part::Cdu { .. } => vec![],
    }
}

/// The lights, windows and lines that Kronos can drive on this device.
pub fn slots(device: &str) -> Vec<Slot> {
    let mut out = Vec::new();
    for p in parts(device) {
        out.extend(windows(*p).into_iter().map(|(id, name, v)| Slot { id, name, kind: Kind::Number, shows: v.into() }));
        if matches!(p, Part::Cdu { .. }) {
            out.extend(PAGE.iter().enumerate().map(|(i, t)| Slot { id: format!("line{}", i + 1), name: format!("Line {}", i + 1), kind: Kind::Text, shows: t.to_string() }));
        }
        out.extend(lights(*p).into_iter().map(|(id, name, _, shows)| Slot { id, name, kind: Kind::Light, shows }));
    }
    out
}

/// Values that say how a window shows its number.
const HOW: [&str; 14] = [
    "ap_mach", "ap_track", "ap_speed_blank", "ap_heading_blank", "ap_vspeed_blank", "managed_speed", "managed_heading", "managed_altitude", "baro_std", "baro_std_right", "baro_inch", "baro_inch_right",
    "battery", "on_ground",
];

/// Everything that has to be known to draw these panels.
pub fn sources(device: &str, shows: &[Show]) -> Vec<Source> {
    let mut out = Vec::new();
    let all = slots(device);
    if all.is_empty() {
        return out;
    }
    for s in &all {
        match shows.iter().find(|x| x.device == device && x.slot == s.id) {
            Some(x) => {
                out.extend(x.source.clone());
                out.extend(sources_in(&x.text));
            }
            None if s.kind == Kind::Text => out.extend(sources_in(&s.shows)),
            None if !s.shows.is_empty() => out.push(source(&s.shows)),
            None => {}
        }
    }
    out.extend(HOW.iter().map(|id| source(id)));
    out
}

/// A thing on the panel that is sent again only when it changes, with its messages.
type Frame = (u16, Vec<Packet>);

struct Look<'a> {
    world: &'a mut dyn World,
    device: &'a str,
    shows: &'a [Show],
}

impl Look<'_> {
    fn own(&self, slot: &str) -> Option<&Show> {
        self.shows.iter().find(|s| s.device == self.device && s.slot == slot)
    }

    fn is(&mut self, value: &str) -> bool {
        self.world.get(&source(value)).is_some_and(|v| v.abs() > 0.5)
    }

    fn light(&mut self, slot: &str, usual: &str) -> bool {
        if let Some(s) = self.own(slot) {
            let Some(source) = s.source.clone() else { return false };
            let c = Condition { source, is: s.is, value: s.value };
            return self.world.get(&c.source).is_some_and(|v| c.holds(v));
        }
        !usual.is_empty() && self.is(usual)
    }

    /// The number, and whether it is the one that this window always has.
    fn number(&mut self, slot: &str, usual: &str) -> (Option<f64>, bool) {
        if let Some(s) = self.own(slot) {
            let from = s.source.clone();
            return (from.and_then(|s| self.world.get(&s)), false);
        }
        (self.world.get(&source(usual)), true)
    }

    /// `blank` is the value that says the aircraft shows nothing in it.
    fn window(&mut self, slot: &str, usual: &str, blank: &str, empty: Window) -> Window {
        match self.number(slot, usual) {
            (_, true) if !blank.is_empty() && self.is(blank) => empty,
            (Some(v), _) => Window::Number(v),
            (None, _) => Window::Blank,
        }
    }
}

/// How the panel looks now. `screen`: what PMDG has on its own CDU.
fn draw(device: &str, setup: &PanelSetup, shows: &[Show], screen: Option<&[u8]>, world: &mut dyn World) -> Vec<Frame> {
    let mut l = Look { world, device, shows };
    let mut out: Vec<Frame> = Vec::new();
    let part_value = |percent: u8| (percent as u32 * 255 / 100) as u8;
    for (n, p) in parts(device).iter().enumerate() {
        let base = n as u16 * 100;
        let ids: &[[u8; 2]] = match p {
            Part::Fcu => &[[0x10, 0xBB]],
            Part::Efis { right: false } => &[[0x0D, 0xBF]],
            Part::Efis { .. } => &[[0x0E, 0xBF]],
            Part::Pap3 => &[[0x0F, 0xBF]],
            Part::Cdu { id: 0x32, .. } => &[[0x32, 0xBB]],
            Part::Cdu { id: 0x31, .. } => &[[0x31, 0xBB]],
            Part::Cdu { id: 0x33, .. } => &[[0x33, 0xBB]],
            Part::Cdu { .. } => &[[0x34, 0xBB]],
            // The light behind the letters is also on the block with the flaps.
            Part::Throttle => &[[0x10, 0xB9], [0x01, 0xB9]],
        };
        for (led, percent) in [(0, setup.backlight), (1, setup.screen), (2, setup.lights)] {
            out.push((base + led as u16, ids.iter().map(|id| winwing::light(*id, led, part_value(percent))).collect()));
        }
        for (slot, _, led, usual) in lights(*p) {
            let on = l.light(&slot, &usual);
            out.push((base + led as u16, vec![winwing::light(ids[0], led, on as u8)]));
        }
        let glass = match *p {
            Part::Fcu => {
                let speed = l.window("speed", "ap_speed", "ap_speed_blank", Window::Dashes);
                let mach = l.is("ap_mach") || matches!(speed, Window::Number(v) if v > 0.0 && v < 10.0);
                let mut f = Fcu {
                    speed,
                    mach,
                    heading: l.window("heading", "ap_heading", "ap_heading_blank", Window::Dashes),
                    altitude: l.window("altitude", "ap_altitude", "", Window::Dashes),
                    vs: l.window("vs", "ap_vspeed", "ap_vspeed_blank", Window::Dashes),
                    track: l.is("ap_track"),
                    managed: ["managed_speed", "managed_heading", "managed_altitude"].map(|v| l.is(v)),
                    labels: true,
                };
                f.labels = [f.speed, f.heading, f.altitude].iter().any(|w| *w != Window::Blank);
                Some(winwing::fcu(&f))
            }
            Part::Efis { right } => {
                let slot = format!("{}-baro", side(right));
                let (value, usual) = l.number(&slot, if right { "baro_right" } else { "baro" });
                let ending = if right { "_right" } else { "" };
                // Without a word of the aircraft, the switch on the panel itself says in which unit.
                let inches = l.is(&format!("baro_inch{ending}")) || pressed(l.world, device, if right { "b76" } else { "b44" });
                let baro = match value {
                    None => Baro::Blank,
                    Some(_) if usual && l.is(&format!("baro_std{ending}")) => Baro::Standard,
                    Some(v) if usual && inches => Baro::Inches(v / 33.8639),
                    Some(v) => Baro::Hpa(v),
                };
                Some(winwing::baro(if right { 0x0E } else { 0x0D }, baro))
            }
            Part::Pap3 => {
                let speed = l.window("speed", "ap_speed", "ap_speed_blank", Window::Blank);
                let p = Pap3 {
                    speed,
                    mach: l.is("ap_mach") || matches!(speed, Window::Number(v) if v > 0.0 && v < 10.0),
                    course: [l.window("course1", "course_1", "", Window::Blank), l.window("course2", "course_2", "", Window::Blank)],
                    heading: l.window("heading", "ap_heading", "ap_heading_blank", Window::Blank),
                    altitude: l.window("altitude", "ap_altitude", "", Window::Blank),
                    vs: l.window("vs", "ap_vspeed", "ap_vspeed_blank", Window::Blank),
                    labels: speed != Window::Blank,
                };
                Some(winwing::pap3(&p))
            }
            Part::Throttle => Some(winwing::trim(l.window("trim", "rudder_trim", "", Window::Blank))),
            Part::Cdu { .. } => Some(winwing::cdu(&page(&mut l, screen))),
        };
        out.extend(glass.map(|g| (base + 99, g)));
    }
    out
}

fn pressed(world: &mut dyn World, device: &str, control: &str) -> bool {
    world.get(&Source::Button { input: Input { device: device.into(), control: control.into() } }) == Some(1.0)
}

/// The text of a CDU: PMDG's own when there is one and the pilot wrote nothing, else ours.
fn page(l: &mut Look, screen: Option<&[u8]>) -> Vec<Cell> {
    let mine = l.shows.iter().any(|s| s.device == l.device && s.slot.starts_with("line"));
    if let Some(cells) = screen.filter(|_| !mine).and_then(pmdg_screen) {
        return cells;
    }
    let mut out = vec![EMPTY; COLUMNS * ROWS];
    for (row, usual) in PAGE.iter().enumerate() {
        let text = match l.own(&format!("line{}", row + 1)) {
            Some(s) => s.text.clone(),
            None => usual.to_string(),
        };
        let text = fill(&text, l.world);
        let label = row % 2 == 1;
        let color = if row == 0 { Color::White } else if label { Color::Cyan } else { Color::Green };
        let (left, right) = text.split_once('|').unwrap_or((&text, ""));
        let line = &mut out[row * COLUMNS..(row + 1) * COLUMNS];
        let mut write = |at: usize, text: &str| {
            for (cell, c) in line.iter_mut().skip(at).zip(text.chars()) {
                *cell = Cell { char: c, color, small: label };
            }
        };
        write(0, left);
        write(COLUMNS.saturating_sub(right.chars().count()), right);
    }
    out
}

/// PMDG gives its screen column by column.
fn pmdg_screen(data: &[u8]) -> Option<Vec<Cell>> {
    let mut out = vec![EMPTY; COLUMNS * ROWS];
    if *data.get(COLUMNS * ROWS * 3)? == 0 {
        // Without power it is dark.
        return Some(out);
    }
    for (i, c) in data.chunks_exact(3).take(COLUMNS * ROWS).enumerate() {
        let (column, row) = (i / ROWS, i % ROWS);
        out[row * COLUMNS + column] = Cell {
            char: match c[0] {
                0xA1 => '←',
                0xA2 => '→',
                0xA3 => '↑',
                0xA4 => '↓',
                0xB0 => '°',
                0xEA => '☐',
                c => c as char,
            },
            color: match c[1] {
                1 => Color::Cyan,
                2 => Color::Green,
                3 => Color::Magenta,
                4 => Color::Amber,
                5 => Color::Red,
                _ => Color::White,
            },
            small: c[2] & 1 != 0,
        };
    }
    Some(out)
}

fn start(device: &str) -> Vec<Packet> {
    parts(device)
        .iter()
        .flat_map(|p| match p {
            Part::Fcu => winwing::fcu_start(),
            Part::Pap3 => winwing::pap3_start(),
            Part::Cdu { id, .. } => winwing::cdu_start(*id),
            _ => Vec::new(),
        })
        .collect()
}

/// Nothing is known: every light off and every window empty.
struct Dark;

impl World for Dark {
    fn get(&mut self, _: &Source) -> Option<f64> {
        None
    }
    fn set(&mut self, _: &str, _: f64) {}
    fn act(&mut self, _: super::Action, _: super::engine::Do) {}
}

struct Open {
    writer: write::Writer,
    sent: HashMap<u16, Vec<Packet>>,
}

/// The panels that Kronos drives now.
#[derive(Default)]
pub struct Panels {
    open: HashMap<String, Open>,
    /// What PMDG has on its CDUs.
    pub screens: [Option<Vec<u8>>; 2],
}

impl Panels {
    /// Bring every panel up to date. `paths`: where Windows has the connected ones.
    pub fn update(&mut self, setups: &[PanelSetup], paths: &HashMap<String, String>, shows: &[Show], world: &mut dyn World) {
        let wanted = |device: &str| setups.iter().any(|s| s.device == device && s.on) && paths.contains_key(device);
        let gone: Vec<String> = self.open.keys().filter(|d| !wanted(d)).cloned().collect();
        for d in gone {
            self.dark(&d);
            self.open.remove(&d);
        }
        for setup in setups.iter().filter(|s| wanted(&s.device) && !parts(&s.device).is_empty()) {
            let open = self.open.entry(setup.device.clone()).or_insert_with(|| {
                let writer = write::Writer::open(paths[&setup.device].clone());
                writer.send(start(&setup.device));
                Open { writer, sent: HashMap::new() }
            });
            let screen = self.screens[second(&setup.device)].as_deref();
            for (id, packets) in draw(&setup.device, setup, shows, screen, world) {
                if open.sent.get(&id) != Some(&packets) {
                    open.writer.send(packets.clone());
                    open.sent.insert(id, packets);
                }
            }
        }
    }

    fn dark(&self, device: &str) {
        let Some(open) = self.open.get(device) else { return };
        let setup = PanelSetup { device: device.into(), on: true, backlight: 0, screen: 0, lights: 0 };
        let blank: Vec<Show> = slots(device).into_iter().map(|s| Show { device: device.into(), slot: s.id, source: None, is: Default::default(), value: 0.0, text: String::new() }).collect();
        for (_, packets) in draw(device, &setup, &blank, None, &mut Dark) {
            open.writer.send(packets);
        }
    }

    /// Leave them dark when Kronos Flight closes.
    pub fn close(&mut self) {
        for d in self.open.keys().cloned().collect::<Vec<_>>() {
            self.dark(&d);
        }
        self.open.clear();
    }

    /// Why nothing arrives at a panel, if so.
    pub fn problems(&self) -> HashMap<String, String> {
        self.open.iter().filter_map(|(d, o)| Some((d.clone(), o.writer.problem()?))).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Known(HashMap<Source, f64>);

    impl World for Known {
        fn get(&mut self, s: &Source) -> Option<f64> {
            self.0.get(s).copied()
        }
        fn set(&mut self, _: &str, _: f64) {}
        fn act(&mut self, _: super::super::Action, _: super::super::engine::Do) {}
    }

    fn known(list: &[(&str, f64)]) -> Known {
        Known(list.iter().map(|(n, v)| (source(n), *v)).collect())
    }

    const LUC: &str = "4098:BC1D";

    fn setup(device: &str) -> PanelSetup {
        PanelSetup { device: device.into(), on: true, backlight: 100, screen: 50, lights: 0 }
    }

    fn show(device: &str, slot: &str, source: Option<Source>, text: &str) -> Show {
        Show { device: device.into(), slot: slot.into(), source, is: super::super::values::Compare::Not, value: 0.0, text: text.into() }
    }

    fn frame(all: &[Frame], id: u16) -> Vec<Packet> {
        all.iter().find(|f| f.0 == id).unwrap().1.clone()
    }

    #[test]
    fn every_panel_knows_what_it_shows() {
        for d in [LUC, "4098:BA01", "4098:BF0F", "4098:BB36", "4098:BB39", "4098:B920", "4098:BF0F#2"] {
            let all = slots(d);
            let ids: std::collections::HashSet<_> = all.iter().map(|s| &s.id).collect();
            assert!(!all.is_empty() && ids.len() == all.len(), "{d}");
            for s in all.iter().filter(|s| s.kind != Kind::Text && !s.shows.is_empty()) {
                assert!(super::super::values::value(&s.shows).is_some(), "{d} {}", s.shows);
            }
            for s in sources(d, &[]) {
                assert!(matches!(s, Source::Value { .. }), "{d} {s:?}");
            }
            // Every frame has its own number, or one would be sent again and again.
            let frames = draw(d, &setup(d), &[], None, &mut Dark);
            let ids: std::collections::HashSet<_> = frames.iter().map(|f| f.0).collect();
            assert_eq!(ids.len(), frames.len(), "{d}");
        }
        assert!(slots("044F:0402").is_empty());
    }

    #[test]
    fn the_panel_follows_the_aircraft_and_the_pilot() {
        let mut w = known(&[("ap", 1.0), ("ap_heading", 270.0), ("ap_speed", 250.0), ("gear", 1.0), ("baro", 1013.25)]);
        let all = draw(LUC, &setup(LUC), &[], None, &mut w);
        assert_eq!(frame(&all, 5), [winwing::light([0x10, 0xBB], 5, 1)]);
        assert_eq!(frame(&all, 3), [winwing::light([0x10, 0xBB], 3, 0)]);
        assert_eq!(frame(&all, 1), [winwing::light([0x10, 0xBB], 1, 127)]);
        assert_eq!(frame(&all, 199), winwing::baro(0x0D, Baro::Hpa(1013.25)));
        let want = Fcu { speed: Window::Number(250.0), heading: Window::Number(270.0), labels: true, ..Default::default() };
        assert_eq!(frame(&all, 99), winwing::fcu(&want));
        // The pilot wants something else on the light of LOC, and nothing in the heading window.
        let own = [show(LUC, "loc", Some(source("gear")), ""), show(LUC, "heading", None, "")];
        let all = draw(LUC, &setup(LUC), &own, None, &mut w);
        assert_eq!(frame(&all, 3), [winwing::light([0x10, 0xBB], 3, 1)]);
        assert_eq!(frame(&all, 99), winwing::fcu(&Fcu { heading: Window::Blank, ..want }));
    }

    #[test]
    fn a_window_that_the_aircraft_leaves_empty() {
        let mut w = known(&[("ap_speed", 250.0), ("ap_speed_blank", 1.0), ("ap_altitude", 0.0)]);
        assert_eq!(frame(&draw(LUC, &setup(LUC), &[], None, &mut w), 99), winwing::fcu(&Fcu { speed: Window::Dashes, altitude: Window::Number(0.0), labels: true, ..Default::default() }));
        let boeing = Pap3 { altitude: Window::Number(0.0), ..Default::default() };
        assert_eq!(frame(&draw("4098:BF0F", &setup("4098:BF0F"), &[], None, &mut w), 99), winwing::pap3(&boeing));
    }

    #[test]
    fn pages_of_a_cdu() {
        let cdu = "4098:BB39";
        let mut w = known(&[("altitude", 3500.0), ("airspeed", 120.0)]);
        let mut l = Look { world: &mut w, device: cdu, shows: &[] };
        let row = |cells: &[Cell], n: usize| cells[n * COLUMNS..(n + 1) * COLUMNS].iter().map(|c| c.char).collect::<String>();
        let cells = page(&mut l, None);
        assert_eq!(row(&cells, 2), "3500 FT           120 KT");
        // PMDG's own page, given column by column.
        let mut data = vec![0u8; COLUMNS * ROWS * 3 + 1];
        data[COLUMNS * ROWS * 3] = 1;
        for (column, c) in b"LEGS".iter().enumerate() {
            data[(column * ROWS + 1) * 3..][..3].copy_from_slice(&[*c, 3, 1]);
        }
        let cells = page(&mut l, Some(&data));
        assert_eq!(row(&cells, 1).trim_matches('\0'), "LEGS");
        assert_eq!((cells[COLUMNS].color, cells[COLUMNS].small), (Color::Magenta, true));
        // But a page that the pilot wrote stays.
        let mine = [show(cdu, "line1", None, "HELLO {altitude}")];
        l.shows = &mine;
        assert!(row(&page(&mut l, Some(&data)), 0).starts_with("HELLO 3500 "));
        assert!(pmdg_screen(&data[..20]).is_none());
    }
}
