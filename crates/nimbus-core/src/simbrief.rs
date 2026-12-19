//! Reads the pilot's latest SimBrief flight plan (public API, no key needed).

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlightPlan {
    pub origin: String,
    pub destination: String,
    pub callsign: Option<String>,
    pub flight_number: Option<String>,
    pub aircraft_icao: Option<String>,
    pub registration: Option<String>,
    pub route: Option<String>,
    pub distance_nm: Option<f64>,
    /// Scheduled block times (unix seconds), used for early/late.
    pub sched_out: Option<i64>,
    pub sched_in: Option<i64>,
    /// [lon, lat] points: origin, waypoints, destination.
    pub path: Vec<[f64; 2]>,
    /// Unix milliseconds.
    pub generated_at: i64,
    /// Planned initial cruise altitude.
    #[serde(default)]
    pub cruise_altitude_ft: Option<f64>,
    /// Distance from the origin to the top of climb / top of descent (from the navlog).
    #[serde(default)]
    pub toc_nm: Option<f64>,
    #[serde(default)]
    pub tod_nm: Option<f64>,
    /// Every navlog fix in order (SID, airways, STAR), for drawing the route.
    #[serde(default)]
    pub fixes: Vec<PlanFix>,
    /// Departure and arrival procedure names, e.g. ANDIK1S and LOGAN2H.
    #[serde(default)]
    pub sid: Option<String>,
    #[serde(default)]
    pub star: Option<String>,
    /// Planned runways, e.g. 24 and 27L.
    #[serde(default)]
    pub origin_runway: Option<String>,
    #[serde(default)]
    pub destination_runway: Option<String>,
    /// ILS of the planned landing runway (SimBrief's runway analysis), when it has one.
    #[serde(default)]
    pub landing_ils_mhz: Option<f64>,
    /// Its magnetic course in degrees.
    #[serde(default)]
    pub landing_ils_course: Option<f64>,
    /// The plan has SimBrief's runway analysis, so no ILS above really means none.
    #[serde(default)]
    pub runway_analysis: bool,
}

/// One fix of the planned route.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanFix {
    pub ident: String,
    pub lon: f64,
    pub lat: f64,
    /// SimBrief's fix type (wpt, vor, ndb, apt, ltlg); "toc" / "tod" for top of climb / descent.
    pub kind: String,
    /// Airway or procedure flown to this fix (DCT, L980, ANDIK1S).
    pub via: Option<String>,
    /// Which part of the route the leg to this fix belongs to: "sid", "enroute" or "star".
    pub part: String,
    pub altitude_ft: Option<f64>,
}

pub(crate) fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) if !s.is_empty() => s.trim().parse().ok(),
        _ => None,
    }
}

pub(crate) fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

fn flag(v: &Value) -> bool {
    matches!(v, Value::Bool(true)) || num(v) == Some(1.0)
}

/// A procedure name from via_airway (not DCT or a bare "SID"/"STAR").
fn procedure(v: &Value) -> Option<String> {
    text(v).filter(|s| !matches!(s.as_str(), "DCT" | "SID" | "STAR"))
}

