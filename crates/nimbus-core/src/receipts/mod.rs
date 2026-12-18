//! Paper slips for a receipt (POS) printer, built from the pilot's SimBrief
//! OFP: the documents a crew gets on paper during a flight. Each slip is a list
//! of [`Line`]s (plain text in fixed columns plus a few print styles), so the
//! same slip can be shown on screen and sent to the printer ([`escpos`]).
//!
//! The documents, by phase of flight:
//! - preflight: OFP summary and loadsheet
//! - departure: departure ATIS and takeoff performance
//! - arrival: arrival ATIS and the landing runway analysis

pub mod airlines;
pub mod escpos;
pub mod printer;
pub mod sample;
pub mod style;
pub mod wx;

use serde::{Deserialize, Serialize};
use serde_json::Value;
pub use style::{Preset, SlipStyle};

use crate::simbrief::{list, num, same_runway, text};
use crate::types::FlightPhase;
use wx::{AtisReport, Metar};

/// One printable document.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum DocKind {
    Ofp,
    Loadsheet,
    DepAtis,
    Takeoff,
    ArrAtis,
    Landing,
}

impl DocKind {
    pub const ALL: [DocKind; 6] = [DocKind::Ofp, DocKind::Loadsheet, DocKind::DepAtis, DocKind::Takeoff, DocKind::ArrAtis, DocKind::Landing];

    pub fn id(self) -> &'static str {
        match self {
            DocKind::Ofp => "ofp",
            DocKind::Loadsheet => "loadsheet",
            DocKind::DepAtis => "dep-atis",
            DocKind::Takeoff => "takeoff",
            DocKind::ArrAtis => "arr-atis",
            DocKind::Landing => "landing",
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            DocKind::Ofp => "OFP summary",
            DocKind::Loadsheet => "Loadsheet",
            DocKind::DepAtis => "Departure ATIS",
            DocKind::Takeoff => "Takeoff performance",
            DocKind::ArrAtis => "Arrival ATIS",
            DocKind::Landing => "Runway analysis",
        }
    }

    pub fn from_id(id: &str) -> Option<DocKind> {
        DocKind::ALL.into_iter().find(|d| d.id() == id)
    }
}

/// The documents of one phase of flight, printed together.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Pack {
    Preflight,
    Departure,
    Arrival,
}

impl Pack {
    pub const ALL: [Pack; 3] = [Pack::Preflight, Pack::Departure, Pack::Arrival];

    pub fn docs(self) -> &'static [DocKind] {
        match self {
            Pack::Preflight => &[DocKind::Ofp, DocKind::Loadsheet],
            Pack::Departure => &[DocKind::DepAtis, DocKind::Takeoff],
            Pack::Arrival => &[DocKind::ArrAtis, DocKind::Landing],
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Pack::Preflight => "preflight",
            Pack::Departure => "departure",
            Pack::Arrival => "arrival",
        }
    }

    /// The pack the crew needs next in this phase: at the gate the preflight
    /// papers, while taxiing out the departure, from the climb on the arrival.
    pub fn for_phase(phase: Option<FlightPhase>) -> Pack {
        match phase {
            None | Some(FlightPhase::Preflight) => Pack::Preflight,
            Some(FlightPhase::TaxiOut | FlightPhase::Takeoff) => Pack::Departure,
            Some(_) => Pack::Arrival,
        }
    }
}

/// What to print for a request: a document ("loadsheet"), a phase pack
/// ("departure"), "all", or "phase" (the pack for the current phase).
pub fn resolve(request: &str, phase: Option<FlightPhase>) -> Option<Vec<DocKind>> {
    let r = request.trim().to_ascii_lowercase();
    if let Some(d) = DocKind::from_id(&r) {
        return Some(vec![d]);
    }
    match r.as_str() {
        "all" => Some(DocKind::ALL.to_vec()),
        "phase" | "current" => Some(Pack::for_phase(phase).docs().to_vec()),
        _ => Pack::ALL.into_iter().find(|p| p.id() == r).map(|p| p.docs().to_vec()),
    }
}

/// One line of a slip. Text is already laid out in the slip's columns.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Line {
    /// The airline logo; without one, `fallback` (the airline code) in large print.
    Logo { fallback: String },
    /// Large print (double width and height), centred.
    Big { text: String },
    /// Centred text.
    Center { text: String, bold: bool },
    /// A section heading, decorated as the style says (see SlipStyle::heading_text).
    Heading { text: String },
    Text { text: String, bold: bool },
    /// A dashed rule.
    Rule,
    /// An empty line.
    Space,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub kind: DocKind,
    pub title: String,
    pub lines: Vec<Line>,
}

/// Paper width in characters (font A): 48 on 80 mm paper, 32 on 58 mm.
pub const COLS_80MM: usize = 48;
pub const COLS_58MM: usize = 32;

/// Everything a slip can draw on.
pub struct Sources<'a> {
    pub ofp: &'a Value,
    /// Characters per line (`style.cols(paper)`).
    pub cols: usize,
    pub style: SlipStyle,
    /// When the slip is printed (Unix ms).
    pub now_ms: i64,
    pub dep_atis: Option<&'a AtisReport>,
    pub arr_atis: Option<&'a AtisReport>,
    pub dep_metar: Option<&'a Metar>,
    pub arr_metar: Option<&'a Metar>,
}

