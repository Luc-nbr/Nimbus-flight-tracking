//! Joysticks, throttles, pedals and button boxes, by Windows' raw input. That
//! only listens: the simulator and other programs keep getting everything too.
//! It gives all buttons of a device, where the older ways stop at 32.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;

use super::Input;

#[derive(Debug, Clone, PartialEq, Default, Serialize)]
pub struct Device {
    /// "VID:PID", with "#2" for a second one of the same.
    pub key: String,
    pub name: String,
    pub buttons: Vec<String>,
    pub axes: Vec<String>,
    /// Where Windows has it, to send something to its lights and displays.
    #[serde(skip)]
    pub path: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// Something was plugged in or out.
    Devices(Vec<Device>),
    /// The same for what is not a joystick: MIDI and the pilot's own boards.
    Others(Vec<Device>),
    /// A board wants to know this value, now and whenever it changes.
    Ask { device: String, name: String },
    /// `first`: it was like this already when we first heard of the device.
    Button { input: Input, down: bool, first: bool },
    /// 0..1.
    Axis { input: Input, value: f64 },
}

const HATS: [&str; 4] = ["up", "right", "down", "left"];
/// A device that says nothing for this long only speaks when something changes.
const QUIET: Duration = Duration::from_millis(1500);

#[derive(Debug, Clone, PartialEq)]
enum What {
    Button(String),
    Axis { id: String, min: i64, max: i64, bits: u16 },
    /// Eight or four positions, clockwise from the top.
    Hat { id: String, min: i64, max: i64, bits: u16 },
}

/// What one number in the device's report stands for.
#[derive(Debug, Clone, PartialEq)]
struct Part {
    report: u8,
    index: u16,
    what: What,
}

/// The name of a button or axis by its place in the HID standard.
fn axis_name(page: u16, usage: u16) -> Option<&'static str> {
    Some(match (page, usage) {
        (1, 0x30) => "x",
        (1, 0x31) => "y",
        (1, 0x32) => "z",
        (1, 0x33) => "rx",
        (1, 0x34) => "ry",
        (1, 0x35) => "rz",
        (1, 0x36) => "slider",
        (1, 0x37) => "dial",
        (1, 0x38) => "wheel",
        (2, 0xB0) => "aileron",
        (2, 0xB8) => "elevator",
        (2, 0xBA) => "rudder",
        (2, 0xBB) => "throttle",
        (2, 0xBF) => "brake",
        (2, 0xC4) => "accelerator",
        (2, 0xC5) => "brake",
        (2, 0xC6) => "clutch",
        (2, 0xC8) => "steering",
        _ => return None,
    })
}

/// Gives every control its own name: the second "slider" is "slider2".
#[derive(Default)]
struct Parts {
    used: HashSet<String>,
    list: Vec<Part>,
}

impl Parts {
    fn unique(&mut self, name: &str) -> String {
        let mut id = name.to_string();
        let mut n = 2;
        while !self.used.insert(id.clone()) {
            id = if name.starts_with('b') && name[1..].parse::<u16>().is_ok() { format!("{name}-{n}") } else { format!("{name}{n}") };
            n += 1;
        }
        id
    }

    fn button(&mut self, report: u8, index: u16, usage: u16) {
        let id = self.unique(&format!("b{usage}"));
        self.list.push(Part { report, index, what: What::Button(id) });
    }

    fn value(&mut self, report: u8, index: u16, page: u16, usage: u16, min: i32, max: i32, bits: u16) {
        // Some devices write 65535 in a way that reads as -1.
        let (min, max) = if max < min { (min.max(0) as i64, (1i64 << bits.min(32)) - 1) } else { (min as i64, max as i64) };
        if max <= min {
            return;
        }
        let what = if (page, usage) == (1, 0x39) {
            What::Hat { id: self.unique("hat"), min, max, bits }
        } else if let Some(name) = axis_name(page, usage) {
            What::Axis { id: self.unique(name), min, max, bits }
        } else {
            return;
        };
        self.list.push(Part { report, index, what });
    }
}

