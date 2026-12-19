//! Receipt printer: prints the SimBrief paper slips on a POS printer, through
//! the Windows print spooler (raw ESC/POS) or straight to a network printer
//! (port 9100). Used by the app's own buttons, the Stream Deck (local_api)
//! and the automatic prints per phase of flight.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use super::escpos::{self, Bitmap, PrintLayout};
use super::{airlines, wx, DocKind, Line, Receipt, SlipStyle};
use crate::receipts;
use crate::FlightPhase;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Connection {
    /// Not set up yet: nothing is printed.
    #[default]
    None,
    /// A printer installed in Windows (USB, Bluetooth or shared).
    Windows,
    /// A network printer, raw on port 9100.
    Network,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PrinterSettings {
    pub connection: Connection,
    /// Windows printer name.
    pub printer_name: String,
    /// Network printer, "192.168.1.50" or "192.168.1.50:9100".
    pub address: String,
    /// Paper width: 80 or 58 mm.
    pub paper_mm: u32,
    /// Cut after each slip (printers with a cutter).
    pub cut: bool,
    /// Print the airline logo at the top.
    pub logo: bool,
    /// Look the logo up online when it is not in the logo folder.
    pub online_logos: bool,
    /// Print by themselves: the preflight papers when a flight starts, the
    /// departure papers at taxi-out and the arrival papers at top of descent.
    /// (Older settings: replaced by `auto_docs` once the pilot changes it.)
    pub auto_preflight: bool,
    pub auto_departure: bool,
    pub auto_arrival: bool,
    /// What prints by itself, per moment of the flight: "start" (the flight
    /// starts) or a phase ("taxi_out", "descent", …), each with its document
    /// ids ("ofp", "dep-atis", …). None: from the three switches above.
    pub auto_docs: Option<BTreeMap<String, Vec<String>>>,
    /// The local API for the Stream Deck plugin (127.0.0.1 only).
    pub api_enabled: bool,
    /// The pilot's SimBrief username (copied from the profile by the app).
    pub simbrief_username: Option<String>,
    /// How the slips look.
    pub style: SlipStyle,
    /// The preset the style came from (clear, irline, ...), or custom.
    pub style_preset: String,
}

impl Default for PrinterSettings {
    fn default() -> Self {
        Self {
            connection: Connection::None,
            printer_name: String::new(),
            address: String::new(),
            paper_mm: 80,
            cut: true,
            logo: true,
            online_logos: true,
            auto_preflight: false,
            auto_departure: false,
            auto_arrival: false,
            auto_docs: None,
            api_enabled: true,
            simbrief_username: None,
            style: SlipStyle::default(),
            style_preset: "clear".into(),
        }
    }
}

impl PrinterSettings {
    pub fn layout(&self) -> PrintLayout {
        let mut l = PrintLayout::new(self.paper_mm, self.style);
        l.cut = self.cut;
        l
    }
}

/// Slips ready to print or show.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prepared {
    pub receipts: Vec<Receipt>,
    pub logo: Option<Bitmap>,
    pub cols: usize,
    pub paper_mm: u32,
    /// Printable width in dots (to draw the logo at its printed size).
    pub dots: u32,
    pub style: SlipStyle,
    /// "KLM1001 EHAM-EGLL", for messages.
    pub flight: String,
}

pub struct Printing {
    settings: Mutex<PrinterSettings>,
    path: PathBuf,
    data_dir: PathBuf,
    http: reqwest::Client,
    /// One print job at a time, so slips do not interleave.
    job: Mutex<()>,
}

impl Printing {
    pub fn load(data_dir: PathBuf, http: reqwest::Client) -> Arc<Printing> {
        let path = data_dir.join("printer.json");
        let settings = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Arc::new(Printing { settings: Mutex::new(settings), path, data_dir, http, job: Mutex::new(()) })
    }

    pub fn http(&self) -> &reqwest::Client {
        &self.http
    }

