//! Keys of the keyboard, by the names that the browser gives them ("KeyG",
//! "ArrowUp"): the place on the keyboard, whatever the layout is.

/// Scan code (0xE0xx for the extended ones) and Windows' own number for a key.
fn code(name: &str) -> Option<(u16, u16)> {
    const LETTERS: [(char, u16); 26] = [
        ('A', 0x1E), ('B', 0x30), ('C', 0x2E), ('D', 0x20), ('E', 0x12), ('F', 0x21), ('G', 0x22), ('H', 0x23), ('I', 0x17),
        ('J', 0x24), ('K', 0x25), ('L', 0x26), ('M', 0x32), ('N', 0x31), ('O', 0x18), ('P', 0x19), ('Q', 0x10), ('R', 0x13),
        ('S', 0x1F), ('T', 0x14), ('U', 0x16), ('V', 0x2F), ('W', 0x11), ('X', 0x2D), ('Y', 0x15), ('Z', 0x2C),
    ];
    if let Some(c) = name.strip_prefix("Key") {
        // Which letter is there depends on the layout, so Windows is asked for the number.
        return LETTERS.iter().find(|(l, _)| c.len() == 1 && c.starts_with(*l)).map(|(_, s)| (*s, 0));
    }
    if let Some(d) = name.strip_prefix("Digit").and_then(|d| d.parse::<u16>().ok()).filter(|d| *d < 10) {
        return Some((if d == 0 { 0x0B } else { d + 1 }, 0));
    }
    if let Some(n) = name.strip_prefix('F').and_then(|n| n.parse::<u16>().ok()).filter(|n| (1..=24).contains(n)) {
        let scan = match n {
            1..=10 => 0x3A + n,
            11 | 12 => 0x57 + n - 11,
            13..=23 => 0x64 + n - 13,
            _ => 0x76,
        };
        return Some((scan, 0x6F + n));
    }
    Some(match name {
        "Escape" => (0x01, 0x1B),
        "Minus" => (0x0C, 0),
        "Equal" => (0x0D, 0),
        "Backspace" => (0x0E, 0x08),
        "Tab" => (0x0F, 0x09),
        "BracketLeft" => (0x1A, 0),
        "BracketRight" => (0x1B, 0),
        "Enter" => (0x1C, 0x0D),
        "Semicolon" => (0x27, 0),
        "Quote" => (0x28, 0),
        "Backquote" => (0x29, 0),
        "Backslash" => (0x2B, 0),
        "Comma" => (0x33, 0),
        "Period" => (0x34, 0),
        "Slash" => (0x35, 0),
        "IntlBackslash" => (0x56, 0),
        "Space" => (0x39, 0x20),
        "CapsLock" => (0x3A, 0x14),
        "ScrollLock" => (0x46, 0x91),
        "Numpad0" => (0x52, 0x60),
        "Numpad1" => (0x4F, 0x61),
        "Numpad2" => (0x50, 0x62),
        "Numpad3" => (0x51, 0x63),
        "Numpad4" => (0x4B, 0x64),
        "Numpad5" => (0x4C, 0x65),
        "Numpad6" => (0x4D, 0x66),
        "Numpad7" => (0x47, 0x67),
        "Numpad8" => (0x48, 0x68),
        "Numpad9" => (0x49, 0x69),
        "NumpadMultiply" => (0x37, 0x6A),
        "NumpadAdd" => (0x4E, 0x6B),
        "NumpadSubtract" => (0x4A, 0x6D),
        "NumpadDecimal" => (0x53, 0x6E),
        "NumpadDivide" => (0xE035, 0x6F),
        "NumpadEnter" => (0xE01C, 0x0D),
        "Home" => (0xE047, 0x24),
        "ArrowUp" => (0xE048, 0x26),
        "PageUp" => (0xE049, 0x21),
        "ArrowLeft" => (0xE04B, 0x25),
        "ArrowRight" => (0xE04D, 0x27),
        "End" => (0xE04F, 0x23),
        "ArrowDown" => (0xE050, 0x28),
        "PageDown" => (0xE051, 0x22),
        "Insert" => (0xE052, 0x2D),
        "Delete" => (0xE053, 0x2E),
        "Ctrl" => (0x1D, 0x11),
        "Shift" => (0x2A, 0x10),
        "Alt" => (0x38, 0x12),
        _ => return None,
    })
}