/// The bits of a report as a number, that may be below zero.
fn signed(raw: u32, bits: u16, min: i64) -> i64 {
    let raw = raw as i64;
    if min < 0 && (1..=32).contains(&bits) && raw >= 1 << (bits - 1) { raw - (1 << bits) } else { raw }
}

/// Which of the four directions are pressed; none in the middle.
fn hat_directions(v: i64, min: i64, max: i64) -> [bool; 4] {
    if v < min || v > max {
        return [false; 4];
    }
    let positions = max - min + 1;
    // A hat with four positions counts in steps of two.
    let at = if positions <= 4 { (v - min) * 2 } else { (v - min) * 8 / positions };
    [matches!(at, 7 | 0 | 1), matches!(at, 1..=3), matches!(at, 3..=5), matches!(at, 5..=7)]
}

struct State {
    device: Device,
    parts: Vec<Part>,
    down: HashSet<String>,
    axes: HashMap<String, f64>,
    found: Instant,
    heard: HashSet<u8>,
}

impl State {
    fn new(device: Device, parts: Vec<Part>, found: Instant) -> Self {
        Self { device, parts, down: HashSet::new(), axes: HashMap::new(), found, heard: HashSet::new() }
    }

    /// A report came in: `values` are its numbers, where a button that is off is absent.
    fn report(&mut self, report: u8, values: &HashMap<u16, u32>, now: Instant) -> Vec<Event> {
        let mut now_down: Vec<(String, bool)> = Vec::new();
        let mut out = Vec::new();
        for p in self.parts.iter().filter(|p| p.report == report) {
            match &p.what {
                What::Button(id) => now_down.push((id.clone(), values.get(&p.index).is_some_and(|v| v & 0xFF != 0))),
                What::Hat { id, min, max, bits } => {
                    let v = values.get(&p.index).map(|v| signed(*v, *bits, *min));
                    let at = v.map(|v| hat_directions(v, *min, *max)).unwrap_or_default();
                    now_down.extend(HATS.iter().zip(at).map(|(d, on)| (format!("{id}-{d}"), on)));
                }
                What::Axis { id, min, max, bits } => {
                    let Some(v) = values.get(&p.index) else { continue };
                    let v = ((signed(*v, *bits, *min) - min) as f64 / (max - min) as f64).clamp(0.0, 1.0);
                    let old = self.axes.get(id);
                    if old.is_none_or(|o| (o - v).abs() > 0.0008 || ((v == 0.0 || v == 1.0) && *o != v)) {
                        self.axes.insert(id.clone(), v);
                        out.push(Event::Axis { input: Input { device: self.device.key.clone(), control: id.clone() }, value: v });
                    }
                }
            }
        }
        // The first report tells how the switches are, not that somebody moved them. But a device that was
        // silent until now speaks because of a press.
        let new = self.heard.insert(report);
        let one = now_down.iter().filter(|d| d.1).count() == 1;
        let first = new && !(one && now.duration_since(self.found) > QUIET);
        for (id, down) in now_down {
            let changed = if down { self.down.insert(id.clone()) } else { self.down.remove(&id) };
            if changed {
                out.push(Event::Button { input: Input { device: self.device.key.clone(), control: id }, down, first });
            }
        }
        out
    }
}

type Listener = Box<dyn FnMut(Event) + Send>;

/// Windows sends the input of a kind of device to one window per program, so
/// there is one listener for all of Kronos Flight, that passes everything on.
#[derive(Default)]
struct Hub {
    listeners: Vec<Listener>,
    /// How everything is now, for who comes later.
    devices: Option<Vec<Device>>,
    down: Vec<Input>,
    axes: Vec<(Input, f64)>,
}