    pub async fn settings(&self) -> PrinterSettings {
        self.settings.lock().await.clone()
    }

    pub async fn save(&self, mut s: PrinterSettings) -> Result<(), String> {
        if s.paper_mm != 58 {
            s.paper_mm = 80;
        }
        // The username comes from the profile, not from the settings screen.
        let mut cur = self.settings.lock().await;
        s.simbrief_username = cur.simbrief_username.clone();
        self.write(&s)?;
        *cur = s;
        Ok(())
    }

    pub async fn set_simbrief_username(&self, username: Option<String>) -> Result<(), String> {
        let mut cur = self.settings.lock().await;
        let username = username.map(|u| u.trim().to_string()).filter(|u| !u.is_empty());
        if cur.simbrief_username == username {
            return Ok(());
        }
        cur.simbrief_username = username;
        self.write(&cur)
    }

    fn write(&self, s: &PrinterSettings) -> Result<(), String> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(&self.path, serde_json::to_vec_pretty(s).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
    }

    /// The pilot's own logos: <app data>/logos/KLM.png.
    pub fn logo_dir(&self) -> PathBuf {
        self.data_dir.join("logos")
    }

    /// Build the slips from the pilot's latest SimBrief plan.
    pub async fn prepare(&self, docs: &[DocKind]) -> Result<Prepared, String> {
        let s = self.settings().await;
        let username = s.simbrief_username.clone().ok_or("Connect SimBrief first (Settings → Connections).")?;
        let ofp = crate::simbrief::fetch_latest_ofp(&self.http, &username)
            .await
            .map_err(|e| format!("Could not reach SimBrief: {e}"))?
            .ok_or("SimBrief has no flight plan for you yet.")?;
        let dep = text(&ofp["origin"]["icao_code"]);
        let arr = text(&ofp["destination"]["icao_code"]);
        let need_dep = docs.contains(&DocKind::DepAtis);
        let need_arr = docs.contains(&DocKind::ArrAtis);

        let atis = wx::fetch_atis(&self.http, dep.as_deref().filter(|_| need_dep), arr.as_deref().filter(|_| need_arr));
        let dep_metar = async {
            match dep.as_deref().filter(|_| need_dep) {
                Some(i) => wx::fetch_metar(&self.http, i).await,
                None => None,
            }
        };
        let arr_metar = async {
            match arr.as_deref().filter(|_| need_arr) {
                Some(i) => wx::fetch_metar(&self.http, i).await,
                None => None,
            }
        };
        let logo = async {
            if s.logo {
                self.logo(&ofp, &s).await
            } else {
                None
            }
        };
        let ((dep_atis, arr_atis), dep_metar, arr_metar, logo) = tokio::join!(atis, dep_metar, arr_metar, logo);
        let wx = Weather { dep_atis: dep_atis.as_ref(), arr_atis: arr_atis.as_ref(), dep_metar: dep_metar.as_ref(), arr_metar: arr_metar.as_ref() };
        Ok(assemble(&ofp, docs, &s, logo, wx))
    }

    /// The sample flight in style on paper_mm paper, for the style preview
    /// in settings (the style there is not saved yet). Uses the KLM logo when
    /// the pilot prints logos.
    pub async fn sample(&self, docs: &[DocKind], style: SlipStyle, paper_mm: u32) -> Prepared {
        let mut s = self.settings().await;
        s.style = style;
        s.paper_mm = if paper_mm == 58 { 58 } else { 80 };
        let ofp = receipts::sample::sample_ofp();
        let logo = if s.logo { self.logo(&ofp, &s).await } else { None };
        let metar = wx::Metar { raw: "EHAM 111355Z 23012KT 9999 FEW030 SCT045 08/04 Q1013 NOSIG".into() };
        let wx = Weather { dep_metar: Some(&metar), ..Default::default() };
        assemble(&ofp, docs, &s, logo, wx)
    }

