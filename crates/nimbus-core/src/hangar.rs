//! The aircraft and liveries among the pilot's add-ons, read from their
//! `aircraft.cfg` and `livery.cfg`. So one can be chosen before the simulator
//! runs, also when the add-on is switched off.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::addons::{Addon, AddonKind};
use crate::scenery::stamp;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Aircraft {
    /// Its name for the simulator ("737-800 PAX BW HD").
    pub title: String,
    pub maker: String,
    /// Who builds the real one, where the add-on says so.
    pub builder: String,
    /// Its type as flight plans have it ("B738"), where the add-on says so.
    #[serde(default)]
    pub icao: String,
    /// "737-800 | PAX | BW".
    pub model: String,
    pub variation: String,
    /// The folder below SimObjects/Airplanes: liveries are made for it.
    pub family: String,
    /// Its own folder in the add-on: what is attached to it is known by that.
    pub folder: String,
    /// The family it is a repaint of, in the older kind of add-on.
    pub base: String,
    /// What it is made of ("ext_a35k", "cfm"): a livery may need some of it.
    #[serde(default)]
    pub tags: Vec<String>,
    pub tail: String,
    /// A picture of it, best one first: from the side, cut out.
    pub image: Option<String>,
    /// The add-on it is in.
    pub addon: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Livery {
    pub name: String,
    /// The simulator's flight files name a livery by its folder.
    pub folder: String,
    pub family: String,
    pub tail: String,
    /// The airline's ICAO code.
    pub airline: String,
    /// The parts it is painted for, by their tags.
    pub needs: Vec<String>,
    pub image: Option<String>,
    pub addon: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Hangar {
    pub aircraft: Vec<Aircraft>,
    pub liveries: Vec<Livery>,
}

/// A part an aircraft is put together from: its tags, and the parts it brings.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Part {
    tags: Vec<String>,
    holds: Vec<String>,
}

/// What one add-on holds.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Content {
    pub aircraft: Vec<Aircraft>,
    pub liveries: Vec<Livery>,
    parts: HashMap<String, Part>,
}

/// Per add-on what it held, so an unchanged one is not read again.
pub type Cache = HashMap<String, (String, Content)>;

type Section = (String, HashMap<String, String>);

/// The sections of a cfg file, with names and keys in lower case.
fn sections(text: &str) -> Vec<Section> {
    let mut out: Vec<Section> = Vec::new();
    for line in text.trim_start_matches('\u{feff}').lines().map(str::trim) {
        if let Some(name) = line.strip_prefix('[').and_then(|l| l.split(']').next()) {
            out.push((name.trim().to_lowercase(), HashMap::new()));
        } else if let (Some((k, v)), Some((_, keys))) = (line.split_once('='), out.last_mut()) {
            let v = v.trim();
            // A quoted value may hold a ";"; after another one it starts a remark.
            let v = match v.strip_prefix('"') {
                Some(rest) => rest.split('"').next().unwrap_or_default(),
                None => v.split(';').next().unwrap_or_default(),
            };
            if !k.starts_with(';') {
                keys.entry(k.trim().to_lowercase()).or_insert_with(|| v.trim().to_string());
            }
        }
    }
    out
}

/// A text the pilot can read: not a reference to a translation.
fn shown(keys: &HashMap<String, String>, key: &str) -> String {
    keys.get(key).filter(|v| !v.starts_with("TT:") && !v.starts_with("$$:")).cloned().unwrap_or_default()
}

/// A folder as add-ons name it to each other: "simobjects/airplanes/a350/…".
fn folder_key(path: &str) -> String {
    let parts: Vec<String> = path.split(['/', '\\']).filter(|p| !p.is_empty()).map(str::to_lowercase).collect();
    parts.strip_suffix(&["config".to_string()]).unwrap_or(&parts).join("/")
}

fn list(text: &str) -> Vec<String> {
    text.split(',').map(|t| t.trim().to_lowercase()).filter(|t| !t.is_empty()).collect()
}