impl Hub {
    fn join(&mut self, mut on: Listener) {
        if let Some(list) = &self.devices {
            on(Event::Devices(list.clone()));
            for input in &self.down {
                on(Event::Button { input: input.clone(), down: true, first: true });
            }
            for (input, value) in &self.axes {
                on(Event::Axis { input: input.clone(), value: *value });
            }
        }
        self.listeners.push(on);
    }

    fn tell(&mut self, e: Event) {
        match &e {
            Event::Devices(list) => {
                let there = |i: &Input| list.iter().any(|d| d.key == i.device);
                self.down.retain(there);
                self.axes.retain(|(i, _)| there(i));
                self.devices = Some(list.clone());
            }
            Event::Button { input, down, .. } => {
                self.down.retain(|i| i != input);
                if *down {
                    self.down.push(input.clone());
                }
            }
            Event::Axis { input, value } => match self.axes.iter_mut().find(|(i, _)| i == input) {
                Some(a) => a.1 = *value,
                None => self.axes.push((input.clone(), *value)),
            },
            _ => {}
        }
        for on in &mut self.listeners {
            on(e.clone());
        }
    }
}

static HUB: Mutex<Hub> = Mutex::new(Hub { listeners: Vec::new(), devices: None, down: Vec::new(), axes: Vec::new() });

/// Hear of every device and everything it does, for as long as the program
/// runs. Who comes later first gets how everything is. `on` is called on the
/// thread that listens: it must be quick. Only Windows has devices.
pub fn listen(on: impl FnMut(Event) + Send + 'static) {
    static START: std::sync::Once = std::sync::Once::new();
    HUB.lock().unwrap_or_else(|e| e.into_inner()).join(Box::new(on));
    START.call_once(|| {
        #[cfg(windows)]
        windows::listen(|e| HUB.lock().unwrap_or_else(|e| e.into_inner()).tell(e));
    });
}

#[cfg(windows)]
mod windows {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Devices::HumanInterfaceDevice::{
        HidD_GetProductString, HidP_GetButtonCaps, HidP_GetCaps, HidP_GetData, HidP_GetValueCaps, HidP_Input, HidP_MaxDataListLength, HIDP_BUTTON_CAPS, HIDP_CAPS,
        HIDP_DATA, HIDP_VALUE_CAPS,
    };
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, HWND, INVALID_HANDLE_VALUE, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::Storage::FileSystem::{CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};
    use windows_sys::Win32::UI::Input::{
        GetRawInputData, GetRawInputDeviceInfoW, GetRawInputDeviceList, RegisterRawInputDevices, HRAWINPUT, RAWINPUTDEVICE, RAWINPUTDEVICELIST, RAWINPUTHEADER,
        RIDEV_DEVNOTIFY, RIDEV_INPUTSINK, RIDI_DEVICEINFO, RIDI_DEVICENAME, RIDI_PREPARSEDDATA, RID_DEVICE_INFO, RID_INPUT, RIM_TYPEHID,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, PostMessageW, RegisterClassW, HWND_MESSAGE, MSG, WM_APP, WM_INPUT, WM_INPUT_DEVICE_CHANGE,
        WNDCLASSW,
    };

    use super::*;

