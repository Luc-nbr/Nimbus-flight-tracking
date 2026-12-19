//! Weather for the ATIS slips: the online ATIS on VATSIM or IVAO when a
//! controller has one up, and the latest METAR (aviationweather.gov).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AtisReport {
    /// "VATSIM" or "IVAO".
    pub network: String,
    pub callsign: String,
    pub letter: Option<String>,
    pub frequency: Option<String>,
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Metar {
    pub raw: String,
}

const VATSIM_DATA: &str = "https://data.vatsim.net/v3/vatsim-data.json";
const IVAO_WHAZZUP: &str = "https://api.ivao.aero/v2/tracker/whazzup";

/// "EHAM_D_ATIS" and "EHAM_ATIS" belong to EHAM; "JFK_ATIS" to KJFK.
fn belongs(callsign: &str, icao: &str) -> bool {
    let c = callsign.to_ascii_uppercase();
    let mut prefixes = vec![format!("{icao}_")];
    if icao.len() == 4 && icao.starts_with('K') {
        prefixes.push(format!("{}_", &icao[1..]));
    }
    prefixes.iter().any(|p| c.starts_with(p.as_str())) && c.ends_with("_ATIS")
}

/// Prefer the departure ATIS ("_D_ATIS") for a departure and the arrival one
/// ("_A_ATIS") for an arrival, then a combined one.
fn rank(callsign: &str, departure: bool) -> u8 {
    let c = callsign.to_ascii_uppercase();
    match (c.ends_with("_D_ATIS"), c.ends_with("_A_ATIS")) {
        (true, _) if departure => 0,
        (_, true) if !departure => 0,
        (false, false) => 1,
        _ => 2,
    }
}

/// The ATIS of `icao` in the VATSIM data feed.
pub fn vatsim_atis(feed: &Value, icao: &str, departure: bool) -> Option<AtisReport> {
    let mut found: Vec<AtisReport> = feed["atis"]
        .as_array()?
        .iter()
        .filter_map(|a| {
            let callsign = a["callsign"].as_str()?.to_string();
            if !belongs(&callsign, icao) {
                return None;
            }
            let lines: Vec<String> = a["text_atis"].as_array()?.iter().filter_map(|l| l.as_str().map(|s| s.trim().to_string())).filter(|l| !l.is_empty()).collect();
            if lines.is_empty() {
                return None;
            }
            Some(AtisReport {
                network: "VATSIM".into(),
                callsign,
                letter: a["atis_code"].as_str().filter(|s| !s.is_empty()).map(String::from),
                frequency: a["frequency"].as_str().filter(|f| *f != "199.998").map(String::from),
                // VATSIM splits the text at arbitrary points: join it into one paragraph.
                lines: vec![lines.join(" ")],
            })
        })
        .collect();
    found.sort_by_key(|a| rank(&a.callsign, departure));
    found.into_iter().next()
}

/// The ATIS of `icao` in the IVAO whazzup feed.
pub fn ivao_atis(feed: &Value, icao: &str, departure: bool) -> Option<AtisReport> {
    let mut found: Vec<AtisReport> = feed["clients"]["atcs"]
        .as_array()?
        .iter()
        .filter_map(|a| {
            let callsign = a["callsign"].as_str()?.to_string();
            if !belongs(&callsign, icao) {
                return None;
            }
            // The first line is often the voice server, not information.
            let lines: Vec<String> = a["atis"]["lines"]
                .as_array()?
                .iter()
                .filter_map(|l| l.as_str().map(|s| s.trim().to_string()))
                .filter(|l| !l.is_empty() && !l.contains(".ivao.aero/"))
                .collect();
            if lines.is_empty() {
                return None;
            }
            Some(AtisReport {
                network: "IVAO".into(),
                callsign,
                letter: a["atis"]["revision"].as_str().filter(|s| !s.is_empty()).map(String::from),
                frequency: a["atcSession"]["frequency"].as_f64().map(|f| format!("{f:.3}")),
                lines,
            })
        })
        .collect();
    found.sort_by_key(|a| rank(&a.callsign, departure));
    found.into_iter().next()
}

async fn get_json(http: &reqwest::Client, url: &str) -> Option<Value> {
    let res = http.get(url).timeout(Duration::from_secs(12)).send().await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    res.json().await.ok()
}

/// Online ATIS for the departure and the arrival airport (VATSIM first, then IVAO).
/// The feeds are fetched once for both.
pub async fn fetch_atis(http: &reqwest::Client, dep: Option<&str>, arr: Option<&str>) -> (Option<AtisReport>, Option<AtisReport>) {
    if dep.is_none() && arr.is_none() {
        return (None, None);
    }
    let vatsim = get_json(http, VATSIM_DATA).await;
    let look = |feed: &Option<Value>, f: fn(&Value, &str, bool) -> Option<AtisReport>, icao: Option<&str>, d: bool| feed.as_ref().zip(icao).and_then(|(v, i)| f(v, i, d));
    let mut d = look(&vatsim, vatsim_atis, dep, true);
    let mut a = look(&vatsim, vatsim_atis, arr, false);
    if (dep.is_some() && d.is_none()) || (arr.is_some() && a.is_none()) {
        let ivao = get_json(http, IVAO_WHAZZUP).await;
        d = d.or_else(|| look(&ivao, ivao_atis, dep, true));
        a = a.or_else(|| look(&ivao, ivao_atis, arr, false));
    }
    (d, a)
}

