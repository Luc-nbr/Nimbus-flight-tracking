//! Other things with buttons: MIDI controllers, and the pilot's own Arduino on
//! a serial port. Each becomes a device like any joystick.
//!
//! A board sends lines of text and gets lines back:
//!
//! ```text
//! KRONOS My panel      its name, once at the start
//! B3 1                 button 3 goes down (0: up)
//! A1 512               knob 1 is at 512 of 1023
//! ASK altitude         keep telling the altitude, as "altitude=3500"
//! ```

use std::collections::{BTreeSet, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};

use super::devices::{Device, Event};
use super::Input;

pub type Tell = Arc<dyn Fn(Event) + Send + Sync>;

/// One device that is found out about as it speaks.
struct Spoken {
    device: Device,
    down: BTreeSet<String>,
}

impl Spoken {
    fn new(key: String, name: String) -> Self {
        Self { device: Device { key, name, ..Default::default() }, down: BTreeSet::new() }
    }

    fn input(&self, control: &str) -> Input {
        Input { device: self.device.key.clone(), control: control.into() }
    }

    /// True when it was not known yet.
    fn learn(&mut self, control: &str, axis: bool) -> bool {
        let list = if axis { &mut self.device.axes } else { &mut self.device.buttons };
        let new = !list.iter().any(|c| c == control);
        if new {
            list.push(control.to_string());
        }
        new
    }

    fn button(&mut self, control: &str, down: bool) -> Option<Event> {
        let changed = if down { self.down.insert(control.into()) } else { self.down.remove(control) };
        changed.then(|| Event::Button { input: self.input(control), down, first: false })
    }
}

/// What a line of a board means.
#[derive(Debug, Clone, PartialEq)]
enum Line {
    Name(String),
    Button(String, bool),
    Axis(String, f64),
    Ask(String),
}

fn line(text: &str) -> Option<Line> {
    let (word, rest) = text.trim().split_once(' ')?;
    let rest = rest.trim();
    let number = |w: &str| w[1..].parse::<u16>().ok();
    match word.chars().next()? {
        _ if word == "KRONOS" => Some(Line::Name(rest.chars().filter(|c| !c.is_control()).take(40).collect())),
        _ if word == "ASK" => Some(Line::Ask(rest.chars().take(200).collect())),
        'B' => Some(Line::Button(format!("b{}", number(word)?), rest != "0")),
        'A' => Some(Line::Axis(format!("a{}", number(word)?), (rest.parse::<f64>().ok().filter(|v| v.is_finite())? / 1023.0).clamp(0.0, 1.0))),
        _ => None,
    }
}

/// A message of a MIDI controller becomes a button, a lever, or a dial that has no end.
#[derive(Default)]
struct Midi {
    last: HashMap<u16, u8>,
    dials: BTreeSet<u16>,
}

#[derive(Debug, PartialEq)]
enum Heard {
    Button(String, bool),
    /// One click: down and up at once.
    Click(String),
    Axis(String, f64),
}

impl Midi {
    fn message(&mut self, data: u32) -> Option<Heard> {
        let [status, a, b, _] = data.to_le_bytes();
        let channel = (status & 0x0F) + 1;
        let (a, b) = (a & 0x7F, b & 0x7F);
        match status >> 4 {
            0x9 => Some(Heard::Button(format!("n{channel}-{a}"), b > 0)),
            0x8 => Some(Heard::Button(format!("n{channel}-{a}"), false)),
            0xE => Some(Heard::Axis(format!("bend{channel}"), ((b as f64) * 128.0 + a as f64) / 16383.0)),
            0xB => {
                let id = (channel as u16) << 8 | a as u16;
                // A knob never says the same twice; a dial without an end says "one further" every time.
                let same = self.last.insert(id, b) == Some(b);
                if same && matches!(b, 1..=7 | 57..=63 | 65..=71 | 121..=127) {
                    self.dials.insert(id);
                }
                if self.dials.contains(&id) {
                    let up = matches!(b, 1..=56 | 65..=71);
                    return Some(Heard::Click(format!("cc{channel}-{a}-{}", if up { "up" } else { "down" })));
                }
                Some(Heard::Axis(format!("cc{channel}-{a}"), b as f64 / 127.0))
            }
            _ => None,
        }
    }
}

