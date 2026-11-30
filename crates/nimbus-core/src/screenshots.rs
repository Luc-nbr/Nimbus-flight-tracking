//! Finds simulator screenshots on this PC, so the app can offer to add the ones
//! taken during a flight to that flight.
//!
//! Looks (without recursing) in the folders where screenshots usually land:
//! Xbox Game Bar captures (MSFS on Windows), Windows' own Screenshots folder,
//! Steam screenshots of MSFS 2020/2024 and X-Plane 11/12, X-Plane's
//! `Output/screenshots`, plus any folders the pilot adds in Settings. Reading a
//! file is only allowed directly inside one of those folders.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

pub const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp"];
/// Larger files are not screenshots (or would be painful to upload).
pub const MAX_BYTES: u64 = 60 * 1024 * 1024;

/// Steam app ids whose screenshots are offered: MSFS 2020, MSFS 2024, X-Plane 12, X-Plane 11.
const STEAM_APPS: &[u32] = &[1_250_410, 2_537_590, 2_014_780, 269_950];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Screenshot {
    pub path: String,
    pub name: String,
    /// File modification time, Unix ms (when the screenshot was saved).
    pub modified_ms: i64,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotFolder {
    pub path: String,
    /// Added by the pilot (true) or found automatically (false).
    pub custom: bool,
}

fn home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from)
}

/// Candidate folders, whether or not they exist on this PC.
fn candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    let home = home();
    if let Some(h) = &home {
        out.push(h.join("Videos").join("Captures")); // Xbox Game Bar (Win+Alt+PrtScn), MSFS
        out.push(h.join("Pictures").join("Screenshots")); // Win+PrtScn
        out.push(h.join("OneDrive").join("Pictures").join("Screenshots"));
        out.push(h.join("Desktop").join("X-Plane 12").join("Output").join("screenshots"));
        out.push(h.join("Desktop").join("X-Plane 11").join("Output").join("screenshots"));
    }
    for drive in ["C:\\", "D:\\", "E:\\"] {
        for xp in ["X-Plane 12", "X-Plane 11"] {
            out.push(Path::new(drive).join(xp).join("Output").join("screenshots"));
        }
    }

    let mut steam_roots: Vec<PathBuf> = ["ProgramFiles(x86)", "ProgramFiles"]
        .iter()
        .filter_map(|v| std::env::var_os(v))
        .map(|p| PathBuf::from(p).join("Steam"))
        .collect();
    if let Some(h) = &home {
        steam_roots.push(h.join(".steam").join("steam"));
        steam_roots.push(h.join(".local").join("share").join("Steam"));
        steam_roots.push(h.join("Library").join("Application Support").join("Steam"));
    }
    for root in steam_roots {
        for xp in ["X-Plane 12", "X-Plane 11"] {
            out.push(root.join("steamapps").join("common").join(xp).join("Output").join("screenshots"));
        }
        // Steam's own screenshot key (F12): userdata/<account>/760/remote/<app>/screenshots
        if let Ok(accounts) = std::fs::read_dir(root.join("userdata")) {
            for account in accounts.flatten() {
                for app in STEAM_APPS {
                    out.push(account.path().join("760").join("remote").join(app.to_string()).join("screenshots"));
                }
            }
        }
    }
    out
}

/// The folders that are watched: the existing default ones plus the pilot's own.
pub fn folders(extra: &[String]) -> Vec<ScreenshotFolder> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let custom = extra.iter().map(|p| (PathBuf::from(p), true));
    for (path, is_custom) in candidates().into_iter().map(|p| (p, false)).chain(custom) {
        if !path.is_dir() {
            continue;
        }
        let key = path.canonicalize().unwrap_or_else(|_| path.clone());
        if seen.insert(key) {
            out.push(ScreenshotFolder { path: path.display().to_string(), custom: is_custom });
        }
    }
    out
}