/// The navlog as fixes, each tagged SID, enroute or STAR, plus the SID and
/// STAR names. SimBrief marks procedure fixes with is_sid_star: the ones
/// before the first airway fix are the SID, the ones after the last are the STAR.
fn plan_fixes(fixes: &[Value]) -> (Vec<PlanFix>, Option<String>, Option<String>) {
    let ident = |f: &Value| text(&f["ident"]).unwrap_or_default();
    let pseudo = |f: &Value| matches!(ident(f).as_str(), "TOC" | "TOD");
    let real: Vec<usize> = (0..fixes.len()).filter(|&i| !pseudo(&fixes[i])).collect();
    let on_proc = |i: usize| flag(&fixes[i]["is_sid_star"]);
    let first_enroute = real.iter().copied().find(|&i| !on_proc(i));
    let last_enroute = real.iter().copied().rev().find(|&i| !on_proc(i));
    let first_via = real.first().and_then(|&i| text(&fixes[i]["via_airway"]));
    let part_of = |i: usize| -> &'static str {
        if !on_proc(i) {
            "enroute"
        } else if let (Some(a), Some(b)) = (first_enroute, last_enroute) {
            if i < a {
                "sid"
            } else if i > b {
                "star"
            } else {
                "enroute"
            }
        } else if text(&fixes[i]["via_airway"]) == first_via {
            // Only procedure fixes: the first procedure is the SID.
            "sid"
        } else {
            "star"
        }
    };
    let parts: Vec<&str> = (0..fixes.len())
        .map(|i| {
            if pseudo(&fixes[i]) {
                // On the leg to the next real fix (or the last one).
                let next = real.iter().copied().find(|&j| j > i).or_else(|| real.iter().copied().rev().find(|&j| j < i));
                next.map(part_of).unwrap_or("enroute")
            } else {
                part_of(i)
            }
        })
        .collect();
    let sid = (0..fixes.len()).find(|&i| parts[i] == "sid" && !pseudo(&fixes[i])).and_then(|i| procedure(&fixes[i]["via_airway"]));
    let star = (0..fixes.len()).rev().find(|&i| parts[i] == "star" && !pseudo(&fixes[i])).and_then(|i| procedure(&fixes[i]["via_airway"]));
    let out = fixes
        .iter()
        .zip(&parts)
        .filter_map(|(f, part)| {
            let id = ident(f);
            let kind = match id.as_str() {
                "TOC" => "toc".to_string(),
                "TOD" => "tod".to_string(),
                _ => text(&f["type"]).unwrap_or_else(|| "wpt".into()),
            };
            Some(PlanFix {
                lon: num(&f["pos_long"])?,
                lat: num(&f["pos_lat"])?,
                ident: id,
                kind,
                via: text(&f["via_airway"]),
                part: part.to_string(),
                altitude_ft: num(&f["altitude_feet"]),
            })
        })
        .collect();
    (out, sid, star)
}

/// A list that SimBrief gives as an array, or as one object when there is only one.
pub(crate) fn list(v: &Value) -> Vec<&Value> {
    match v {
        Value::Array(a) => a.iter().collect(),
        Value::Object(_) => vec![v],
        _ => vec![],
    }
}

/// Runway idents compare without leading zeros: "06" is "6".
pub(crate) fn same_runway(a: &str, b: &str) -> bool {
    let n = |s: &str| s.trim().trim_start_matches('0').to_ascii_uppercase();
    n(a) == n(b)
}

/// ILS frequency (MHz) and course of a runway in SimBrief's runway analysis (tlr).
fn runway_ils(section: &Value, runway: Option<&str>) -> (Option<f64>, Option<f64>) {
    let Some(rwy) = runway else { return (None, None) };
    let Some(r) = list(&section["runway"]).into_iter().find(|r| text(&r["identifier"]).is_some_and(|id| same_runway(&id, rwy))) else {
        return (None, None);
    };
    // "109.50"; some versions leave out the dot ("10950"); 0 or empty means no ILS.
    let mhz = num(&r["ils_frequency"]).map(|f| if f > 1000.0 { f / 100.0 } else { f }).filter(|f| (108.0..=112.0).contains(f));
    (mhz, mhz.and(num(&r["magnetic_course"])))
}

