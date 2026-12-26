//! Local API for the Kronos Flight Stream Deck plugin (and other local tools):
//! a small HTTP server on 127.0.0.1 only.
//!
//!   GET  /v1/status            flight phase, plan and printer, for key titles
//!   POST /v1/print/<what>      print slips: a document (loadsheet, ofp,
//!                              takeoff, dep-atis, arr-atis, landing), a pack
//!                              (preflight, departure, arrival), all, or phase
//!   POST /v1/simbrief/reload   fetch the latest SimBrief plan and use it
//!   POST /v1/flight/start      start the flight now
//!   GET  /v1/pa                cabin PA: recording, live, playing, phases
//!   POST /v1/pa/<action>       cabin PA: ptt-down, ptt-up, record, replay,
//!                              music, mute, stop, chime, reset, play/<phase>,
//!                              volume/<percent> or music-volume/<percent>
//!
//! Browsers are refused (any request with an Origin header), so a web page
//! cannot print or start flights through it.

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::receipts;
use crate::receipts::printer::{Connection, Prepared, Printing};
use crate::tracker::Tracker;

pub const PORT: u16 = 47815;

/// Told about every print job (the app shows it to the pilot).
pub type Notify = Arc<dyn Fn(Value) + Send + Sync>;

/// The cabin PA, which runs in the app's window: commands go there, its state comes back.
#[derive(Clone)]
pub struct PaBridge {
    /// Hand a command to the PA (`{"action": "...", "phase": "..."}`).
    pub send: Arc<dyn Fn(Value) + Send + Sync>,
    /// The PA's last reported state, or None before it started.
    pub state: Arc<dyn Fn() -> Option<Value> + Send + Sync>,
}

#[derive(Clone)]
pub struct Api {
    pub printing: Arc<Printing>,
    pub tracker: Tracker,
    pub notify: Option<Notify>,
    pub pa: Option<PaBridge>,
}

/// PA commands a key may send.
const PA_ACTIONS: &[&str] = &["ptt-down", "ptt-up", "record", "replay", "music", "mute", "stop", "chime", "reset"];

pub async fn serve(api: Api) {
    let listener = match TcpListener::bind(("127.0.0.1", PORT)).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("Stream Deck API: port {PORT} is in use ({e})");
            return;
        }
    };
    serve_on(listener, api).await;
}

async fn serve_on(listener: TcpListener, api: Api) {
    loop {
        let Ok((sock, _)) = listener.accept().await else { continue };
        let api = api.clone();
        tokio::spawn(async move {
            let _ = tokio::time::timeout(Duration::from_secs(60), handle(sock, api)).await;
        });
    }
}

struct Request {
    method: String,
    path: String,
    browser: bool,
}

async fn read_request(sock: &mut TcpStream) -> Option<Request> {
    let mut buf = vec![0u8; 8 * 1024];
    let mut n = 0;
    while n < buf.len() {
        let r = tokio::time::timeout(Duration::from_secs(5), sock.read(&mut buf[n..])).await.ok()?.ok()?;
        if r == 0 {
            break;
        }
        n += r;
        if buf[..n].windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let head = String::from_utf8_lossy(&buf[..n]).to_string();
    let mut lines = head.lines();
    let mut first = lines.next()?.split_whitespace();
    let method = first.next()?.to_string();
    let path = first.next()?.split('?').next().unwrap_or("/").to_string();
    let mut browser = false;
    let mut local_host = false;
    for l in lines.map(str::to_ascii_lowercase) {
        // Browsers send these; local tools (the Stream Deck plugin) do not.
        if l.starts_with("origin:") || l.starts_with("sec-fetch-site:") {
            browser = true;
        }
        // A web page that renamed its own domain to 127.0.0.1 (DNS rebinding) still sends its own name.
        if let Some(host) = l.strip_prefix("host:") {
            let name = host.trim().rsplit_once(':').map_or(host.trim(), |(h, _)| h);
            local_host = matches!(name, "127.0.0.1" | "localhost" | "[::1]");
        }
    }
    Some(Request { method, path, browser: browser || !local_host })
}

async fn respond(sock: &mut TcpStream, status: u16, body: &Value) {
    let text = body.to_string();
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        503 => "Service Unavailable",
        _ => "Error",
    };
    let res = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
    let _ = sock.write_all(res.as_bytes()).await;
    let _ = sock.shutdown().await;
}

async fn handle(mut sock: TcpStream, api: Api) {
    let Some(req) = read_request(&mut sock).await else { return };
    if req.browser {
        return respond(&mut sock, 403, &json!({ "ok": false, "error": "Not available to web pages." })).await;
    }
    let (status, body) = route(&req, &api).await;
    respond(&mut sock, status, &body).await;
}

fn err(status: u16, msg: impl Into<String>) -> (u16, Value) {
    (status, json!({ "ok": false, "error": msg.into() }))
}

