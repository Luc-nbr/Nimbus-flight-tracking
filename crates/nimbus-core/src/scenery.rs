//! Finds the airport sceneries installed on this PC for MSFS 2020 and 2024.
//!
//! Looks in the simulators' Community folders (from their `UserCfg.opt`), in
//! the library folders of MSFS Addons Linker (from its settings file) and in
//! the folders the pilot adds. Everything is read only and stays on this PC.
//!
//! A package is a folder with a `manifest.json`. Which airports it holds comes
//! from the airport records in its scenery files (`.bgl`), and from the ICAO
//! code in its name. A package counts as active when it is in a Community
//! folder, itself or through a link, as Addons Linker makes them.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

/// How deep a library folder is searched for packages.
pub(crate) const MAX_DEPTH: usize = 8;
/// Stop after this many folders, in case somebody picks a whole drive.
const MAX_DIRS: usize = 40_000;
/// Scenery files looked at per package.
const MAX_BGL: usize = 400;
/// A package with more airports than this holds navigation data, not sceneries.
const MAX_AIRPORTS: usize = 40;

/// The pilot's choice: extra folders, found folders that are switched off, and whether libraries count.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ScenerySettings {
    pub folders: Vec<String>,
    /// Added folders that are Community folders, whatever they are called.
    pub communities: Vec<String>,
    pub off: Vec<String>,
    /// Only what is in Community counts: no library, and nothing is switched on or off.
    pub community_only: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FolderKind {
    /// What the simulator loads.
    Community,
    /// Where add-ons are kept, linked to a Community folder when used.
    Library,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneryFolder {
    pub path: String,
    pub kind: FolderKind,
    /// "MSFS 2020" or "MSFS 2024", when known.
    pub sim: Option<String>,
    /// Added by the pilot (true) or found by itself (false).
    pub custom: bool,
    /// Switched off: not searched.
    pub off: bool,
    /// False: an added folder that is not there now (an unplugged drive).
    pub exists: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneryPackage {
    /// Where its files are (a link in Community is followed).
    pub path: String,
    /// The package folder's name.
    pub name: String,
    pub title: String,
    pub creator: String,
    pub version: String,
    /// Possible ICAO codes in the name and title, the most likely first.
    pub named: Vec<String>,
    /// The airports in its scenery files.
    pub found: Vec<String>,
    /// In a Community folder: the simulator loads it.
    pub active: bool,
    /// The simulators that load it.
    pub sims: Vec<String>,
    /// Its picture, inside the package.
    pub image: Option<String>,
}

/// One scan, as kept on disk.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SceneryScan {
    pub packages: Vec<SceneryPackage>,
    pub scanned_at_ms: Option<i64>,
    /// What each package folder held, so an unchanged one is not read again.
    pub cache: HashMap<String, Known>,
}

/// A package as read once; `None` for one that is no scenery.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Known {
    stamp: String,
    info: Option<Info>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Info {
    title: String,
    creator: String,
    version: String,
    named: Vec<String>,
    found: Vec<String>,
    image: Option<String>,
}

// ---------------------------------------------------------------- folders

/// The value of `InstalledPackagesPath "…"` in the simulator's UserCfg.opt.
fn packages_path(cfg: &str) -> Option<PathBuf> {
    let line = cfg.lines().map(str::trim).find(|l| l.starts_with("InstalledPackagesPath"))?;
    let path = line["InstalledPackagesPath".len()..].trim().trim_matches('"').trim();
    (!path.is_empty()).then(|| PathBuf::from(path))
}

/// `MyAddons_Path` and `MSFSCommunity_Path` in the settings file of Addons Linker.
fn linker_paths(ini: &str) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let (mut library, mut community) = (Vec::new(), Vec::new());
    for line in ini.trim_start_matches('\u{feff}').lines() {
        let Some((key, value)) = line.split_once('=') else { continue };
        let out = match key.trim().to_ascii_lowercase().as_str() {
            "myaddons_path" => &mut library,
            "msfscommunity_path" => &mut community,
            _ => continue,
        };
        out.extend(value.split(['|', ';']).map(|p| p.trim().trim_matches('"')).filter(|p| !p.is_empty()).map(PathBuf::from));
    }
    (library, community)
}

