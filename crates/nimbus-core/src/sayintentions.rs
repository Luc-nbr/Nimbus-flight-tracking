//! SayIntentions.AI detection. Its Windows client serves the current flight
//! state on http://localhost:43117/flightJSON (documented "flight.json" feed).
//! That feed has no traffic positions; SayIntentions injects its AI traffic
//! into the simulator, where the MSFS and X-Plane adapters read it like any
//! other AI aircraft. Here we only learn that SayIntentions is running and how
//! its traffic is configured, so the map can label that traffic.

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const FLIGHT_JSON_URL: &str = "http://localhost:43117/flightJSON";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SayIntentionsState {
    pub traffic_enabled: Option<bool>,
    pub traffic_density: Option<String>,
    pub traffic_radius_nm: Option<f64>,
    pub current_airport: Option<String>,
}

/// Find a key anywhere in the document (flight.json nests its sections).
fn find<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Object(map) => map.get(key).or_else(|| map.values().find_map(|x| find(x, key))),
        Value::Array(items) => items.iter().find_map(|x| find(x, key)),
        _ => None,
    }
}

fn text(v: &Value, key: &str) -> Option<String> {
    find(v, key).and_then(|x| match x {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    })
}

pub fn parse(v: &Value) -> SayIntentionsState {
    SayIntentionsState {
        traffic_enabled: text(v, "traffic_enabled").map(|s| s == "1" || s.eq_ignore_ascii_case("true")),
        traffic_density: text(v, "traffic_density"),
        traffic_radius_nm: text(v, "traffic_radius").and_then(|s| s.parse().ok()),
        current_airport: text(v, "current_airport"),
    }
}

/// Some(state) when SayIntentions answers on this PC, None otherwise.
pub async fn probe(http: &reqwest::Client) -> Option<SayIntentionsState> {
    let res = http.get(FLIGHT_JSON_URL).send().await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    let v: Value = res.json().await.ok()?;
    Some(parse(&v))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_documented_fields_wherever_they_are_nested() {
        let v = serde_json::json!({
            "flight_details": { "current_airport": "KJFK" },
            "settings": { "traffic_enabled": "1", "traffic_density": "medium", "traffic_radius": "50" }
        });
        let s = parse(&v);
        assert_eq!(s.traffic_enabled, Some(true));
        assert_eq!(s.traffic_density.as_deref(), Some("medium"));
        assert_eq!(s.traffic_radius_nm, Some(50.0));
        assert_eq!(s.current_airport.as_deref(), Some("KJFK"));
    }
}