    /// Print the sample flight in the saved style.
    pub async fn print_sample(&self, docs: &[DocKind]) -> Result<(), String> {
        let s = self.settings().await;
        let prepared = self.sample(docs, s.style, s.paper_mm).await;
        let _one = self.job.lock().await;
        self.send(&escpos::encode(&prepared.receipts, s.layout(), prepared.logo.as_ref())).await
    }

    /// Print these slips; returns their titles.
    pub async fn print(&self, docs: &[DocKind]) -> Result<Prepared, String> {
        let _one = self.job.lock().await;
        let prepared = self.prepare(docs).await?;
        self.send(&escpos::encode(&prepared.receipts, self.settings().await.layout(), prepared.logo.as_ref())).await?;
        Ok(prepared)
    }

    /// A short slip to check the printer, the paper width and the logo.
    pub async fn print_test(&self) -> Result<(), String> {
        let _one = self.job.lock().await;
        let s = self.settings().await;
        let cols = s.layout().cols;
        let ruler: String = (1..=cols).map(|i| char::from(b'0' + (i % 10) as u8)).collect();
        let r = Receipt {
            kind: DocKind::Ofp,
            title: "Printer test".into(),
            lines: vec![
                Line::Big { text: "KRONOS FLIGHT".into() },
                Line::Center { text: "PRINTER TEST".into(), bold: true },
                Line::Rule,
                Line::Text { text: ruler, bold: false },
                Line::Text { text: format!("{cols} characters per line ({} mm paper)", s.paper_mm), bold: false },
                Line::Heading { text: s.style.heading_text("Heading", cols) },
                Line::Text { text: "Bold text".into(), bold: true },
                Line::Text { text: "Degree sign: 58°C".into(), bold: false },
                Line::Rule,
                Line::Center { text: "If this fits, you are ready to print.".into(), bold: false },
            ],
        };
        self.send(&escpos::encode(&[r], s.layout(), None)).await
    }

    async fn send(&self, bytes: &[u8]) -> Result<(), String> {
        let s = self.settings().await;
        match s.connection {
            Connection::None => Err("Choose your receipt printer first (Settings → Printer).".into()),
            Connection::Network => send_network(&s.address, bytes).await,
            Connection::Windows => {
                let name = s.printer_name.clone();
                let bytes = bytes.to_vec();
                tokio::task::spawn_blocking(move || winprint::print_raw(&name, "Kronos Flight", &bytes)).await.map_err(|e| e.to_string())?
            }
        }
    }

    /// The airline logo: the pilot's own file, else a cached or online one.
    async fn logo(&self, ofp: &Value, s: &PrinterSettings) -> Option<Bitmap> {
        let icao = text(&ofp["general"]["icao_airline"])?.to_ascii_uppercase();
        let (max_w, max_h) = s.layout().logo_box();
        let decode = |bytes: &[u8]| escpos::logo_from_png(bytes, max_w, max_h);
        if let Some(bytes) = read_png(&self.logo_dir(), &icao) {
            return decode(&bytes);
        }
        let cache = self.data_dir.join("logo-cache");
        if let Some(bytes) = read_png(&cache, &icao) {
            return decode(&bytes);
        }
        if !s.online_logos {
            return None;
        }
        // Not found before: try again after a week.
        let miss = cache.join(format!("{icao}.missing"));
        if std::fs::metadata(&miss).and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().unwrap_or_default() < Duration::from_secs(7 * 86_400)) {
            return None;
        }
        let iata = airlines::iata(&icao)?;
        let url = format!("https://pics.avs.io/600/240/{iata}.png");
        let bytes = async {
            let res = self.http.get(&url).timeout(Duration::from_secs(8)).send().await.ok()?;
            let png = res.headers().get("content-type").and_then(|v| v.to_str().ok()).is_some_and(|t| t.contains("png"));
            if !res.status().is_success() || !png {
                return None;
            }
            res.bytes().await.ok().map(|b| b.to_vec())
        }
        .await;
        let _ = std::fs::create_dir_all(&cache);
        match bytes.as_deref().and_then(|b| decode(b).map(|bm| (b, bm))) {
            Some((b, bm)) => {
                let _ = std::fs::write(cache.join(format!("{icao}.png")), b);
                Some(bm)
            }
            None => {
                let _ = std::fs::write(&miss, b"");
                None
            }
        }
    }
}

