//! Switches add-ons on and off for MSFS, the way MSFS Addons Linker does it.
//!
//! Add-ons stay in the pilot's library folders. Switching one on makes a link
//! to it in a Community folder; switching it off removes that link. Files of an
//! add-on are never moved, changed or deleted here: only links are, and what is
//! not a link is left alone.

use std::collections::{HashMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::scenery::{key, manifest_text, packages_in, plain, FolderKind, Manifest, SceneryFolder, MAX_DEPTH};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AddonKind {
    Aircraft,
    Livery,
    Scenery,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Addon {
    /// Where its files are.
    pub path: String,
    /// The package folder's name.
    pub name: String,
    pub title: String,
    pub creator: String,
    pub version: String,
    pub kind: AddonKind,
    /// The folders it is in below the library, "Aircraft/PMDG 737-800".
    pub group: String,
    /// The Community folders it is on in.
    pub on_in: Vec<String>,
    /// In a library folder: it can be switched on and off. Otherwise it is put
    /// in Community by another program, or its files are in there.
    pub library: bool,
    /// Without this list the simulator does not load it.
    pub no_layout: bool,
}

/// A link in Community to a folder that is not there (deleted, renamed, or on a drive that is unplugged).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokenLink {
    pub path: String,
    pub name: String,
    pub target: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Community {
    pub path: String,
    pub sim: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub addons: Vec<Addon>,
    pub broken: Vec<BrokenLink>,
    pub communities: Vec<Community>,
}

/// An add-on that could not be switched, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub name: String,
    pub reason: String,
}

fn kind_of(content_type: &str, name: &str) -> AddonKind {
    let livery = name.to_ascii_lowercase().contains("liver");
    match content_type.to_ascii_uppercase().as_str() {
        "LIVERY" => AddonKind::Livery,
        "AIRCRAFT" if livery => AddonKind::Livery,
        "AIRCRAFT" => AddonKind::Aircraft,
        "SCENERY" => AddonKind::Scenery,
        _ if livery => AddonKind::Livery,
        _ => AddonKind::Other,
    }
}

/// A link to a folder: a symbolic link, or a Windows junction (Rust calls both a symlink).
fn is_link(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink())
}

fn read_addon(real: &Path, library: Option<&Path>) -> Addon {
    let manifest: Manifest = std::fs::read(real.join("manifest.json"))
        .ok()
        .and_then(|b| serde_json::from_str(String::from_utf8_lossy(&b).trim_start_matches('\u{feff}')).ok())
        .unwrap_or_default();
    let name = real.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let creator = Some(manifest_text(&manifest.creator)).filter(|c| !c.is_empty()).unwrap_or_else(|| manifest_text(&manifest.manufacturer));
    let group = library
        .and_then(|l| l.canonicalize().ok())
        .and_then(|l| real.parent()?.strip_prefix(l).ok().map(|g| g.to_string_lossy().replace('\\', "/")))
        .unwrap_or_default();
    Addon {
        path: plain(real),
        kind: kind_of(&manifest_text(&manifest.content_type), &name),
        title: manifest_text(&manifest.title),
        version: manifest_text(&manifest.package_version),
        no_layout: !real.join("layout.json").is_file(),
        library: library.is_some(),
        on_in: Vec::new(),
        name,
        creator,
        group,
    }
}

