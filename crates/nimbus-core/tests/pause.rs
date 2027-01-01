//! Pausing the simulator from the app, against an MSFS and an X-Plane that are
//! not there: the order arrives, and the flight time stands still until it flies on.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use nimbus_core::now_ms;
use nimbus_core::tracker::{SimSelection, Tracker, TrackerSettings, TrackerStatus};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, UdpSocket};

fn message(id: u32, body: &[u8]) -> Vec<u8> {
    let mut m: Vec<u8> = [body.len() as u32 + 12, 5, id].iter().flat_map(|v| v.to_le_bytes()).collect();
    m.extend(body);
    m
}

fn words(v: &[u32]) -> Vec<u8> {
    v.iter().flat_map(|w| w.to_le_bytes()).collect()
}

/// `talks`: it says that it is paused. Else it only stands still, as in active pause of some versions.
async fn msfs(l: TcpListener, talks: bool, orders: Arc<Mutex<Vec<(String, u32)>>>) {
    let (mut rd, mut wr) = l.accept().await.unwrap().0.into_split();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        loop {
            let mut head = [0u8; 16];
            if rd.read_exact(&mut head).await.is_err() {
                return;
            }
            let word = |i: usize| u32::from_le_bytes(head[i * 4..i * 4 + 4].try_into().unwrap());
            let mut body = vec![0u8; word(0) as usize - 16];
            rd.read_exact(&mut body).await.unwrap();
            let _ = tx.send((word(2) & 0xff, body));
        }
    });
    let (mut names, mut paused, mut lon) = (std::collections::HashMap::new(), false, 5.0f64);
    let mut tick = tokio::time::interval(Duration::from_millis(100));
    let mut open = false;
    loop {
        tokio::select! {
            m = rx.recv() => {
                let Some((kind, body)) = m else { return };
                let word = |i: usize| u32::from_le_bytes(body[i * 4..i * 4 + 4].try_into().unwrap());
                match kind {
                    0x01 => {
                        wr.write_all(&message(2, &[0; 296])).await.unwrap();
                        open = true;
                    }
                    0x04 => drop(names.insert(word(0), String::from_utf8_lossy(&body[4..]).trim_end_matches('\0').to_string())),
                    0x05 => {
                        let (name, value) = (names[&word(1)].clone(), word(2));
                        if name == "PAUSE_SET" {
                            paused = value == 1;
                            if talks {
                                // Pause_EX1: 4 is the active pause.
                                wr.write_all(&message(4, &words(&[0, 1, if paused { 4 } else { 0 }]))).await.unwrap();
                            }
                        }
                        orders.lock().unwrap().push((name, value));
                    }
                    _ => {}
                }
            }
            _ = tick.tick(), if open => {
                if !paused {
                    lon += 0.00018;
                }
                let mut data = words(&[0, 1, 0, 0, 1, 1, 18]);
                for v in [52.0, lon, 9000.0, 9000.0, 400.0, 300.0, 0.0, 90.0, 0.0, 0.0, 1.0, 10_000.0] {
                    data.extend(f64::to_le_bytes(v));
                }
                data.extend(words(&[0, 0, 1, 1, 0, 0]));
                if wr.write_all(&message(8, &data)).await.is_err() {
                    return;
                }
            }
        }
    }
}

async fn wait(t: &Tracker, what: &str, f: impl Fn(&TrackerStatus) -> bool) -> TrackerStatus {
    let until = Instant::now() + Duration::from_secs(15);
    loop {
        let s = t.status();
        if f(&s) {
            return s;
        }
        assert!(Instant::now() < until, "{what}: {:?}", s.flight);
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn since(s: &TrackerStatus) -> Option<i64> {
    s.flight.as_ref()?.summary.as_ref()?.pause_started_at
}

async fn pauses_and_flies_on(settings: TrackerSettings) {
    let t = Tracker::start(settings, None, None);
    assert!(t.set_paused(true).await.is_err(), "nothing to pause yet");
    wait(&t, "the flight starts", |s| s.flight.as_ref().is_some_and(|f| f.sample.is_some())).await;
    tokio::time::sleep(Duration::from_millis(2500)).await;
    assert_eq!(since(&t.status()), None);

    let asked = now_ms();
    t.set_paused(true).await.unwrap();
    let s = wait(&t, "it is paused", |s| since(s).is_some()).await;
    assert!((since(&s).unwrap() - asked).abs() < 1_500);
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(since(&t.status()).is_some(), "it stays paused");

    t.set_paused(false).await.unwrap();
    let s = wait(&t, "it flies on", |s| since(s).is_none()).await;
    let paused = s.flight.unwrap().summary.unwrap().paused_ms;
    let real = now_ms() - asked;
    assert!((real - 2_000..=real + 1_000).contains(&paused), "{paused} of {real}");
}

#[tokio::test(flavor = "multi_thread")]
async fn msfs_is_paused_whether_it_says_so_or_not() {
    let run = |talks| async move {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let orders = Arc::new(Mutex::new(Vec::new()));
        tokio::spawn(msfs(l, talks, Arc::clone(&orders)));
        pauses_and_flies_on(TrackerSettings { sim: SimSelection::Msfs, msfs_host: "127.0.0.1".into(), msfs_port: port, ..Default::default() }).await;
        let orders = orders.lock().unwrap().clone();
        assert_eq!(orders, [("PAUSE_SET".into(), 1), ("PAUSE_SET".into(), 0), ("PAUSE_OFF".into(), 0)]);
    };
    tokio::join!(run(true), run(false));
}

#[tokio::test(flavor = "multi_thread")]
async fn xplane_is_paused() {
    let sim = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let port = sim.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (mut client, mut paused) = (None, 0.0f32);
        let mut buf = [0u8; 600];
        let mut tick = tokio::time::interval(Duration::from_millis(100));
        loop {
            tokio::select! {
                r = sim.recv_from(&mut buf) => {
                    let Ok((n, from)) = r else { continue };
                    match &buf[..n] {
                        b"CMND\0sim/operation/pause_on\0" => paused = 1.0,
                        b"CMND\0sim/operation/pause_off\0" => paused = 0.0,
                        _ if n == 413 => client = Some(from),
                        _ => {}
                    }
                }
                _ = tick.tick() => {
                    let Some(to) = client else { continue };
                    let mut msg = b"RREF,".to_vec();
                    for (i, v) in [(0i32, 52.0f32), (1, 5.0), (2, 3000.0), (3, 3000.0), (4, 200.0), (10, 0.0), (11, 1.0), (12, 5000.0), (14, 1.0), (18, paused), (200, 65.0)] {
                        msg.extend(i.to_le_bytes());
                        msg.extend(v.to_le_bytes());
                    }
                    let _ = sim.send_to(&msg, to).await;
                }
            }
        }
    });
    pauses_and_flies_on(TrackerSettings { sim: SimSelection::Xplane, xplane_port: port, ..Default::default() }).await;
}
