//! Sends messages to a panel, on a thread of its own: a panel that is slow or
//! was just unplugged never keeps a button waiting.

use std::sync::{mpsc, Arc, Mutex};

use super::winwing::Packet;

pub struct Writer {
    packets: mpsc::Sender<Vec<Packet>>,
    problem: Arc<Mutex<Option<String>>>,
}

impl Writer {
    pub fn open(path: String) -> Self {
        let (packets, rx) = mpsc::channel::<Vec<Packet>>();
        let problem = Arc::new(Mutex::new(None));
        let tell = problem.clone();
        let run = move || {
            let say = |p: Option<&str>| *tell.lock().unwrap_or_else(|e| e.into_inner()) = p.map(str::to_string);
            let Some(panel) = device::Panel::open(&path) else {
                return say(Some("Windows does not let Kronos Flight write to this panel."));
            };
            let mut count = 0u8;
            // Ends when the panel is no longer ours, after what was sent before that.
            for mut p in rx.into_iter().flatten() {
                if p[0] == 0xF0 && p[1] == 0 {
                    count = count.checked_add(1).unwrap_or(1);
                    p[2] = count;
                }
                say((!panel.write(&mut p)).then_some("The panel does not answer."));
            }
        };
        let _ = std::thread::Builder::new().name("kronos-panel".into()).spawn(run);
        Self { packets, problem }
    }

    pub fn send(&self, packets: Vec<Packet>) {
        let _ = self.packets.send(packets);
    }

    pub fn problem(&self) -> Option<String> {
        self.problem.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

#[cfg(windows)]
mod device {
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Devices::HumanInterfaceDevice::{HidD_FreePreparsedData, HidD_GetPreparsedData, HidP_GetCaps, HIDP_CAPS};
    use windows_sys::Win32::Foundation::{CloseHandle, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{CreateFileW, WriteFile, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};

    pub struct Panel {
        handle: HANDLE,
        size: usize,
    }

    impl Drop for Panel {
        fn drop(&mut self) {
            // SAFETY: opened by us, and closed once.
            unsafe { CloseHandle(self.handle) };
        }
    }

    fn open(path: &str, access: u32) -> Option<HANDLE> {
        let path: Vec<u16> = path.encode_utf16().chain([0]).collect();
        // SAFETY: path ends with a zero; others may keep using the device too.
        let h = unsafe { CreateFileW(path.as_ptr(), access, FILE_SHARE_READ | FILE_SHARE_WRITE, null(), OPEN_EXISTING, 0, null_mut()) };
        (h != INVALID_HANDLE_VALUE).then_some(h)
    }

    /// How long a message to this device is; 0 when it takes none.
    fn size(h: HANDLE) -> usize {
        // SAFETY: h is an open device; what Windows gives about it is freed again.
        unsafe {
            let mut known = 0;
            if !HidD_GetPreparsedData(h, &mut known) {
                return 0;
            }
            let mut caps: HIDP_CAPS = std::mem::zeroed();
            HidP_GetCaps(known, &mut caps);
            HidD_FreePreparsedData(known);
            caps.OutputReportByteLength as usize
        }
    }

    impl Panel {
        pub fn open(path: &str) -> Option<Self> {
            let handle = open(path, GENERIC_WRITE)?;
            let panel = Self { handle, size: size(handle) };
            (panel.size > 0).then_some(panel)
        }

        pub fn write(&self, packet: &mut Vec<u8>) -> bool {
            packet.resize(self.size, 0);
            let mut done = 0;
            // SAFETY: the buffer is as long as is said, and lives until the call returns.
            unsafe { WriteFile(self.handle, packet.as_ptr(), packet.len() as u32, &mut done, null_mut()) != 0 }
        }
    }

    /// Only asks how long messages may be; sends nothing.
    #[cfg(test)]
    pub fn ask(path: &str) -> Option<usize> {
        let h = open(path, 0)?;
        let n = size(h);
        // SAFETY: opened just above.
        unsafe { CloseHandle(h) };
        Some(n)
    }
}

#[cfg(not(windows))]
mod device {
    pub struct Panel;

    impl Panel {
        pub fn open(_: &str) -> Option<Self> {
            None
        }
        pub fn write(&self, _: &mut Vec<u8>) -> bool {
            false
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::super::super::devices::{listen, Event};

    /// By hand: which panels of this computer take messages. Sends nothing.
    #[test]
    #[ignore]
    fn panels_of_this_pc() {
        let (tx, rx) = std::sync::mpsc::channel();
        listen(move |e| {
            if let Event::Devices(d) = e {
                let _ = tx.send(d);
            }
        });
        for d in rx.recv().unwrap() {
            println!("{} {} ({} buttons, axes {:?}): {:?} bytes", d.key, d.name, d.buttons.len(), d.axes, super::device::ask(&d.path));
        }
    }
}