/// The best picture in a folder of thumbnails: from the side, else the largest.
fn picture(dir: &Path) -> Option<String> {
    const NAMES: [&str; 7] = ["thumbnail_side.png", "thumbnail.png", "thumbnail.jpg", "thumbnail_button.png", "thumbnail_variation.png", "thumbnail_small.png", "thumbnail_small.jpg"];
    NAMES.iter().map(|n| dir.join(n)).find(|p| p.is_file()).map(|p| p.to_string_lossy().into_owned())
}

/// `dir` is the folder of the aircraft.cfg, `folder` the same inside the add-on.
fn aircraft_in(text: &str, dir: &Path, folder: &str, family: &str, addon: &str) -> Vec<Aircraft> {
    let selectable = |k: &HashMap<String, String>| k.get("isuserselectable").is_none_or(|v| v != "0" && !v.eq_ignore_ascii_case("false"));
    let all = sections(text);
    let of_file = |section: &str, key: &str| all.iter().find(|(n, _)| n == section).map(|(_, k)| shown(k, key)).unwrap_or_default();
    let builder = of_file("general", "icao_manufacturer");
    // "A359 ULR" is an A359.
    let icao = of_file("general", "icao_type_designator").split_whitespace().next().unwrap_or_default().to_uppercase();
    let base = of_file("variation", "base_container").split(['/', '\\']).next_back().unwrap_or_default().to_lowercase();
    all.iter()
        .filter(|(name, keys)| name.starts_with("fltsim.") && selectable(keys))
        .filter_map(|(_, k)| {
            let title = k.get("title").filter(|t| !t.is_empty())?.clone();
            // MSFS 2024 keeps the pictures next to "config"; before that they were with the paint.
            let paint = k.get("texture").filter(|t| !t.is_empty()).map_or_else(|| "texture".to_string(), |t| format!("texture.{t}"));
            let image = dir.parent().and_then(|p| picture(&p.join("thumbnail"))).or_else(|| picture(&dir.join(paint)));
            Some(Aircraft { tail: shown(k, "atc_id"), image, title, maker: shown(k, "ui_manufacturer"), builder: builder.clone(), icao: icao.clone(), model: shown(k, "ui_type"), variation: shown(k, "ui_variation"), family: family.into(), folder: folder_key(folder), base: base.clone(), tags: Vec::new(), addon: addon.into() })
        })
        .collect()
}

fn livery_in(text: &str, dir: &Path, folder: &str, family: &str, addon: &str) -> Option<Livery> {
    let all = sections(text);
    let get = |section: &str, key: &str| all.iter().find(|(n, _)| n == section).and_then(|(_, k)| k.get(key)).cloned().unwrap_or_default();
    let name = get("general", "name");
    let needs = all.iter().find_map(|(_, k)| k.get("required_tags")).map(|t| list(t)).unwrap_or_default();
    (!name.is_empty()).then(|| Livery { needs, image: picture(&dir.join("thumbnail")), name, folder: folder.into(), family: family.into(), tail: get("fltsim", "atc_id"), airline: get("general", "icao_airline").to_uppercase(), addon: addon.into() })
}