/// The weather for the ATIS slips.
#[derive(Default)]
struct Weather<'a> {
    dep_atis: Option<&'a wx::AtisReport>,
    arr_atis: Option<&'a wx::AtisReport>,
    dep_metar: Option<&'a wx::Metar>,
    arr_metar: Option<&'a wx::Metar>,
}

/// The slips for an OFP in the pilot's style and paper.
fn assemble(ofp: &Value, docs: &[DocKind], s: &PrinterSettings, logo: Option<Bitmap>, wx: Weather) -> Prepared {
    let layout = s.layout();
    let src = receipts::Sources {
        ofp,
        cols: layout.cols,
        style: s.style,
        now_ms: crate::now_ms(),
        dep_atis: wx.dep_atis,
        arr_atis: wx.arr_atis,
        dep_metar: wx.dep_metar,
        arr_metar: wx.arr_metar,
    };
    let airline = text(&ofp["general"]["icao_airline"]).unwrap_or_default();
    let number = text(&ofp["general"]["flight_number"]).unwrap_or_default();
    let dep = text(&ofp["origin"]["icao_code"]).unwrap_or_default();
    let arr = text(&ofp["destination"]["icao_code"]).unwrap_or_default();
    Prepared {
        receipts: receipts::build(docs, &src),
        logo,
        cols: layout.cols,
        paper_mm: s.paper_mm,
        dots: layout.dots,
        style: s.style,
        flight: format!("{airline}{number} {dep}-{arr}").trim().to_string(),
    }
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

/// <dir>/KLM.png, any letter case.
fn read_png(dir: &std::path::Path, icao: &str) -> Option<Vec<u8>> {
    let want = format!("{icao}.png").to_ascii_lowercase();
    std::fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .find(|e| e.file_name().to_string_lossy().to_ascii_lowercase() == want)
        .and_then(|e| std::fs::read(e.path()).ok())
}

async fn send_network(address: &str, bytes: &[u8]) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    let address = address.trim();
    if address.is_empty() {
        return Err("Enter the printer's network address (Settings → Printer).".into());
    }
    let target = if address.contains(':') { address.to_string() } else { format!("{address}:9100") };
    let connect = tokio::net::TcpStream::connect(&target);
    let mut sock = tokio::time::timeout(Duration::from_secs(5), connect)
        .await
        .map_err(|_| format!("The printer at {target} does not answer."))?
        .map_err(|e| format!("Could not connect to the printer at {target}: {e}"))?;
    sock.write_all(bytes).await.map_err(|e| e.to_string())?;
    sock.flush().await.map_err(|e| e.to_string())?;
    let _ = sock.shutdown().await;
    Ok(())
}

/// The moment a flight starts, as an `auto_docs` key.
pub const AUTO_START: &str = "start";

impl PrinterSettings {
    /// What prints by itself at each moment ("start" or a phase id), with the
    /// older three switches turned into the same form.
    pub fn auto_plan(&self) -> BTreeMap<String, Vec<DocKind>> {
        let parse = |ids: &Vec<String>| ids.iter().filter_map(|i| DocKind::from_id(i)).collect::<Vec<_>>();
        if let Some(map) = &self.auto_docs {
            return map.iter().map(|(k, v)| (k.clone(), parse(v))).filter(|(_, v)| !v.is_empty()).collect();
        }
        use receipts::Pack;
        let mut out = BTreeMap::new();
        if self.auto_preflight {
            out.insert(AUTO_START.to_string(), Pack::Preflight.docs().to_vec());
        }
        if self.auto_departure {
            out.insert(FlightPhase::TaxiOut.as_str().to_string(), Pack::Departure.docs().to_vec());
        }
        if self.auto_arrival {
            out.insert(FlightPhase::Descent.as_str().to_string(), Pack::Arrival.docs().to_vec());
        }
        out
    }
}