fn is_image(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| IMAGE_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

fn modified_ms(meta: &std::fs::Metadata) -> Option<i64> {
    let t = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    i64::try_from(t.as_millis()).ok()
}

/// Images saved in `folders` between `since_ms` and `until_ms` (inclusive), oldest first.
pub fn find_between(folders: &[PathBuf], since_ms: i64, until_ms: i64) -> Vec<Screenshot> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for dir in folders {
        let Ok(entries) = std::fs::read_dir(dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if !is_image(&path) {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_BYTES {
                continue;
            }
            let Some(modified) = modified_ms(&meta) else { continue };
            if modified < since_ms || modified > until_ms {
                continue;
            }
            let key = path.canonicalize().unwrap_or_else(|_| path.clone());
            if !seen.insert(key) {
                continue;
            }
            out.push(Screenshot {
                name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                path: path.display().to_string(),
                modified_ms: modified,
                size: meta.len(),
            });
        }
    }
    out.sort_by(|a, b| a.modified_ms.cmp(&b.modified_ms).then_with(|| a.path.cmp(&b.path)));
    out
}

/// True when `path` is an image file directly inside one of `folders`
/// (after resolving `..` and links), so the app never reads anything else.
pub fn is_allowed(path: &Path, folders: &[PathBuf]) -> bool {
    if !is_image(path) {
        return false;
    }
    let Ok(file) = path.canonicalize() else { return false };
    if !file.is_file() {
        return false;
    }
    let Some(parent) = file.parent() else { return false };
    folders.iter().filter_map(|f| f.canonicalize().ok()).any(|f| f == parent)
}

/// Reads a screenshot after checking [`is_allowed`].
pub fn read(path: &Path, folders: &[PathBuf]) -> std::io::Result<Vec<u8>> {
    if !is_allowed(path, folders) {
        return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "not a screenshot in a watched folder"));
    }
    let meta = std::fs::metadata(path)?;
    if meta.len() > MAX_BYTES {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "file too large"));
    }
    std::fs::read(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, File};
    use std::time::{Duration, SystemTime};

    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("nimbus-shots-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn file_at(dir: &Path, name: &str, ms: i64, bytes: usize) -> PathBuf {
        let p = dir.join(name);
        fs::write(&p, vec![1u8; bytes]).unwrap();
        let t = SystemTime::UNIX_EPOCH + Duration::from_millis(ms as u64);
        File::options().write(true).open(&p).unwrap().set_modified(t).unwrap();
        p
    }

    #[test]
    fn finds_images_saved_during_the_flight_only() {
        let d = temp_dir("window");
        file_at(&d, "before.png", 1_000, 10);
        file_at(&d, "during-2.JPG", 3_000, 10);
        file_at(&d, "during-1.png", 2_000, 10);
        file_at(&d, "after.png", 9_000, 10);
        file_at(&d, "notes.txt", 2_500, 10);
        file_at(&d, "empty.png", 2_500, 0);
        fs::create_dir_all(d.join("thumbnails")).unwrap();
        file_at(&d.join("thumbnails"), "thumb.png", 2_500, 10);

        let found = find_between(&[d.clone()], 1_500, 5_000);
        let names: Vec<_> = found.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["during-1.png", "during-2.JPG"]);
        assert_eq!(found[0].modified_ms, 2_000);
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn the_same_folder_listed_twice_gives_each_file_once() {
        let d = temp_dir("dupe");
        file_at(&d, "a.png", 2_000, 10);
        let found = find_between(&[d.clone(), d.join(".")], 0, 10_000);
        assert_eq!(found.len(), 1);
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn only_images_directly_in_a_watched_folder_may_be_read() {
        let d = temp_dir("allowed");
        let other = temp_dir("other");
        let shot = file_at(&d, "shot.png", 2_000, 10);
        let secret = file_at(&other, "secret.png", 2_000, 10);
        let text = file_at(&d, "notes.txt", 2_000, 10);
        let folders = vec![d.clone()];

        assert!(is_allowed(&shot, &folders));
        assert_eq!(read(&shot, &folders).unwrap().len(), 10);
        assert!(!is_allowed(&secret, &folders));
        assert!(!is_allowed(&d.join("..").join(other.file_name().unwrap()).join("secret.png"), &folders));
        assert!(!is_allowed(&text, &folders));
        assert!(!is_allowed(&d.join("missing.png"), &folders));
        assert!(read(&secret, &folders).is_err());
        fs::remove_dir_all(d).unwrap();
        fs::remove_dir_all(other).unwrap();
    }

    #[test]
    fn custom_folders_are_listed_when_they_exist() {
        let d = temp_dir("custom");
        let list = folders(&[d.display().to_string(), "/definitely/not/here".into()]);
        assert!(list.iter().any(|f| f.custom && Path::new(&f.path) == d));
        assert!(!list.iter().any(|f| f.path.contains("definitely")));
        fs::remove_dir_all(d).unwrap();
    }
}