/// Read one add-on, from its list of contents.
fn read(addon: &str) -> Content {
    #[derive(Deserialize)]
    struct Layout {
        content: Vec<Item>,
    }
    #[derive(Deserialize)]
    struct Item {
        path: String,
    }
    let dir = Path::new(addon);
    let text = |p: &Path| std::fs::read(p).ok().map(|b| String::from_utf8_lossy(&b).into_owned());
    let Some(layout) = text(&dir.join("layout.json")).and_then(|t| serde_json::from_str::<Layout>(t.trim_start_matches('\u{feff}')).ok()) else { return Content::default() };
    let mut out = Content::default();
    for Item { path } in layout.content {
        let file = dir.join(&path);
        let folder = file.parent().unwrap_or(dir);
        let parts: Vec<&str> = path.split(['/', '\\']).collect();
        let lower: Vec<String> = parts.iter().map(|p| p.to_ascii_lowercase()).collect();
        // SimObjects/Airplanes/<family>/…/aircraft.cfg, and only files inside the add-on.
        if parts.len() < 4 || lower[0] != "simobjects" || !matches!(lower[1].as_str(), "airplanes" | "rotorcraft") || parts.contains(&"..") {
            continue;
        }
        let family = lower[2].as_str();
        let inside = lower[..lower.len() - 1].join("/");
        match lower.last().map(String::as_str) {
            // Shared parts are no aircraft of their own.
            Some("aircraft.cfg") if !matches!(lower[3].as_str(), "attachments" | "common") => {
                out.aircraft.extend(text(&file).map(|t| aircraft_in(&t, folder, &inside, family, addon)).unwrap_or_default());
            }
            Some("livery.cfg") => out.liveries.extend(text(&file).and_then(|t| livery_in(&t, folder, parts[parts.len() - 2], family, addon))),
            Some("attachment.cfg") => {
                let part = out.parts.entry(folder_key(&inside)).or_default();
                for (section, keys) in text(&file).map(|t| sections(&t)).unwrap_or_default() {
                    part.tags.extend(keys.iter().filter(|(k, _)| k.starts_with("tag.")).flat_map(|(_, v)| list(v)));
                    // Made from another part: it is that one too.
                    part.holds.extend(keys.get("base").filter(|_| section == "inherit").map(|b| folder_key(b)));
                }
            }
            Some("attached_objects.cfg") => {
                let holds = text(&file).map(|t| sections(&t)).unwrap_or_default().into_iter().filter_map(|(_, k)| k.get("attachment_root").map(|r| folder_key(r)));
                out.parts.entry(folder_key(&inside)).or_default().holds.extend(holds);
            }
            _ => {}
        }
    }
    out
}

/// The tags of everything attached to an aircraft, and to that in turn.
fn tags_of(plane: &Aircraft, parts: &HashMap<String, Vec<&Part>>) -> Vec<String> {
    let mut look = vec![plane.folder.clone(), format!("simobjects/airplanes/{}/common", plane.family)];
    let (mut seen, mut tags) = (HashSet::new(), Vec::new());
    while let Some(at) = look.pop() {
        for part in parts.get(&at).into_iter().flatten().filter(|_| !seen.contains(&at)) {
            tags.extend(part.tags.iter().cloned());
            look.extend(part.holds.iter().cloned());
        }
        seen.insert(at);
    }
    tags.sort();
    tags.dedup();
    tags
}