/// One serial port that is open.
struct Board {
    stop: Arc<AtomicBool>,
    out: mpsc::Sender<String>,
}

/// Everything that is listened to besides the joysticks.
pub struct Ports {
    tell: Tell,
    boards: HashMap<String, Board>,
    known: Arc<Mutex<HashMap<String, Device>>>,
    #[cfg(windows)]
    midi: Vec<system::MidiIn>,
}

impl Ports {
    pub fn new(tell: Tell) -> Self {
        Self {
            tell,
            boards: HashMap::new(),
            known: Default::default(),
            #[cfg(windows)]
            midi: Vec::new(),
        }
    }

    /// Listen to these, and stop with the rest.
    pub fn set(&mut self, midi: bool, boards: &[String]) {
        let gone: Vec<String> = self.boards.keys().filter(|p| !boards.contains(p)).cloned().collect();
        for p in gone {
            if let Some(b) = self.boards.remove(&p) {
                b.stop.store(true, Ordering::Relaxed);
            }
        }
        for port in boards {
            if !self.boards.contains_key(port) {
                self.boards.insert(port.clone(), self.board(port.clone()));
            }
        }
        self.midi(midi);
    }

    /// A line for a board, when it is there.
    pub fn send(&self, device: &str, text: String) {
        if let Some(b) = self.boards.get(device) {
            let _ = b.out.send(text);
        }
    }

    fn show(known: &Mutex<HashMap<String, Device>>, tell: &Tell, key: &str, device: Option<&Device>) {
        let mut k = known.lock().unwrap_or_else(|e| e.into_inner());
        match device {
            Some(d) => drop(k.insert(key.into(), d.clone())),
            None => drop(k.remove(key)),
        }
        let mut all: Vec<Device> = k.values().cloned().collect();
        all.sort_by(|a, b| (&a.name, &a.key).cmp(&(&b.name, &b.key)));
        tell(Event::Others(all));
    }

    #[cfg(not(windows))]
    fn midi(&mut self, _: bool) {}

    #[cfg(windows)]
    fn midi(&mut self, on: bool) {
        if !on {
            for m in self.midi.drain(..) {
                Self::show(&self.known, &self.tell, &m.key, None);
            }
            return;
        }
        if !self.midi.is_empty() {
            return;
        }
        for (i, name) in system::midi_names().into_iter().enumerate() {
            let key = format!("midi:{name}");
            if self.midi.iter().any(|m| m.key == key) {
                continue;
            }
            let (known, tell) = (self.known.clone(), self.tell.clone());
            let mut spoken = Spoken::new(key.clone(), name);
            let mut midi = Midi::default();
            let device = spoken.device.clone();
            let shown = key.clone();
            let on = move |data: u32| {
                let Some(h) = midi.message(data) else { return };
                let (id, axis) = match &h {
                    Heard::Button(id, _) | Heard::Click(id) => (id.clone(), false),
                    Heard::Axis(id, _) => (id.clone(), true),
                };
                if spoken.learn(&id, axis) {
                    Self::show(&known, &tell, &shown, Some(&spoken.device));
                }
                match h {
                    Heard::Button(id, down) => spoken.button(&id, down).into_iter().for_each(|e| tell(e)),
                    Heard::Click(id) => [true, false].into_iter().filter_map(|d| spoken.button(&id, d)).for_each(|e| tell(e)),
                    Heard::Axis(id, value) => tell(Event::Axis { input: spoken.input(&id), value }),
                }
            };
            if let Some(m) = system::MidiIn::open(i as u32, key.clone(), Box::new(on)) {
                Self::show(&self.known, &self.tell, &key, Some(&device));
                self.midi.push(m);
            }
        }
    }

