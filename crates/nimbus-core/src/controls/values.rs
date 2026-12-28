//! What Kronos can look at: the gear, a light, the selected heading. For
//! conditions, displays and scripts. An add-on aircraft often keeps these
//! somewhere else than the simulator does; that is known here, so a pilot only
//! ever sees the name.

use std::collections::HashMap;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use super::Input;
use crate::types::SimName;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "from", rename_all = "lowercase")]
pub enum Source {
    /// One of [`values`].
    Value { id: String },
    /// A variable of MSFS, "L:..." of the aircraft, or "PMDG:..." of one by PMDG.
    Variable {
        name: String,
        #[serde(default)]
        unit: String,
    },
    /// Of X-Plane.
    Dataref { name: String },
    /// Something that the pilot's own buttons keep.
    Own { name: String },
    /// Whether a button is held or a switch is on.
    Button {
        #[serde(flatten)]
        input: Input,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Compare {
    #[default]
    Is,
    Not,
    Above,
    Below,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Condition {
    pub source: Source,
    #[serde(default)]
    pub is: Compare,
    #[serde(default)]
    pub value: f64,
}

impl Condition {
    pub fn holds(&self, now: f64) -> bool {
        // Simulators give 0.9999 for one.
        let same = (now - self.value).abs() < 0.005;
        match self.is {
            Compare::Is => same,
            Compare::Not => !same,
            Compare::Above => now > self.value && !same,
            Compare::Below => now < self.value && !same,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Named {
    pub id: String,
    pub name: String,
    pub group: String,
    /// What 1 and 0 are called, for something that is on or off.
    #[serde(default)]
    pub states: Option<[String; 2]>,
    #[serde(default)]
    pub unit: String,
    /// The function that changes it.
    #[serde(default)]
    pub function: Option<String>,
    /// Name and unit.
    #[serde(default)]
    pub msfs: Option<[String; 2]>,
    /// Dataref, and what to multiply it with.
    #[serde(default)]
    pub xplane: Option<(String, f64)>,
    /// The same in the add-on aircraft that have it elsewhere.
    #[serde(default)]
    pub ng3: Option<String>,
    #[serde(default)]
    pub b777: Option<String>,
    #[serde(default)]
    pub fenix: Option<String>,
}

pub fn values() -> &'static [Named] {
    static ALL: OnceLock<Vec<Named>> = OnceLock::new();
    ALL.get_or_init(|| serde_json::from_str(include_str!("values.json")).expect("values.json"))
}

pub fn value(id: &str) -> Option<&'static Named> {
    values().iter().find(|v| v.id == id)
}

/// Add-on aircraft that keep their cockpit to themselves.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Family {
    Fenix,
    /// PMDG's 737.
    Ng3,
    /// PMDG's 777.
    B777,
}

impl Family {
    /// By the name of the aircraft in the simulator.
    pub fn of(title: &str) -> Option<Self> {
        let t = title.to_ascii_uppercase();
        if t.contains("FENIX") || t.contains("FNX") {
            Some(Self::Fenix)
        } else if t.contains("PMDG") {
            if t.contains("777") {
                Some(Self::B777)
            } else {
                t.contains("737").then_some(Self::Ng3)
            }
        } else {
            None
        }
    }
}

/// Where a value really is.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Place {
    Msfs { name: String, unit: String },
    /// In what PMDG broadcasts.
    Pmdg(String),
    Xplane(String),
}

/// Where to find this in the current aircraft, and what to multiply it with.
/// None when it is not in there, or not in the simulator at all.
pub fn place(source: &Source, sim: SimName, family: Option<Family>) -> Option<(Place, f64)> {
    let variable = |name: &str, unit: &str| match name.strip_prefix("PMDG:") {
        Some(field) => Place::Pmdg(field.to_string()),
        None => Place::Msfs { name: name.to_string(), unit: if unit.is_empty() { "number".into() } else { unit.to_string() } },
    };
    match (source, sim) {
        (Source::Variable { name, unit }, SimName::Msfs) => Some((variable(name.trim(), unit.trim()), 1.0)),
        (Source::Dataref { name }, SimName::Xplane) => Some((Place::Xplane(name.trim().to_string()), 1.0)),
        (Source::Value { id }, SimName::Msfs) => {
            let v = value(id)?;
            let own = match family {
                Some(Family::Fenix) => v.fenix.as_ref().map(|n| variable(n, "")),
                Some(Family::Ng3) => v.ng3.as_ref().map(|n| Place::Pmdg(n.clone())),
                Some(Family::B777) => v.b777.as_ref().map(|n| Place::Pmdg(n.clone())),
                None => None,
            };
            let p = own.or_else(|| v.msfs.as_ref().map(|[n, u]| variable(n, u)))?;
            Some((p, 1.0))
        }
        (Source::Value { id }, SimName::Xplane) => value(id)?.xplane.as_ref().map(|(n, by)| (Place::Xplane(n.clone()), *by)),
        _ => None,
    }
}

/// What PMDG broadcasts: a block of memory, where every field has its place.
pub struct Broadcast {
    /// The name of the block, and those of the screens of the CDUs.
    pub name: &'static str,
    pub screens: [&'static str; 2],
    pub size: u32,
    fields: HashMap<&'static str, (usize, u8)>,
}

impl Broadcast {
    pub fn of(family: Family) -> Option<&'static Self> {
        static NG3: OnceLock<Broadcast> = OnceLock::new();
        static B777: OnceLock<Broadcast> = OnceLock::new();
        let read = |name, screens, text: &'static str| {
            let mut lines = text.lines();
            let size = lines.next().and_then(|l| l.parse().ok()).expect("size");
            let field = |l: &'static str| {
                let mut p = l.split(' ');
                Some((p.next()?, (p.next()?.parse().ok()?, *p.next()?.as_bytes().first()?)))
            };
            Broadcast { name, screens, size, fields: lines.filter_map(field).collect() }
        };
        match family {
            Family::Ng3 => Some(NG3.get_or_init(|| read("PMDG_NG3_Data", ["PMDG_NG3_CDU_0", "PMDG_NG3_CDU_1"], include_str!("pmdg_ng3.txt")))),
            Family::B777 => Some(B777.get_or_init(|| read("PMDG_777X_Data", ["PMDG_777X_CDU_0", "PMDG_777X_CDU_1"], include_str!("pmdg_777.txt")))),
            Family::Fenix => None,
        }
    }