fn read_text(path: &Path) -> Option<String> {
    Some(String::from_utf8_lossy(&std::fs::read(path).ok()?).into_owned())
}

fn sim_of(path: &Path) -> Option<String> {
    let p = path.to_string_lossy().to_ascii_lowercase();
    if p.contains("2024") || p.contains("microsoft.limitless") {
        Some("MSFS 2024".into())
    } else if p.contains("microsoft flight simulator") || p.contains("microsoft.flightsimulator") {
        Some("MSFS 2020".into())
    } else {
        None
    }
}

/// Community, or a folder made for it such as Community2024.
fn is_community(path: &Path) -> bool {
    path.file_name().is_some_and(|n| n.to_string_lossy().to_ascii_lowercase().starts_with("community"))
}

type Found = (PathBuf, FolderKind, Option<String>);

/// The Community folders of the simulators here, and Addons Linker's library.
fn detected() -> Vec<Found> {
    let mut out: Vec<Found> = Vec::new();
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    let mut cfgs: Vec<(PathBuf, &str)> = Vec::new();
    if let Some(local) = env("LOCALAPPDATA") {
        let p = local.join("Packages");
        cfgs.push((p.join("Microsoft.Limitless_8wekyb3d8bbwe").join("LocalCache").join("UserCfg.opt"), "MSFS 2024"));
        cfgs.push((p.join("Microsoft.FlightSimulator_8wekyb3d8bbwe").join("LocalCache").join("UserCfg.opt"), "MSFS 2020"));
    }
    if let Some(roaming) = env("APPDATA") {
        cfgs.push((roaming.join("Microsoft Flight Simulator 2024").join("UserCfg.opt"), "MSFS 2024"));
        cfgs.push((roaming.join("Microsoft Flight Simulator").join("UserCfg.opt"), "MSFS 2020"));
    }
    for (cfg, sim) in cfgs {
        let Some(root) = read_text(&cfg).and_then(|t| packages_path(&t)) else { continue };
        for name in ["Community", "Community2024"] {
            out.push((root.join(name), FolderKind::Community, Some(sim.to_string())));
        }
    }
    if let Some(data) = env("ProgramData") {
        for entry in std::fs::read_dir(data).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if !name.starts_with("msfs addons linker") {
                continue;
            }
            let Some(ini) = read_text(&entry.path().join("MSFS_Addons_Linker.ini")) else { continue };
            let sim = if name.contains("2024") { "MSFS 2024" } else { "MSFS 2020" };
            let (library, community) = linker_paths(&ini);
            out.extend(community.into_iter().map(|p| (p, FolderKind::Community, Some(sim.to_string()))));
            out.extend(library.into_iter().map(|p| (p, FolderKind::Library, None)));
        }
    }
    out
}

pub(crate) fn key(path: &Path) -> String {
    let real = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let s = real.to_string_lossy().trim_end_matches(['\\', '/']).to_string();
    if cfg!(windows) { s.to_lowercase() } else { s }
}

