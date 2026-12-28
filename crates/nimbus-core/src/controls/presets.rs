//! What is printed on the buttons of the panels we know, and what they usually
//! do: so that a pilot sees "AP1" and not "Button 4", and can set up a whole
//! panel at once. In aircraft that keep their cockpit to themselves the same
//! button needs something else; [`usual`] knows that too.

use serde::Serialize;

use super::values::Family;
use super::{Action, CustomKind, Mode, Step};

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Label {
    pub control: String,
    pub name: String,
    /// The block of the panel it is on.
    pub group: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Usual {
    pub control: String,
    pub action: Action,
    /// See [`Binding::faster`](super::Binding::faster).
    pub faster: u8,
}

/// The names of a block, in the order of the buttons; "-" is a place without one.
struct Block {
    group: &'static str,
    /// The number of the first button.
    first: u16,
    names: &'static str,
}

const FCU: [Block; 5] = [
    Block { group: "Modes", first: 1, names: "SPD/MACH,LOC,HDG/TRK,AP1,AP2,A/THR,EXPED,METRIC ALT,APPR" },
    Block { group: "Speed", first: 10, names: "Speed down,Speed up,Speed push,Speed pull" },
    Block { group: "Heading", first: 14, names: "Heading left,Heading right,Heading push,Heading pull" },
    Block { group: "Altitude", first: 18, names: "Altitude down,Altitude up,Altitude push,Altitude pull,-,-,-,-,Steps of 100,Steps of 1000" },
    Block { group: "Vertical speed", first: 22, names: "V/S down,V/S up,V/S push,V/S pull" },
];
const EFIS_LEFT: Block = Block {
    group: "Display panel, left",
    first: 33,
    names: "FD,LS,CSTR,WPT,VOR.D,NDB,ARPT,Baro push,Baro pull,Baro down,Baro up,inHg,hPa,Mode LS,Mode VOR,Mode NAV,Mode ARC,Mode PLAN,Range 10,Range 20,Range 40,Range 80,Range 160,Range 320,Needle 1 ADF,Needle 1 off,Needle 1 VOR,Needle 2 ADF,Needle 2 off,Needle 2 VOR",
};
const EFIS_RIGHT: Block = Block {
    group: "Display panel, right",
    first: 65,
    names: "FD,LS,CSTR,WPT,VOR.D,NDB,ARPT,Baro push,Baro pull,Baro down,Baro up,inHg,hPa,Mode LS,Mode VOR,Mode NAV,Mode ARC,Mode PLAN,Range 10,Range 20,Range 40,Range 80,Range 160,Range 320,Needle 1 VOR,Needle 1 off,Needle 1 ADF,Needle 2 VOR,Needle 2 off,Needle 2 ADF",
};
const PAP3: [Block; 4] = [
    Block { group: "Modes", first: 1, names: "N1,SPEED,VNAV,LVL CHG,HDG SEL,LNAV,VOR LOC,APP,ALT HLD,V/S,CMD A,CWS A,CMD B,CWS B,C/O,SPD INTV,ALT INTV" },
    Block { group: "Dials", first: 18, names: "Course left down,Course left up,Speed down,Speed up,Heading left,Heading right,Altitude down,Altitude up,Course right down,Course right up" },
    Block { group: "Switches", first: 28, names: "FD left on,FD left off,FD right on,FD right off,A/P disengage down,A/P disengage up,Bank 10,Bank 15,Bank 20,Bank 25,Bank 30" },
    Block { group: "Vertical speed", first: 39, names: "V/S down,V/S up,A/T armed,A/T off" },
];
const THROTTLE: [Block; 5] = [
    Block { group: "Engines", first: 1, names: "Engine 1 on,Engine 1 off,Engine 2 on,Engine 2 off,Engine 1 light,Engine 2 light,Mode CRANK,Mode NORM,Mode START" },
    Block {
        group: "Levers",
        first: 10,
        names: "A/THR off left,A/THR off right,Left TOGA,Left FLX/MCT,Left CLIMB,Left idle,Left reverse idle,Left reverse full,Right TOGA,Right FLX/MCT,Right CLIMB,Right idle,Right reverse idle,Right reverse full",
    },
    Block { group: "Trim and brake", first: 24, names: "Mode push,Trim reset,Trim left,Trim middle,Trim right,Parking brake off,Parking brake on" },
    Block { group: "Flaps", first: 31, names: "Flaps full,Flaps 3,Flaps 2,Flaps 1,Flaps 0" },
    Block { group: "Speed brake", first: 36, names: "Speed brake full,Speed brake half,Speed brake in,Speed brake armed,Reverser left,Reverser right" },
];
const MCDU: [Block; 3] = [
    Block { group: "Beside the screen", first: 1, names: "L1,L2,L3,L4,L5,L6,R1,R2,R3,R4,R5,R6" },
    Block { group: "Pages", first: 13, names: "DIR,PROG,PERF,INIT,DATA,-,BRT,F-PLN,RAD NAV,FUEL PRED,SEC F-PLN,ATC COMM,MCDU MENU,DIM,AIRPORT,-,←,↑,→,↓" },
    Block { group: "Keys", first: 33, names: "1,2,3,4,5,6,7,8,9,.,0,+/-,A,B,C,D,E,F,G,H,I,J,K,L,M,N,O,P,Q,R,S,T,U,V,W,X,Y,Z,/,SP,OVFY,CLR" },
];
const PFP: [Block; 3] = [
    Block { group: "Beside the screen", first: 1, names: "L1,L2,L3,L4,L5,L6,R1,R2,R3,R4,R5,R6" },
    Block { group: "Pages", first: 13, names: "INIT REF,RTE,CLB,CRZ,DES,BRT down,BRT up,MENU,LEGS,DEP ARR,HOLD,PROG,EXEC,N1 LIMIT,FIX,PREV PAGE,NEXT PAGE" },
    Block { group: "Keys", first: 30, names: "1,2,3,4,5,6,7,8,9,.,0,+/-,A,B,C,D,E,F,G,H,I,J,K,L,M,N,O,P,Q,R,S,T,U,V,W,X,Y,Z,SP,DEL,/,CLR" },
];

fn blocks(device: &str) -> Vec<&'static Block> {
    let efis = |extra: &[&'static Block]| FCU.iter().chain(extra.iter().copied()).collect();
    match device.split('#').next().unwrap_or_default() {
        "4098:BB10" => efis(&[]),
        "4098:BC1D" => efis(&[&EFIS_LEFT]),
        "4098:BC1E" => efis(&[&EFIS_RIGHT]),
        "4098:BA01" => efis(&[&EFIS_LEFT, &EFIS_RIGHT]),
        "4098:BF0F" => PAP3.iter().collect(),
        "4098:B920" => THROTTLE.iter().collect(),
        "4098:BB36" | "4098:BB3E" | "4098:BB3A" => MCDU.iter().collect(),
        "4098:BB35" | "4098:BB39" | "4098:BB3D" => PFP.iter().collect(),
        _ => Vec::new(),
    }
}

pub fn labels(device: &str) -> Vec<Label> {
    let one = |b: &'static Block| b.names.split(',').zip(b.first..).filter(|(n, _)| *n != "-").map(|(n, i)| Label { control: format!("b{i}"), name: n.to_string(), group: b.group });
    blocks(device).into_iter().flat_map(one).collect()
}

fn does(id: &str, mode: Mode) -> Action {
    Action::Function { id: id.into(), mode }
}

/// What this button does in most aircraft.
fn plain(name: &str) -> Option<Action> {
    let t = |id| Some(does(id, Mode::Toggle));
    match name {
        "LOC" | "VOR LOC" => t("ap-loc"),
        "AP1" | "AP2" | "CMD A" | "CMD B" => t("ap"),
        "A/THR" => t("at"),
        "EXPED" | "LVL CHG" | "Altitude pull" => t("ap-flc"),
        "APPR" | "APP" => t("ap-approach"),
        "Speed down" => t("speed-down"),
        "Speed up" => t("speed-up"),
        "Speed pull" | "SPEED" => t("ap-speed"),
        "Heading left" => t("heading-down"),
        "Heading right" => t("heading-up"),
        "Heading push" | "LNAV" => t("ap-nav"),
        "Heading pull" | "HDG SEL" => t("ap-heading"),
        "Altitude down" => t("altitude-down"),
        "Altitude up" => t("altitude-up"),
        "Altitude push" | "ALT HLD" => t("ap-altitude"),
        "V/S down" => t("vs-down"),
        "V/S up" => t("vs-up"),
        "V/S push" | "V/S pull" | "V/S" => t("ap-vs"),
        "FD" => t("fd"),
        "Baro push" => t("baro-local"),
        "Baro pull" => t("baro-std"),
        "Baro down" => t("baro-down"),
        "Baro up" => t("baro-up"),
        "Course left down" | "Course right down" => t("course-down"),
        "Course left up" | "Course right up" => t("course-up"),
        "A/P disengage down" => Some(does("ap", Mode::Off)),
        "Engine 1 on" => Some(does("master-1", Mode::On)),
        "Engine 1 off" => Some(does("master-1", Mode::Off)),
        "Engine 2 on" => Some(does("master-2", Mode::On)),
        "Engine 2 off" => Some(does("master-2", Mode::Off)),
        "Mode CRANK" => t("mode-crank"),
        "Mode NORM" => t("mode-normal"),
        "Mode START" => t("mode-start"),
        "A/THR off left" | "A/THR off right" => t("at-disconnect"),
        "Trim reset" => t("rudder-trim-reset"),
        "Trim left" => t("rudder-trim-left"),
        "Trim right" => t("rudder-trim-right"),
        "Parking brake off" => Some(does("parking-brake", Mode::Off)),
        "Parking brake on" => Some(does("parking-brake", Mode::On)),
        "Flaps full" => t("flaps-full"),
        "Flaps 3" => t("flaps-3"),
        "Flaps 2" => t("flaps-2"),
        "Flaps 1" => t("flaps-1"),
        "Flaps 0" => t("flaps-0"),
        "Speed brake armed" => Some(does("spoilers-arm", Mode::On)),
        "Speed brake full" => Some(does("spoilers", Mode::On)),
        "Speed brake in" => Some(does("spoilers", Mode::Off)),
        _ => None,
    }
}

fn set(name: String, value: f64) -> Action {
    Action::Custom { kind: CustomKind::Variable, name, value, add: false }
}

fn add(name: String, value: f64) -> Action {
    Action::Custom { kind: CustomKind::Variable, name, value, add: true }
}

/// A button of the Fenix: down, and up again.
fn push(name: String) -> Action {
    let step = |wait, value| Step { wait, when: vec![], action: set(name.clone(), value) };
    Action::Steps { steps: vec![step(0, 1.0), step(120, 0.0)] }
}

/// In the Airbuses of Fenix; `side` is 1 for the captain.
fn fenix(name: &str, side: u8, cdu: bool) -> Option<Action> {
    let efis = |n: &str| format!("L:S_FCU_EFIS{side}_{n}");
    if cdu {
        let key = match name {
            "L1" | "L2" | "L3" | "L4" | "L5" | "L6" | "R1" | "R2" | "R3" | "R4" | "R5" | "R6" => format!("LSK{}{}", &name[1..], &name[..1]),
            "F-PLN" => "FPLN".into(),
            "SEC F-PLN" => "SEC_FPLN".into(),
            "RAD NAV" => "RAD_NAV".into(),
            "FUEL PRED" => "FUEL_PRED".into(),
            "ATC COMM" => "ATC_COM".into(),
            "MCDU MENU" | "MENU" => "MENU".into(),
            "INIT REF" => "INIT".into(),
            "RTE" | "LEGS" => "FPLN".into(),
            "←" | "PREV PAGE" => "ARROW_LEFT".into(),
            "→" | "NEXT PAGE" => "ARROW_RIGHT".into(),
            "↑" => "ARROW_UP".into(),
            "↓" => "ARROW_DOWN".into(),
            "." => "DOT".into(),
            "+/-" => "MINUS".into(),
            "/" => "SLASH".into(),
            "SP" => "SPACE".into(),
            "OVFY" => "OVFLY".into(),
            "CLR" => "CLEAR".into(),
            "DIR" | "PROG" | "PERF" | "INIT" | "DATA" | "AIRPORT" => name.into(),
            n if n.len() == 1 => n.into(),
            _ => return None,
        };
        return Some(push(format!("L:S_CDU{side}_KEY_{key}")));
    }
    let at = |list: &[&str]| list.iter().position(|n| *n == name).map(|i| i as f64);
    if let Some(i) = at(&["Mode LS", "Mode VOR", "Mode NAV", "Mode ARC", "Mode PLAN"]) {
        return Some(set(efis("ND_MODE"), i));
    }
    if let Some(i) = at(&["Range 10", "Range 20", "Range 40", "Range 80", "Range 160", "Range 320"]) {
        return Some(set(efis("ND_ZOOM"), i));
    }
    if let Some(i) = at(&["Flaps 0", "Flaps 1", "Flaps 2", "Flaps 3", "Flaps full"]) {
        return Some(set("L:S_FC_FLAPS".into(), i));
    }
    let fcu = |n: &str| format!("L:S_FCU_{n}");
    Some(match name {
        "AP1" | "AP2" | "APPR" | "LOC" | "EXPED" => push(fcu(name)),
        "A/THR" => push(fcu("ATHR")),
        "SPD/MACH" => push(fcu("SPD_MACH")),
        "HDG/TRK" => push(fcu("HDGVS_TRKFPA")),
        "METRIC ALT" => push(fcu("METRIC_ALT")),
        "Speed down" => add("L:E_FCU_SPEED".into(), -1.0),
        "Speed up" => add("L:E_FCU_SPEED".into(), 1.0),
        "Heading left" => add("L:E_FCU_HEADING".into(), -1.0),
        "Heading right" => add("L:E_FCU_HEADING".into(), 1.0),
        "Altitude down" => add("L:E_FCU_ALTITUDE".into(), -1.0),
        "Altitude up" => add("L:E_FCU_ALTITUDE".into(), 1.0),
        "V/S down" => add("L:E_FCU_VS".into(), -1.0),
        "V/S up" => add("L:E_FCU_VS".into(), 1.0),
        "Speed push" => add(fcu("SPEED"), -1.0),
        "Speed pull" => add(fcu("SPEED"), 1.0),
        "Heading push" => add(fcu("HEADING"), -1.0),
        "Heading pull" => add(fcu("HEADING"), 1.0),
        "Altitude push" => add(fcu("ALTITUDE"), -1.0),
        "Altitude pull" => add(fcu("ALTITUDE"), 1.0),
        "V/S push" => add(fcu("VERTICAL_SPEED"), -1.0),
        "V/S pull" => add(fcu("VERTICAL_SPEED"), 1.0),
        "Steps of 100" => set(fcu("ALTITUDE_SCALE"), 0.0),
        "Steps of 1000" => set(fcu("ALTITUDE_SCALE"), 1.0),
        "FD" | "LS" | "CSTR" | "WPT" | "NDB" | "ARPT" => push(efis(name)),
        "VOR.D" => push(efis("VORD")),
        "Baro down" => add(format!("L:E_FCU_EFIS{side}_BARO"), -1.0),
        "Baro up" => add(format!("L:E_FCU_EFIS{side}_BARO"), 1.0),
        "Baro push" => add(efis("BARO_STD"), -1.0),
        "Baro pull" => add(efis("BARO_STD"), 1.0),
        "inHg" => set(efis("BARO_MODE"), 0.0),
        "hPa" => set(efis("BARO_MODE"), 1.0),
        "Needle 1 ADF" => set(efis("NAV1"), 0.0),
        "Needle 1 off" => set(efis("NAV1"), 1.0),
        "Needle 1 VOR" => set(efis("NAV1"), 2.0),
        "Needle 2 ADF" => set(efis("NAV2"), 0.0),
        "Needle 2 off" => set(efis("NAV2"), 1.0),
        "Needle 2 VOR" => set(efis("NAV2"), 2.0),
        "Engine 1 on" => set("L:S_ENG_MASTER_1".into(), 1.0),
        "Engine 1 off" => set("L:S_ENG_MASTER_1".into(), 0.0),
        "Engine 2 on" => set("L:S_ENG_MASTER_2".into(), 1.0),
        "Engine 2 off" => set("L:S_ENG_MASTER_2".into(), 0.0),
        "Mode CRANK" => set("L:S_ENG_MODE".into(), 0.0),
        "Mode NORM" => set("L:S_ENG_MODE".into(), 1.0),
        "Mode START" => set("L:S_ENG_MODE".into(), 2.0),
        "A/THR off left" => push("L:S_FC_THR_INST_DISCONNECT1".into()),
        "A/THR off right" => push("L:S_FC_THR_INST_DISCONNECT2".into()),
        "Trim reset" => push("L:S_FC_RUDDER_TRIM_RESET".into()),
        "Trim left" => set("L:S_FC_RUDDER_TRIM".into(), 0.0),
        "Trim middle" => set("L:S_FC_RUDDER_TRIM".into(), 1.0),
        "Trim right" => set("L:S_FC_RUDDER_TRIM".into(), 2.0),
        "Parking brake off" => set("L:S_MIP_PARKING_BRAKE".into(), 0.0),
        "Parking brake on" => set("L:S_MIP_PARKING_BRAKE".into(), 1.0),
        _ => return None,
    })
}

/// PMDG gives every switch a number, and wants to know what the mouse does with it.
fn pmdg(name: &str, b777: bool, cdu: bool) -> Option<Action> {
    const FIRST: u32 = 0x11000;
    const CLICK: f64 = 0x2000_0000 as f64;
    const UP: f64 = 0x4000 as f64;
    const DOWN: f64 = 0x2000 as f64;
    let event = |n: u32, mouse: f64| Some(Action::Custom { kind: CustomKind::Event, name: format!("#{}", FIRST + n), value: mouse, add: false });
    if cdu {
        // In the order of PMDG's own list; the airliner decides where that begins.
        const KEYS: &str = "1,2,3,4,5,6,7,8,9,.,0,+/-,A,B,C,D,E,F,G,H,I,J,K,L,M,N,O,P,Q,R,S,T,U,V,W,X,Y,Z,SP,DEL,/,CLR";
        const SIDES: &str = "L1,L2,L3,L4,L5,L6,R1,R2,R3,R4,R5,R6";
        // What the keys of an Airbus do in a Boeing.
        let name = match name {
            "INIT" => "INIT REF",
            "F-PLN" => "RTE",
            "DIR" => "LEGS",
            "MCDU MENU" => "MENU",
            "SEC F-PLN" => "DEP ARR",
            "ATC COMM" => "EXEC",
            "PERF" => "N1 LIMIT",
            "DATA" => "FIX",
            "OVFY" => "DEL",
            "←" => "PREV PAGE",
            "→" => "NEXT PAGE",
            n => n,
        };
        let place = |list: &str| list.split(',').position(|n| n == name).map(|i| i as u32);
        let (sides, pages, keys) = if b777 {
            (328, [("INIT REF", 340), ("RTE", 341), ("DEP ARR", 342), ("LEGS", 346), ("FIX", 345), ("HOLD", 347), ("PROG", 348), ("EXEC", 349), ("MENU", 350), ("PREV PAGE", 352), ("NEXT PAGE", 353), ("CLB", 344), ("CRZ", 344), ("DES", 344), ("N1 LIMIT", 343)], 354)
        } else {
            (534, [("INIT REF", 546), ("RTE", 547), ("DEP ARR", 553), ("LEGS", 552), ("FIX", 558), ("HOLD", 554), ("PROG", 555), ("EXEC", 556), ("MENU", 551), ("PREV PAGE", 559), ("NEXT PAGE", 560), ("CLB", 548), ("CRZ", 549), ("DES", 550), ("N1 LIMIT", 557)], 561)
        };
        let n = place(SIDES).map(|i| sides + i).or_else(|| pages.iter().find(|p| p.0 == name).map(|p| p.1)).or_else(|| place(KEYS).map(|i| keys + i))?;
        return event(n, CLICK);
    }
    let turn = |ng, b7, up: bool| event(if b777 { b7 } else { ng }, if up { UP } else { DOWN });
    let click = |ng, b7| Some(if b777 { b7 } else { ng }).filter(|n| *n != 0).and_then(|n| event(n, CLICK));
    match name {
        "Speed down" | "Speed up" => turn(384, 210, name == "Speed up"),
        "Heading left" | "Heading right" => turn(390, 2180, name == "Heading right"),
        "Altitude down" | "Altitude up" => turn(400, 2250, name == "Altitude up"),
        "V/S down" | "V/S up" => turn(401, 222, name == "V/S up"),
        "Course left down" | "Course left up" if !b777 => turn(376, 0, name == "Course left up"),
        "Course right down" | "Course right up" if !b777 => turn(409, 0, name == "Course right up"),
        "Baro down" | "Baro up" => turn(365, 191, name == "Baro up"),
        "N1" => click(381, 206),
        "SPEED" => click(382, 207),
        "VNAV" | "Altitude push" => click(386, 212),
        "LVL CHG" | "Altitude pull" | "EXPED" => click(391, 213),
        "HDG SEL" | "Heading pull" => click(392, 218),
        "LNAV" | "Heading push" => click(397, 211),
        "VOR LOC" | "LOC" => click(396, 227),
        "APP" | "APPR" => click(393, 228),
        "ALT HLD" => click(394, 226),
        "V/S" | "V/S pull" => click(395, 223),
        "CMD A" | "AP1" => click(402, 203),
        "CMD B" | "AP2" => click(403, 229),
        "CWS A" => click(404, 0),
        "CWS B" => click(405, 0),
        "C/O" | "SPD/MACH" => click(383, 208),
        "SPD INTV" | "Speed push" => click(387, 2100),
        "ALT INTV" => click(885, 2251),
        "WPT" => click(371, 197),
        "ARPT" => click(372, 198),
        "Baro push" | "Baro pull" => click(367, 192),
        _ => None,
    }
}

/// What every button of this panel usually does; those without anything are left out.
pub fn usual(device: &str, family: Option<Family>) -> Vec<Usual> {
    let cdu = blocks(device).iter().any(|b| b.group == "Beside the screen");
    let second = matches!(device.split('#').next(), Some("4098:BB3E" | "4098:BB3D"));
    labels(device)
        .into_iter()
        .filter_map(|l| {
            let side = if second || l.group.ends_with("right") { 2 } else { 1 };
            let own = match family {
                Some(Family::Fenix) => fenix(&l.name, side, cdu),
                Some(f) => pmdg(&l.name, f == Family::B777, cdu),
                None => None,
            };
            // What the aircraft does not have by itself often listens to the simulator.
            let action = own.or_else(|| plain(&l.name).filter(|_| !cdu))?;
            let dial = ["down", "up", "left", "right"].iter().any(|w| l.name.ends_with(&format!(" {w}"))) && !l.name.starts_with("A/") && !l.name.starts_with("Trim") && !l.name.starts_with("Reverser");
            Some(Usual { control: l.control, action, faster: if dial { 5 } else { 0 } })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::{function, tests::binding, Config};
    use super::*;

    const ALL: [&str; 7] = ["4098:BB10", "4098:BC1D", "4098:BA01", "4098:BF0F", "4098:B920", "4098:BB36", "4098:BB39"];

    #[test]
    fn places_of_the_buttons() {
        let named = |d: &str, name: &str| labels(d).into_iter().filter(|l| l.name == name).map(|l| l.control).collect::<Vec<_>>();
        assert_eq!(named("4098:BC1D", "AP1"), ["b4"]);
        assert_eq!(named("4098:BC1D", "Steps of 1000"), ["b27"]);
        assert_eq!(named("4098:BC1D", "Needle 2 VOR"), ["b62"]);
        assert_eq!(named("4098:BA01", "FD"), ["b33", "b65"]);
        assert_eq!(named("4098:BF0F", "A/T off"), ["b42"]);
        assert_eq!(named("4098:B920", "Reverser right"), ["b41"]);
        assert_eq!(named("4098:BB36", "CLR"), ["b74"]);
        assert_eq!(named("4098:BB39", "CLR"), ["b71"]);
        for d in ALL {
            let all = labels(d);
            let controls: std::collections::HashSet<_> = all.iter().map(|l| &l.control).collect();
            assert_eq!(controls.len(), all.len(), "{d}");
        }
    }

    #[test]
    fn a_whole_panel_can_be_set_up() {
        for d in ALL {
            for family in [None, Some(Family::Fenix), Some(Family::Ng3), Some(Family::B777)] {
                let all = usual(d, family);
                let mut c = Config::default();
                c.profiles[0].bindings = all.iter().map(|u| binding(&u.control, &u.control, u.action.clone())).collect();
                c.check().unwrap();
                for u in &all {
                    if let Action::Function { id, .. } = &u.action {
                        assert!(function(id).is_some(), "{id}");
                    }
                }
            }
        }
        assert!(usual("4098:BB36", None).is_empty(), "no aircraft of the simulator itself has a CDU to press");
        assert!(usual("4098:BC1D", None).len() > 20);
    }

    #[test]
    fn the_same_button_in_other_aircraft() {
        let of = |d: &str, name: &str, f| {
            let control = labels(d).into_iter().find(|l| l.name == name).unwrap().control;
            usual(d, f).into_iter().find(|u| u.control == control).map(|u| (u.action, u.faster))
        };
        let event = |n: u32, value: u32| Action::Custom { kind: CustomKind::Event, name: format!("#{}", 69632 + n), value: value as f64, add: false };
        assert_eq!(of("4098:BC1D", "Heading right", None), Some((does("heading-up", Mode::Toggle), 5)));
        assert_eq!(of("4098:BC1D", "Heading right", Some(Family::Fenix)), Some((add("L:E_FCU_HEADING".into(), 1.0), 5)));
        assert_eq!(of("4098:BF0F", "CMD A", Some(Family::Ng3)), Some((event(402, 0x2000_0000), 0)));
        assert_eq!(of("4098:BB39", "EXEC", Some(Family::Ng3)), Some((event(556, 0x2000_0000), 0)));
        assert_eq!(of("4098:BB39", "CLR", Some(Family::Ng3)), Some((event(602, 0x2000_0000), 0)));
        assert_eq!(of("4098:BB39", "CLR", Some(Family::B777)), Some((event(395, 0x2000_0000), 0)));
        assert_eq!(of("4098:BB36", "L3", Some(Family::Fenix)), Some((push("L:S_CDU1_KEY_LSK3L".into()), 0)));
    }
}