/// Build the slips, in the order asked.
pub fn build(docs: &[DocKind], src: &Sources) -> Vec<Receipt> {
    docs.iter()
        .map(|&kind| {
            let mut s = Slip::new(src.cols.clamp(24, 64), src.style);
            header(&mut s, kind, src);
            match kind {
                DocKind::Ofp => ofp_summary(&mut s, src.ofp),
                DocKind::Loadsheet => loadsheet(&mut s, src.ofp),
                DocKind::DepAtis => atis(&mut s, src.ofp, true, src.dep_atis, src.dep_metar),
                DocKind::Takeoff => takeoff(&mut s, src.ofp),
                DocKind::ArrAtis => atis(&mut s, src.ofp, false, src.arr_atis, src.arr_metar),
                DocKind::Landing => landing(&mut s, src.ofp),
            }
            footer(&mut s, src.now_ms);
            Receipt { kind, title: kind.title().to_string(), lines: s.lines }
        })
        .collect()
}

// ---------------------------------------------------------------- layout

struct Slip {
    cols: usize,
    style: SlipStyle,
    lines: Vec<Line>,
}

impl Slip {
    fn new(cols: usize, style: SlipStyle) -> Self {
        Slip { cols, style, lines: Vec::new() }
    }

    fn push(&mut self, l: Line) {
        self.lines.push(l);
    }

    fn text(&mut self, t: impl Into<String>) {
        for l in wrap(&t.into(), self.cols) {
            self.push(Line::Text { text: l, bold: false });
        }
    }

    fn bold(&mut self, t: impl Into<String>) {
        for l in wrap(&t.into(), self.cols) {
            self.push(Line::Text { text: l, bold: true });
        }
    }

    fn center(&mut self, t: impl Into<String>, bold: bool) {
        for l in wrap(&t.into(), self.cols) {
            self.push(Line::Center { text: l, bold });
        }
    }

    fn big(&mut self, t: impl Into<String>) {
        // Double (triple) width: half (a third of) the columns.
        for l in wrap(&t.into(), self.cols / self.style.title_scale()) {
            self.push(Line::Big { text: l });
        }
    }

    fn heading(&mut self, t: impl Into<String>) {
        let text = self.style.heading_text(&t.into(), self.cols);
        self.push(Line::Heading { text });
    }

    fn rule(&mut self) {
        self.push(Line::Rule);
    }

    fn space(&mut self) {
        self.push(Line::Space);
    }

    /// Label on the left, value on the right; the value moves to its own line
    /// when both do not fit.
    fn pair(&mut self, left: impl Into<String>, right: impl Into<String>, bold: bool) {
        let (l, r): (String, String) = (left.into(), right.into());
        let (lw, rw) = (l.chars().count(), r.chars().count());
        if lw + rw < self.cols {
            let gap = self.cols - lw - rw;
            self.push(Line::Text { text: format!("{l}{}{r}", " ".repeat(gap)), bold });
        } else {
            self.push(Line::Text { text: l, bold });
            for part in wrap(&r, self.cols) {
                let w = part.chars().count();
                self.push(Line::Text { text: format!("{}{part}", " ".repeat(self.cols.saturating_sub(w))), bold });
            }
        }
    }

    /// Fixed-width columns; the last column takes what is left.
    fn row(&mut self, cells: &[(&str, usize)], bold: bool) {
        let mut out = String::new();
        let n = cells.len();
        for (i, (c, w)) in cells.iter().enumerate() {
            let c: String = c.chars().take(*w).collect();
            if i + 1 == n {
                out.push_str(&c);
            } else {
                out.push_str(&format!("{c:<w$}", w = *w));
            }
        }
        let out: String = out.chars().take(self.cols).collect();
        self.push(Line::Text { text: out.trim_end().to_string(), bold });
    }

    /// A table row: a label, then figures right-aligned in their columns.
    fn figures(&mut self, label: &str, cells: &[&str], width: usize, bold: bool) {
        let label_w = self.cols.saturating_sub(width * cells.len());
        let mut out: String = label.chars().take(label_w).collect();
        out = format!("{out:<label_w$}");
        for c in cells {
            let c: String = c.chars().take(width - 1).collect();
            out.push_str(&format!("{c:>width$}"));
        }
        self.push(Line::Text { text: out.trim_end().to_string(), bold });
    }
}

/// Word wrap; words longer than a line are cut.
pub fn wrap(t: &str, cols: usize) -> Vec<String> {
    let cols = cols.max(1);
    let mut out = Vec::new();
    for para in t.split('\n') {
        // A line that fits keeps its own spacing (columns).
        let para = para.trim_end();
        if para.chars().count() <= cols {
            out.push(para.to_string());
            continue;
        }
        let mut line = String::new();
        for word in para.split_whitespace() {
            let mut word = word.to_string();
            while word.chars().count() > cols {
                if !line.is_empty() {
                    out.push(std::mem::take(&mut line));
                }
                let head: String = word.chars().take(cols).collect();
                word = word.chars().skip(cols).collect();
                out.push(head);
            }
            let need = if line.is_empty() { word.chars().count() } else { line.chars().count() + 1 + word.chars().count() };
            if need > cols {
                out.push(std::mem::take(&mut line));
            }
            if !line.is_empty() {
                line.push(' ');
            }
            line.push_str(&word);
        }
        if !line.is_empty() {
            out.push(line);
        }
    }
    out
}