/// What to print by itself when the flight starts (`started`) or enters
/// `phase`: per moment (its key, printed once per flight) the documents. A
/// flight that starts at taxi gets the start papers first, then the taxi ones.
pub fn auto_docs(s: &PrinterSettings, started: bool, phase: FlightPhase) -> Vec<(String, Vec<DocKind>)> {
    let plan = s.auto_plan();
    let mut out = Vec::new();
    if started {
        if let Some(d) = plan.get(AUTO_START) {
            out.push((AUTO_START.to_string(), d.clone()));
        }
    }
    if let Some(d) = plan.get(phase.as_str()) {
        out.push((phase.as_str().to_string(), d.clone()));
    }
    out
}

/// Printers installed in Windows.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterList {
    pub printers: Vec<String>,
    pub default: Option<String>,
}

pub fn list_printers() -> PrinterList {
    PrinterList { printers: winprint::list(), default: winprint::default_printer() }
}

#[cfg(windows)]
mod winprint {
    use windows_sys::Win32::Graphics::Printing::*;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn from_wide(p: *const u16) -> String {
        if p.is_null() {
            return String::new();
        }
        let mut len = 0;
        while *p.add(len) != 0 {
            len += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(p, len))
    }

    pub fn list() -> Vec<String> {
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let (mut needed, mut count) = (0u32, 0u32);
        unsafe {
            EnumPrintersW(flags, std::ptr::null(), 4, std::ptr::null_mut(), 0, &mut needed, &mut count);
            if needed == 0 {
                return Vec::new();
            }
            // u64 storage keeps the structs aligned.
            let mut buf = vec![0u64; (needed as usize).div_ceil(8)];
            if EnumPrintersW(flags, std::ptr::null(), 4, buf.as_mut_ptr() as *mut u8, needed, &mut needed, &mut count) == 0 {
                return Vec::new();
            }
            let infos = std::slice::from_raw_parts(buf.as_ptr() as *const PRINTER_INFO_4W, count as usize);
            let mut names: Vec<String> = infos.iter().map(|i| from_wide(i.pPrinterName)).filter(|n| !n.is_empty()).collect();
            names.sort_by_key(|n| n.to_lowercase());
            names
        }
    }

    pub fn default_printer() -> Option<String> {
        let mut len = 0u32;
        unsafe {
            GetDefaultPrinterW(std::ptr::null_mut(), &mut len);
            if len == 0 {
                return None;
            }
            let mut buf = vec![0u16; len as usize];
            if GetDefaultPrinterW(buf.as_mut_ptr(), &mut len) == 0 {
                return None;
            }
            Some(from_wide(buf.as_ptr())).filter(|s| !s.is_empty())
        }
    }

    /// Send bytes to the printer as they are (datatype RAW): the driver does
    /// not touch them, so the ESC/POS commands reach the printer.
    pub fn print_raw(name: &str, doc: &str, bytes: &[u8]) -> Result<(), String> {
        if name.trim().is_empty() {
            return Err("Choose your receipt printer first (Settings → Printer).".into());
        }
        let wname = wide(name);
        let mut wdoc = wide(doc);
        let mut raw = wide("RAW");
        unsafe {
            let mut h = PRINTER_HANDLE::default();
            if OpenPrinterW(wname.as_ptr(), &mut h, std::ptr::null()) == 0 {
                return Err(format!("Printer \"{name}\" was not found. Is it switched on and installed in Windows?"));
            }
            let info = DOC_INFO_1W { pDocName: wdoc.as_mut_ptr(), pOutputFile: std::ptr::null_mut(), pDatatype: raw.as_mut_ptr() };
            let result = (|| {
                if StartDocPrinterW(h, 1, &info) == 0 {
                    return Err(format!("Printer \"{name}\" refused the job."));
                }
                let ok = StartPagePrinter(h) != 0 && {
                    let mut written = 0u32;
                    WritePrinter(h, bytes.as_ptr() as *const _, bytes.len() as u32, &mut written) != 0 && written as usize == bytes.len()
                };
                EndPagePrinter(h);
                EndDocPrinter(h);
                if ok {
                    Ok(())
                } else {
                    Err(format!("Could not send the slips to \"{name}\"."))
                }
            })();
            ClosePrinter(h);
            result
        }
    }
}