/// All add-ons in the folders that are switched on, and where they are on.
pub fn overview(folders: &[SceneryFolder]) -> Overview {
    let mut found: HashMap<String, Addon> = HashMap::new();
    let mut out = Overview::default();
    let used = || folders.iter().filter(|f| f.exists && !f.off);
    for folder in used().filter(|f| f.kind == FolderKind::Library) {
        let mut dirs = Vec::new();
        packages_in(Path::new(&folder.path), MAX_DEPTH, &mut HashSet::new(), &mut dirs);
        for real in dirs.iter().filter_map(|d| d.canonicalize().ok()) {
            found.entry(key(&real)).or_insert_with(|| read_addon(&real, Some(Path::new(&folder.path))));
        }
    }
    for folder in used().filter(|f| f.kind == FolderKind::Community) {
        out.communities.push(Community { path: folder.path.clone(), sim: folder.sim.clone() });
        for entry in std::fs::read_dir(&folder.path).into_iter().flatten().flatten() {
            let path = entry.path();
            match path.canonicalize() {
                Ok(real) if real.join("manifest.json").is_file() => {
                    let addon = found.entry(key(&real)).or_insert_with(|| read_addon(&real, None));
                    addon.on_in.push(folder.path.clone());
                }
                Err(_) if is_link(&path) => out.broken.push(BrokenLink {
                    name: entry.file_name().to_string_lossy().into_owned(),
                    target: std::fs::read_link(&path).map(|t| plain(&t)).unwrap_or_default(),
                    path: plain(&path),
                }),
                _ => {}
            }
        }
    }
    out.addons = found.into_values().collect();
    out.addons.sort_by_cached_key(|a| (a.group.to_lowercase(), a.name.to_lowercase()));
    out.broken.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

fn refused(reason: &str) -> io::Error {
    io::Error::other(reason.to_string())
}

/// Make the link that switches an add-on on.
fn link(addon: &Path, community: &Path) -> io::Result<()> {
    let real = addon.canonicalize()?;
    let name = real.file_name().ok_or_else(|| refused("it has no folder name"))?;
    let at = community.join(name);
    if std::fs::symlink_metadata(&at).is_ok() {
        return match at.canonicalize() {
            Ok(there) if key(&there) == key(&real) => Ok(()),
            Ok(_) => Err(refused("another add-on with the same folder name is already on")),
            // The old link of an add-on that was moved inside the library.
            Err(_) if is_link(&at) => {
                unlink(&at)?;
                make_link(&real, &at)
            }
            Err(e) => Err(e),
        };
    }
    make_link(&real, &at)
}

/// Remove a link, and never anything else.
fn unlink(at: &Path) -> io::Result<()> {
    if !is_link(at) {
        return Err(refused("its files are in the Community folder itself, so it stays on"));
    }
    // On Windows this removes the link only; a folder with files in it is refused by the system too.
    #[cfg(windows)]
    return std::fs::remove_dir(at);
    #[cfg(not(windows))]
    std::fs::remove_file(at)
}

#[cfg(not(windows))]
fn make_link(real: &Path, at: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(real, at)
}

/// A junction, as Addons Linker makes: a symbolic link needs administrator rights.
#[cfg(windows)]
fn make_link(real: &Path, at: &Path) -> io::Result<()> {
    use std::os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::System::IO::DeviceIoControl;
    const FSCTL_SET_REPARSE_POINT: u32 = 0x0009_00A4;
    const MOUNT_POINT: u32 = 0xA000_0003;
    const BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const OPEN_REPARSE_POINT: u32 = 0x0020_0000;

    let shown = plain(real);
    if shown.starts_with(r"\\") {
        return Err(refused("Windows cannot link to a folder on a network drive"));
    }
    let wide = |s: &str| std::ffi::OsStr::new(s).encode_wide().collect::<Vec<u16>>();
    let (target, print) = (wide(&format!(r"\??\{shown}")), wide(&shown));
    let (target_len, print_len) = (target.len() * 2, print.len() * 2);
    // Both names, each closed with a zero, after eight bytes of offsets and lengths.
    let data_len = 8 + target_len + 2 + print_len + 2;
    if data_len > 16 * 1024 {
        return Err(refused("its path is too long"));
    }
    let mut buf: Vec<u8> = Vec::with_capacity(8 + data_len);
    buf.extend(MOUNT_POINT.to_le_bytes());
    for v in [data_len, 0, 0, target_len, target_len + 2, print_len] {
        buf.extend((v as u16).to_le_bytes());
    }
    for v in target.iter().chain(&[0]).chain(&print).chain(&[0]) {
        buf.extend(v.to_le_bytes());
    }

    std::fs::create_dir(at)?;
    let made = (|| {
        let dir = std::fs::OpenOptions::new().write(true).custom_flags(BACKUP_SEMANTICS | OPEN_REPARSE_POINT).open(at)?;
        let mut returned = 0u32;
        // SAFETY: the handle is open for this call and the buffer is as long as said.
        let ok = unsafe {
            DeviceIoControl(dir.as_raw_handle().cast(), FSCTL_SET_REPARSE_POINT, buf.as_ptr().cast(), buf.len() as u32, std::ptr::null_mut(), 0, &mut returned, std::ptr::null_mut())
        };
        if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
    })();
    if made.is_err() {
        // The empty folder made above; one with files in it would be refused.
        let _ = std::fs::remove_dir(at);
    }
    made
}

/// What is on now under the same folder name as one of these: only one of them
/// fits in Community, so it has to make room. (what goes on, what goes off)
pub fn in_the_way(now: &Overview, community: &str, on: &[String]) -> Vec<(String, String)> {
    let same = |a: &Addon, b: &Addon| a.path != b.path && a.name.eq_ignore_ascii_case(&b.name);
    let is_on = |a: &Addon| a.on_in.iter().any(|c| c == community);
    let wanted = now.addons.iter().filter(|a| a.library && on.contains(&a.path) && !is_on(a));
    wanted.filter_map(|a| now.addons.iter().find(|b| b.library && same(a, b) && is_on(b) && !on.contains(&b.path)).map(|b| (a.path.clone(), b.path.clone()))).collect()
}

/// Switch add-ons on and off in one Community folder. Only add-ons of the
/// library in `now` are touched. What fails is reported; the rest goes on.
pub fn switch(now: &Overview, community: &str, on: &[String], off: &[String]) -> Vec<Failure> {
    let Some(community) = now.communities.iter().find(|c| c.path == community) else {
        return vec![Failure { name: community.to_string(), reason: "This is not a Community folder of a simulator on this PC.".into() }];
    };
    let known: HashMap<&str, &Addon> = now.addons.iter().filter(|a| a.library).map(|a| (a.path.as_str(), a)).collect();
    let mut failed = Vec::new();
    // Off first: another version of the same add-on may have to take its place.
    for (paths, want) in [(off, false), (on, true)] {
        for path in paths {
            let done = match known.get(path.as_str()) {
                None => Err(refused("it is not in your library")),
                Some(a) if a.on_in.contains(&community.path) == want => Ok(()),
                Some(a) if want => link(Path::new(&a.path), Path::new(&community.path)),
                Some(a) => links_to(Path::new(&a.path), Path::new(&community.path)).and_then(|links| links.iter().try_for_each(|l| unlink(l))),
            };
            if let Err(e) = done {
                failed.push(Failure { name: Path::new(path).file_name().map_or_else(|| path.clone(), |n| n.to_string_lossy().into_owned()), reason: e.to_string() });
            }
        }
    }
    failed
}

/// The entries of a Community folder that lead to an add-on (a link may have another name).
fn links_to(addon: &Path, community: &Path) -> io::Result<Vec<PathBuf>> {
    let id = key(&addon.canonicalize()?);
    Ok(std::fs::read_dir(community)?.flatten().map(|e| e.path()).filter(|p| p.canonicalize().is_ok_and(|real| key(&real) == id)).collect())
}

/// Remove links that lead nowhere. Each one is looked at again first.
pub fn remove_broken(now: &Overview, paths: &[String]) -> Vec<Failure> {
    let mut failed = Vec::new();
    for b in now.broken.iter().filter(|b| paths.contains(&b.path)) {
        let at = Path::new(&b.path);
        let done = if at.canonicalize().is_ok() { Err(refused("it works again")) } else { unlink(at) };
        if let Err(e) = done {
            failed.push(Failure { name: b.name.clone(), reason: e.to_string() });
        }
    }
    failed
}

/// What applying a preset does to the add-ons that are on now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PresetMode {
    /// Exactly these, and what is always on.
    Only,
    /// These too.
    Add,
    /// These not.
    Remove,
}

