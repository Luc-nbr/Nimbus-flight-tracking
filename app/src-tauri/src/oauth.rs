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
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0d;color:#f4f4f5;font:16px/1.5 system-ui,sans-serif}}
main{{text-align:center;padding:24px}}h1{{font-size:22px;margin:16px 0 6px}}p{{color:#9a9aa0;margin:0}}</style></head>
<body><main><svg width="44" height="44" viewBox="0 0 32 32" fill="none"><path d="M3 23.5h26" stroke="#ff6b3d" stroke-width="2.5"/><path d="M8.5 18.5 16 8l7.5 10.5" stroke="#ff6b3d" stroke-width="2.5"/><path d="M13 18.5h6" stroke="#f4f4f5" stroke-width="2.5" opacity=".55"/></svg>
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