/// A path as people write it: without the `\\?\` that Windows puts before a resolved one.
pub(crate) fn plain(path: &Path) -> String {
    let s = path.display().to_string();
    match s.strip_prefix(r"\\?\") {
        Some(rest) => rest.strip_prefix(r"UNC\").map_or_else(|| rest.to_string(), |share| format!(r"\\{share}")),
        None => s,
    }
}

fn list_folders(found: Vec<Found>, settings: &ScenerySettings) -> Vec<SceneryFolder> {
    let off: HashSet<String> = settings.off.iter().map(|p| key(Path::new(p))).collect();
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let own = |p: &String, community: bool| {
        let path = PathBuf::from(p);
        let kind = if community || is_community(&path) { FolderKind::Community } else { FolderKind::Library };
        let sim = sim_of(&path);
        ((path, kind, sim), true)
    };
    let custom = settings.communities.iter().map(|p| own(p, true)).chain(settings.folders.iter().map(|p| own(p, false)));
    for ((path, kind, sim), custom) in found.into_iter().map(|f| (f, false)).chain(custom) {
        let exists = path.is_dir();
        // A found folder that is not there is no news; an added one stays listed.
        if (!exists && !custom) || !seen.insert(key(&path)) {
            continue;
        }
        out.push(SceneryFolder { off: off.contains(&key(&path)), path: plain(&path), kind, sim, custom, exists });
    }
    out
}

/// The folders that are searched: found ones and the pilot's own.
pub fn folders(settings: &ScenerySettings) -> Vec<SceneryFolder> {
    list_folders(detected(), settings)
}

/// The same, with the libraries off when only Community counts.
pub fn used_folders(settings: &ScenerySettings) -> Vec<SceneryFolder> {
    without_libraries(folders(settings), settings)
}

fn without_libraries(mut folders: Vec<SceneryFolder>, settings: &ScenerySettings) -> Vec<SceneryFolder> {
    for f in folders.iter_mut().filter(|f| settings.community_only && f.kind == FolderKind::Library) {
        f.off = true;
    }
    folders
}

// ---------------------------------------------------------------- packages

#[derive(Default, Deserialize)]
#[serde(default)]
pub(crate) struct Manifest {
    pub content_type: serde_json::Value,
    pub title: serde_json::Value,
    pub creator: serde_json::Value,
    pub manufacturer: serde_json::Value,
    pub package_version: serde_json::Value,
}

pub(crate) use text as manifest_text;

pub(crate) fn text(v: &serde_json::Value) -> String {
    v.as_str().unwrap_or_default().trim().to_string()
}

fn is_code(s: &str) -> bool {
    s.len() == 4 && s.starts_with(|c: char| c.is_ascii_alphabetic()) && s.chars().all(|c| c.is_ascii_alphanumeric())
}

/// Words of four letters in package names that are also (or could be) an ICAO code.
const WORDS: &[&str] = &[
    "BASE", "CITY", "CORE", "DEMO", "FREE", "FULL", "ISLE", "LAKE", "LITE", "MAIN", "MESH", "MSFS", "PACK", "PARK", "PART", "PIER", "PLUS", "PORT", "ROAD", "TEST", "TOWN", "TREE", "WORK",
];

/// Possible ICAO codes in a package's name and title, the most likely first:
/// after "airport" in the folder name (`vendor-airport-eham-amsterdam`), in
/// capitals in the title, then any word of four in the folder name.
fn named_codes(folder: &str, title: &str) -> Vec<String> {
    let words: Vec<String> = folder.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).map(|w| w.to_ascii_uppercase()).collect();
    let mut out: Vec<String> = Vec::new();
    let mut add = |w: &str| {
        if is_code(w) && !WORDS.contains(&w) && !out.iter().any(|x| x == w) {
            out.push(w.to_string());
        }
    };
    for pair in words.windows(2) {
        if matches!(pair[0].as_str(), "AIRPORT" | "AIRFIELD" | "AIRBASE" | "HELIPORT" | "AIRSTRIP") {
            add(&pair[1]);
        }
    }
    title.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| w.chars().all(|c| !c.is_ascii_lowercase())).for_each(&mut add);
    words.iter().for_each(|w| add(w));
    out
}

/// An identifier as scenery files store it: base 38, from A–Z and 0–9.
fn ident(mut v: u64) -> Option<String> {
    let mut s = Vec::new();
    while v > 0 {
        s.push(match v % 38 {
            c @ 2..=11 => b'0' + (c as u8 - 2),
            c @ 12..=37 => b'A' + (c as u8 - 12),
            _ => return None,
        });
        v /= 38;
    }
    s.reverse();
    String::from_utf8(s).ok().filter(|s| (3..=7).contains(&s.len()))
}