    /// Reads one port for as long as it is wanted, also when it is plugged in later.
    fn board(&self, port: String) -> Board {
        let stop = Arc::new(AtomicBool::new(false));
        let (out, lines) = mpsc::channel::<String>();
        let (tell, known, stopped) = (self.tell.clone(), self.known.clone(), stop.clone());
        let run = move || {
            while !stopped.load(Ordering::Relaxed) {
                if let Some(mut serial) = system::Serial::open(&port) {
                    let mut b = Spoken::new(port.clone(), format!("Board on {port}"));
                    let mut buffer: Vec<u8> = Vec::new();
                    Self::show(&known, &tell, &port, Some(&b.device));
                    // What was asked before the board was there is old.
                    while lines.try_recv().is_ok() {}
                    while !stopped.load(Ordering::Relaxed) {
                        let Some(new) = serial.read() else { break };
                        buffer.extend(new);
                        while let Some(end) = buffer.iter().position(|c| *c == b'\n') {
                            let text: Vec<u8> = buffer.drain(..=end).collect();
                            match line(&String::from_utf8_lossy(&text)) {
                                Some(Line::Name(n)) if !n.is_empty() => {
                                    b.device.name = n;
                                    Self::show(&known, &tell, &port, Some(&b.device));
                                }
                                Some(Line::Button(id, down)) => {
                                    if b.learn(&id, false) {
                                        Self::show(&known, &tell, &port, Some(&b.device));
                                    }
                                    b.button(&id, down).into_iter().for_each(|e| tell(e));
                                }
                                Some(Line::Axis(id, value)) => {
                                    if b.learn(&id, true) {
                                        Self::show(&known, &tell, &port, Some(&b.device));
                                    }
                                    tell(Event::Axis { input: b.input(&id), value });
                                }
                                Some(Line::Ask(name)) => tell(Event::Ask { device: port.clone(), name }),
                                _ => {}
                            }
                        }
                        // Something that is not a line of text.
                        if buffer.len() > 1000 {
                            buffer.clear();
                        }
                        let text: String = lines.try_iter().map(|l| l + "\n").collect();
                        if !text.is_empty() && !serial.write(text.as_bytes()) {
                            break;
                        }
                    }
                    Self::show(&known, &tell, &port, None);
                }
                for _ in 0..20 {
                    if stopped.load(Ordering::Relaxed) {
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
            }
        };
        let _ = std::thread::Builder::new().name("kronos-board".into()).spawn(run);
        Board { stop, out }
    }
}

impl Drop for Ports {
    fn drop(&mut self) {
        self.boards.values().for_each(|b| b.stop.store(true, Ordering::Relaxed));
    }
}

/// The serial ports of this computer.
pub fn serial_ports() -> Vec<String> {
    system::serial_ports()
}

#[cfg(not(windows))]
mod system {
    pub struct Serial;

    impl Serial {
        pub fn open(_: &str) -> Option<Self> {
            None
        }
        pub fn read(&mut self) -> Option<Vec<u8>> {
            None
        }
        pub fn write(&mut self, _: &[u8]) -> bool {
            false
        }
    }

    pub fn serial_ports() -> Vec<String> {
        Vec::new()
    }
}

#[cfg(windows)]
mod system {
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Devices::Communication::{GetCommState, SetCommState, SetCommTimeouts, COMMTIMEOUTS, DCB};
    use windows_sys::Win32::Foundation::{CloseHandle, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Media::Audio::{midiInClose, midiInGetDevCapsW, midiInGetNumDevs, midiInOpen, midiInReset, midiInStart, CALLBACK_FUNCTION, HMIDIIN, MIDIINCAPSW};
    use windows_sys::Win32::Storage::FileSystem::{CreateFileW, ReadFile, WriteFile, OPEN_EXISTING};
    use windows_sys::Win32::System::Registry::{RegCloseKey, RegEnumValueW, RegOpenKeyExW, HKEY_LOCAL_MACHINE, KEY_READ};

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    fn text(buf: &[u16]) -> String {
        String::from_utf16_lossy(&buf[..buf.iter().position(|c| *c == 0).unwrap_or(buf.len())])
    }

    pub struct Serial(HANDLE);

    // SAFETY: the handle is only used by the thread that opened it.
    unsafe impl Send for Serial {}

    impl Serial {
        pub fn open(port: &str) -> Option<Self> {
            let path = wide(&format!(r"\\.\{port}"));
            // SAFETY: path ends with a zero, and the structures are filled before Windows gets them.
            unsafe {
                let h = CreateFileW(path.as_ptr(), GENERIC_READ | GENERIC_WRITE, 0, null(), OPEN_EXISTING, 0, null_mut());
                if h == INVALID_HANDLE_VALUE {
                    return None;
                }
                let me = Self(h);
                let mut dcb: DCB = std::mem::zeroed();
                dcb.DCBlength = size_of::<DCB>() as u32;
                if GetCommState(h, &mut dcb) == 0 {
                    return None;
                }
                (dcb.BaudRate, dcb.ByteSize, dcb.Parity, dcb.StopBits) = (115_200, 8, 0, 0);
                // Binary, with the two lines on that tell the board that somebody listens.
                dcb._bitfield = 0x1 | 0x10 | 0x1000;
                // A read waits at most this long, so that something can be sent in between.
                let wait = COMMTIMEOUTS { ReadIntervalTimeout: 5, ReadTotalTimeoutMultiplier: 0, ReadTotalTimeoutConstant: 20, WriteTotalTimeoutMultiplier: 1, WriteTotalTimeoutConstant: 200 };
                (SetCommState(h, &dcb) != 0 && SetCommTimeouts(h, &wait) != 0).then_some(me)
            }
        }

        /// What came in, perhaps nothing; None when the board is gone.
        pub fn read(&mut self) -> Option<Vec<u8>> {
            let mut buf = vec![0u8; 512];
            let mut n = 0;
            // SAFETY: the buffer is as long as is said.
            let ok = unsafe { ReadFile(self.0, buf.as_mut_ptr(), buf.len() as u32, &mut n, null_mut()) };
            buf.truncate(n as usize);
            (ok != 0).then_some(buf)
        }

        pub fn write(&mut self, bytes: &[u8]) -> bool {
            let mut n = 0;
            // SAFETY: the buffer is as long as is said.
            unsafe { WriteFile(self.0, bytes.as_ptr(), bytes.len() as u32, &mut n, null_mut()) != 0 }
        }
    }

    impl Drop for Serial {
        fn drop(&mut self) {
            // SAFETY: opened by us, and closed once.
            unsafe { CloseHandle(self.0) };
        }
    }

    pub fn serial_ports() -> Vec<String> {
        let path = wide("HARDWARE\\DEVICEMAP\\SERIALCOMM");
        let mut out = Vec::new();
        // SAFETY: both buffers have the lengths that are passed, and the key is closed again.
        unsafe {
            let mut key = null_mut();
            if RegOpenKeyExW(HKEY_LOCAL_MACHINE, path.as_ptr(), 0, KEY_READ, &mut key) != 0 {
                return out;
            }
            for i in 0..256 {
                let (mut name, mut value) = ([0u16; 260], [0u16; 64]);
                let (mut n, mut v) = (name.len() as u32, (value.len() * 2) as u32);
                if RegEnumValueW(key, i, name.as_mut_ptr(), &mut n, null(), null_mut(), value.as_mut_ptr() as *mut u8, &mut v) != 0 {
                    break;
                }
                out.push(text(&value));
            }
            RegCloseKey(key);
        }
        out.sort_by_key(|p| p.trim_start_matches("COM").parse::<u16>().unwrap_or(u16::MAX));
        out.dedup();
        out
    }

    pub fn midi_names() -> Vec<String> {
        // SAFETY: the structure is as large as is said.
        unsafe {
            (0..midiInGetNumDevs())
                .map(|i| {
                    let mut caps: MIDIINCAPSW = std::mem::zeroed();
                    midiInGetDevCapsW(i as usize, &mut caps, size_of::<MIDIINCAPSW>() as u32);
                    let name = caps.szPname;
                    text(&name)
                })
                .collect()
        }
    }

    type On = Box<dyn FnMut(u32) + Send>;

    pub struct MidiIn {
        pub key: String,
        handle: HMIDIIN,
        on: *mut std::sync::Mutex<On>,
    }

    // SAFETY: Windows allows these calls from any thread, and what `on` points to is behind a lock.
    unsafe impl Send for MidiIn {}

    unsafe extern "system" fn heard(_: HMIDIIN, message: u32, on: usize, data: usize, _: usize) {
        const DATA: u32 = 0x3C3;
        if message == DATA {
            // SAFETY: `on` is what was passed when the port was opened, and lives until after it is closed.
            let on = unsafe { &*(on as *const std::sync::Mutex<On>) };
            (on.lock().unwrap_or_else(|e| e.into_inner()))(data as u32);
        }
    }

    impl MidiIn {
        pub fn open(i: u32, key: String, on: On) -> Option<Self> {
            let on = Box::into_raw(Box::new(std::sync::Mutex::new(on)));
            let mut handle: HMIDIIN = unsafe { std::mem::zeroed() };
            // SAFETY: the callback has the form that CALLBACK_FUNCTION asks for.
            unsafe {
                if midiInOpen(&mut handle, i, heard as *const () as usize, on as usize, CALLBACK_FUNCTION) != 0 {
                    drop(Box::from_raw(on));
                    return None;
                }
                midiInStart(handle);
            }
            Some(Self { key, handle, on })
        }
    }

    impl Drop for MidiIn {
        fn drop(&mut self) {
            // SAFETY: after closing, Windows no longer calls us, so what it pointed to can go.
            unsafe {
                midiInReset(self.handle);
                midiInClose(self.handle);
                drop(Box::from_raw(self.on));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_of_a_board() {
        assert_eq!(line("KRONOS My panel\r\n"), Some(Line::Name("My panel".into())));
        assert_eq!(line("B12 1"), Some(Line::Button("b12".into(), true)));
        assert_eq!(line("B12 0"), Some(Line::Button("b12".into(), false)));
        assert_eq!(line("A0 1023"), Some(Line::Axis("a0".into(), 1.0)));
        assert_eq!(line("ASK altitude"), Some(Line::Ask("altitude".into())));
        for wrong in ["", "B 1", "Bx 1", "A1 high", "hello", "A1 NaN", "é 1"] {
            assert_eq!(line(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn midi() {
        let mut m = Midi::default();
        let mut say = |s: u8, a: u8, b: u8| m.message(u32::from_le_bytes([s, a, b, 0]));
        assert_eq!(say(0x90, 60, 100), Some(Heard::Button("n1-60".into(), true)));
        assert_eq!(say(0x90, 60, 0), Some(Heard::Button("n1-60".into(), false)));
        assert_eq!(say(0x81, 60, 64), Some(Heard::Button("n2-60".into(), false)));
        // A knob.
        assert_eq!(say(0xB0, 7, 127), Some(Heard::Axis("cc1-7".into(), 1.0)));
        assert_eq!(say(0xB0, 7, 126), Some(Heard::Axis("cc1-7".into(), 126.0 / 127.0)));
        // A dial without an end shows itself at the second click.
        assert!(matches!(say(0xB0, 9, 1), Some(Heard::Axis(..))));
        assert_eq!(say(0xB0, 9, 1), Some(Heard::Click("cc1-9-up".into())));
        assert_eq!(say(0xB0, 9, 127), Some(Heard::Click("cc1-9-down".into())));
        assert_eq!(say(0xF8, 0, 0), None);
    }

    #[test]
    fn controls_are_learned() {
        let mut s = Spoken::new("COM4".into(), "Board".into());
        assert!(s.learn("b1", false) && !s.learn("b1", false));
        assert!(s.button("b1", true).is_some() && s.button("b1", true).is_none(), "bounce of a contact");
        assert_eq!(s.device.buttons, ["b1"]);
    }

    /// By hand: only names, opens nothing.
    #[test]
    #[ignore]
    #[cfg(windows)]
    fn ports_of_this_pc() {
        println!("{:?} {:?}", serial_ports(), system::midi_names());
    }
}