// ---------------------------------------------------------------- values

fn get<'a>(v: &'a Value, path: &str) -> &'a Value {
    path.split('.').fold(v, |v, k| &v[k])
}

fn t(v: &Value, path: &str) -> Option<String> {
    text(get(v, path))
}

fn n(v: &Value, path: &str) -> Option<f64> {
    num(get(v, path))
}

/// "61400" → "61 400".
pub fn thousands(x: f64) -> String {
    let neg = x < 0.0;
    let s = format!("{}", x.abs().round() as i64);
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push(' ');
        }
        out.push(c);
    }
    if neg {
        format!("-{out}")
    } else {
        out
    }
}

fn opt_thousands(x: Option<f64>) -> String {
    x.map(thousands).unwrap_or_else(|| "-".into())
}

/// Weight unit of the OFP: "KG" or "LB".
fn unit(ofp: &Value) -> &'static str {
    match t(ofp, "params.units").map(|u| u.to_ascii_lowercase()) {
        Some(u) if u.starts_with("lb") => "LB",
        _ => "KG",
    }
}

/// A point in time: Unix seconds (as SimBrief sends them) or ISO 8601.
fn epoch(v: &Value) -> Option<i64> {
    if let Some(x) = num(v) {
        return Some(x as i64);
    }
    let s = text(v)?;
    chrono::DateTime::parse_from_rfc3339(&s).ok().map(|d| d.timestamp())
}

/// A duration: seconds, or "HH:MM:SS".
fn seconds(v: &Value) -> Option<i64> {
    if let Some(x) = num(v) {
        return Some(x as i64);
    }
    let s = text(v)?;
    let p: Vec<i64> = s.split(':').filter_map(|x| x.parse().ok()).collect();
    match p.as_slice() {
        [h, m, s] => Some(h * 3600 + m * 60 + s),
        [h, m] => Some(h * 3600 + m * 60),
        _ => None,
    }
}

fn zulu(secs: Option<i64>) -> String {
    secs.and_then(|s| chrono::DateTime::from_timestamp(s, 0)).map(|d| d.format("%H%MZ").to_string()).unwrap_or_else(|| "----Z".into())
}

fn hmm(secs: Option<i64>) -> String {
    secs.map(|s| format!("{}:{:02}", s / 3600, (s % 3600) / 60)).unwrap_or_else(|| "-:--".into())
}

/// "11DEC26".
fn date(secs: Option<i64>) -> String {
    secs.and_then(|s| chrono::DateTime::from_timestamp(s, 0)).map(|d| d.format("%d%b%y").to_string().to_uppercase()).unwrap_or_default()
}

fn flight_id(ofp: &Value) -> String {
    let airline = t(ofp, "general.icao_airline").unwrap_or_default();
    let number = t(ofp, "general.flight_number").unwrap_or_default();
    let id = format!("{airline}{number}");
    if id.is_empty() {
        t(ofp, "atc.callsign").unwrap_or_else(|| "----".into())
    } else {
        id
    }
}

/// The OFP's runway entry for `rwy` in a runway analysis section.
fn tlr_runway<'a>(section: &'a Value, rwy: Option<&str>) -> Option<&'a Value> {
    let rwy = rwy?;
    list(&section["runway"]).into_iter().find(|r| text(&r["identifier"]).is_some_and(|id| same_runway(&id, rwy)))
}

fn yes_no(v: Option<String>) -> String {
    match v.as_deref().map(str::to_ascii_uppercase).as_deref() {
        Some("1" | "ON" | "TRUE" | "YES") => "ON".into(),
        Some("0" | "OFF" | "FALSE" | "NO") => "OFF".into(),
        Some(other) => other.to_string(),
        None => "-".into(),
    }
}

/// "230/12" from a direction and speed.
fn wind(dir: Option<f64>, spd: Option<f64>) -> String {
    match (dir, spd) {
        (Some(d), Some(s)) => format!("{:03}/{:02}KT", d.round() as i64, s.round() as i64),
        _ => "-".into(),
    }
}

/// QNH as given: hPa ("1013") or inHg ("29.92").
fn qnh(v: Option<f64>) -> String {
    match v {
        Some(q) if q < 100.0 => format!("A{:.2}", q),
        Some(q) => format!("Q{}", q.round() as i64),
        None => "-".into(),
    }
}

// ---------------------------------------------------------------- slips