/// The airports in one scenery file. Only its index and the start of each
/// airport record are read, so the size of the file does not matter.
fn bgl_airports<R: Read + Seek>(f: &mut R) -> Option<Vec<String>> {
    const MAGIC: u32 = 0x1992_0201;
    const AIRPORTS: u32 = 3;
    let mut read = |at: u64, len: usize| -> Option<Vec<u8>> {
        let mut b = vec![0u8; len];
        f.seek(SeekFrom::Start(at)).ok()?;
        f.read_exact(&mut b).ok()?;
        Some(b)
    };
    let u32_at = |b: &[u8], o: usize| u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]);
    let head = read(0, 0x38)?;
    let sections = u32_at(&head, 0x14) as usize;
    if u32_at(&head, 0) != MAGIC || sections > 1000 {
        return None;
    }
    let table = read(0x38, sections * 20)?;
    let mut out = Vec::new();
    for s in table.chunks_exact(20).filter(|s| u32_at(s, 0) == AIRPORTS) {
        let entry = (((u32_at(s, 4) & 0x1_0000) | 0x4_0000) >> 14) as usize; // 16 or 20 bytes
        let count = (u32_at(s, 8) as usize).min(10_000);
        let Some(index) = read(u64::from(u32_at(s, 12)), count * entry) else { continue };
        for e in index.chunks_exact(entry) {
            let records = u32_at(e, entry - 12).min(1000);
            let mut at = u64::from(u32_at(e, entry - 8));
            for _ in 0..records {
                let Some(r) = read(at, 0x54) else { break };
                let code = match u16::from_le_bytes([r[0], r[1]]) {
                    // MSFS 2024: a wider identifier.
                    0x113 => ident((u64::from(u32_at(&r, 0x4c)) | (u64::from(u32_at(&r, 0x50)) << 32)) >> 6),
                    // MSFS 2020, and the older formats it still reads.
                    0x56 | 0x3c | 0x03 => ident(u64::from(u32_at(&r, 0x28) >> 5)),
                    _ => None,
                };
                out.extend(code);
                let size = u64::from(u32_at(&r, 2));
                if size < 6 || out.len() > MAX_AIRPORTS {
                    break;
                }
                at += size;
            }
            if out.len() > MAX_AIRPORTS {
                return Some(out);
            }
        }
    }
    Some(out)
}

/// A folder, or a link to one (only links cost a look at the disk).
fn is_dir(entry: &std::fs::DirEntry) -> bool {
    entry.file_type().is_ok_and(|t| t.is_dir() || (!t.is_file() && entry.path().is_dir()))
}

/// The scenery files and the picture of a package, from its list of contents
/// (`layout.json`): searching its folders means thousands of textures and
/// took minutes for a large library.
fn listed(dir: &Path) -> Option<(Vec<PathBuf>, Option<String>)> {
    #[derive(Deserialize)]
    struct Layout {
        content: Vec<Item>,
    }
    #[derive(Deserialize)]
    struct Item {
        path: String,
    }
    let raw = read_text(&dir.join("layout.json"))?;
    let layout: Layout = serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok()?;
    if layout.content.is_empty() {
        return None;
    }
    let mut bgls = Vec::new();
    let mut image = None;
    for Item { path } in layout.content {
        let lower = path.to_ascii_lowercase();
        // Only files inside the package.
        if lower.contains("..") || Path::new(&path).has_root() || lower.contains(':') {
            continue;
        }
        if lower.ends_with(".bgl") && bgls.len() < MAX_BGL {
            bgls.push(dir.join(&path));
        } else if image.is_none() && lower.starts_with("contentinfo") && ["thumbnail.jpg", "thumbnail.jpeg", "thumbnail.png"].iter().any(|n| lower.ends_with(n)) {
            image = Some(path);
        }
    }
    Some((bgls, image))
}

fn searched(dir: &Path) -> (Vec<PathBuf>, Option<String>) {
    let (mut bgls, mut images) = (Vec::new(), Vec::new());
    files_with(dir, 8, &|n| n.ends_with(".bgl"), MAX_BGL, &mut bgls);
    files_with(&dir.join("ContentInfo"), 2, &|n| matches!(n, "thumbnail.jpg" | "thumbnail.jpeg" | "thumbnail.png"), 1, &mut images);
    let image = images.first().and_then(|p| p.strip_prefix(dir).ok()).map(|p| p.to_string_lossy().into_owned());
    (bgls, image)
}

