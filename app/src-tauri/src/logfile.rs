//! The log file: everything the program does, one line each, with the time in
//! UTC, how serious it is and which part of the program it is about. It stays on
//! this PC until the pilot sends it along with a bug report, so what would let
//! somebody in (session tokens) or says who they are (email addresses, the name
//! of the Windows account) is taken out before it is written.

use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use log::Level;

/// A new file from this size on. The older ones are kept as .1 (the newest) up to .4.
const LIMIT: u64 = 5 * 1024 * 1024;
const KEEP: u32 = 4;
/// Longer messages are cut off.
const LINE_LIMIT: usize = 4000;

pub struct LogFile {
    path: PathBuf,
    file: Mutex<Option<File>>,
    /// The home folder, written as ~.
    home: Option<String>,
}

impl LogFile {
    pub fn new(data_dir: &Path) -> Arc<Self> {
        let dir = data_dir.join("logs");
        let _ = std::fs::create_dir_all(&dir);
        let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).ok().filter(|h| h.len() > 3);
        Arc::new(Self { path: dir.join("kronos-flight.log"), file: Mutex::new(None), home })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn older(&self, n: u32) -> PathBuf {
        self.path.with_extension(format!("log.{n}"))
    }

    pub fn write(&self, level: Level, area: &str, message: &str) {
        self.write_at(chrono::Utc::now(), level, area, message);
    }

    pub fn write_at(&self, time: chrono::DateTime<chrono::Utc>, level: Level, area: &str, message: &str) {
        let line = format!("{}  {:<5}  {:<8}  {}\n", time.format("%Y-%m-%d %H:%M:%S%.3fZ"), level.as_str(), area, clean(message, self.home.as_deref()));
        // A thread that panicked while it wrote does not take the log down with it.
        let mut guard = self.file.lock().unwrap_or_else(|e| e.into_inner());
        if guard.as_ref().and_then(|f| f.metadata().ok()).is_some_and(|m| m.len() > LIMIT) {
            *guard = None;
        }
        if guard.is_none() {
            if std::fs::metadata(&self.path).is_ok_and(|m| m.len() > LIMIT) {
                for n in (1..KEEP).rev() {
                    let _ = std::fs::rename(self.older(n), self.older(n + 1));
                }
                let _ = std::fs::rename(&self.path, self.older(1));
            }
            *guard = std::fs::OpenOptions::new().create(true).append(true).open(&self.path).ok();
        }
        if guard.as_mut().is_some_and(|f| f.write_all(line.as_bytes()).is_err()) {
            *guard = None;
        }
    }

    /// What there is to send along: the newest two files, in order.
    pub fn report(&self) -> Vec<u8> {
        let mut all = std::fs::read(self.older(1)).unwrap_or_default();
        all.extend(std::fs::read(&self.path).unwrap_or_default());
        all
    }

    /// The end of the log, at most this many bytes, from the start of a line.
    pub fn tail(&self, most: usize) -> String {
        let all = self.report();
        let mut from = all.len().saturating_sub(most);
        if from > 0 {
            from += all[from..].iter().position(|b| *b == b'\n').map_or(0, |i| i + 1);
        }
        String::from_utf8_lossy(&all[from..]).into_owned()
    }

    /// Text that goes along with the log, without what may not be in it.
    pub fn without_secrets(&self, text: &str) -> String {
        text.lines().map(|l| clean(l, self.home.as_deref())).collect::<Vec<_>>().join("\n")
    }

    /// From here on everything that goes through the `log` crate comes here:
    /// ours, and the warnings of what we build on. And every panic.
    pub fn listen(self: &Arc<Self>) {
        if log::set_boxed_logger(Box::new(Facade(self.clone()))).is_ok() {
            log::set_max_level(log::LevelFilter::Debug);
        }
        let file = self.clone();
        let before = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let name = std::thread::current().name().unwrap_or("unnamed").to_string();
            file.write(Level::Error, "crash", &format!("Panic in thread {name}: {info}"));
            before(info);
        }));
    }
}

struct Facade(Arc<LogFile>);