fn header(s: &mut Slip, kind: DocKind, src: &Sources) {
    let ofp = src.ofp;
    let airline = t(ofp, "general.icao_airline").unwrap_or_else(|| flight_id(ofp).chars().take(3).collect());
    s.push(Line::Logo { fallback: airline });
    s.space();
    s.big(kind.title().to_uppercase());
    s.space();
    let out = epoch(get(ofp, "times.sched_out"));
    s.pair(flight_id(ofp), date(out), true);
    let route = format!("{}-{}", t(ofp, "origin.icao_code").unwrap_or_default(), t(ofp, "destination.icao_code").unwrap_or_default());
    let ac = [t(ofp, "aircraft.reg"), t(ofp, "aircraft.icaocode")].into_iter().flatten().collect::<Vec<_>>().join(" ");
    s.pair(route, ac, false);
    s.rule();
}

fn footer(s: &mut Slip, now_ms: i64) {
    s.rule();
    let printed = chrono::DateTime::from_timestamp_millis(now_ms).map(|d| d.format("%d%b%y %H%MZ").to_string().to_uppercase()).unwrap_or_default();
    s.center(format!("PRINTED {printed}"), false);
    s.center("KRONOS FLIGHT - FOR SIMULATION USE ONLY", false);
}

fn airport_line(s: &mut Slip, label: &str, ofp: &Value, key: &str) {
    let icao = t(ofp, &format!("{key}.icao_code")).unwrap_or_default();
    let name = t(ofp, &format!("{key}.name")).unwrap_or_default().to_uppercase();
    let rwy = t(ofp, &format!("{key}.plan_rwy")).map(|r| format!(" RWY {r}")).unwrap_or_default();
    s.text(format!("{label:<5}{icao}{rwy}"));
    if !name.is_empty() {
        s.text(format!("     {name}"));
    }
}

fn ofp_summary(s: &mut Slip, ofp: &Value) {
    let u = unit(ofp);
    airport_line(s, "FROM", ofp, "origin");
    airport_line(s, "TO", ofp, "destination");
    // SimBrief gives the alternates as a list (or one object).
    if let Some(altn) = list(&ofp["alternate"]).first().and_then(|a| text(&a["icao_code"])) {
        s.text(format!("ALTN {altn}"));
    }
    s.space();
    let fl = n(ofp, "general.initial_altitude").map(|a| format!("FL{:03}", (a / 100.0).round() as i64)).unwrap_or_else(|| "-".into());
    s.pair("CRUISE", fl, false);
    if let Some(ci) = t(ofp, "general.costindex") {
        s.pair("COST INDEX", ci, false);
    }
    if let Some(d) = n(ofp, "general.route_distance").or_else(|| n(ofp, "general.air_distance")) {
        s.pair("DISTANCE", format!("{} NM", thousands(d)), false);
    }
    if let Some(w) = n(ofp, "general.avg_wind_comp") {
        s.pair("AVG WIND COMP", format!("{}{:03}", if w < 0.0 { "M" } else { "P" }, w.abs().round() as i64), false);
    }
    if let Some(p) = n(ofp, "general.passengers").or_else(|| n(ofp, "weights.pax_count")) {
        s.pair("PAX", thousands(p), false);
    }

    s.heading("Times (UTC)");
    let tm = |k: &str| epoch(get(ofp, &format!("times.{k}")));
    let half = s.cols / 2;
    let two = |a: String, b: String| format!("{a:<half$}{b}");
    s.text(two(format!("OUT {}", zulu(tm("sched_out"))), format!("OFF {}", zulu(tm("sched_off")))));
    s.text(two(format!("ON  {}", zulu(tm("sched_on"))), format!("IN  {}", zulu(tm("sched_in")))));
    let block = seconds(get(ofp, "times.sched_block")).or_else(|| Some(tm("sched_in")? - tm("sched_out")?));
    s.text(two(format!("ETE {}", hmm(seconds(get(ofp, "times.est_time_enroute")))), format!("BLK {}", hmm(block))));

    s.heading(format!("Fuel ({u})"));
    let rows: [(&str, &str); 10] = [
        ("TAXI", "taxi"),
        ("TRIP", "enroute_burn"),
        ("CONT", "contingency"),
        ("ALTN", "alternate_burn"),
        ("FINRES", "reserve"),
        ("EXTRA", "extra"),
        ("MIN T/O", "min_takeoff"),
        ("T/O FUEL", "plan_takeoff"),
        ("BLOCK", "plan_ramp"),
        ("LDG FUEL", "plan_landing"),
    ];
    for (label, key) in rows {
        if let Some(v) = n(ofp, &format!("fuel.{key}")) {
            s.pair(label, thousands(v), key == "plan_ramp");
        }
    }

    s.heading("Route");
    let sid = t(ofp, "origin.plan_rwy").map(|r| format!("RWY {r} ")).unwrap_or_default();
    s.text(format!("{sid}{}", t(ofp, "general.route").unwrap_or_else(|| "-".into())));
    if let Some(r) = t(ofp, "destination.plan_rwy") {
        s.text(format!("ARR RWY {r}"));
    }
}