fn files_with(dir: &Path, depth: usize, wanted: &dyn Fn(&str) -> bool, max: usize, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if out.len() >= max {
            return;
        }
        let path = entry.path();
        if is_dir(&entry) {
            if depth > 0 {
                files_with(&path, depth - 1, wanted, max, out);
            }
        } else if wanted(&entry.file_name().to_string_lossy().to_ascii_lowercase()) {
            out.push(path);
        }
    }
}

pub(crate) fn stamp(dir: &Path) -> String {
    let one = |f: &str| {
        let m = std::fs::metadata(dir.join(f)).ok()?;
        let t = m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis();
        Some(format!("{t}-{}", m.len()))
    };
    format!("1:{}:{}", one("manifest.json").unwrap_or_default(), one("layout.json").unwrap_or_default())
}

/// Read one package; `None` when it is no scenery (an aircraft, a tool, navigation data).
fn read_package(dir: &Path) -> Option<Info> {
    let folder = dir.file_name()?.to_string_lossy().into_owned();
    let raw = read_text(&dir.join("manifest.json"))?;
    let m: Manifest = serde_json::from_str(raw.trim_start_matches('\u{feff}')).unwrap_or_default();
    let lower = folder.to_ascii_lowercase();
    let scenery = text(&m.content_type).eq_ignore_ascii_case("scenery");
    // Navigation data (Navigraph) is a "scenery" with every airport in it.
    if !scenery && !lower.contains("airport") || lower.starts_with("navigraph-") {
        return None;
    }
    let (bgls, image) = listed(dir).unwrap_or_else(|| searched(dir));
    let mut found = BTreeSet::new();
    for path in &bgls {
        found.extend(File::open(path).ok().and_then(|mut f| bgl_airports(&mut f)).unwrap_or_default());
        if found.len() > MAX_AIRPORTS {
            return None;
        }
    }
    let title = text(&m.title);
    let creator = Some(text(&m.creator)).filter(|c| !c.is_empty()).unwrap_or_else(|| text(&m.manufacturer));
    Some(Info {
        named: named_codes(&folder, &title),
        found: found.into_iter().collect(),
        image,
        version: text(&m.package_version),
        title,
        creator,
    })
}

/// Package folders below `dir` (folders with a manifest.json), links followed.
pub(crate) fn packages_in(dir: &Path, depth: usize, visited: &mut HashSet<String>, out: &mut Vec<PathBuf>) {
    if visited.len() > MAX_DIRS {
        return;
    }
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if !is_dir(&entry) {
            continue;
        }
        if path.join("manifest.json").is_file() {
            out.push(path);
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        // The simulator's own content, and folders that never hold add-ons.
        let skip = name.starts_with(['$', '.']) || name.starts_with("official") || matches!(name.as_str(), "windows" | "system volume information" | "node_modules" | "streamedpackages");
        if depth > 0 && !skip && visited.insert(key(&path)) {
            packages_in(&path, depth - 1, visited, out);
        }
    }
}

/// Search the folders that are switched on. `before` is the last scan: what did not change is not read again.
pub fn scan(folders: &[SceneryFolder], before: &SceneryScan, now_ms: i64) -> SceneryScan {
    let mut packages: HashMap<String, SceneryPackage> = HashMap::new();
    let mut cache: HashMap<String, Known> = HashMap::new();
    for folder in folders.iter().filter(|f| !f.off && f.exists) {
        let mut dirs = Vec::new();
        packages_in(Path::new(&folder.path), MAX_DEPTH, &mut HashSet::new(), &mut dirs);
        for dir in dirs {
            let Ok(real) = dir.canonicalize() else { continue };
            let id = key(&real);
            if !cache.contains_key(&id) {
                let stamp = stamp(&real);
                let known = match before.cache.get(&id).filter(|k| k.stamp == stamp) {
                    Some(k) => k.clone(),
                    None => Known { stamp, info: read_package(&real) },
                };
                cache.insert(id.clone(), known);
            }
            let Some(info) = cache.get(&id).and_then(|k| k.info.clone()) else { continue };
            let p = packages.entry(id).or_insert_with(|| SceneryPackage {
                name: real.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                path: plain(&real),
                title: info.title,
                creator: info.creator,
                version: info.version,
                named: info.named,
                found: info.found,
                active: false,
                sims: Vec::new(),
                image: info.image,
            });
            // Also a Community folder inside the folder the pilot picked.
            let community = folder.kind == FolderKind::Community || dir.parent().is_some_and(is_community);
            if community {
                p.active = true;
                if let Some(sim) = folder.sim.clone().or_else(|| sim_of(&dir)) {
                    if !p.sims.contains(&sim) {
                        p.sims.push(sim);
                        p.sims.sort();
                    }
                }
            }
        }
    }
    let mut packages: Vec<_> = packages.into_values().collect();
    packages.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.path.cmp(&b.path)));
    SceneryScan { packages, scanned_at_ms: Some(now_ms), cache }
}