/// A key with the ones held with it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Combo {
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
    pub key: String,
}

impl Combo {
    /// "Ctrl+Shift+KeyG"; none when there is no such key.
    pub fn parse(text: &str) -> Option<Self> {
        let mut c = Combo { ctrl: false, shift: false, alt: false, key: String::new() };
        let mut parts = text.split('+').map(str::trim).peekable();
        while let Some(p) = parts.next() {
            if parts.peek().is_none() {
                code(p)?;
                c.key = p.to_string();
                return Some(c);
            }
            match p {
                "Ctrl" => c.ctrl = true,
                "Shift" => c.shift = true,
                "Alt" => c.alt = true,
                _ => return None,
            }
        }
        None
    }

    fn all(&self) -> impl Iterator<Item = &str> {
        [(self.ctrl, "Ctrl"), (self.shift, "Shift"), (self.alt, "Alt")].into_iter().filter(|(on, _)| *on).map(|(_, n)| n).chain([self.key.as_str()])
    }
}

#[cfg(windows)]
mod windows {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE,
        MAPVK_VSC_TO_VK_EX,
    };

    use super::{code, Combo};

    fn is_down(name: &str) -> bool {
        let Some((scan, vk)) = code(name) else { return false };
        // SAFETY: both calls only take numbers.
        unsafe {
            let vk = if vk != 0 { vk as u32 } else { MapVirtualKeyW(scan as u32, MAPVK_VSC_TO_VK_EX) };
            vk != 0 && GetAsyncKeyState(vk as i32) < 0
        }
    }

    impl Combo {
        /// The key itself is down, whatever is held with it.
        pub fn key_down(&self) -> bool {
            is_down(&self.key)
        }

        /// Exactly the right keys are held with it, so Ctrl+G is not also G.
        pub fn held_with(&self) -> bool {
            is_down("Ctrl") == self.ctrl && is_down("Shift") == self.shift && is_down("Alt") == self.alt
        }

        /// Press or let go of the keys, for the program in front.
        pub fn send(&self, down: bool) -> bool {
            let mut keys: Vec<u16> = self.all().filter_map(|n| code(n).map(|c| c.0)).collect();
            if !down {
                keys.reverse();
            }
            let list: Vec<INPUT> = keys
                .into_iter()
                .map(|scan| {
                    let mut flags = KEYEVENTF_SCANCODE;
                    if scan > 0xFF {
                        flags |= KEYEVENTF_EXTENDEDKEY;
                    }
                    if !down {
                        flags |= KEYEVENTF_KEYUP;
                    }
                    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: 0, wScan: scan & 0xFF, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
                })
                .collect();
            // SAFETY: list is a valid array of the length and element size passed.
            let sent = unsafe { SendInput(list.len() as u32, list.as_ptr(), size_of::<INPUT>() as i32) };
            sent as usize == list.len()
        }
    }
}

#[cfg(not(windows))]
impl Combo {
    pub fn key_down(&self) -> bool {
        false
    }
    pub fn held_with(&self) -> bool {
        false
    }
    pub fn send(&self, _down: bool) -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn combinations() {
        let c = Combo::parse("Ctrl+Shift+KeyG").unwrap();
        assert_eq!((c.ctrl, c.shift, c.alt, c.key.as_str()), (true, true, false, "KeyG"));
        assert_eq!(c.all().collect::<Vec<_>>(), ["Ctrl", "Shift", "KeyG"]);
        assert!(Combo::parse("KeyGG").is_none());
        assert!(Combo::parse("Meta+KeyG").is_none());
        assert!(Combo::parse("").is_none());
    }

    #[test]
    fn places_on_the_keyboard() {
        assert_eq!(code("Digit1").unwrap().0, 0x02);
        assert_eq!(code("Digit0").unwrap().0, 0x0B);
        assert_eq!(code("F10"), Some((0x44, 0x79)));
        assert_eq!(code("F12"), Some((0x58, 0x7B)));
        assert_eq!(code("F13"), Some((0x64, 0x7C)));
        assert_eq!(code("F24"), Some((0x76, 0x87)));
        assert_eq!(code("ArrowUp").unwrap().0, 0xE048);
    }
}