/// The latest METAR of an airport, or None when there is none (or no internet).
pub async fn fetch_metar(http: &reqwest::Client, icao: &str) -> Option<Metar> {
    let url = format!("https://aviationweather.gov/api/data/metar?ids={}&format=json", icao.trim().to_ascii_uppercase());
    let v = get_json(http, &url).await?;
    let raw = v.as_array()?.first()?["rawOb"].as_str()?.trim().to_string();
    (!raw.is_empty()).then_some(Metar { raw })
}

/// The surface wind of an airport from its latest METAR.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AirportWind {
    pub icao: String,
    /// True direction the wind blows from, in degrees; None when variable.
    pub dir: Option<f64>,
    /// Knots.
    pub speed: f64,
    pub gust: Option<f64>,
    pub raw: String,
}

/// The wind at up to 100 airports, in one request (unknown airports are left out).
pub async fn fetch_winds(http: &reqwest::Client, icaos: &[String]) -> Vec<AirportWind> {
    let ids: Vec<String> = icaos
        .iter()
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| (3..=4).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric()))
        .take(100)
        .collect();
    if ids.is_empty() {
        return Vec::new();
    }
    let url = format!("https://aviationweather.gov/api/data/metar?ids={}&format=json", ids.join(","));
    let Some(v) = get_json(http, &url).await else { return Vec::new() };
    winds_from_json(&v)
}

/// The winds in an aviationweather.gov METAR JSON reply.
pub fn winds_from_json(v: &Value) -> Vec<AirportWind> {
    let mut out: Vec<AirportWind> = Vec::new();
    for m in v.as_array().map(|a| a.as_slice()).unwrap_or_default() {
        let Some(icao) = m["icaoId"].as_str() else { continue };
        // Newest first per airport: keep the first one.
        if out.iter().any(|w| w.icao == icao) {
            continue;
        }
        let Some(speed) = m["wspd"].as_f64() else { continue };
        out.push(AirportWind {
            icao: icao.to_string(),
            dir: m["wdir"].as_f64(),
            speed,
            gust: m["wgst"].as_f64(),
            raw: m["rawOb"].as_str().unwrap_or_default().trim().to_string(),
        });
    }
    out
}

