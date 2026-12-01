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
}

fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) if !s.is_empty() => s.parse().ok(),
        _ => None,
    }
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

pub fn parse_ofp(ofp: &Value) -> Option<FlightPlan> {
    let origin = text(&ofp["origin"]["icao_code"])?;
    let destination = text(&ofp["destination"]["icao_code"])?;
    let point = |o: &Value| Some([num(&o["pos_long"])?, num(&o["pos_lat"])?]);
    let fixes: Vec<Value> = match &ofp["navlog"]["fix"] {
        Value::Array(a) => a.clone(),
        Value::Object(_) => vec![ofp["navlog"]["fix"].clone()],
        _ => vec![],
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
    })
}

pub async fn fetch_latest(http: &reqwest::Client, username: &str) -> anyhow::Result<Option<FlightPlan>> {
    // A SimBrief Pilot ID is all digits; anything else is a (Navigraph) username.
    let key = if !username.is_empty() && username.bytes().all(|b| b.is_ascii_digit()) { "userid" } else { "username" };
    let res = http
        .get("https://www.simbrief.com/api/xml.fetcher.php")
        .query(&[(key, username), ("json", "v2")])
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await?;
    if !res.status().is_success() {
        return Ok(None);
    }
    Ok(parse_ofp(&res.json::<Value>().await?))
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
    fn needs_origin_and_destination() {
        assert!(parse_ofp(&json!({})).is_none());
    }
}
