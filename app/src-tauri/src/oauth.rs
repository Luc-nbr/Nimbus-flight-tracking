//! Sign in with Google or Discord from the desktop app. The provider's page
//! opens in the system browser (Google refuses embedded web views), and the
//! browser comes back to a one-shot HTTP listener on 127.0.0.1 with the
//! authorization code (the loopback redirect of RFC 8252).

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Mutex;

#[derive(Default)]
pub struct OAuthLoopback(Mutex<Option<TcpListener>>);

/// A few fixed ports first, so the redirect URL can be allow-listed exactly.
const PORTS: [u16; 4] = [53682, 53683, 53684, 53685];

/// Starts listening; returns the port for the redirect URL.
pub async fn start(state: &OAuthLoopback) -> Result<u16, String> {
    let mut slot = state.0.lock().await;
    *slot = None;
    for port in PORTS {
        if let Ok(l) = TcpListener::bind(("127.0.0.1", port)).await {
            *slot = Some(l);
            return Ok(port);
        }
    }
    let l = TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| e.to_string())?;
    let port = l.local_addr().map_err(|e| e.to_string())?.port();
    *slot = Some(l);
    Ok(port)
}

/// Waits (up to 5 minutes) for the browser to come back to /auth/callback,
/// shows a page saying the tab can be closed, and returns the query string
/// (`code=…`, or `error=…&error_description=…`).
pub async fn finish(state: &OAuthLoopback) -> Result<String, String> {
    let listener = state.0.lock().await.take().ok_or("Sign-in was not started.")?;
    let wait = async move {
        loop {
            let (mut sock, _) = listener.accept().await.map_err(|e| e.to_string())?;
            let mut buf = vec![0u8; 16 * 1024];
            let mut n = 0;
            while n < buf.len() {
                let r = sock.read(&mut buf[n..]).await.map_err(|e| e.to_string())?;
                if r == 0 {
                    break;
                }
                n += r;
                if buf[..n].windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
            let request = String::from_utf8_lossy(&buf[..n]).to_string();
            let target = request.split_whitespace().nth(1).unwrap_or("/").to_string();
            let Some(rest) = target.strip_prefix("/auth/callback") else {
                // favicon and the like
                let _ = sock.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                continue;
            };
            let query = rest.trim_start_matches('?').to_string();
            let body = page(!query.contains("error="));
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = sock.write_all(response.as_bytes()).await;
            let _ = sock.shutdown().await;
            return Ok::<_, String>(query);
        }
    };
    tokio::time::timeout(Duration::from_secs(300), wait).await.map_err(|_| "Sign-in timed out. Try again.".to_string())?
}

fn page(ok: bool) -> String {
    let (title, text) = if ok {
        ("You are signed in", "You can close this tab and go back to Kronos Flight.")
    } else {
        ("Sign-in was cancelled", "Go back to Kronos Flight to try again.")
    };
    format!(
        r##"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kronos Flight</title>
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#070c18;color:#f4f4f5;font:16px/1.5 system-ui,sans-serif}}
main{{text-align:center;padding:24px}}h1{{font-size:22px;margin:16px 0 6px}}p{{color:#9a9aa0;margin:0}}</style></head>
<body><main><svg width="56" height="56" viewBox="8 9 48 48"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#60a5fa"/><stop offset="1" stop-color="#22d3ee"/></linearGradient><mask id="m"><rect width="64" height="64" fill="#fff"/><path d="M21.5 11.2 14 9.2 9.6 2.5H7.8l2.4 6.3-5 .1-1.8-2.2H2l1.2 4.3L2 15.3h1.4l1.8-2.2 5 .1-2.4 6.3h1.8l4.4-6.7 7.5-2c.6-.2.6-1.4 0-1.6z" transform="translate(21 25) scale(1.05) rotate(-18 12 9)" fill="#000"/></mask></defs><path d="M20 47 A9 9 0 0 1 20.04 29 A12 12 0 0 1 43.75 25.58 A9.5 9.5 0 0 1 45 47 Z" fill="url(#g)" mask="url(#m)"/></svg>
<h1>{title}</h1><p>{text}</p></main></body></html>"##
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn returns_the_callback_query_and_ignores_other_requests() {
        let state = OAuthLoopback::default();
        let port = start(&state).await.unwrap();
        let waiter = tokio::spawn(async move { finish(&state).await });
        for path in ["/favicon.ico", "/auth/callback?code=abc123&state=x"] {
            let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            s.write_all(format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes()).await.unwrap();
            let mut out = String::new();
            let _ = s.read_to_string(&mut out).await;
            assert!(out.starts_with(if path.starts_with("/auth") { "HTTP/1.1 200" } else { "HTTP/1.1 404" }));
        }
        assert_eq!(waiter.await.unwrap().unwrap(), "code=abc123&state=x");
    }
}