/// Our own crates; the area is the module.
fn own(target: &str) -> Option<&str> {
    ["nimbus_core", "nimbus_lib", "omroep_core"].iter().any(|c| target.starts_with(c)).then(|| target.rsplit("::").next().unwrap_or(target))
}

impl log::Log for Facade {
    fn enabled(&self, m: &log::Metadata) -> bool {
        m.level() <= if own(m.target()).is_some() { Level::Debug } else { Level::Warn }
    }

    fn log(&self, r: &log::Record) {
        if self.enabled(r.metadata()) {
            let area = own(r.target()).unwrap_or_else(|| r.target().split("::").next().unwrap_or("other"));
            self.0.write(r.level(), area, &r.args().to_string());
        }
    }

    fn flush(&self) {}
}

/// Without secrets, and on lines that cannot be taken for new entries.
fn clean(message: &str, home: Option<&str>) -> String {
    let mut text: String = message.chars().filter(|c| *c == '\n' || !c.is_control()).take(LINE_LIMIT).collect();
    if let Some(home) = home {
        text = text.replace(home, "~").replace(&home.replace('\\', "/"), "~").replace(&home.replace('\\', "\\\\"), "~");
    }
    let mut out = String::with_capacity(text.len());
    let mut word = String::new();
    // A word: up to a space, a quote or another sign that cannot be in a token or an address.
    let part_of_word = |c: char| c.is_alphanumeric() || "._-+@%~".contains(c);
    for c in text.trim_end().chars().chain(std::iter::once(' ')) {
        if part_of_word(c) {
            word.push(c);
            continue;
        }
        out.push_str(&hide(&word));
        word.clear();
        out.push(c);
        if c == '\n' {
            out.push_str("    ");
        }
    }
    out.pop();
    out
}

fn hide(word: &str) -> std::borrow::Cow<'_, str> {
    let bare = word.trim_matches('.');
    // A JSON web token starts with {" in base64; the keys of Supabase with sb_.
    if (bare.starts_with("eyJ") || bare.starts_with("sb_secret")) && bare.len() > 16 {
        return "[token]".into();
    }
    if let Some((name, host)) = bare.split_once('@') {
        if !name.is_empty() && host.contains('.') {
            return "[email]".into();
        }
    }
    word.into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_secrets_and_no_names() {
        let c = |m: &str| clean(m, Some("C:\\Users\\Some One"));
        assert_eq!(c("Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc_-123, next"), "Bearer [token], next");
        assert_eq!(c("signed in as some.one+x@mail.example.com."), "signed in as [email]");
        assert_eq!(c("read C:\\Users\\Some One\\x.json and C:/Users/Some One/y"), "read ~\\x.json and ~/y");
        assert_eq!(c("AMS → BCN, 33,610 ft: ok (3°)"), "AMS → BCN, 33,610 ft: ok (3°)");
        assert_eq!(c("at a (index.js:1)\nat b\r\n"), "at a (index.js:1)\n    at b");
    }

    #[test]
    fn the_end_of_the_log_starts_with_a_whole_line() {
        let dir = std::env::temp_dir().join(format!("kronos-tail-{}", std::process::id()));
        let log = LogFile::new(&dir);
        std::fs::write(log.older(1), "first line\n").unwrap();
        std::fs::write(log.path(), "second line\nthird line\n").unwrap();
        assert_eq!(log.tail(1000), "first line\nsecond line\nthird line\n");
        assert_eq!(log.tail(15), "third line\n");
        assert_eq!(log.without_secrets("a\nmail a.b@example.com\n\nc"), "a\nmail [email]\n\nc");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn starts_a_new_file_and_keeps_the_old_ones() {
        let dir = std::env::temp_dir().join(format!("kronos-log-{}", std::process::id()));
        let log = LogFile::new(&dir);
        std::fs::write(log.path(), vec![b'x'; LIMIT as usize + 1]).unwrap();
        std::fs::write(log.older(1), "older").unwrap();
        log.write(Level::Warn, "map", "gone");
        assert_eq!(std::fs::read_to_string(log.older(2)).unwrap(), "older");
        assert!(std::fs::metadata(log.older(1)).unwrap().len() > LIMIT);
        let now = std::fs::read_to_string(log.path()).unwrap();
        assert!(now.ends_with("WARN   map       gone\n"), "{now}");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