    const HIDP_OK: i32 = 0x0011_0000;
    /// Our own message: look again at what is connected.
    const LOOK: u32 = WM_APP + 1;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    fn text(buf: &[u16]) -> String {
        let end = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end]).replace(char::is_control, " ").split_whitespace().collect::<Vec<_>>().join(" ")
    }

    /// The name that Windows shows for this model.
    fn oem_name(vid: u32, pid: u32) -> Option<String> {
        let key = wide(&format!("System\\CurrentControlSet\\Control\\MediaProperties\\PrivateProperties\\Joystick\\OEM\\VID_{vid:04X}&PID_{pid:04X}"));
        let value = wide("OEMName");
        [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE].into_iter().find_map(|root| {
            let mut buf = [0u16; 260];
            let mut len = (buf.len() * 2) as u32;
            // SAFETY: key and value end with a zero; buf and len describe a writable buffer.
            let rc = unsafe { RegGetValueW(root, key.as_ptr(), value.as_ptr(), RRF_RT_REG_SZ, null_mut(), buf.as_mut_ptr() as *mut c_void, &mut len) };
            (rc == 0).then(|| text(&buf)).filter(|s| !s.is_empty())
        })
    }

    /// The name that the device itself gives.
    fn product_name(path: &str) -> Option<String> {
        let path = wide(path);
        // SAFETY: path ends with a zero; opened without any access, only to ask its name, and closed again.
        unsafe {
            let h = CreateFileW(path.as_ptr(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE, null(), OPEN_EXISTING, 0, null_mut());
            if h == INVALID_HANDLE_VALUE {
                return None;
            }
            let mut buf = [0u16; 127];
            let ok = HidD_GetProductString(h, buf.as_mut_ptr() as *mut c_void, (buf.len() * 2) as u32);
            CloseHandle(h);
            ok.then(|| text(&buf)).filter(|s| !s.is_empty())
        }
    }

    /// Memory for what Windows knows about how a device writes its reports; 8-byte aligned.
    struct Known {
        state: State,
        preparsed: Vec<u64>,
        max: usize,
    }

    /// What Windows gives for a device, as raw memory.
    fn info(device: HANDLE, what: u32) -> Option<Vec<u64>> {
        let mut size = 0u32;
        // SAFETY: the first call only asks for the size (in characters for a name), the second fills a buffer that is large enough.
        unsafe {
            GetRawInputDeviceInfoW(device, what, null_mut(), &mut size);
            if size == 0 {
                return None;
            }
            let mut buf = vec![0u64; (size as usize * 2).div_ceil(8) + 1];
            let n = GetRawInputDeviceInfoW(device, what, buf.as_mut_ptr() as *mut c_void, &mut size);
            (n != u32::MAX && n != 0).then_some(buf)
        }
    }

    /// Which controls the device has.
    fn parts(preparsed: &[u64]) -> Option<Vec<Part>> {
        let pp = preparsed.as_ptr() as isize;
        let mut out = Parts::default();
        // SAFETY: preparsed is what Windows gave for this device; every array has the length that Windows asked for.
        unsafe {
            let mut caps: HIDP_CAPS = std::mem::zeroed();
            if HidP_GetCaps(pp, &mut caps) != HIDP_OK {
                return None;
            }
            let mut n = caps.NumberInputButtonCaps;
            let mut buttons = vec![HIDP_BUTTON_CAPS::default(); n as usize];
            if n > 0 && HidP_GetButtonCaps(HidP_Input, buttons.as_mut_ptr(), &mut n, pp) == HIDP_OK {
                for b in buttons.iter().take(n as usize).filter(|b| b.UsagePage == 9 && !b.IsAlias) {
                    if b.IsRange {
                        let r = b.Anonymous.Range;
                        for i in 0..=r.UsageMax.saturating_sub(r.UsageMin).min(r.DataIndexMax.saturating_sub(r.DataIndexMin)) {
                            out.button(b.ReportID, r.DataIndexMin + i, r.UsageMin + i);
                        }
                    } else {
                        out.button(b.ReportID, b.Anonymous.NotRange.DataIndex, b.Anonymous.NotRange.Usage);
                    }
                }
            }
            let mut n = caps.NumberInputValueCaps;
            let mut values = vec![std::mem::zeroed::<HIDP_VALUE_CAPS>(); n as usize];
            if n > 0 && HidP_GetValueCaps(HidP_Input, values.as_mut_ptr(), &mut n, pp) == HIDP_OK {
                // Windows gives them in the order it likes; the first slider must be the first one.
                values.truncate(n as usize);
                let index = |v: &HIDP_VALUE_CAPS| if v.IsRange { v.Anonymous.Range.DataIndexMin } else { v.Anonymous.NotRange.DataIndex };
                values.sort_by_key(index);
                for v in values.iter().filter(|v| v.IsAbsolute && !v.IsAlias) {
                    if v.IsRange {
                        let r = v.Anonymous.Range;
                        for i in 0..=r.UsageMax.saturating_sub(r.UsageMin).min(r.DataIndexMax.saturating_sub(r.DataIndexMin)) {
                            out.value(v.ReportID, r.DataIndexMin + i, v.UsagePage, r.UsageMin + i, v.LogicalMin, v.LogicalMax, v.BitSize);
                        }
                    } else {
                        out.value(v.ReportID, v.Anonymous.NotRange.DataIndex, v.UsagePage, v.Anonymous.NotRange.Usage, v.LogicalMin, v.LogicalMax, v.BitSize);
                    }
                }
            }
        }
        Some(out.list)
    }

    fn controls(parts: &[Part]) -> (Vec<String>, Vec<String>) {
        let mut buttons = Vec::new();
        let mut axes = Vec::new();
        for p in parts {
            match &p.what {
                What::Button(id) => buttons.push(id.clone()),
                What::Axis { id, .. } => axes.push(id.clone()),
                What::Hat { id, .. } => buttons.extend(HATS.iter().map(|d| format!("{id}-{d}"))),
            }
        }
        (buttons, axes)
    }

    /// Everything connected that is a joystick, gamepad or the like.
    fn look(known: &mut HashMap<usize, Known>) {
        let size = size_of::<RAWINPUTDEVICELIST>() as u32;
        let mut n = 0u32;
        // SAFETY: the first call asks how many there are; the second gets room for that many.
        let list = unsafe {
            GetRawInputDeviceList(null_mut(), &mut n, size);
            // A little more, for something that is plugged in at this very moment.
            n += 8;
            let mut list = vec![RAWINPUTDEVICELIST::default(); n as usize];
            let got = GetRawInputDeviceList(list.as_mut_ptr(), &mut n, size);
            if got == u32::MAX {
                return;
            }
            list.truncate(got as usize);
            list
        };
        let mut found = Vec::new();
        for d in list.iter().filter(|d| d.dwType == RIM_TYPEHID) {
            let Some(raw) = info(d.hDevice, RIDI_DEVICEINFO) else { continue };
            // SAFETY: Windows filled this buffer with a RID_DEVICE_INFO; for this type its hid part is valid.
            let hid = unsafe { (*(raw.as_ptr() as *const RID_DEVICE_INFO)).Anonymous.hid };
            if hid.usUsagePage != 1 || !matches!(hid.usUsage, 4 | 5 | 8) {
                continue;
            }
            let Some(path) = info(d.hDevice, RIDI_DEVICENAME) else { continue };
            // SAFETY: the buffer holds characters of two bytes, as many as fit in it.
            let path = text(unsafe { std::slice::from_raw_parts(path.as_ptr() as *const u16, path.len() * 4) });
            found.push((path, d.hDevice, hid.dwVendorId, hid.dwProductId));
        }
        // The same order every time, so that two of the same keep their numbers.
        found.sort_by(|a, b| a.0.cmp(&b.0));
        let mut old = std::mem::take(known);
        let mut count: HashMap<String, usize> = HashMap::new();
        for (path, handle, vid, pid) in found {
            let base = format!("{vid:04X}:{pid:04X}");
            let n = count.entry(base.clone()).or_default();
            *n += 1;
            let key = if *n == 1 { base } else { format!("{base}#{n}") };
            if let Some(mut k) = old.remove(&(handle as usize)) {
                k.state.device.key = key;
                known.insert(handle as usize, k);
                continue;
            }
            let Some(preparsed) = info(handle, RIDI_PREPARSEDDATA) else { continue };
            let Some(parts) = parts(&preparsed).filter(|p| !p.is_empty()) else { continue };
            let (buttons, axes) = controls(&parts);
            let name = oem_name(vid, pid).or_else(|| product_name(&path)).unwrap_or_else(|| "Controller".into());
            // SAFETY: preparsed belongs to this device.
            let max = unsafe { HidP_MaxDataListLength(HidP_Input, preparsed.as_ptr() as isize) } as usize;
            let state = State::new(Device { key, name, buttons, axes, path }, parts, Instant::now());
            known.insert(handle as usize, Known { state, preparsed, max });
        }
    }

    fn devices(known: &HashMap<usize, Known>) -> Vec<Device> {
        let mut all: Vec<Device> = known.values().map(|k| k.state.device.clone()).collect();
        all.sort_by(|a, b| (&a.name, &a.key).cmp(&(&b.name, &b.key)));
        all
    }

    /// One message of a device: the reports in it.
    fn read(handle: HRAWINPUT, buf: &mut Vec<u64>, known: &mut HashMap<usize, Known>, on: &mut impl FnMut(Event)) {
        let header = size_of::<RAWINPUTHEADER>();
        let mut size = 0u32;
        // SAFETY: the first call asks for the size, the second gets a buffer at least that large.
        unsafe {
            GetRawInputData(handle, RID_INPUT, null_mut(), &mut size, header as u32);
            buf.resize((size as usize).div_ceil(8).max(1), 0);
            if GetRawInputData(handle, RID_INPUT, buf.as_mut_ptr() as *mut c_void, &mut size, header as u32) != size || (size as usize) < header + 8 {
                return;
            }
        }
        // SAFETY: the buffer starts with a header, and holds `size` bytes.
        let (head, bytes) = unsafe { (&*(buf.as_ptr() as *const RAWINPUTHEADER), std::slice::from_raw_parts_mut(buf.as_ptr() as *mut u8, size as usize)) };
        if head.dwType != RIM_TYPEHID {
            return;
        }
        let Some(k) = known.get_mut(&(head.hDevice as usize)) else { return };
        let number = |at: usize| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
        let (each, count) = (number(header), number(header + 4));
        if each == 0 {
            return;
        }
        for report in bytes[header + 8..].chunks_exact_mut(each).take(count) {
            let mut data = vec![HIDP_DATA::default(); k.max.max(1)];
            let mut n = data.len() as u32;
            // SAFETY: preparsed belongs to this device; data and report have the lengths that are passed.
            let ok = unsafe { HidP_GetData(HidP_Input, data.as_mut_ptr(), &mut n, k.preparsed.as_ptr() as isize, report.as_mut_ptr(), each as u32) };
            if ok != HIDP_OK {
                continue;
            }
            // SAFETY: both members start at the same place, and all bytes were set (to zero at first).
            let values = data.iter().take(n as usize).map(|d| (d.DataIndex, unsafe { d.Anonymous.RawValue })).collect();
            for e in k.state.report(report[0], &values, Instant::now()) {
                on(e);
            }
        }
    }

    unsafe extern "system" fn window(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
        // SAFETY: called by Windows with a valid window; both calls take what came in.
        unsafe {
            if msg == WM_INPUT_DEVICE_CHANGE {
                PostMessageW(hwnd, LOOK, 0, 0);
                return 0;
            }
            DefWindowProcW(hwnd, msg, w, l)
        }
    }

    /// Listen for as long as the program runs, on a thread of its own.
    pub fn listen(mut on: impl FnMut(Event) + Send + 'static) {
        let run = move || {
            let name = wide("KronosFlightControls");
            // SAFETY: an ordinary hidden window of this thread, with a class and a name that outlive it.
            unsafe {
                let class = WNDCLASSW { lpfnWndProc: Some(window), hInstance: GetModuleHandleW(null()), lpszClassName: name.as_ptr(), ..std::mem::zeroed() };
                RegisterClassW(&class);
                let hwnd = CreateWindowExW(0, name.as_ptr(), name.as_ptr(), 0, 0, 0, 0, 0, HWND_MESSAGE, null_mut(), class.hInstance, null());
                if hwnd.is_null() {
                    log::error!("No window to listen to joysticks with: {}", std::io::Error::last_os_error());
                    return;
                }
                let want = [4u16, 5, 8].map(|usage| RAWINPUTDEVICE { usUsagePage: 1, usUsage: usage, dwFlags: RIDEV_INPUTSINK | RIDEV_DEVNOTIFY, hwndTarget: hwnd });
                if RegisterRawInputDevices(want.as_ptr(), want.len() as u32, size_of::<RAWINPUTDEVICE>() as u32) == 0 {
                    log::error!("Windows does not pass on the joysticks: {}", std::io::Error::last_os_error());
                    return;
                }
            }
            let mut known = HashMap::new();
            look(&mut known);
            let mut last = devices(&known);
            on(Event::Devices(last.clone()));
            let mut buf = Vec::new();
            loop {
                // SAFETY: msg is plain data that Windows fills.
                let msg = unsafe {
                    let mut msg: MSG = std::mem::zeroed();
                    if GetMessageW(&mut msg, null_mut(), 0, 0) <= 0 {
                        return;
                    }
                    msg
                };
                match msg.message {
                    WM_INPUT => read(msg.lParam as HRAWINPUT, &mut buf, &mut known, &mut on),
                    LOOK => {
                        look(&mut known);
                        let now = devices(&known);
                        if now != last {
                            last = now;
                            on(Event::Devices(last.clone()));
                        }
                    }
                    _ => {}
                }
                // SAFETY: the message that was just received; WM_INPUT must also reach the window to be cleaned up.
                unsafe { DispatchMessageW(&msg) };
            }
        };
        let _ = std::thread::Builder::new().name("controls".into()).spawn(run);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device() -> State {
        let mut p = Parts::default();
        for i in 0..3 {
            p.button(0, i, i + 1);
        }
        p.value(0, 3, 1, 0x30, 0, 1023, 10);
        p.value(0, 4, 1, 0x39, 0, 7, 4);
        p.value(0, 5, 1, 0x36, 0, 255, 8);
        p.value(0, 6, 1, 0x36, 0, 255, 8);
        State::new(Device { key: "044F:0402".into(), ..Default::default() }, p.list, Instant::now())
    }

    fn buttons(e: Vec<Event>) -> Vec<(String, bool, bool)> {
        e.into_iter().filter_map(|e| if let Event::Button { input, down, first } = e { Some((input.control, down, first)) } else { None }).collect()
    }

    #[test]
    fn who_comes_later_hears_how_it_is() {
        let heard = || {
            let list = std::sync::Arc::new(Mutex::new(Vec::new()));
            let to = list.clone();
            (list, Box::new(move |e| to.lock().unwrap().push(e)) as Listener)
        };
        let input = |device: &str, control: &str| Input { device: device.into(), control: control.into() };
        let stick = Device { key: "044F:0402".into(), ..Default::default() };
        let mut hub = Hub::default();
        let (one, on) = heard();
        hub.join(on);
        assert!(one.lock().unwrap().is_empty());
        hub.tell(Event::Devices(vec![stick.clone()]));
        for (control, down) in [("b1", true), ("b2", true), ("b1", false)] {
            hub.tell(Event::Button { input: input(&stick.key, control), down, first: false });
        }
        hub.tell(Event::Axis { input: input(&stick.key, "x"), value: 0.2 });
        hub.tell(Event::Axis { input: input(&stick.key, "x"), value: 0.4 });
        let (two, on) = heard();
        hub.join(on);
        assert_eq!(*two.lock().unwrap(), [
            Event::Devices(vec![stick.clone()]),
            Event::Button { input: input(&stick.key, "b2"), down: true, first: true },
            Event::Axis { input: input(&stick.key, "x"), value: 0.4 },
        ]);
        // Unplugged: nothing of it is left.
        hub.tell(Event::Devices(Vec::new()));
        assert_eq!((one.lock().unwrap().len(), two.lock().unwrap().len()), (7, 4));
        assert!(hub.down.is_empty() && hub.axes.is_empty());
    }

    #[test]
    fn the_first_report_is_how_it_was() {
        let mut d = device();
        let t = d.found;
        assert_eq!(buttons(d.report(0, &HashMap::from([(0, 1), (4, 8)]), t)), [("b1".to_string(), true, true)]);
        assert_eq!(buttons(d.report(0, &HashMap::from([(0, 1), (1, 1), (4, 8)]), t)), [("b2".to_string(), true, false)]);
        assert_eq!(buttons(d.report(0, &HashMap::from([(1, 1), (4, 8)]), t)), [("b1".to_string(), false, false)]);
    }

    #[test]
    fn a_silent_device_speaks_because_of_a_press() {
        let mut d = device();
        let later = d.found + Duration::from_secs(9);
        assert_eq!(buttons(d.report(0, &HashMap::from([(2, 1), (4, 8)]), later)), [("b3".to_string(), true, false)]);
    }

    #[test]
    fn another_report_of_the_same_device_releases_nothing() {
        let mut d = device();
        let t = d.found;
        d.report(0, &HashMap::from([(0, 1), (4, 8)]), t);
        assert!(d.report(2, &HashMap::new(), t).is_empty());
    }

    #[test]
    fn a_hat_is_four_buttons() {
        assert_eq!(hat_directions(0, 0, 7), [true, false, false, false]);
        assert_eq!(hat_directions(3, 0, 7), [false, true, true, false]);
        assert_eq!(hat_directions(8, 0, 7), [false; 4]);
        assert_eq!(hat_directions(0, 1, 8), [false; 4]);
        assert_eq!(hat_directions(1, 0, 3), [false, true, false, false]);
    }

    #[test]
    fn axes_go_from_nought_to_one() {
        let mut d = device();
        let t = d.found;
        let e = d.report(0, &HashMap::from([(3, 1023), (4, 8), (5, 0), (6, 51)]), t);
        let at = |c: &str| e.iter().find_map(|e| if let Event::Axis { input, value } = e { (input.control == c).then_some(*value) } else { None });
        assert_eq!((at("x"), at("slider"), at("slider2")), (Some(1.0), Some(0.0), Some(0.2)));
        assert!(d.report(0, &HashMap::from([(3, 1023), (4, 8)]), t).is_empty(), "nothing moved");
    }

    #[test]
    fn numbers_below_zero_and_65535_as_minus_one() {
        assert_eq!(signed(0xFFFF, 16, -32768), -1);
        assert_eq!(signed(0xFFFF, 16, 0), 65535);
        let mut p = Parts::default();
        p.value(0, 0, 1, 0x30, 0, -1, 16);
        assert_eq!(p.list[0].what, What::Axis { id: "x".into(), min: 0, max: 65535, bits: 16 });
    }

    /// By hand: what is connected here, and what it says in ten seconds.
    #[test]
    #[ignore]
    fn devices_on_this_pc() {
        let (tx, rx) = std::sync::mpsc::channel();
        listen(move |e| drop(tx.send(e)));
        let end = Instant::now() + Duration::from_secs(10);
        let mut shown = 0;
        while let Ok(e) = rx.recv_timeout(end.saturating_duration_since(Instant::now())) {
            match e {
                Event::Devices(list) => {
                    for d in list {
                        println!("{} {:?}: {} buttons, axes {:?}", d.key, d.name, d.buttons.len(), d.axes);
                    }
                }
                e if shown < 60 => {
                    shown += 1;
                    println!("{e:?}");
                }
                _ => {}
            }
        }
    }
}