fn loadsheet(s: &mut Slip, ofp: &Value) {
    let u = unit(ofp);
    let w = |k: &str| n(ofp, &format!("weights.{k}"));
    s.center("EDNO 1 - FINAL", true);
    s.space();
    let pax = w("pax_count_actual").or_else(|| w("pax_count"));
    let bags = w("bag_count_actual").or_else(|| w("bag_count"));
    s.pair("PASSENGERS", opt_thousands(pax), false);
    s.pair("BAGS", opt_thousands(bags), false);
    if let Some(c) = w("cargo").or_else(|| w("freight_added")) {
        s.pair(format!("CARGO {u}"), thousands(c), false);
    }
    s.pair(format!("TOTAL TRAFFIC LOAD {u}"), opt_thousands(w("payload")), true);
    s.pair(format!("DRY OPERATING WT {u}"), opt_thousands(w("oew")), false);

    s.heading(format!("Weights ({u})"));
    s.figures("", &["ACTUAL", "MAX"], 10, true);
    let zfw = w("est_zfw");
    let tow = w("est_tow");
    let ldw = w("est_ldw");
    let tof = n(ofp, "fuel.plan_takeoff");
    let trip = n(ofp, "fuel.enroute_burn");
    for (label, act, max) in [("ZERO FUEL WT", zfw, w("max_zfw")), ("TAKE OFF FUEL", tof, None), ("TAKE OFF WT", tow, w("max_tow")), ("TRIP FUEL", trip, None), ("LANDING WT", ldw, w("max_ldw"))] {
        let act = opt_thousands(act);
        let max = max.map(thousands).unwrap_or_default();
        s.figures(label, &[&act, &max], 10, label.ends_with("WT"));
    }

    // The tightest limit decides how much more could be loaded.
    let margins = [("ZFW", w("max_zfw"), zfw), ("TOW", w("max_tow"), tow), ("LAW", w("max_ldw"), ldw)];
    let lim = margins.iter().filter_map(|(k, m, a)| Some((*k, m.as_ref()? - a.as_ref()?))).min_by(|x, y| x.1.total_cmp(&y.1));
    s.rule();
    if let Some((k, m)) = lim {
        s.pair(format!("UNDERLOAD BEFORE LMC {u}"), thousands(m), true);
        s.pair("LIMITED BY", k, false);
    }
    if let Some(code) = t(ofp, "weights.tow_limit_code") {
        s.pair("TOW LIMIT CODE", code, false);
    }
    s.space();
    s.text("LMC:");
    s.text("DEST   SPEC   CL/CPT  +/-  WEIGHT");
    s.text("....   ....   ......  ...  ......");
    s.space();
    s.text("PREPARED BY ........  CAPTAIN ........");
}