/// The main items of a METAR, spelled out: wind, visibility, clouds,
/// temperature and pressure.
pub fn decode_metar(raw: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut clouds = Vec::new();
    for tok in raw.split_whitespace() {
        let t = tok.trim_end_matches('=');
        if let Some(w) = t.strip_suffix("KT").or_else(|| t.strip_suffix("MPS")) {
            let unit = if t.ends_with("MPS") { "MPS" } else { "KT" };
            if w.len() >= 5 {
                let (dir, rest) = w.split_at(3);
                let (spd, gust) = match rest.split_once('G') {
                    Some((s, g)) => (s, Some(g)),
                    None => (rest, None),
                };
                if dir.chars().all(|c| c.is_ascii_digit()) || dir == "VRB" {
                    let dir = if dir == "VRB" { "VARIABLE".to_string() } else { format!("{dir} DEG") };
                    let gust = gust.map(|g| format!(" GUSTS {}", g.trim_start_matches('0'))).unwrap_or_default();
                    out.push(("WIND".into(), format!("{dir} {} {unit}{gust}", spd.trim_start_matches('0').max("0"))));
                }
            }
        } else if t == "CAVOK" {
            out.push(("VISIBILITY".into(), "CAVOK".into()));
        } else if t.len() == 4 && t.chars().all(|c| c.is_ascii_digit()) && !out.iter().any(|(k, _)| k == "VISIBILITY") {
            let m: u32 = t.parse().unwrap_or(0);
            out.push(("VISIBILITY".into(), if m >= 9999 { "10 KM OR MORE".into() } else { format!("{m} M") }));
        } else if let Some(sm) = t.strip_suffix("SM") {
            out.push(("VISIBILITY".into(), format!("{sm} SM")));
        } else if ["FEW", "SCT", "BKN", "OVC"].iter().any(|c| t.starts_with(c)) && t.len() >= 6 {
            let base: u32 = t[3..6].parse().unwrap_or(0);
            clouds.push(format!("{} {} FT", &t[..3], base * 100));
        } else if t == "NSC" || t == "NCD" || t == "SKC" || t == "CLR" {
            clouds.push("NO SIGNIFICANT CLOUD".into());
        } else if let Some((a, b)) = t.split_once('/') {
            let temp = |s: &str| -> Option<i32> {
                let neg = s.starts_with('M');
                let v: i32 = s.trim_start_matches('M').parse().ok()?;
                (s.len() <= 3).then_some(if neg { -v } else { v })
            };
            if let (Some(x), Some(y)) = (temp(a), temp(b)) {
                out.push(("TEMP / DEWPOINT".into(), format!("{x}C / {y}C")));
            }
        } else if let Some(q) = t.strip_prefix('Q').filter(|q| q.len() == 4 && q.chars().all(|c| c.is_ascii_digit())) {
            out.push(("QNH".into(), format!("{} HPA", q.trim_start_matches('0'))));
        } else if let Some(a) = t.strip_prefix('A').filter(|q| q.len() == 4 && q.chars().all(|c| c.is_ascii_digit())) {
            out.push(("ALTIMETER".into(), format!("{}.{} INHG", &a[..2], &a[2..])));
        }
    }
    if !clouds.is_empty() {
        let at = out.iter().position(|(k, _)| k == "TEMP / DEWPOINT").unwrap_or(out.len());
        out.insert(at, ("CLOUDS".into(), clouds.join(", ")));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn winds_from_metar_json() {
        let v = json!([
            { "icaoId": "EHAM", "wdir": 240, "wspd": 14, "wgst": 25, "rawOb": "METAR EHAM 191225Z 24014G25KT 9999 SCT030 08/03 Q1012" },
            { "icaoId": "EHAM", "wdir": 230, "wspd": 12, "rawOb": "older" },
            { "icaoId": "EHRD", "wdir": "VRB", "wspd": 2, "rawOb": "METAR EHRD 191225Z VRB02KT CAVOK" },
            { "icaoId": "EHLE", "rawOb": "no wind" }
        ]);
        let w = winds_from_json(&v);
        assert_eq!(w.len(), 2);
        assert_eq!((w[0].icao.as_str(), w[0].dir, w[0].speed, w[0].gust), ("EHAM", Some(240.0), 14.0, Some(25.0)));
        assert_eq!((w[1].icao.as_str(), w[1].dir, w[1].speed), ("EHRD", None, 2.0));
    }

    #[test]
    fn decodes_a_metar() {
        let d = decode_metar("EHAM 111355Z 23012G25KT 9999 FEW030 BKN045 08/M01 Q1013 NOSIG");
        let get = |k: &str| d.iter().find(|(x, _)| x == k).map(|(_, v)| v.as_str());
        assert_eq!(get("WIND"), Some("230 DEG 12 KT GUSTS 25"));
        assert_eq!(get("VISIBILITY"), Some("10 KM OR MORE"));
        assert_eq!(get("CLOUDS"), Some("FEW 3000 FT, BKN 4500 FT"));
        assert_eq!(get("TEMP / DEWPOINT"), Some("8C / -1C"));
        assert_eq!(get("QNH"), Some("1013 HPA"));
        let us = decode_metar("KJFK 111351Z 31008KT 10SM CLR 03/M08 A3012");
        assert!(us.contains(&("ALTIMETER".into(), "30.12 INHG".into())));
        assert!(us.contains(&("VISIBILITY".into(), "10 SM".into())));
    }

    #[test]
    fn picks_the_departure_or_arrival_atis() {
        let feed = json!({ "atis": [
            { "callsign": "EHAM_A_ATIS", "frequency": "132.975", "atis_code": "K", "text_atis": ["ARRIVAL RWY 18R", "QNH 1013"] },
            { "callsign": "EHAM_D_ATIS", "frequency": "122.205", "atis_code": "L", "text_atis": ["DEPARTURE RWY 24"] },
            { "callsign": "EGLL_ATIS", "frequency": "128.075", "atis_code": "B", "text_atis": ["LANDING 27L"] },
            { "callsign": "JFK_ATIS", "frequency": "128.725", "atis_code": "C", "text_atis": ["JFK INFO C"] }
        ] });
        let d = vatsim_atis(&feed, "EHAM", true).unwrap();
        assert_eq!((d.callsign.as_str(), d.letter.as_deref()), ("EHAM_D_ATIS", Some("L")));
        let a = vatsim_atis(&feed, "EHAM", false).unwrap();
        assert_eq!(a.lines, vec!["ARRIVAL RWY 18R QNH 1013".to_string()]);
        assert_eq!(vatsim_atis(&feed, "EGLL", false).unwrap().letter.as_deref(), Some("B"));
        assert_eq!(vatsim_atis(&feed, "KJFK", false).unwrap().callsign, "JFK_ATIS");
        assert!(vatsim_atis(&feed, "EDDF", true).is_none());
    }

    #[test]
    fn reads_ivao_atis_without_the_voice_server_line() {
        let feed = json!({ "clients": { "atcs": [
            { "callsign": "EGLL_ATIS", "atcSession": { "frequency": 128.075 }, "atis": { "revision": "D", "lines": ["ts.ivao.aero/EGLL_TWR", "HEATHROW INFO D", "RWY 27L"] } }
        ] } });
        let a = ivao_atis(&feed, "EGLL", false).unwrap();
        assert_eq!(a.lines, vec!["HEATHROW INFO D", "RWY 27L"]);
        assert_eq!(a.frequency.as_deref(), Some("128.075"));
    }
}
