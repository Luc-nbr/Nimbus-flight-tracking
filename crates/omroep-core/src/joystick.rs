//! Joystick, HOTAS and gamepad buttons for the announcements.
//!
//! The reading is done by nimbus_core (controls/devices), which only listens:
//! it works while the simulator has the focus, and the simulator does not
//! notice. Buttons have the numbers they always had here: the button of the
//! device itself, and the four directions of the hat switch are 101–104.
//!
//! This used to go through WinMM (`joyGetPosEx`). That looks for devices with
//! the old DirectInput of Windows time and again, which damages the memory of
//! the program every now and then: Kronos Flight just disappeared.

use nimbus_core::controls::devices::{self, Event};
use serde::Serialize;
use std::sync::{Arc, Mutex};

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Device {
    /// Stable key: VID:PID (plus #n when several identical devices are connected).
    pub key: String,
    pub name: String,
    pub buttons: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ButtonEvent {
    pub device: String,
    pub name: String,
    pub button: u32,
    pub pressed: bool,
}

#[derive(Clone, Debug, PartialEq)]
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

    /// What an event of a device means here, if anything.
    fn take(&self, e: Event) -> Option<JoyEvent> {
        let mut list = self.0.lock().unwrap_or_else(|e| e.into_inner());
        match e {
            Event::Devices(now) => {
                *list = now.into_iter().map(|d| Device { buttons: d.buttons.iter().filter(|b| b.starts_with('b')).count() as u32, key: d.key, name: d.name }).collect();
                Some(JoyEvent::Devices(list.clone()))
            }
            // A switch that was on already is not a press.
            Event::Button { first: true, .. } => None,
            Event::Button { input, down, .. } => {
                let button = number(&input.control)?;
                let name = list.iter().find(|d| d.key == input.device).map(|d| d.name.clone()).unwrap_or_default();
                Some(JoyEvent::Button(ButtonEvent { device: input.device, name, button, pressed: down }))
            }
            _ => None,
        }
    }
}

/// "b7" is 7; the first hat is 101 up, 102 right, 103 down and 104 left.
fn number(control: &str) -> Option<u32> {
    match control {
        "hat-up" => Some(101),
        "hat-right" => Some(102),
        "hat-down" => Some(103),
        "hat-left" => Some(104),
        _ => control.strip_prefix('b')?.parse().ok().filter(|n| (1..=100).contains(n)),
    }
}

/// Start listening; `on_event` is called from the thread that listens.
pub fn spawn(on_event: impl Fn(JoyEvent) + Send + 'static) -> Joysticks {
    let list = Joysticks::default();
    let to = list.clone();
    devices::listen(move |e| {
        if let Some(e) = to.take(e) {
            on_event(e);
        }
    });
    list
}

#[cfg(test)]
mod tests {
    use super::*;
    use nimbus_core::controls::Input;

    #[test]
    fn buttons_keep_the_numbers_they_had() {
        assert_eq!(["b1", "b32", "b57", "hat-up", "hat-right", "hat-down", "hat-left"].map(number), [1, 32, 57, 101, 102, 103, 104].map(Some));
        assert_eq!(["b101", "b3-2", "hat2-up", "x", "brake", "b"].map(number), [None; 6]);
    }

    #[test]
    fn a_press_says_which_device() {
        let j = Joysticks::default();
        let stick = devices::Device { key: "044F:0402".into(), name: "Stick".into(), buttons: ["b1", "b2", "hat-up", "hat-right"].map(String::from).to_vec(), ..Default::default() };
        let button = |control: &str, down, first| Event::Button { input: Input { device: "044F:0402".into(), control: control.into() }, down, first };
        let known = vec![Device { key: "044F:0402".into(), name: "Stick".into(), buttons: 2 }];
        assert_eq!(j.take(Event::Devices(vec![stick])), Some(JoyEvent::Devices(known.clone())));
        assert_eq!(j.devices(), known);
        assert_eq!(j.take(button("b1", true, true)), None);
        assert_eq!(j.take(button("hat-up", true, false)), Some(JoyEvent::Button(ButtonEvent { device: "044F:0402".into(), name: "Stick".into(), button: 101, pressed: true })));
    }
}