fn takeoff(s: &mut Slip, ofp: &Value) {
    let u = unit(ofp);
    let tko = &ofp["tlr"]["takeoff"];
    let cond = &tko["conditions"];
    let rwy = t(ofp, "origin.plan_rwy").or_else(|| text(&cond["planned_runway"]));
    let apt = text(&cond["airport_icao"]).or_else(|| t(ofp, "origin.icao_code")).unwrap_or_default();
    if list(&tko["runway"]).is_empty() {
        s.text(format!("{apt} RWY {}", rwy.unwrap_or_else(|| "-".into())));
        s.space();
        s.bold("NO TAKEOFF PERFORMANCE IN THIS OFP.");
        s.text("Turn on runway analysis (TLR) for this aircraft in SimBrief and generate the plan again.");
        return;
    }

    s.pair("AIRPORT", apt, true);
    s.pair("RUNWAY", rwy.clone().unwrap_or_else(|| "-".into()), true);
    s.pair("WIND", wind(num(&cond["wind_direction"]), num(&cond["wind_speed"])), false);
    if let Some(oat) = num(&cond["temperature"]) {
        s.pair("OAT", format!("{}C", oat.round() as i64), false);
    }
    s.pair("QNH", qnh(num(&cond["altimeter"])), false);
    if let Some(sc) = text(&cond["surface_condition"]) {
        s.pair("SURFACE", sc.to_uppercase(), false);
    }
    if let Some(w) = num(&cond["planned_weight"]) {
        s.pair(format!("PLANNED TOW {u}"), thousands(w), true);
    }

    if let Some(r) = tlr_runway(tko, rwy.as_deref()) {
        s.heading(format!("RWY {}", text(&r["identifier"]).unwrap_or_default()));
        let f = |k: &str| text(&r[k]);
        s.pair("FLAPS", f("flap_setting").unwrap_or_else(|| "-".into()), true);
        let thrust = f("thrust_setting").unwrap_or_else(|| "-".into()).to_uppercase();
        let flex = num(&r["flex_temperature"]).filter(|x| *x > 0.0).map(|x| x.round() as i64);
        let thrust = match flex {
            Some(x) if thrust.contains("FLEX") || thrust.contains("ASS") => format!("FLEX {x}C"),
            Some(x) => format!("{thrust} FLEX {x}C"),
            None => thrust,
        };
        s.pair("THRUST", thrust, true);
        s.pair("BLEEDS", yes_no(f("bleed_setting")), false);
        s.pair("ANTI ICE", yes_no(f("anti_ice_setting")), false);
        s.space();
        let v = |k: &str| num(&r[k]).map(|x| format!("{}", x.round() as i64)).unwrap_or_else(|| "---".into());
        s.big(format!("V1 {}", v("speeds_v1")));
        s.big(format!("VR {}", v("speeds_vr")));
        s.big(format!("V2 {}", v("speeds_v2")));
        if let (Some(id), Some(x)) = (f("speeds_other_id"), num(&r["speeds_other"])) {
            s.pair(id.to_uppercase(), format!("{}", x.round() as i64), true);
        }
        s.space();
        if let Some(m) = num(&r["max_weight"]) {
            let code = f("limit_code").map(|c| format!(" ({c})")).unwrap_or_default();
            s.pair(format!("MAX TOW {u}"), format!("{}{code}", thousands(m)), false);
        }
        if let Some(l) = num(&r["length_tora"]).or_else(|| num(&r["length"])) {
            s.pair("TORA FT", thousands(l), false);
        }
        for (label, key) in [("DECISION DIST FT", "distance_decide"), ("REJECT DIST FT", "distance_reject"), ("CONTINUE DIST FT", "distance_continue"), ("MARGIN FT", "distance_margin")] {
            if let Some(d) = num(&r[key]) {
                s.pair(label, thousands(d), false);
            }
        }
        if let Some(hw) = num(&r["headwind_component"]) {
            let xw = num(&r["crosswind_component"]).map(|x| format!(" X{}", x.round() as i64)).unwrap_or_default();
            s.pair("WIND COMP KT", format!("{}{}{xw}", if hw < 0.0 { "T" } else { "H" }, hw.abs().round() as i64), false);
        }
    }

    // The other runways, for a quick change.
    let others: Vec<&Value> = list(&tko["runway"]);
    if others.len() > 1 {
        s.heading("All runways");
        s.row(&[("RWY", 5), ("FLAP", 6), ("V1/VR/V2", 12), ("FLEX", 5), ("MAX TOW", 10)], true);
        for r in others {
            let id = text(&r["identifier"]).unwrap_or_default();
            let sp = |k: &str| num(&r[k]).map(|x| format!("{}", x.round() as i64)).unwrap_or_else(|| "-".into());
            let speeds = format!("{}/{}/{}", sp("speeds_v1"), sp("speeds_vr"), sp("speeds_v2"));
            let flex = num(&r["flex_temperature"]).filter(|x| *x > 0.0).map(|x| format!("{}", x.round() as i64)).unwrap_or_else(|| "-".into());
            let mtow = num(&r["max_weight"]).map(thousands).unwrap_or_else(|| "-".into());
            let flap = text(&r["flap_setting"]).unwrap_or_else(|| "-".into());
            s.row(&[(&id, 5), (&flap, 6), (&speeds, 12), (&flex, 5), (&mtow, 10)], rwy.as_deref().is_some_and(|p| same_runway(p, &id)));
        }
    }
}