    pub fn get(&self, data: &[u8], field: &str) -> Option<f64> {
        let (at, kind) = *self.fields.get(field)?;
        let b = |n: usize| data.get(at..at + n);
        Some(match kind {
            b'b' => b(1)?[0] as f64,
            b'w' => u16::from_le_bytes(b(2)?.try_into().ok()?) as f64,
            b's' => i16::from_le_bytes(b(2)?.try_into().ok()?) as f64,
            b'u' => u32::from_le_bytes(b(4)?.try_into().ok()?) as f64,
            b'i' => i32::from_le_bytes(b(4)?.try_into().ok()?) as f64,
            _ => f32::from_le_bytes(b(4)?.try_into().ok()?) as f64,
        })
    }

    pub fn names(&self) -> Vec<String> {
        let mut all: Vec<String> = self.fields.keys().map(|k| format!("PMDG:{k}")).collect();
        all.sort();
        all
    }
}

#[cfg(test)]
mod tests {
    use super::super::function;
    use super::*;

    fn named(id: &str) -> Source {
        Source::Value { id: id.into() }
    }

    #[test]
    fn every_value_is_complete() {
        let mut seen = std::collections::HashSet::new();
        for v in values() {
            assert!(seen.insert(&v.id), "{}", v.id);
            assert!(v.msfs.is_some() || v.xplane.is_some() || v.ng3.is_some() || v.b777.is_some() || v.fenix.is_some(), "{}", v.id);
            // Scripts use these names, so no minus sign.
            assert!(v.id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_'), "{}", v.id);
            assert!(v.function.as_ref().is_none_or(|f| function(f).is_some()), "{}", v.id);
            for (family, field) in [(Family::Ng3, &v.ng3), (Family::B777, &v.b777)] {
                let b = Broadcast::of(family).unwrap();
                assert!(field.as_ref().is_none_or(|f| b.fields.contains_key(f.as_str())), "{field:?}");
            }
        }
    }

    #[test]
    fn an_add_on_aircraft_has_it_somewhere_else() {
        let msfs = |f| place(&named("ap_heading"), SimName::Msfs, f).unwrap().0;
        assert_eq!(msfs(None), Place::Msfs { name: "AUTOPILOT HEADING LOCK DIR".into(), unit: "degrees".into() });
        assert_eq!(msfs(Family::of("FenixA320 CFM KLM")), Place::Msfs { name: "L:N_FCU_HEADING".into(), unit: "number".into() });
        assert_eq!(msfs(Family::of("PMDG 737-800 Transavia")), Place::Pmdg("MCP_Heading".into()));
        // What it does not keep elsewhere is where it always is.
        assert_eq!(place(&named("altitude"), SimName::Msfs, Some(Family::Fenix)), place(&named("altitude"), SimName::Msfs, None));
        assert!(place(&named("ap_n1"), SimName::Msfs, None).is_none());
        assert!(place(&Source::Own { name: "x".into() }, SimName::Msfs, None).is_none());
        assert_eq!(Family::of("Cessna 737 fan club"), None);
    }

    #[test]
    fn fields_of_pmdg() {
        let b = Broadcast::of(Family::Ng3).unwrap();
        let mut data = vec![0u8; b.size as usize];
        data[420..424].copy_from_slice(&250.0f32.to_le_bytes());
        data[428..430].copy_from_slice(&180u16.to_le_bytes());
        data[432..434].copy_from_slice(&(-700i16).to_le_bytes());
        assert_eq!((b.get(&data, "MCP_IASMach"), b.get(&data, "MCP_Heading"), b.get(&data, "MCP_VertSpeed")), (Some(250.0), Some(180.0), Some(-700.0)));
        assert_eq!(b.get(&data[..10], "MCP_Heading"), None, "half a message");
        assert_eq!(b.get(&data, "MCP_Nothing"), None);
    }

    #[test]
    fn comparing() {
        let c = |is, value| Condition { source: named("gear"), is, value };
        assert!(c(Compare::Is, 1.0).holds(0.9999));
        assert!(!c(Compare::Not, 1.0).holds(0.9999));
        assert!(c(Compare::Above, 200.0).holds(201.0) && !c(Compare::Above, 200.0).holds(200.0));
        assert!(c(Compare::Below, 200.0).holds(-3.0));
    }

    #[test]
    fn sources_as_text() {
        let s: Source = serde_json::from_str(r#"{"from":"button","device":"044F:0402","control":"b3"}"#).unwrap();
        assert_eq!(s, Source::Button { input: Input { device: "044F:0402".into(), control: "b3".into() } });
        assert_eq!(serde_json::to_string(&named("gear")).unwrap(), r#"{"from":"value","id":"gear"}"#);
    }
}