async fn route(req: &Request, api: &Api) -> (u16, Value) {
    let settings = api.printing.settings().await;
    if !settings.api_enabled {
        return err(503, "The Stream Deck connection is off in Kronos Flight (Settings → Printer).");
    }
    let parts: Vec<&str> = req.path.trim_matches('/').split('/').collect();
    match (req.method.as_str(), parts.as_slice()) {
        ("GET", ["v1", "status"]) => (200, status(api).await),
        ("POST", ["v1", "print", what]) => {
            let phase = api.tracker.status().flight.and_then(|f| f.summary).map(|s| s.phase);
            let Some(docs) = receipts::resolve(what, phase) else {
                return err(404, format!("Unknown document \"{what}\"."));
            };
            let result = api.printing.print(&docs).await;
            notify(api, "streamdeck", &docs, &result);
            match result {
                Ok(p) => (200, json!({ "ok": true, "printed": p.receipts.iter().map(|r| &r.title).collect::<Vec<_>>(), "flight": p.flight })),
                Err(e) => err(500, e),
            }
        }
        ("POST", ["v1", "simbrief", "reload"]) => {
            let Some(user) = settings.simbrief_username.clone() else {
                return err(500, "Connect SimBrief first (Settings → Connections).");
            };
            match crate::simbrief::fetch_latest(api.printing.http(), &user).await {
                Ok(Some(plan)) => {
                    let summary = json!({ "origin": plan.origin, "destination": plan.destination, "callsign": plan.callsign });
                    let result = api.tracker.import_plan(plan).await;
                    (200, json!({ "ok": true, "plan": summary, "result": result }))
                }
                Ok(None) => err(500, "SimBrief has no flight plan for you yet."),
                Err(e) => err(500, format!("Could not reach SimBrief: {e}")),
            }
        }
        ("POST", ["v1", "flight", "start"]) => match api.tracker.start_flight().await {
            Ok(()) => (200, json!({ "ok": true })),
            Err(e) => err(500, e),
        },
        ("GET", ["v1", "pa"]) => match pa_state(api) {
            Ok(s) => (200, s),
            Err(e) => e,
        },
        ("POST", ["v1", "pa", rest @ ..]) => {
            let state = match pa_state(api) {
                Ok(s) => s,
                Err(e) => return e,
            };
            let command = match rest {
                [action] if PA_ACTIONS.contains(action) => json!({ "action": action }),
                ["play", phase] => {
                    let known = state["phases"].as_array().is_some_and(|ps| ps.iter().any(|p| p["id"] == *phase));
                    if !known {
                        return err(404, format!("Unknown announcement \"{phase}\"."));
                    }
                    json!({ "action": "play", "phase": phase })
                }
                [action @ ("volume" | "music-volume"), percent] => match percent.parse::<u32>() {
                    Ok(value) if value <= 150 => json!({ "action": action, "value": value }),
                    _ => return err(400, "The volume is a percentage from 0 to 150."),
                },
                _ => return err(404, "Unknown cabin PA action."),
            };
            if let Some(pa) = &api.pa {
                (pa.send)(command);
            }
            (200, json!({ "ok": true }))
        }
        (_, ["v1", ..]) => err(405, "Use GET for status and POST for actions."),
        _ => err(404, "Not found."),
    }
}

/// The PA's state with `ok`, or the reason it cannot be used.
fn pa_state(api: &Api) -> Result<Value, (u16, Value)> {
    let Some(pa) = &api.pa else { return Err(err(503, "The cabin PA is not available.")) };
    let Some(mut s) = (pa.state)() else {
        return Err(err(503, "The cabin PA is starting; open Kronos Flight once."));
    };
    if let Some(o) = s.as_object_mut() {
        o.insert("ok".into(), Value::Bool(true));
    }
    Ok(s)
}

async fn status(api: &Api) -> Value {
    let s = api.tracker.status();
    let printer = api.printing.settings().await;
    let flight = s.flight.as_ref();
    let phase = flight.and_then(|f| f.summary.as_ref()).map(|x| x.phase);
    let plan = flight.and_then(|f| f.plan.clone()).or(s.armed_plan.clone());
    json!({
        "ok": true,
        "app": "Kronos Flight",
        "version": env!("CARGO_PKG_VERSION"),
        "sim": s.sim,
        "flying": flight.is_some(),
        "phase": phase.map(|p| p.as_str()),
        "nextPack": receipts::Pack::for_phase(phase).id(),
        "plan": plan.map(|p| json!({
            "origin": p.origin,
            "destination": p.destination,
            "callsign": p.callsign,
            "flightNumber": p.flight_number,
            "schedIn": p.sched_in,
        })),
        "printer": {
            "ready": printer.connection != Connection::None,
            "paperMm": printer.paper_mm,
        },
        "simbrief": printer.simbrief_username.is_some(),
    })
}