pub fn parse_ofp(ofp: &Value) -> Option<FlightPlan> {
    let origin = text(&ofp["origin"]["icao_code"])?;
    let destination = text(&ofp["destination"]["icao_code"])?;
    let point = |o: &Value| Some([num(&o["pos_long"])?, num(&o["pos_lat"])?]);
    // JSON v2 gives the navlog as the list of fixes itself; the XML-style
    // output (and older v2 replies) as { "fix": [...] } or { "fix": {...} }.
    let fixes: Vec<Value> = match &ofp["navlog"] {
        Value::Array(a) => a.clone(),
        nav => list(&nav["fix"]).into_iter().cloned().collect(),
    };
    let mut path = Vec::new();
    path.extend(point(&ofp["origin"]));
    path.extend(fixes.iter().filter_map(point));
    path.extend(point(&ofp["destination"]));
    // Top of climb / descent: SimBrief lists them as fixes; their distance from
    // the origin is the sum of the leg distances up to them.
    let (mut toc_nm, mut tod_nm, mut along) = (None, None, 0.0);
    for f in &fixes {
        along += num(&f["distance"]).unwrap_or(0.0);
        match text(&f["ident"]).as_deref() {
            Some("TOC") if toc_nm.is_none() => toc_nm = Some(along),
            Some("TOD") => tod_nm = Some(along),
            _ => {}
        }
    }
    let (route_fixes, sid, star) = plan_fixes(&fixes);
    // Planned runways: on the airports, else in the runway analysis.
    let origin_runway = text(&ofp["origin"]["plan_rwy"]).or_else(|| text(&ofp["tlr"]["takeoff"]["conditions"]["planned_runway"]));
    let destination_runway = text(&ofp["destination"]["plan_rwy"]).or_else(|| text(&ofp["tlr"]["landing"]["conditions"]["planned_runway"]));
    let (landing_ils_mhz, landing_ils_course) = runway_ils(&ofp["tlr"]["landing"], destination_runway.as_deref());
    let airline = text(&ofp["general"]["icao_airline"]).unwrap_or_default();
    let number = text(&ofp["general"]["flight_number"]).unwrap_or_default();
    Some(FlightPlan {
        origin,
        destination,
        callsign: text(&ofp["atc"]["callsign"]),
        flight_number: (!(airline.is_empty() && number.is_empty())).then(|| format!("{airline}{number}")),
        aircraft_icao: text(&ofp["aircraft"]["icaocode"]),
        registration: text(&ofp["aircraft"]["reg"]),
        route: text(&ofp["general"]["route"]),
        distance_nm: num(&ofp["general"]["route_distance"]).or_else(|| num(&ofp["general"]["air_distance"])),
        sched_out: num(&ofp["times"]["sched_out"]).map(|v| v as i64),
        sched_in: num(&ofp["times"]["sched_in"]).map(|v| v as i64),
        path,
        generated_at: num(&ofp["params"]["time_generated"]).map(|v| (v * 1000.0) as i64).unwrap_or(0),
        cruise_altitude_ft: num(&ofp["general"]["initial_altitude"]),
        toc_nm,
        tod_nm,
        fixes: route_fixes,
        sid,
        star,
        origin_runway,
        destination_runway,
        landing_ils_mhz,
        landing_ils_course,
        runway_analysis: !list(&ofp["tlr"]["landing"]["runway"]).is_empty(),
    })
}

pub async fn fetch_latest(http: &reqwest::Client, username: &str) -> anyhow::Result<Option<FlightPlan>> {
    Ok(fetch_latest_ofp(http, username).await?.as_ref().and_then(parse_ofp))
}

/// The pilot's latest OFP as SimBrief sends it (JSON v2), for the paper slips.
/// None when SimBrief has no plan for this user.
pub async fn fetch_latest_ofp(http: &reqwest::Client, username: &str) -> anyhow::Result<Option<Value>> {
    let username = username.trim();
    if username.is_empty() {
        return Ok(None);
    }
    // A SimBrief Pilot ID is all digits; anything else is a (Navigraph) username.
    let key = if username.bytes().all(|b| b.is_ascii_digit()) { "userid" } else { "username" };
    let res = http
        .get("https://www.simbrief.com/api/xml.fetcher.php")
        .query(&[(key, username), ("json", "v2")])
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await?;
    if !res.status().is_success() {
        return Ok(None);
    }
    let v: Value = res.json().await?;
    Ok(v["origin"]["icao_code"].is_string().then_some(v))
}