#[cfg(not(windows))]
mod winprint {
    pub fn list() -> Vec<String> {
        Vec::new()
    }
    pub fn default_printer() -> Option<String> {
        None
    }
    pub fn print_raw(_name: &str, _doc: &str, _bytes: &[u8]) -> Result<(), String> {
        Err("Printing to an installed printer works on Windows; use a network printer here.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_prints_follow_the_older_switches() {
        use receipts::Pack;
        let docs = |v: Vec<(String, Vec<DocKind>)>| v.into_iter().map(|(k, d)| (k, d.to_vec())).collect::<Vec<_>>();
        let mut s = PrinterSettings::default();
        assert!(auto_docs(&s, true, FlightPhase::TaxiOut).is_empty(), "off by default");
        s.auto_departure = true;
        s.auto_arrival = true;
        assert_eq!(docs(auto_docs(&s, false, FlightPhase::TaxiOut)), [("taxi_out".to_string(), Pack::Departure.docs().to_vec())]);
        assert_eq!(docs(auto_docs(&s, false, FlightPhase::Descent)), [("descent".to_string(), Pack::Arrival.docs().to_vec())]);
        assert!(auto_docs(&s, false, FlightPhase::Cruise).is_empty());
        s.auto_preflight = true;
        assert_eq!(docs(auto_docs(&s, true, FlightPhase::Preflight)), [("start".to_string(), Pack::Preflight.docs().to_vec())]);
        // Started by taxiing: both, the start papers first.
        let both = auto_docs(&s, true, FlightPhase::TaxiOut);
        assert_eq!(both.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>(), ["start", "taxi_out"]);
    }

    #[test]
    fn auto_prints_per_phase_and_document() {
        let s: PrinterSettings = serde_json::from_str(
            r#"{"autoPreflight": true, "autoDocs": {"approach": ["arr-atis"], "climb": ["loadsheet", "nope"], "cruise": []}}"#,
        )
        .unwrap();
        // The plan replaces the older switches; unknown ids and empty phases are dropped.
        assert!(auto_docs(&s, true, FlightPhase::Preflight).is_empty());
        assert_eq!(auto_docs(&s, false, FlightPhase::Approach), [("approach".to_string(), vec![DocKind::ArrAtis])]);
        assert_eq!(auto_docs(&s, false, FlightPhase::Climb), [("climb".to_string(), vec![DocKind::Loadsheet])]);
        assert!(auto_docs(&s, false, FlightPhase::Cruise).is_empty());
    }

    #[test]
    fn settings_default_to_80mm_and_no_printer() {
        let s: PrinterSettings = serde_json::from_str("{}").unwrap();
        assert_eq!((s.paper_mm, s.connection, s.cut, s.api_enabled), (80, Connection::None, true, true));
        assert_eq!(s.layout().cols, 48);
    }

    #[tokio::test]
    async fn sends_raw_bytes_to_a_network_printer() {
        use tokio::io::AsyncReadExt;
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap().to_string();
        let got = tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut b = Vec::new();
            s.read_to_end(&mut b).await.unwrap();
            b
        });
        send_network(&addr, b"\x1b@HELLO").await.unwrap();
        assert_eq!(got.await.unwrap(), b"\x1b@HELLO");
        assert!(send_network("", b"x").await.is_err());
    }
}