/// Every aircraft and livery among the add-ons; what did not change comes from `cache`.
pub fn hangar(addons: &[Addon], cache: &mut Cache) -> Hangar {
    let mut kept = Cache::new();
    let mut out = Hangar::default();
    for a in addons.iter().filter(|a| a.kind != AddonKind::Scenery) {
        // The number goes up when more is read from the same files.
        let stamp = format!("2:{}", stamp(Path::new(&a.path)));
        let known = cache.remove(&a.path).filter(|(s, _)| *s == stamp).unwrap_or_else(|| (stamp, read(&a.path)));
        out.aircraft.extend(known.1.aircraft.iter().cloned());
        out.liveries.extend(known.1.liveries.iter().cloned());
        kept.insert(a.path.clone(), known);
    }
    // A part may be in another add-on: every Fenix uses the same "common" one.
    let mut parts: HashMap<String, Vec<&Part>> = HashMap::new();
    for (key, part) in kept.values().flat_map(|(_, c)| &c.parts) {
        parts.entry(key.clone()).or_default().push(part);
    }
    let models: HashMap<String, String> = out.aircraft.iter().filter(|a| !a.model.is_empty()).map(|a| (a.family.clone(), a.model.clone())).collect();
    for a in &mut out.aircraft {
        a.tags = tags_of(a, &parts);
        if a.model.is_empty() {
            a.model = models.get(&a.base).cloned().unwrap_or_default();
        }
    }
    drop(parts);
    *cache = kept;
    out.aircraft.sort_by(|a, b| a.title.cmp(&b.title));
    out.aircraft.dedup_by(|a, b| a.title == b.title);
    out.liveries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

/// The add-ons an aircraft needs: its own, its livery's, those for the same
/// aircraft, and the rest of its own folder in the library. A Fenix A320 does
/// not work without the "common" add-on next to it, and a repaint not without
/// the aircraft it is painted on.
pub fn needed(addons: &[Addon], hangar: &Hangar, title: &str, livery: Option<&str>) -> Vec<String> {
    let Some(plane) = hangar.aircraft.iter().find(|a| a.title == title) else { return Vec::new() };
    let mut planes = vec![plane];
    while let Some(real) = planes.last().and_then(|p| hangar.aircraft.iter().find(|a| a.family == p.base)).filter(|r| planes.iter().all(|p| p.family != r.family)) {
        planes.push(real);
    }
    // "Aircraft" itself holds all of them; "Aircraft/Fenix A320 Family" belongs together.
    let own_folder = |p: &Aircraft| addons.iter().find(|a| a.path == p.addon).map(|a| a.group.split('/').take(2).collect::<Vec<_>>().join("/")).filter(|g| g.contains('/'));
    let folders: Vec<String> = planes.iter().filter_map(|p| own_folder(p)).collect();
    let together = |g: &str| folders.iter().any(|own| g == own || g.starts_with(&format!("{own}/")));
    let livery = livery.and_then(|l| hangar.liveries.iter().find(|x| x.folder == l && x.family == plane.family)).map(|l| l.addon.as_str());
    let asked = |a: &Addon| planes.iter().any(|p| p.addon == a.path) || Some(a.path.as_str()) == livery;
    let family = |path: &str| hangar.aircraft.iter().any(|a| a.addon == path && planes.iter().any(|p| p.family == a.family));
    let all: Vec<&Addon> = addons.iter().filter(|a| a.library && (asked(a) || together(&a.group) || family(&a.path))).collect();
    // Of add-ons with the same folder name only one can be on. What only comes
    // along leaves the place to one that is on, or that was asked for.
    let same = |a: &Addon, b: &Addon| a.path != b.path && a.name.eq_ignore_ascii_case(&b.name);
    let gives_way = |i: usize, a: &Addon| !asked(a) && (addons.iter().any(|b| same(a, b) && !b.on_in.is_empty() && a.on_in.is_empty()) || all.iter().enumerate().any(|(j, b)| same(a, b) && (asked(b) || (j < i && b.on_in.is_empty() == a.on_in.is_empty()))));
    all.iter().enumerate().filter(|(i, a)| !gives_way(*i, a)).map(|(_, a)| a.path.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_aircraft_and_livery_files() {
        let text = "\u{feff}[VERSION]\nmajor=1\n[FLTSIM.0]\ntitle=\"737-800 PAX BW HD\" ; remark\nui_type = \"737-800 | PAX\"\nui_manufacturer=\"TT:X\"\nisUserSelectable = 1\n[fltsim.1]\ntitle = Hidden\nisUserSelectable=0\n";
        let found = aircraft_in(text, Path::new("none"), "", "pmdg 737-800", "p");
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].title.as_str(), found[0].model.as_str(), found[0].maker.as_str()), ("737-800 PAX BW HD", "737-800 | PAX", ""));
        let l = livery_in("[GENERAL]\nname = Garuda Indonesia (PK-GFF | 2026)\nicao_airline = gia\n[SELECTION]\nrequired_tags = \"b738_ext, SSW_L\"\n[FLTSIM]\natc_id = PK-GFF\n", Path::new("none"), "MSFS24_GIA", "pmdg 737-800", "p").unwrap();
        assert_eq!((l.name.as_str(), l.tail.as_str(), l.airline.as_str(), l.folder.as_str()), ("Garuda Indonesia (PK-GFF | 2026)", "PK-GFF", "GIA", "MSFS24_GIA"));
        assert_eq!(l.needs, ["b738_ext", "ssw_l"]);
    }

    #[test]
    fn finds_the_pictures() {
        let root = std::env::temp_dir().join(format!("kronos-hangar-{}", std::process::id()));
        let file = |p: &str| {
            let p = root.join(p);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "x").unwrap();
        };
        for p in ["new/presets/a/thumbnail/thumbnail_variation.png", "new/liveries/m/blue/thumbnail/thumbnail_side.png", "new/liveries/m/blue/thumbnail/thumbnail.png", "old/texture.RED/thumbnail.jpg", "old/texture/thumbnail_small.jpg"] {
            file(p);
        }
        let image = |dir: &str, texture: &str| aircraft_in(&format!("[FLTSIM.0]\ntitle=A\ntexture=\"{texture}\"\n"), &root.join(dir), "", "f", "p")[0].image.clone().map(|i| i.replace('\\', "/")).unwrap_or_default();
        assert!(image("new/presets/a/config", "").ends_with("a/thumbnail/thumbnail_variation.png"));
        assert!(image("old", "RED").ends_with("texture.RED/thumbnail.jpg"));
        assert!(image("old", "").ends_with("texture/thumbnail_small.jpg"));
        assert_eq!(image("old", "NONE"), "");
        let l = livery_in("[GENERAL]\nname=Blue\n", &root.join("new/liveries/m/blue"), "blue", "f", "p").unwrap();
        assert!(l.image.unwrap().ends_with("thumbnail_side.png"));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn knows_the_parts_of_an_aircraft_also_from_another_add_on() {
        let root = std::env::temp_dir().join(format!("kronos-parts-{}", std::process::id()));
        let addon = |name: &str, files: &[(&str, &str)]| {
            let content: Vec<_> = files.iter().map(|(p, _)| serde_json::json!({ "path": p })).collect();
            for (p, text) in files.iter().copied().chain([("layout.json", serde_json::json!({ "content": content }).to_string().as_str())]) {
                let p = root.join(name).join(p);
                std::fs::create_dir_all(p.parent().unwrap()).unwrap();
                std::fs::write(p, text).unwrap();
            }
            Addon { path: root.join(name).to_string_lossy().into_owned(), name: name.into(), title: String::new(), creator: String::new(), version: String::new(), kind: AddonKind::Aircraft, group: String::new(), on_in: vec![], library: true, no_layout: false }
        };
        let plane = addon("a319", &[
            ("SimObjects/Airplanes/FNX/presets/fnx/319/config/aircraft.cfg", "[GENERAL]\nicao_manufacturer=Airbus\nicao_type_designator = \"a319 X\"\n[FLTSIM.0]\ntitle=A319\nui_type=A319 | CFM\n"),
            ("SimObjects/Airplanes/FNX/presets/fnx/319/config/attached_objects.cfg", "[SIM_ATTACHMENT.0]\nattachment_root = \"SimObjects\\Airplanes\\FNX\\attachments\\fnx\\Ext\"\n"),
            ("SimObjects/Airplanes/FNX/attachments/fnx/Ext/config/attached_objects.cfg", "[sim_attachment.0]\nattachment_root=\"SimObjects/Airplanes/FNX/attachments/fnx/Engine\"\n[sim_attachment.1]\nattachment_root=\"SimObjects/Airplanes/FNX/attachments/fnx/Ext\"\n"),
            ("SimObjects/Airplanes/FNX/attachments/fnx/Ext/attachment.cfg", "[Inherit]\nbase = \"SimObjects/Airplanes/FNX/attachments/fnx/Fuselage\"\n"),
        ]);
        let common = addon("common", &[("SimObjects/Airplanes/FNX/attachments/fnx/Engine/attachment.cfg", "[GENERAL]\ntag.0 = \"CFM\"\n"), ("SimObjects/Airplanes/FNX/attachments/fnx/Fuselage/attachment.cfg", "[GENERAL]\ntag.0 = \"A319\"\n"), ("SimObjects/Airplanes/FNX/attachments/fnx/Unused/attachment.cfg", "[GENERAL]\ntag.0 = \"IAE\"\n")]);
        let old = addon("repaint", &[("SimObjects/Airplanes/FNX_Blue/aircraft.cfg", "[VARIATION]\nbase_container = \"..\\FNX\"\n[FLTSIM.0]\ntitle=Blue\n")]);
        let mut cache = Cache::new();
        for _ in 0..2 {
            let found = hangar(&[plane.clone(), common.clone(), old.clone()], &mut cache).aircraft;
            assert_eq!((found[0].title.as_str(), found[0].builder.as_str(), found[0].tags.as_slice()), ("A319", "Airbus", ["a319".to_string(), "cfm".to_string()].as_slice()));
            assert_eq!(found[0].icao, "A319");
            assert_eq!((found[1].title.as_str(), found[1].model.as_str()), ("Blue", "A319 | CFM"));
        }
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn an_aircraft_brings_the_add_ons_it_needs() {
        let addon = |path: &str, group: &str| Addon { path: path.into(), name: path.into(), title: String::new(), creator: String::new(), version: String::new(), kind: AddonKind::Aircraft, group: group.into(), on_in: vec![], library: true, no_layout: false };
        let plane = |title: &str, family: &str, addon: &str| Aircraft { title: title.into(), maker: String::new(), builder: String::new(), icao: String::new(), model: String::new(), variation: String::new(), family: family.into(), folder: String::new(), base: String::new(), tags: vec![], tail: String::new(), image: None, addon: addon.into() };
        let addons = [addon("fnx-320", "Aircraft/Fenix"), addon("fnx-common", "Aircraft/Fenix"), addon("fnx-livery", "Aircraft/Fenix/Liveries"), addon("pmdg", "Aircraft/PMDG"), addon("loose", "Aircraft"), addon("loose-2", "Aircraft"), addon("loose-paint", "Paint")];
        let hangar = Hangar {
            aircraft: vec![plane("FNX 320", "fnx_32x", "fnx-320"), plane("Loose", "loose", "loose")],
            liveries: vec![Livery { name: "Blue".into(), folder: "blue".into(), family: "loose".into(), tail: String::new(), airline: String::new(), needs: vec![], image: None, addon: "loose-paint".into() }],
        };
        assert_eq!(needed(&addons, &hangar, "FNX 320", None), ["fnx-320", "fnx-common", "fnx-livery"]);
        assert_eq!(needed(&addons, &hangar, "Loose", Some("blue")), ["loose", "loose-paint"]);
        assert!(needed(&addons, &hangar, "Cessna 172", None).is_empty());

        // A loose repaint, and one with the same folder name next to the aircraft.
        let mut twin = addon("other/bbs-liveries", "Aircraft/Bluebird");
        twin.name = "bbs-liveries".into();
        let addons = [addon("bbs-757", "Aircraft/Bluebird"), twin, addon("bbs-liveries", "Aircraft")];
        let mut tui = plane("TUI", "bbs-tui", "bbs-liveries");
        tui.base = "bbs-rr".into();
        let hangar = Hangar { aircraft: vec![plane("757", "bbs-rr", "bbs-757"), tui], liveries: vec![] };
        assert_eq!(needed(&addons, &hangar, "TUI", None), ["bbs-757", "bbs-liveries"]);
        assert_eq!(needed(&addons, &hangar, "757", None), ["bbs-757", "other/bbs-liveries"]);
        // The loose one is on: the aircraft alone is no reason to change that.
        let mut addons = addons;
        addons[2].on_in = vec!["Community".into()];
        assert_eq!(needed(&addons, &hangar, "757", None), ["bbs-757"]);
    }
}