/// Tell the app what was printed (or why not).
pub fn notify(api: &Api, source: &str, docs: &[receipts::DocKind], result: &Result<Prepared, String>) {
    let Some(f) = &api.notify else { return };
    let titles: Vec<&str> = docs.iter().map(|d| d.title()).collect();
    let body = match result {
        Ok(p) => json!({ "ok": true, "source": source, "docs": titles, "flight": p.flight }),
        Err(e) => json!({ "ok": false, "source": source, "docs": titles, "error": e }),
    };
    f(body);
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn call(port: u16, raw: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        s.write_all(raw.as_bytes()).await.unwrap();
        let mut out = String::new();
        let _ = s.read_to_string(&mut out).await;
        out
    }

    #[tokio::test]
    async fn answers_tools_and_refuses_browsers() {
        let dir = std::env::temp_dir().join(format!("kronos-api-test-{}", std::process::id()));
        let printing = Printing::load(dir.clone(), reqwest::Client::new());
        let settings = crate::tracker::TrackerSettings { sim: crate::tracker::SimSelection::Off, ..Default::default() };
        let tracker = Tracker::start(settings, None, None);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let sent = Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
        let log = sent.clone();
        let pa = PaBridge {
            send: Arc::new(move |v| log.lock().unwrap().push(v)),
            state: Arc::new(|| Some(json!({ "recording": null, "playing": null, "phases": [{ "id": "boarding", "name": "Boarding / welcome", "sounds": 1 }] }))),
        };
        tokio::spawn(serve_on(listener, Api { printing, tracker, notify: None, pa: Some(pa) }));

        let ok = call(port, "GET /v1/status HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await;
        assert!(ok.starts_with("HTTP/1.1 200"), "{ok}");
        assert!(ok.contains("\"nextPack\":\"preflight\"") && ok.contains("\"ready\":false"), "{ok}");

        let web = call(port, "POST /v1/print/loadsheet HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: https://evil.example\r\n\r\n").await;
        assert!(web.starts_with("HTTP/1.1 403"), "{web}");
        let rebound = call(port, "POST /v1/print/loadsheet HTTP/1.1\r\nHost: evil.example:47815\r\n\r\n").await;
        assert!(rebound.starts_with("HTTP/1.1 403"), "{rebound}");
        let no_host = call(port, "GET /v1/status HTTP/1.1\r\n\r\n").await;
        assert!(no_host.starts_with("HTTP/1.1 403"), "{no_host}");
        let localhost = call(port, "GET /v1/status HTTP/1.1\r\nHost: localhost:47815\r\n\r\n").await;
        assert!(localhost.starts_with("HTTP/1.1 200"), "{localhost}");

        let unknown = call(port, "POST /v1/print/menu HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await;
        assert!(unknown.starts_with("HTTP/1.1 404"), "{unknown}");

        // No SimBrief user yet: a clear message instead of a print.
        let print = call(port, "POST /v1/print/loadsheet HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await;
        assert!(print.contains("Connect SimBrief first"), "{print}");

        // Cabin PA: its state, and commands handed to it; unknown ones refused.
        let pa = call(port, "GET /v1/pa HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await;
        assert!(pa.starts_with("HTTP/1.1 200") && pa.contains("\"boarding\"") && pa.contains("\"ok\":true"), "{pa}");
        let rec = call(port, "POST /v1/pa/record HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await;
        assert!(rec.starts_with("HTTP/1.1 200"), "{rec}");
        let play = call(port, "POST /v1/pa/play/boarding HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await;
        assert!(play.starts_with("HTTP/1.1 200"), "{play}");
        let bad_phase = call(port, "POST /v1/pa/play/lunch HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await;
        assert!(bad_phase.starts_with("HTTP/1.1 404"), "{bad_phase}");
        let volume = call(port, "POST /v1/pa/volume/85 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await;
        assert!(volume.starts_with("HTTP/1.1 200"), "{volume}");
        for path in ["volume/151", "volume/-5", "music-volume/loud"] {
            let bad = call(port, &format!("POST /v1/pa/{path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")).await;
            assert!(bad.starts_with("HTTP/1.1 400"), "{path}: {bad}");
        }
        let bad = call(port, "POST /v1/pa/explode HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await;
        assert!(bad.starts_with("HTTP/1.1 404"), "{bad}");
        let web_pa = call(port, "POST /v1/pa/ptt-down HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: https://evil.example\r\n\r\n").await;
        assert!(web_pa.starts_with("HTTP/1.1 403"), "{web_pa}");
        assert_eq!(*sent.lock().unwrap(), vec![json!({ "action": "record" }), json!({ "action": "play", "phase": "boarding" }), json!({ "action": "volume", "value": 85 })]);
        let _ = std::fs::remove_dir_all(dir);
    }
}