/// The picture of a package from the last scan (nothing else can be read).
pub fn image(scan: &SceneryScan, path: &str) -> std::io::Result<Vec<u8>> {
    let denied = || std::io::Error::new(std::io::ErrorKind::PermissionDenied, "no picture for this scenery");
    let p = scan.packages.iter().find(|p| p.path == path).ok_or_else(denied)?;
    let root = Path::new(&p.path).canonicalize()?;
    let file = root.join(p.image.as_ref().ok_or_else(denied)?).canonicalize()?;
    if !file.starts_with(&root) || std::fs::metadata(&file)?.len() > 8 * 1024 * 1024 {
        return Err(denied());
    }
    std::fs::read(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Cursor;

    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("kronos-scenery-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn encode(code: &str) -> u64 {
        code.bytes().fold(0, |v, c| v * 38 + u64::from(if c.is_ascii_digit() { c - b'0' + 2 } else { c - b'A' + 12 }))
    }

    /// A scenery file with one section of airports, in the layout the simulators use.
    fn bgl(airports: &[(&str, u16)]) -> Vec<u8> {
        let mut b = vec![0u8; 0x38];
        b[0..4].copy_from_slice(&0x1992_0201u32.to_le_bytes());
        b[0x14..0x18].copy_from_slice(&1u32.to_le_bytes());
        let index = 0x38 + 20u32;
        for v in [3u32, 1, 1, index, 16] {
            b.extend(v.to_le_bytes());
        }
        for v in [0u32, airports.len() as u32, index + 16, 0x60 * airports.len() as u32] {
            b.extend(v.to_le_bytes());
        }
        for (code, kind) in airports {
            let mut r = vec![0u8; 0x60];
            r[0..2].copy_from_slice(&kind.to_le_bytes());
            r[2..6].copy_from_slice(&0x60u32.to_le_bytes());
            if *kind == 0x113 {
                r[0x4c..0x54].copy_from_slice(&((encode(code) << 6) | 1).to_le_bytes());
            } else {
                r[0x28..0x2c].copy_from_slice(&(((encode(code) as u32) << 5) | 1).to_le_bytes());
            }
            b.extend(r);
        }
        b
    }

    fn package(dir: &Path, name: &str, kind: &str, title: &str, airports: &[(&str, u16)]) -> PathBuf {
        let p = dir.join(name);
        fs::create_dir_all(p.join("scenery").join("world")).unwrap();
        fs::write(p.join("manifest.json"), format!("\u{feff}{{\"content_type\":\"{kind}\",\"title\":\"{title}\",\"creator\":\"Maker\",\"package_version\":\"1.2.0\"}}")).unwrap();
        if !airports.is_empty() {
            fs::write(p.join("scenery").join("world").join("Airport.BGL"), bgl(airports)).unwrap();
        }
        p
    }

    fn folder(path: &Path, kind: FolderKind, sim: Option<&str>) -> SceneryFolder {
        SceneryFolder { path: path.display().to_string(), kind, sim: sim.map(str::to_string), custom: false, off: false, exists: true }
    }

    #[test]
    fn reads_airports_from_scenery_files_of_both_simulators() {
        let read = |b: Vec<u8>| bgl_airports(&mut Cursor::new(b));
        assert_eq!(read(bgl(&[("EHAM", 0x56), ("7S3", 0x56)])).unwrap(), ["EHAM", "7S3"]);
        assert_eq!(read(bgl(&[("KORD", 0x113)])).unwrap(), ["KORD"]);
        assert_eq!(read(bgl(&[("KORD", 0x5a)])).unwrap(), Vec::<String>::new());
        assert_eq!(read(b"not a scenery file".to_vec()), None);
        // Cut off halfway: no airports, no crash.
        let mut cut = bgl(&[("EHAM", 0x56)]);
        cut.truncate(0x60);
        assert_eq!(read(cut).unwrap(), Vec::<String>::new());
    }

    #[test]
    fn finds_codes_in_names() {
        assert_eq!(named_codes("inibuilds-airport-egss-london", "EGSS Stansted")[0], "EGSS");
        assert_eq!(named_codes("flyto-lgkr", "Corfu Airport"), ["LGKR"]);
        assert_eq!(named_codes("some-scenery", "Madeira-LPMA")[0], "LPMA");
        assert!(named_codes("vendor-city-pack", "City Pack").is_empty());
    }

    #[test]
    fn reads_the_simulator_and_addons_linker_settings() {
        assert_eq!(packages_path("{Video\n}\nInstalledPackagesPath \"D:\\MSFS\\Packages\"\n"), Some(PathBuf::from("D:\\MSFS\\Packages")));
        assert_eq!(packages_path("nothing here"), None);
        let (library, community) = linker_paths("\u{feff}MyAddons_Path=E:\\Addons\nMSFSCommunity_Path=c:\\sim\\community\nPresets_Path=c:\\x\n");
        assert_eq!((library, community), (vec![PathBuf::from("E:\\Addons")], vec![PathBuf::from("c:\\sim\\community")]));
    }

    #[test]
    fn a_package_in_community_is_active_and_one_in_the_library_is_not() {
        let d = temp_dir("active");
        let (library, community) = (d.join("Addons").join("Airports"), d.join("Community"));
        package(&library, "maker-airport-eham-amsterdam", "SCENERY", "EHAM Amsterdam", &[("EHAM", 0x56)]);
        package(&community, "maker-airport-kord-chicago", "SCENERY", "KORD Chicago", &[("KORD", 0x113)]);
        package(&community, "maker-aircraft-a320", "AIRCRAFT", "A320", &[]);
        package(&community, "navigraph-nav-base", "SCENERY", "AIRAC", &[("EHAM", 0x56)]);
        let folders = [folder(&d.join("Addons"), FolderKind::Library, None), folder(&community, FolderKind::Community, Some("MSFS 2024"))];

        let s = scan(&folders, &SceneryScan::default(), 5);
        let got: Vec<_> = s.packages.iter().map(|p| (p.name.as_str(), p.found.join(","), p.active, p.sims.join(","))).collect();
        assert_eq!(got, [("maker-airport-eham-amsterdam", "EHAM".into(), false, String::new()), ("maker-airport-kord-chicago", "KORD".into(), true, "MSFS 2024".into())]);
        assert_eq!((s.packages[0].creator.as_str(), s.packages[0].version.as_str(), s.scanned_at_ms), ("Maker", "1.2.0", Some(5)));

        // Switched off: not searched.
        let mut off = folders.clone();
        off[0].off = true;
        assert_eq!(scan(&off, &s, 6).packages.len(), 1);
        fs::remove_dir_all(d).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_linked_package_is_one_active_scenery() {
        let d = temp_dir("linked");
        let (library, community) = (d.join("Addons"), d.join("Community"));
        let real = package(&library, "maker-airport-eham-amsterdam", "SCENERY", "EHAM", &[("EHAM", 0x56)]);
        fs::create_dir_all(&community).unwrap();
        // A junction, as Addons Linker makes them (needs no administrator).
        let made = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(community.join("maker-airport-eham-amsterdam")).arg(&real).output().unwrap();
        assert!(made.status.success());
        let folders = [folder(&library, FolderKind::Library, None), folder(&community, FolderKind::Community, Some("MSFS 2024"))];
        let s = scan(&folders, &SceneryScan::default(), 0);
        assert_eq!(s.packages.len(), 1);
        assert!(s.packages[0].active);
        assert!(!s.packages[0].path.starts_with(r"\\?\"));
        fs::remove_dir(community.join("maker-airport-eham-amsterdam")).unwrap(); // the link only
        assert!(!scan(&folders, &s, 1).packages[0].active);
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn an_unchanged_package_is_not_read_again() {
        let d = temp_dir("cache");
        let p = package(&d, "maker-airport-eham-amsterdam", "SCENERY", "EHAM", &[("EHAM", 0x56)]);
        let folders = [folder(&d, FolderKind::Library, None)];
        let first = scan(&folders, &SceneryScan::default(), 0);
        fs::write(p.join("scenery").join("world").join("Airport.BGL"), bgl(&[("EHRD", 0x56)])).unwrap();
        assert_eq!(scan(&folders, &first, 1).packages[0].found, ["EHAM"]);
        // An update rewrites layout.json: read again, only the files it lists.
        fs::write(p.join("scenery").join("stray.bgl"), bgl(&[("EHLE", 0x56)])).unwrap();
        fs::write(p.join("layout.json"), r#"{"content":[{"path":"scenery/world/Airport.BGL"},{"path":"../x.bgl"},{"path":"ContentInfo/a/Thumbnail.jpg"}]}"#).unwrap();
        assert_eq!(scan(&folders, &first, 2).packages[0].found, ["EHRD"]);
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn lists_found_and_added_folders_once() {
        let d = temp_dir("folders");
        let (a, b) = (d.join("Community"), d.join("Mine"));
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&b).unwrap();
        let s = |p: &Path| p.display().to_string();
        let settings = ScenerySettings { folders: vec![s(&a), s(&b), s(&d.join("gone"))], off: vec![s(&a)], ..Default::default() };
        let found = vec![(a.clone(), FolderKind::Community, None), (d.join("missing"), FolderKind::Library, None)];
        let got: Vec<_> = list_folders(found, &settings).into_iter().map(|f| (PathBuf::from(f.path), f.custom, f.off, f.exists)).collect();
        assert_eq!(got, [(a, false, true, true), (b, true, false, true), (d.join("gone"), true, false, false)]);
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn only_community_leaves_the_library_alone() {
        let d = temp_dir("only");
        let (a, b) = (d.join("My simulator"), d.join("Mine"));
        package(&a, "maker-airport-eham-amsterdam", "SCENERY", "EHAM", &[("EHAM", 0x56)]);
        package(&b, "maker-airport-ehrd-rotterdam", "SCENERY", "EHRD", &[("EHRD", 0x56)]);
        let s = |p: &Path| p.display().to_string();
        let mut settings = ScenerySettings { communities: vec![s(&a)], folders: vec![s(&b)], ..Default::default() };
        let found = |x: &ScenerySettings| {
            let folders = without_libraries(list_folders(vec![], x), x);
            let mut all: Vec<_> = scan(&folders, &SceneryScan::default(), 0).packages.into_iter().map(|p| (p.found[0].clone(), p.active)).collect();
            all.sort();
            all
        };
        assert_eq!(found(&settings), [("EHAM".to_string(), true), ("EHRD".to_string(), false)]);
        settings.community_only = true;
        assert_eq!(found(&settings), [("EHAM".to_string(), true)]);
        // The library is not forgotten, for when the pilot changes their mind.
        assert_eq!(list_folders(vec![], &settings).len(), 2);
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn only_the_picture_of_a_known_package_can_be_read() {
        let d = temp_dir("image");
        let p = package(&d, "maker-airport-eham-amsterdam", "SCENERY", "EHAM", &[("EHAM", 0x56)]);
        fs::create_dir_all(p.join("ContentInfo").join("maker")).unwrap();
        fs::write(p.join("ContentInfo").join("maker").join("Thumbnail.jpg"), b"jpg").unwrap();
        let mut s = scan(&[folder(&d, FolderKind::Library, None)], &SceneryScan::default(), 0);
        let path = s.packages[0].path.clone();
        assert_eq!(image(&s, &path).unwrap(), b"jpg");
        assert!(image(&s, &d.display().to_string()).is_err());
        fs::write(d.join("secret.txt"), b"x").unwrap();
        s.packages[0].image = Some("../secret.txt".into());
        assert!(image(&s, &path).is_err());
        fs::remove_dir_all(d).unwrap();
    }
}