/// Use a plan only if it is recent and starts where the pilot actually is.
pub fn plan_matches(plan: &FlightPlan, departure: Option<&str>, now_ms: i64) -> bool {
    if plan.generated_at > 0 && now_ms - plan.generated_at > 36 * 3_600_000 {
        return false;
    }
    departure.is_none_or(|d| d == plan.origin)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ofp() -> Value {
        json!({
            "params": { "time_generated": "1700000000" },
            "general": { "icao_airline": "KLM", "flight_number": "1001", "route": "ANDIK1S ANDIK L980 LOGAN", "route_distance": "212", "initial_altitude": "25000" },
            "origin": { "icao_code": "EHAM", "pos_lat": "52.308", "pos_long": "4.764" },
            "destination": { "icao_code": "EGLL", "pos_lat": "51.477", "pos_long": "-0.461" },
            "atc": { "callsign": "KLM1001" },
            "aircraft": { "icaocode": "B738", "reg": "PH-BXA" },
            "times": { "sched_out": "1700003600", "sched_in": "1700008400" },
            "navlog": { "fix": [
                { "ident": "ANDIK", "pos_lat": "52.739", "pos_long": "5.270", "distance": "30" },
                { "ident": "TOC", "pos_lat": "52.700", "pos_long": "4.900", "distance": "38" },
                { "ident": "TOD", "pos_lat": "51.900", "pos_long": "2.100", "distance": "70" },
                { "ident": "LOGAN", "pos_lat": "51.745", "pos_long": "1.611", "distance": "12" }
            ] }
        })
    }

    #[test]
    fn parses_an_ofp() {
        let p = parse_ofp(&ofp()).unwrap();
        assert_eq!(p.origin, "EHAM");
        assert_eq!(p.destination, "EGLL");
        assert_eq!(p.flight_number.as_deref(), Some("KLM1001"));
        assert_eq!(p.registration.as_deref(), Some("PH-BXA"));
        assert_eq!(p.distance_nm, Some(212.0));
        assert_eq!(p.path.len(), 6);
        assert_eq!(p.path[1], [5.27, 52.739]);
        assert_eq!(p.cruise_altitude_ft, Some(25_000.0));
        assert_eq!(p.toc_nm, Some(68.0));
        assert_eq!(p.tod_nm, Some(138.0));
        assert_eq!(p.sched_in, Some(1_700_008_400));
    }

    #[test]
    fn only_fresh_plans_from_the_current_airport() {
        let p = parse_ofp(&ofp()).unwrap();
        let now = 1_700_000_000_000 + 3_600_000;
        assert!(plan_matches(&p, Some("EHAM"), now));
        assert!(!plan_matches(&p, Some("EDDF"), now));
        assert!(!plan_matches(&p, Some("EHAM"), now + 48 * 3_600_000));
    }

    #[test]
    fn plans_without_toc_and_tod_still_parse() {
        let mut o = ofp();
        o["navlog"]["fix"] = json!([{ "ident": "ANDIK", "pos_lat": "52.739", "pos_long": "5.270" }]);
        let p = parse_ofp(&o).unwrap();
        assert_eq!((p.toc_nm, p.tod_nm), (None, None));
    }

    #[test]
    fn reads_the_navlog_as_a_plain_list() {
        // SimBrief's JSON v2 today: "navlog": [ {fix}, {fix}, ... ].
        let mut o = ofp();
        o["navlog"] = json!([
            { "ident": "D257B", "type": "wpt", "pos_lat": "51.136822", "pos_long": "-0.266661", "via_airway": "MIMF1M", "is_sid_star": "1" },
            { "ident": "DVR", "type": "vor", "pos_lat": "51.162", "pos_long": "1.359", "via_airway": "Y312", "is_sid_star": "0" },
            { "ident": "RILAX", "type": "wpt", "pos_lat": "47.6", "pos_long": "8.4", "via_airway": "RILA2A", "is_sid_star": "1" }
        ]);
        let p = parse_ofp(&o).unwrap();
        assert_eq!(p.fixes.len(), 3);
        assert_eq!(p.path.len(), 5);
        assert_eq!(p.path[2], [1.359, 51.162]);
        assert_eq!((p.sid.as_deref(), p.star.as_deref()), (Some("MIMF1M"), Some("RILA2A")));
    }

    #[test]
    fn tags_sid_airways_and_star() {
        let mut o = ofp();
        o["origin"]["plan_rwy"] = json!("24");
        o["destination"]["plan_rwy"] = json!("27L");
        o["navlog"]["fix"] = json!([
            { "ident": "SPY", "type": "vor", "pos_lat": "52.5", "pos_long": "4.8", "via_airway": "ANDIK1S", "is_sid_star": "1", "altitude_feet": "6000" },
            { "ident": "TOC", "type": "ltlg", "pos_lat": "52.6", "pos_long": "4.9", "via_airway": "ANDIK1S", "is_sid_star": "1" },
            { "ident": "ANDIK", "type": "wpt", "pos_lat": "52.739", "pos_long": "5.270", "via_airway": "ANDIK1S", "is_sid_star": "1" },
            { "ident": "LOGAN", "type": "wpt", "pos_lat": "51.745", "pos_long": "1.611", "via_airway": "L980", "is_sid_star": "0" },
            { "ident": "TOD", "type": "ltlg", "pos_lat": "51.7", "pos_long": "1.0", "via_airway": "LOGAN2H", "is_sid_star": "1" },
            { "ident": "BIG", "type": "vor", "pos_lat": "51.33", "pos_long": "0.03", "via_airway": "LOGAN2H", "is_sid_star": "1" }
        ]);
        let p = parse_ofp(&o).unwrap();
        let parts: Vec<(&str, &str, &str)> = p.fixes.iter().map(|f| (f.ident.as_str(), f.kind.as_str(), f.part.as_str())).collect();
        assert_eq!(
            parts,
            [("SPY", "vor", "sid"), ("TOC", "toc", "sid"), ("ANDIK", "wpt", "sid"), ("LOGAN", "wpt", "enroute"), ("TOD", "tod", "star"), ("BIG", "vor", "star")]
        );
        assert_eq!(p.sid.as_deref(), Some("ANDIK1S"));
        assert_eq!(p.star.as_deref(), Some("LOGAN2H"));
        assert_eq!(p.origin_runway.as_deref(), Some("24"));
        assert_eq!(p.destination_runway.as_deref(), Some("27L"));
        assert_eq!(p.fixes[0].altitude_ft, Some(6000.0));
    }

    #[test]
    fn reads_the_landing_ils_from_the_runway_analysis() {
        let mut o = ofp();
        o["destination"]["plan_rwy"] = json!("09L");
        o["tlr"] = json!({
            "takeoff": { "conditions": { "planned_runway": "24" } },
            "landing": {
                "conditions": { "planned_runway": "09L" },
                "runway": [
                    { "identifier": "27R", "ils_frequency": "110.30", "magnetic_course": "271" },
                    { "identifier": "9L", "ils_frequency": "110.30", "magnetic_course": "091" },
                    { "identifier": "27L", "ils_frequency": "109.50", "magnetic_course": "271" }
                ]
            }
        });
        let p = parse_ofp(&o).unwrap();
        assert_eq!(p.origin_runway.as_deref(), Some("24"), "taken from the runway analysis");
        assert_eq!(p.landing_ils_mhz, Some(110.3));
        assert_eq!(p.landing_ils_course, Some(91.0));
        assert!(p.runway_analysis);
        assert!(!parse_ofp(&ofp()).unwrap().runway_analysis);
        // No ILS on the runway: nothing.
        o["tlr"]["landing"]["runway"][1]["ils_frequency"] = json!("0");
        let p = parse_ofp(&o).unwrap();
        assert_eq!((p.landing_ils_mhz, p.landing_ils_course), (None, None));
    }

    #[test]
    fn old_saved_plans_without_fixes_still_load() {
        let p = parse_ofp(&ofp()).unwrap();
        let mut v = serde_json::to_value(&p).unwrap();
        for k in ["fixes", "sid", "star", "originRunway", "destinationRunway"] {
            v.as_object_mut().unwrap().remove(k);
        }
        let back: FlightPlan = serde_json::from_value(v).unwrap();
        assert!(back.fixes.is_empty());
    }

    #[test]
    fn needs_origin_and_destination() {
        assert!(parse_ofp(&json!({})).is_none());
    }
}