fn landing(s: &mut Slip, ofp: &Value) {
    let u = unit(ofp);
    let ldg = &ofp["tlr"]["landing"];
    let cond = &ldg["conditions"];
    let rwy = t(ofp, "destination.plan_rwy").or_else(|| text(&cond["planned_runway"]));
    let apt = text(&cond["airport_icao"]).or_else(|| t(ofp, "destination.icao_code")).unwrap_or_default();
    if list(&ldg["runway"]).is_empty() {
        s.text(format!("{apt} RWY {}", rwy.unwrap_or_else(|| "-".into())));
        s.space();
        s.bold("NO RUNWAY ANALYSIS IN THIS OFP.");
        s.text("Turn on runway analysis (TLR) for this aircraft in SimBrief and generate the plan again.");
        return;
    }

    s.pair("AIRPORT", apt, true);
    s.pair("RUNWAY", rwy.clone().unwrap_or_else(|| "-".into()), true);
    s.pair("WIND", wind(num(&cond["wind_direction"]), num(&cond["wind_speed"])), false);
    if let Some(oat) = num(&cond["temperature"]) {
        s.pair("OAT", format!("{}C", oat.round() as i64), false);
    }
    s.pair("QNH", qnh(num(&cond["altimeter"])), false);
    if let Some(sc) = text(&cond["surface_condition"]) {
        s.pair("SURFACE", sc.to_uppercase(), false);
    }
    if let Some(w) = num(&cond["planned_weight"]) {
        s.pair(format!("PLANNED LDW {u}"), thousands(w), true);
    }
    if let Some(f) = text(&cond["flap_setting"]) {
        s.pair("FLAPS", f, true);
    }

    // Dry and wet landing distance on the planned runway.
    let (dry, wet) = (&ldg["distance_dry"], &ldg["distance_wet"]);
    if dry.is_object() || wet.is_object() {
        s.heading(format!("RWY {} landing", rwy.clone().unwrap_or_default()));
        s.figures("", &["DRY", "WET"], 10, true);
        let cell = |v: &Value, k: &str| -> String {
            match k {
                "speeds_vref" => num(&v[k]).map(|x| format!("{}", x.round() as i64)),
                "actual_distance" | "factored_distance" | "weight" => num(&v[k]).map(thousands),
                _ => text(&v[k]).map(|x| x.to_uppercase()),
            }
            .unwrap_or_else(|| "-".into())
        };
        for (label, k) in [("VREF", "speeds_vref"), ("FLAPS", "flap_setting"), ("AUTOBRAKE", "brake_setting"), ("REVERSERS", "reverser_credit"), ("ACT DIST FT", "actual_distance"), ("FACT DIST FT", "factored_distance")] {
            let (d, w) = (cell(dry, k), cell(wet, k));
            s.figures(label, &[&d, &w], 10, k == "speeds_vref");
        }
        if let Some(r) = tlr_runway(ldg, rwy.as_deref()) {
            if let Some(l) = num(&r["length_lda"]).or_else(|| num(&r["length"])) {
                s.pair("LDA FT", thousands(l), false);
            }
            if let Some(hw) = num(&r["headwind_component"]) {
                let xw = num(&r["crosswind_component"]).map(|x| format!(" X{}", x.round() as i64)).unwrap_or_default();
                s.pair("WIND COMP KT", format!("{}{}{xw}", if hw < 0.0 { "T" } else { "H" }, hw.abs().round() as i64), false);
            }
        }
    }

    s.heading(format!("All runways (max LDW {u})"));
    s.row(&[("RWY", 5), ("LDA FT", 8), ("DRY", 9), ("WET", 9), ("ILS", 10)], true);
    for r in list(&ldg["runway"]) {
        let id = text(&r["identifier"]).unwrap_or_default();
        let lda = num(&r["length_lda"]).or_else(|| num(&r["length"])).map(thousands).unwrap_or_else(|| "-".into());
        let dry = num(&r["max_weight_dry"]).map(thousands).unwrap_or_else(|| "-".into());
        let wet = num(&r["max_weight_wet"]).map(thousands).unwrap_or_else(|| "-".into());
        let ils = num(&r["ils_frequency"])
            .map(|f| if f > 1000.0 { f / 100.0 } else { f })
            .filter(|f| (108.0..=112.0).contains(f))
            .map(|f| format!("{f:.2}"))
            .unwrap_or_else(|| "-".into());
        s.row(&[(&id, 5), (&lda, 8), (&dry, 9), (&wet, 9), (&ils, 10)], rwy.as_deref().is_some_and(|p| same_runway(p, &id)));
    }
}

fn atis(s: &mut Slip, ofp: &Value, departure: bool, report: Option<&AtisReport>, metar: Option<&Metar>) {
    let key = if departure { "origin" } else { "destination" };
    let icao = t(ofp, &format!("{key}.icao_code")).unwrap_or_default();
    let rwy = t(ofp, &format!("{key}.plan_rwy"));
    match report {
        Some(a) => {
            let letter = a.letter.clone().map(|l| format!(" INFO {}", l.to_uppercase())).unwrap_or_default();
            s.big(format!("{icao}{letter}"));
            s.space();
            let freq = a.frequency.clone().map(|f| format!(" {f}")).unwrap_or_default();
            s.pair(a.network.clone(), format!("{}{freq}", a.callsign), false);
            s.rule();
            for l in &a.lines {
                s.text(l.to_uppercase());
            }
        }
        None => {
            s.big(icao.clone());
            s.space();
            s.center("NO ATIS ONLINE - WEATHER FROM METAR", true);
            s.rule();
        }
    }

    // The weather: the latest METAR, else the one in the OFP.
    let raw = metar
        .map(|m| m.raw.clone())
        .or_else(|| t(ofp, &format!("weather.{}_metar", if departure { "orig" } else { "dest" })))
        .or_else(|| t(ofp, &format!("{key}.metar")));
    if let Some(raw) = raw {
        s.heading("METAR");
        s.text(raw.clone());
        let d = wx::decode_metar(&raw);
        if !d.is_empty() {
            s.space();
            for (k, v) in d {
                s.pair(k, v, false);
            }
        }
    }

    s.heading(if departure { "Planned departure" } else { "Planned arrival" });
    s.pair("RUNWAY", rwy.unwrap_or_else(|| "-".into()), true);
    let proc = if departure { t(ofp, "general.sid_ident") } else { t(ofp, "general.star_ident") };
    if let Some(p) = proc {
        s.pair(if departure { "SID" } else { "STAR" }, p, false);
    }
    if let Some(ta) = t(ofp, &format!("{key}.trans_alt")) {
        s.pair("TRANS ALT", ta, false);
    }
    if let Some(tl) = t(ofp, &format!("{key}.trans_level")) {
        s.pair("TRANS LEVEL", tl, false);
    }
    if !departure {
        let ldg = &ofp["tlr"]["landing"];
        if let Some(r) = tlr_runway(ldg, t(ofp, "destination.plan_rwy").as_deref()) {
            if let Some(f) = num(&r["ils_frequency"]).map(|f| if f > 1000.0 { f / 100.0 } else { f }).filter(|f| (108.0..=112.0).contains(f)) {
                let crs = num(&r["magnetic_course"]).map(|c| format!(" CRS {:03}", c.round() as i64)).unwrap_or_default();
                s.pair("ILS", format!("{f:.2}{crs}"), false);
            }
        }
    }
    s.space();
    s.text(if departure { "ACKNOWLEDGE INFORMATION ON FIRST CONTACT WITH DELIVERY OR GROUND." } else { "ACKNOWLEDGE INFORMATION ON FIRST CONTACT WITH APPROACH." });
}

