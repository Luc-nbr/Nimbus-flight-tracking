//! Preparing a flight against a simulator that is not there: it answers with
//! the same messages, in the order MSFS 2024 sent them.

use std::path::Path;
use std::time::Duration;

use nimbus_core::msfs_flight::{Client, SimScreen};
use nimbus_core::simconnect::msfs::MsfsOptions;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

fn message(id: u32, body: &[u8]) -> Vec<u8> {
    let mut m = Vec::new();
    for v in [body.len() as u32 + 12, 6, id] {
        m.extend(v.to_le_bytes());
    }
    m.extend(body);
    m
}

fn words(v: &[u32]) -> Vec<u8> {
    v.iter().flat_map(|w| w.to_le_bytes()).collect()
}

fn text(s: &str, len: usize) -> Vec<u8> {
    let mut b = s.as_bytes().to_vec();
    b.resize(len, 0);
    b
}

fn floats(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|w| w.to_le_bytes()).collect()
}

fn doubles(v: &[f64]) -> Vec<u8> {
    v.iter().flat_map(|w| w.to_le_bytes()).collect()
}

fn facility(kind: u32, data: Vec<u8>) -> Vec<u8> {
    message(28, &[words(&[3, 1, 0, kind, 1, 0, 1]), data].concat())
}

/// Plays the simulator for one connection. `cameras` are its answers after the
/// flight was asked for; without any it closes the connection, as when it crashes.
/// `aircraft` is how many it says it has ready, for every time it loads.
async fn simulator(mut s: TcpStream, cameras: Vec<i32>, aircraft: Vec<usize>) -> Vec<String> {
    let mut loaded = Vec::new();
    let mut cameras = cameras.into_iter();
    let mut camera = 32;
    let mut fields = 0;
    loop {
        let mut head = [0u8; 16];
        if s.read_exact(&mut head).await.is_err() {
            return loaded;
        }
        let word = |i: usize| u32::from_le_bytes(head[i * 4..i * 4 + 4].try_into().unwrap());
        // The simulator drops everything that is not of the protocol it was opened with.
        assert_eq!(word(1), 6, "protocol of {:x}", word(2));
        let mut body = vec![0u8; word(0) as usize - 16];
        s.read_exact(&mut body).await.unwrap();
        let answer = match word(2) & 0xff {
            0x01 => message(2, &[0; 296]),
            0x0e => {
                if !loaded.is_empty() {
                    match cameras.next() {
                        Some(c) => camera = c,
                        None => return loaded,
                    }
                }
                message(8, &[words(&[1, 1, 0, 1, 0, 1, 1]), camera.to_le_bytes().to_vec()].concat())
            }
            // In two parts, as a long list comes.
            0x5b => {
                let part = |n: u32, plane: &str, livery: &str| message(38, &[words(&[2, 1, n, 2]), text(plane, 256), text(livery, 256)].concat());
                [part(0, "737-800 PAX BW HD", "Garuda Indonesia"), part(1, "Cessna 172", "")].concat()
            }
            0x46 if body[8..].starts_with(b"EHAM") => [
                facility(0, doubles(&[52.3, 4.76, -3.0])),
                facility(2, [doubles(&[52.29, 4.73, -3.5]), floats(&[183.0]), words(&[18, 3, 1])].concat()),
                facility(15, [words(&[10, 18, 0, 12]), floats(&[90.0, 40.0, 100.0, -200.0])].concat()),
                // For fuel, not for parking.
                facility(15, [words(&[12, 1, 0, 3]), floats(&[90.0, 40.0, 100.0, -200.0])].concat()),
                facility(1, [doubles(&[52.3, 4.76]), floats(&[183.0, 3300.0, 45.0]), words(&[18, 3, 36, 3])].concat()),
                facility(14, floats(&[0.0, 0.0])),
                facility(14, floats(&[0.0, 500.0])),
                // A taxiway, the last part to the second parking, and one to a point that is not there.
                facility(16, [words(&[1]), floats(&[23.0]), words(&[0, 1, 1])].concat()),
                facility(16, [words(&[3]), floats(&[10.0]), words(&[1, 1, 0])].concat()),
                facility(16, [words(&[1]), floats(&[23.0]), words(&[0, 9, 1])].concat()),
                facility(17, text("", 32)),
                facility(17, text("A10", 32)),
                message(29, &words(&[3])),
            ]
            .concat(),
            // An error names the message it is about.
            0x46 => message(1, &words(&[0, word(3), 0])),
            0x45 => {
                fields += 1;
                assert!(fields <= 49, "the fields of an airport are asked for once");
                continue;
            }
            0x3d => {
                loaded.push(String::from_utf8_lossy(&body).trim_end_matches('\0').to_string());
                message(6, &[words(&[0, 1, 0]), text("SimObjects\\aircraft.CFG", 260), words(&[0])].concat()).repeat(aircraft[loaded.len() - 1])
            }
            _ => continue,
        };
        s.write_all(&answer).await.unwrap();
    }
}