/// The add-ons to switch (on, off) for a preset. `always` stays on, whatever the preset says.
pub fn preset_change(now: &Overview, community: &str, preset: &[String], always: &[String], mode: PresetMode) -> (Vec<String>, Vec<String>) {
    let (preset, always): (HashSet<&String>, HashSet<&String>) = (preset.iter().collect(), always.iter().collect());
    let (mut on, mut off) = (Vec::new(), Vec::new());
    for a in now.addons.iter().filter(|a| a.library) {
        let is_on = a.on_in.iter().any(|c| c == community);
        let listed = preset.contains(&a.path);
        let want = always.contains(&a.path)
            || match mode {
                PresetMode::Only => listed,
                PresetMode::Add => is_on || listed,
                PresetMode::Remove => is_on && !listed,
            };
        if want != is_on {
            if want { &mut on } else { &mut off }.push(a.path.clone());
        }
    }
    (on, off)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Pc {
        root: PathBuf,
    }

    impl Pc {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!("kronos-addons-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            for d in ["Community", "Library", "Elsewhere"] {
                fs::create_dir_all(root.join(d)).unwrap();
            }
            Self { root }
        }
        fn package(&self, at: &str, content_type: &str) -> String {
            let dir = self.root.join(at);
            fs::create_dir_all(dir.join("SimObjects")).unwrap();
            fs::write(dir.join("manifest.json"), format!(r#"{{"content_type":"{content_type}","title":"T {at}","creator":"Me","package_version":"1.2.0"}}"#)).unwrap();
            fs::write(dir.join("layout.json"), "{}").unwrap();
            fs::write(dir.join("SimObjects").join("model.bin"), "precious").unwrap();
            plain(&dir.canonicalize().unwrap())
        }
        fn see(&self) -> Overview {
            let folder = |name: &str, kind| SceneryFolder { path: self.root.join(name).display().to_string(), kind, sim: None, custom: false, off: false, exists: true };
            overview(&[folder("Community", FolderKind::Community), folder("Library", FolderKind::Library)])
        }
        fn community(&self) -> String {
            self.root.join("Community").display().to_string()
        }
        fn intact(&self, path: &str) -> bool {
            fs::read_to_string(Path::new(path).join("SimObjects").join("model.bin")).is_ok_and(|t| t == "precious")
        }
    }
    impl Drop for Pc {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn on(o: &Overview) -> Vec<&str> {
        o.addons.iter().filter(|a| !a.on_in.is_empty()).map(|a| a.name.as_str()).collect()
    }

    #[test]
    fn switches_on_and_off_without_touching_the_files() {
        let pc = Pc::new("switch");
        let plane = pc.package("Library/Aircraft/PMDG/pmdg-738", "AIRCRAFT");
        let now = pc.see();
        assert_eq!((now.addons[0].group.as_str(), now.addons[0].kind, now.addons[0].library), ("Aircraft/PMDG", AddonKind::Aircraft, true));
        assert!(on(&now).is_empty());

        assert_eq!(switch(&now, &pc.community(), &[plane.clone()], &[]), []);
        let now = pc.see();
        assert_eq!(on(&now), ["pmdg-738"]);
        assert_eq!(now.addons.len(), 1, "on in Community and in the library is one add-on");
        // The simulator finds the files through the link.
        assert!(pc.root.join("Community/pmdg-738/SimObjects/model.bin").is_file());

        assert_eq!(switch(&now, &pc.community(), &[], &[plane.clone()]), []);
        assert!(on(&pc.see()).is_empty());
        assert!(!pc.root.join("Community/pmdg-738").exists());
        assert!(pc.intact(&plane));
    }

    #[test]
    fn leaves_what_is_not_a_link_alone() {
        let pc = Pc::new("real");
        let real = pc.package("Community/fsltl-injector", "MISC");
        let twin = pc.package("Library/Traffic/fsltl-injector", "MISC");
        let now = pc.see();
        assert!(!now.addons.iter().find(|a| a.path == real).unwrap().library);
        // Its files are in Community itself: refused, and the other one cannot take its place.
        assert_eq!(switch(&now, &pc.community(), &[], &[real.clone()]).len(), 1);
        let failed = switch(&now, &pc.community(), &[twin.clone()], &[]);
        assert!(failed[0].reason.contains("same folder name"), "{failed:?}");
        assert!(pc.intact(&real) && pc.intact(&twin));
        assert!(unlink(Path::new(&real)).is_err());
        // Not a Community folder: nothing is written there.
        assert_eq!(switch(&now, &pc.root.join("Elsewhere").display().to_string(), &[twin], &[]).len(), 1);
        assert_eq!(fs::read_dir(pc.root.join("Elsewhere")).unwrap().count(), 0);
    }

    #[test]
    fn one_of_two_with_the_same_folder_name_makes_room() {
        let pc = Pc::new("twins");
        let [a, b] = ["Library/757/liveries", "Library/liveries"].map(|p| pc.package(p, "LIVERY"));
        let community = pc.community();
        assert_eq!(in_the_way(&pc.see(), &community, &[a.clone()]), []);
        switch(&pc.see(), &community, &[a.clone()], &[]);
        let now = pc.see();
        assert_eq!(in_the_way(&now, &community, &[b.clone()]), [(b.clone(), a.clone())]);
        assert_eq!(in_the_way(&now, &community, &[a.clone(), b.clone()]), []);
        assert_eq!(switch(&now, &community, &[b.clone()], &[a.clone()]), []);
        assert!(pc.see().addons.iter().all(|x| x.on_in.is_empty() == (x.path == a)));
        assert!(pc.intact(&a) && pc.intact(&b));
    }

    #[test]
    fn finds_and_removes_broken_links() {
        let pc = Pc::new("broken");
        let gone = pc.package("Library/Airports/eham", "SCENERY");
        let stays = pc.package("Library/Airports/eddf", "SCENERY");
        switch(&pc.see(), &pc.community(), &[gone.clone(), stays.clone()], &[]);
        fs::remove_dir_all(&gone).unwrap();
        let now = pc.see();
        assert_eq!(now.broken.iter().map(|b| b.name.as_str()).collect::<Vec<_>>(), ["eham"]);
        assert!(now.broken[0].target.ends_with("eham"));
        assert_eq!(remove_broken(&now, &[now.broken[0].path.clone(), "something else".into()]), []);
        let now = pc.see();
        assert!(now.broken.is_empty());
        assert_eq!(on(&now), ["eddf"]);
        assert!(pc.intact(&stays));
    }

    #[test]
    fn follows_an_add_on_that_moved_in_the_library() {
        let pc = Pc::new("moved");
        let old = pc.package("Library/New/eham", "SCENERY");
        switch(&pc.see(), &pc.community(), &[old.clone()], &[]);
        fs::create_dir_all(pc.root.join("Library/Airports")).unwrap();
        fs::rename(&old, pc.root.join("Library/Airports/eham")).unwrap();
        let now = pc.see();
        assert_eq!((now.broken.len(), on(&now).len()), (1, 0));
        assert_eq!(switch(&now, &pc.community(), &[now.addons[0].path.clone()], &[]), []);
        let now = pc.see();
        assert_eq!((now.broken.len(), on(&now)), (0, vec!["eham"]));
    }

    #[test]
    fn presets_keep_what_is_always_on() {
        let pc = Pc::new("preset");
        let [a, b, c, tool] = ["Aircraft/a", "Aircraft/b", "Airports/c", "Tools/tool"].map(|p| pc.package(&format!("Library/{p}"), "MISC"));
        let community = pc.community();
        switch(&pc.see(), &community, &[a.clone(), tool.clone()], &[]);
        let now = pc.see();
        let change = |mode| preset_change(&now, &community, &[b.clone(), c.clone()], &[tool.clone()], mode);
        assert_eq!(change(PresetMode::Only), (vec![b.clone(), c.clone()], vec![a.clone()]));
        assert_eq!(change(PresetMode::Add), (vec![b.clone(), c.clone()], vec![]));
        assert_eq!(preset_change(&now, &community, &[a.clone(), tool.clone()], &[tool.clone()], PresetMode::Remove), (vec![], vec![a.clone()]));
        let (on_now, off_now) = change(PresetMode::Only);
        assert_eq!(switch(&now, &community, &on_now, &off_now), []);
        assert_eq!(on(&pc.see()), ["b", "c", "tool"]);
    }
}
