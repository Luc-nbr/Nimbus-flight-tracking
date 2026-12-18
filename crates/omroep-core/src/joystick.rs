//! Joysticks, HOTAS and gamepads, read through WinMM (`joyGetPosEx`).
//!
//! This works while Kronos Flight is in the background (the simulator has the
//! focus) and only reads: the simulator does not notice. Every button change
//! is reported; the four directions of the hat switch (POV) count as buttons
//! 101–104. WinMM reports buttons 1–32 per device. Windows only; elsewhere no
//! devices are found.

use serde::Serialize;
use std::sync::{Arc, Mutex};

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Device {
    /// Stable key: VID:PID (plus #n when several identical devices are connected).
    pub key: String,
    pub name: String,
    pub buttons: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct ButtonEvent {
    pub device: String,
    pub name: String,
    pub button: u32,
    pub pressed: bool,
}

pub enum JoyEvent {
    /// The connected devices changed (also sent once at the start).
    Devices(Vec<Device>),
    Button(ButtonEvent),
}

/// The devices found last, for the settings screen.
#[derive(Clone, Default)]
pub struct Joysticks(Arc<Mutex<Vec<Device>>>);

impl Joysticks {
    pub fn devices(&self) -> Vec<Device> {
        self.0.lock().map(|d| d.clone()).unwrap_or_default()
    }
}

/// Hat switch in hundredths of a degree → bit mask up/right/down/left (a diagonal sets two).
pub fn pov_bits(pov: u32) -> u8 {
    if pov > 36000 {
        return 0;
    }
    let a = pov as f64 / 100.0;
    let near = |c: f64| ((a - c + 540.0) % 360.0 - 180.0).abs() <= 67.5;
    (near(0.0) as u8) | ((near(90.0) as u8) << 1) | ((near(180.0) as u8) << 2) | ((near(270.0) as u8) << 3)
}

/// Start reading in a background thread; `on_event` is called from that thread.
pub fn spawn(on_event: impl Fn(JoyEvent) + Send + 'static) -> Joysticks {
    let list = Joysticks::default();
    #[cfg(windows)]
    win::spawn(list.clone(), on_event);
    #[cfg(not(windows))]
    drop(on_event);
    list
}

#[cfg(windows)]
mod win {
    use super::{pov_bits, ButtonEvent, Device, JoyEvent, Joysticks};
    use std::time::{Duration, Instant};

    #[repr(C)]
    #[allow(non_snake_case)]
    struct JOYINFOEX {
        dwSize: u32,
        dwFlags: u32,
        dwXpos: u32,
        dwYpos: u32,
        dwZpos: u32,
        dwRpos: u32,
        dwUpos: u32,
        dwVpos: u32,
        dwButtons: u32,
        dwButtonNumber: u32,
        dwPOV: u32,
        dwReserved1: u32,
        dwReserved2: u32,
    }

    #[repr(C)]
    #[allow(non_snake_case)]
    struct JOYCAPSW {
        wMid: u16,
        wPid: u16,
        szPname: [u16; 32],
        wXmin: u32,
        wXmax: u32,
        wYmin: u32,
        wYmax: u32,
        wZmin: u32,
        wZmax: u32,
        wNumButtons: u32,
        wPeriodMin: u32,
        wPeriodMax: u32,
        wRmin: u32,
        wRmax: u32,
        wUmin: u32,
        wUmax: u32,
        wVmin: u32,
        wVmax: u32,
        wCaps: u32,
        wMaxAxes: u32,
        wNumAxes: u32,
        wMaxButtons: u32,
        szRegKey: [u16; 32],
        szOEMVxD: [u16; 260],
    }

    #[link(name = "winmm")]
    extern "system" {
        fn joyGetPosEx(id: u32, info: *mut JOYINFOEX) -> u32;
        fn joyGetDevCapsW(id: usize, caps: *mut JOYCAPSW, size: u32) -> u32;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn RegGetValueW(hkey: isize, subkey: *const u16, value: *const u16, flags: u32, kind: *mut u32, data: *mut u8, len: *mut u32) -> i32;
    }

    const JOY_RETURNPOV: u32 = 0x40;
    const JOY_RETURNBUTTONS: u32 = 0x80;
    const MAX_JOYSTICKS: u32 = 16;
    const HKEY_CURRENT_USER: isize = 0x8000_0001u32 as i32 as isize;
    const HKEY_LOCAL_MACHINE: isize = 0x8000_0002u32 as i32 as isize;
    const RRF_RT_REG_SZ: u32 = 0x2;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn from_wide(buf: &[u16]) -> String {
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end]).trim().to_string()
    }

    /// The real product name (e.g. "T.16000M") from the registry; WinMM often gives a generic one.
    fn oem_name(mid: u16, pid: u16) -> Option<String> {
        let key = wide(&format!("System\\CurrentControlSet\\Control\\MediaProperties\\PrivateProperties\\Joystick\\OEM\\VID_{mid:04X}&PID_{pid:04X}"));
        let value = wide("OEMName");
        for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            let mut buf = [0u16; 260];
            let mut len = (buf.len() * 2) as u32;
            // SAFETY: key and value are NUL-terminated; buf and len describe a writable buffer.
            let rc = unsafe { RegGetValueW(root, key.as_ptr(), value.as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr() as *mut u8, &mut len) };
            if rc == 0 {
                let s = from_wide(&buf);
                if !s.is_empty() {
                    return Some(s);
                }
            }
        }
        None
    }

    struct Slot {
        id: u32,
        dev: Device,
        buttons: u32,
        pov: u8,
    }

    fn read(id: u32) -> Option<(u32, u32)> {
        // SAFETY: JOYINFOEX is plain data; all-zero is a valid value.
        let mut info: JOYINFOEX = unsafe { std::mem::zeroed() };
        info.dwSize = std::mem::size_of::<JOYINFOEX>() as u32;
        info.dwFlags = JOY_RETURNBUTTONS | JOY_RETURNPOV;
        // SAFETY: info is a valid, sized JOYINFOEX.
        let rc = unsafe { joyGetPosEx(id, &mut info) };
        (rc == 0).then_some((info.dwButtons, info.dwPOV))
    }

    fn scan() -> Vec<Slot> {
        let mut out: Vec<Slot> = Vec::new();
        for id in 0..MAX_JOYSTICKS {
            let Some((buttons, pov)) = read(id) else { continue };
            // SAFETY: JOYCAPSW is plain data; the size passed matches the struct.
            let mut caps: JOYCAPSW = unsafe { std::mem::zeroed() };
            if unsafe { joyGetDevCapsW(id as usize, &mut caps, std::mem::size_of::<JOYCAPSW>() as u32) } != 0 {
                continue;
            }
            let base = format!("{:04X}:{:04X}", caps.wMid, caps.wPid);
            let n = out.iter().filter(|s| s.dev.key.starts_with(&base)).count();
            let key = if n == 0 { base } else { format!("{base}#{}", n + 1) };
            let name = oem_name(caps.wMid, caps.wPid).unwrap_or_else(|| from_wide(&caps.szPname));
            out.push(Slot { id, dev: Device { key, name, buttons: caps.wNumButtons }, buttons, pov: pov_bits(pov) });
        }
        out
    }

    fn publish(list: &Joysticks, slots: &[Slot], on_event: &impl Fn(JoyEvent)) {
        let devices: Vec<Device> = slots.iter().map(|s| s.dev.clone()).collect();
        if let Ok(mut l) = list.0.lock() {
            *l = devices.clone();
        }
        on_event(JoyEvent::Devices(devices));
    }

    pub fn spawn(list: Joysticks, on_event: impl Fn(JoyEvent) + Send + 'static) {
        let started = std::thread::Builder::new().name("omroep-joystick".into()).spawn(move || {
            let mut slots = scan();
            publish(&list, &slots, &on_event);
            let mut last_scan = Instant::now();
            loop {
                std::thread::sleep(Duration::from_millis(15));
                // Look for devices again (plugged in or out); not too often, this is slow.
                if last_scan.elapsed() > Duration::from_secs(3) {
                    last_scan = Instant::now();
                    let fresh = scan();
                    let keys = |v: &[Slot]| v.iter().map(|s| (s.id, s.dev.key.clone())).collect::<Vec<_>>();
                    if keys(&fresh) != keys(&slots) {
                        slots = fresh;
                        publish(&list, &slots, &on_event);
                    }
                }
                for s in slots.iter_mut() {
                    let Some((buttons, pov)) = read(s.id) else { continue };
                    let pov = pov_bits(pov);
                    let event = |button: u32, pressed: bool| JoyEvent::Button(ButtonEvent { device: s.dev.key.clone(), name: s.dev.name.clone(), button, pressed });
                    let changed = buttons ^ s.buttons;
                    for b in 0..32 {
                        if changed & (1 << b) != 0 {
                            on_event(event(b + 1, buttons & (1 << b) != 0));
                        }
                    }
                    let pchanged = pov ^ s.pov;
                    for b in 0..4u32 {
                        if pchanged & (1 << b) != 0 {
                            on_event(event(101 + b, pov & (1 << b) != 0));
                        }
                    }
                    s.buttons = buttons;
                    s.pov = pov;
                }
            }
        });
        if let Err(e) = started {
            eprintln!("omroep: could not start the joystick thread: {e}");
        }
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn list_connected_devices() {
            for s in super::scan() {
                println!("joystick {}: {} ({}, {} buttons)", s.id, s.dev.name, s.dev.key, s.dev.buttons);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn pov_directions() {
        assert_eq!(super::pov_bits(0xFFFF), 0);
        assert_eq!(super::pov_bits(0), 0b0001);
        assert_eq!(super::pov_bits(9000), 0b0010);
        assert_eq!(super::pov_bits(4500), 0b0011);
        assert_eq!(super::pov_bits(27000), 0b1000);
        assert_eq!(super::pov_bits(31500), 0b1001);
    }
}