async fn start(cameras: Vec<i32>, aircraft: Vec<usize>) -> (Client, tokio::task::JoinHandle<Vec<String>>) {
    let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    let sim = tokio::spawn(async move { simulator(l.accept().await.unwrap().0, cameras, aircraft).await });
    let opts = MsfsOptions { host: Some("127.0.0.1".into()), port: Some(port) };
    (Client::open(&opts, Duration::from_secs(5)).await.unwrap(), sim)
}

#[tokio::test]
async fn prepares_a_flight_from_the_menu() {
    let (mut c, sim) = start(vec![32, 31, 31, 2], vec![1]).await;
    assert_eq!(c.screen().await.unwrap(), SimScreen::Menu);
    let models = c.models().await.unwrap();
    assert_eq!(models.len(), 2);
    assert_eq!((models[0].aircraft.as_str(), models[0].livery.as_str()), ("737-800 PAX BW HD", "Garuda Indonesia"));
    let places = c.places("EHAM").await.unwrap();
    assert_eq!(places.stands.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["G 12"]);
    assert_eq!(places.runways.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["18C"]);
    assert!(c.places("XXXX").await.is_err());
    assert_eq!(c.places("EHAM").await.unwrap(), places);
    assert_eq!((places.ground.runways[0].names.join(" "), places.ground.runways[0].x), ("18C 36C".to_string(), 0.0));
    assert_eq!(places.ground.taxiways, [[0.0, 0.0, 0.0, 500.0, 23.0], [0.0, 500.0, 100.0, -200.0, 10.0]]);
    assert_eq!(places.ground.names, [("A10".to_string(), 0.0, 250.0)]);
    assert_eq!(c.load(Path::new("C:\\x\\Kronos Flight.flt")).await.unwrap(), 1);
    drop(c);
    assert_eq!(sim.await.unwrap(), ["C:\\x\\Kronos Flight.flt"]);
}

/// Seen with a flight loaded over a menu that was still busy: the world came
/// up, the simulator had two aircraft ready, and there was none on the stand.
#[tokio::test]
async fn a_stand_without_the_aircraft_is_loaded_again() {
    for ready in [0, 2] {
        let (mut c, sim) = start(vec![31, 2, 31, 2], vec![ready, 1]).await;
        assert_eq!(c.load(Path::new("a.flt")).await.unwrap() as usize, ready);
        drop(c);
        assert_eq!(sim.await.unwrap(), ["a.flt", "a.flt"]);
    }
}

#[tokio::test]
async fn says_so_when_the_simulator_crashes_while_loading() {
    let (mut c, _sim) = start(vec![31], vec![1]).await;
    let e = c.load(Path::new("C:\\x\\Kronos Flight.flt")).await.unwrap_err();
    assert_eq!(e.to_string(), "The simulator stopped while it was loading the flight.");
}

#[tokio::test]
async fn an_unknown_airport_is_an_error() {
    let (mut c, _sim) = start(vec![], vec![]).await;
    assert_eq!(c.places("XXXX").await.unwrap_err().to_string(), "The simulator does not know XXXX.");
    // Longer than SimConnect takes, or not writable in its letters.
    assert!(c.load(Path::new(&"x".repeat(300))).await.is_err());
    assert!(c.load(Path::new("C:\\Łukasz\\Kronos Flight.flt")).await.is_err());
}