#[cfg(test)]
mod tests {
    use super::*;

    use super::sample::sample_ofp;

    fn all(cols: usize) -> Vec<Receipt> {
        styled(cols, SlipStyle::default())
    }

    fn styled(cols: usize, style: SlipStyle) -> Vec<Receipt> {
        let ofp = sample_ofp();
        let src = Sources { ofp: &ofp, cols, style, now_ms: 1_765_460_000_000, dep_atis: None, arr_atis: None, dep_metar: None, arr_metar: None };
        build(&DocKind::ALL, &src)
    }

    fn text_of(r: &Receipt) -> String {
        r.lines
            .iter()
            .map(|l| match l {
                Line::Big { text } | Line::Center { text, .. } | Line::Heading { text } | Line::Text { text, .. } => text.clone(),
                Line::Logo { fallback } => format!("[{fallback}]"),
                Line::Rule => "---".into(),
                Line::Space => String::new(),
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn every_line_fits_the_paper() {
        // Every style on both papers (font A: 48/32 columns, font B: 64/42).
        for preset in Preset::ALL {
            let style = preset.style();
            for paper in [80, 58] {
                let cols = style.cols(paper);
                for r in styled(cols, style) {
                    for l in &r.lines {
                        let (text, max) = match l {
                            Line::Big { text } => (text, cols / style.title_scale()),
                            Line::Center { text, .. } | Line::Heading { text } | Line::Text { text, .. } => (text, cols),
                            _ => continue,
                        };
                        assert!(text.chars().count() <= max, "{preset:?} {:?} at {cols} cols: {text:?}", r.kind);
                    }
                }
            }
        }
    }

    #[test]
    fn slips_carry_the_ofp_figures() {
        let r = all(COLS_80MM);
        let ofp = text_of(&r[0]);
        assert!(ofp.contains("[KLM]") && ofp.contains("KLM1001") && ofp.contains("EHAM-EGLL"), "{ofp}");
        assert!(ofp.contains("OUT 1405Z") && ofp.contains("BLK 1:15"), "{ofp}");
        assert!(ofp.contains("     AMSTERDAM SCHIPHOL"), "indent kept: {ofp}");
        assert!(ofp.contains("4 930"), "block fuel: {ofp}");
        let ls = text_of(&r[1]);
        assert!(ls.contains("UNDERLOAD BEFORE LMC KG") && ls.contains("3 720"), "ZFW is the limit (64300-60580): {ls}");
        let to = text_of(&r[3]);
        assert!(to.contains("V1 139") && to.contains("FLEX 58C") && to.contains("1+F"), "{to}");
        let ldg = text_of(&r[5]);
        assert!(ldg.contains("109.50") && ldg.contains("134") && ldg.contains("6 720"), "{ldg}");
        let atis = text_of(&r[2]);
        assert!(atis.contains("NO ATIS ONLINE") && atis.contains("Q1013") && atis.contains("LOPIK2S"), "{atis}");
    }

    #[test]
    fn plans_without_runway_analysis_say_so() {
        let mut ofp = sample_ofp();
        ofp.as_object_mut().unwrap().remove("tlr");
        let src = Sources { ofp: &ofp, cols: COLS_80MM, style: SlipStyle::default(), now_ms: 0, dep_atis: None, arr_atis: None, dep_metar: None, arr_metar: None };
        let r = build(&[DocKind::Takeoff, DocKind::Landing], &src);
        assert!(text_of(&r[0]).contains("NO TAKEOFF PERFORMANCE"));
        assert!(text_of(&r[1]).contains("NO RUNWAY ANALYSIS"));
    }

    #[test]
    fn resolves_requests_by_document_pack_and_phase() {
        assert_eq!(resolve("loadsheet", None), Some(vec![DocKind::Loadsheet]));
        assert_eq!(resolve("departure", None), Some(vec![DocKind::DepAtis, DocKind::Takeoff]));
        assert_eq!(resolve("phase", Some(FlightPhase::Cruise)), Some(vec![DocKind::ArrAtis, DocKind::Landing]));
        assert_eq!(resolve("phase", None), Some(vec![DocKind::Ofp, DocKind::Loadsheet]));
        assert_eq!(resolve("all", None).map(|d| d.len()), Some(6));
        assert_eq!(resolve("nonsense", None), None);
    }

    #[test]
    fn wraps_words_and_cuts_long_ones() {
        assert_eq!(wrap("ABC DEF GHI", 7), vec!["ABC DEF", "GHI"]);
        assert_eq!(wrap("ABCDEFGHIJ", 4), vec!["ABCD", "EFGH", "IJ"]);
        assert_eq!(thousands(61400.0), "61 400");
        assert_eq!(thousands(999.0), "999");
    }
}
