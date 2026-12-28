//! What a press or a movement means: once, twice, long, together with another
//! button, or as the position of a lever. No hardware and no simulator here:
//! it gets the time with every call, so it can be tested.

use std::collections::{HashMap, HashSet};

use super::values::Condition;
use super::{function, Action, Binding, FunctionKind, Input, Mode, Shape, Trigger};

/// Held this long is a long press.
pub const LONG_MS: u64 = 500;
/// A second press within this time after the first makes it a double press.
pub const DOUBLE_MS: u64 = 300;
/// Held this long, a repeating function starts to go on ...
const REPEAT_AFTER_MS: u64 = 400;
/// ... and does so every so often.
const REPEAT_MS: u64 = 90;
/// A lever must really move before the simulator hears of it: else a worn one
/// would take over the moment Kronos Flight starts.
const WAKE: f64 = 0.015;
/// The smallest change worth sending.
const STEP: f64 = 0.0015;
/// Clicks of a dial this close together are a quick turn, and these a brisk one.
const QUICK_MS: u64 = 45;
const BRISK_MS: u64 = 90;
/// A lever at the edge of a zone does not go in and out all the time.
const EDGE: f64 = 0.01;

/// What must happen now.
#[derive(Debug, Clone, PartialEq)]
pub enum Do {
    /// Once.
    Tap,
    On,
    Off,
    /// A key goes down, and up again.
    Down,
    Up,
    /// The place of a lever: 0..1, or -1..1 for one that rests in the middle.
    Value(f64),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Fire {
    pub binding: String,
    pub action: Action,
    pub what: Do,
    /// Only when all of these hold.
    pub when: Vec<Condition>,
    /// More than once for a dial that turns fast.
    pub times: u8,
}

#[derive(Default)]
struct Button {
    pressed: bool,
    down: bool,
    since: u64,
    /// What this press is about, chosen when it went down.
    chosen: Vec<Binding>,
    /// Its long press has been done.
    long_done: bool,
    /// This is the second press of a double one.
    second: bool,
    /// Released once; a second press may follow until then.
    waits_until: Option<u64>,
    repeats_at: Option<u64>,
}

struct Lever {
    rest: f64,
    awake: bool,
    sent: HashMap<String, f64>,
    /// The zones that it is in, by their binding.
    inside: HashSet<String>,
}

#[derive(Default)]
pub struct Engine {
    bindings: Vec<Binding>,
    buttons: HashMap<Input, Button>,
    levers: HashMap<Input, Lever>,
}

/// The travel of a lever (0..1) as the value for the simulator: 0..1, or -1..1 with a `centre`.
pub fn shape(raw: f64, s: &Shape, centre: bool) -> f64 {
    let raw = raw.clamp(0.0, 1.0);
    let raw = if s.reverse { 1.0 - raw } else { raw };
    let room = (1.0 - 2.0 * s.ends).max(0.01);
    let v = ((raw - s.ends) / room).clamp(0.0, 1.0);
    let bend = |x: f64| if s.curve >= 0.0 { x * (1.0 - s.curve) + x.powi(3) * s.curve } else { x * (1.0 + s.curve) - x.powf(1.0 / 3.0) * s.curve };
    if !centre {
        return bend(v);
    }
    let v = v * 2.0 - 1.0;
    let dead = s.deadzone.min(0.95);
    if v.abs() <= dead {
        return 0.0;
    }
    bend((v.abs() - dead) / (1.0 - dead)).copysign(v)
}

impl Engine {
    /// Other bindings: what was going on stops, and what was held is let go.
    pub fn set(&mut self, bindings: Vec<Binding>) -> Vec<Fire> {
        let out = self.let_go();
        self.bindings = bindings;
        self.levers.clear();
        out
    }

    pub fn bindings(&self) -> &[Binding] {
        &self.bindings
    }

    /// Keys that are down go up; a press that has not ended yet no longer counts.
    pub fn let_go(&mut self) -> Vec<Fire> {
        let mut out = Vec::new();
        for b in self.buttons.values_mut() {
            if b.down {
                // Only keys: a switch that is followed stays as it is until the pilot moves it.
                out.extend(b.chosen.iter().filter(|x| matches!(x.action, Action::Keys { .. }) && holds(x, &b.chosen)).map(|x| fire(x, Do::Up)));
            }
            // A button that is physically down stays so, for the ones that work together with it.
            b.chosen.clear();
            b.waits_until = None;
            b.repeats_at = None;
        }
        out
    }

    /// Know where a button is, without doing anything: a switch that was on already.
    pub fn note(&mut self, input: &Input, down: bool) {
        let b = self.buttons.entry(input.clone()).or_default();
        b.down = down;
        b.chosen.clear();
    }

    /// Something that began with this button has not ended yet.
    pub fn under_way(&self, input: &Input) -> bool {
        self.buttons.get(input).is_some_and(|b| b.down && !b.chosen.is_empty())
    }

    /// A device was unplugged: its keys go up, and its switches stay as they are.
    pub fn forget(&mut self, device: &str) -> Vec<Fire> {
        let mut out = Vec::new();
        self.levers.retain(|i, _| i.device != device);
        self.buttons.retain(|i, b| {
            if i.device == device && b.down {
                out.extend(b.chosen.iter().filter(|x| matches!(x.action, Action::Keys { .. }) && holds(x, &b.chosen)).map(|x| fire(x, Do::Up)));
            }
            i.device != device
        });
        out
    }

    pub fn button(&mut self, input: &Input, down: bool, now: u64) -> Vec<Fire> {
        if down {
            self.press(input, now)
        } else {
            self.release(input, now)
        }
    }

    fn press(&mut self, input: &Input, now: u64) -> Vec<Fire> {
        let held = |i: &Input| self.buttons.get(i).is_some_and(|b| b.down);
        let mine: Vec<&Binding> = self.bindings.iter().filter(|b| is_at(b, input)).collect();
        // Together with a held button goes before the button by itself.
        let together: Vec<Binding> = mine.iter().filter(|b| b.with.as_ref().is_some_and(held)).map(|b| (*b).clone()).collect();
        let chosen = if together.is_empty() { mine.into_iter().filter(|b| b.with.is_none()).cloned().collect() } else { together };

        let b = self.buttons.entry(input.clone()).or_default();
        if b.down {
            return Vec::new();
        }
        let apart = now.saturating_sub(b.since);
        let second = b.waits_until.is_some_and(|t| now <= t);
        // The time for a second press ran out, but nobody looked yet: the first one counts by itself.
        let mut out = if b.waits_until.is_some() && !second { singles(&b.chosen) } else { Vec::new() };
        // The first press ever is not a quick one.
        let apart = if b.pressed { apart } else { u64::MAX };
        *b = Button { down: true, since: now, chosen, second, pressed: true, ..Default::default() };
        if second {
            out.extend(b.chosen.iter().filter(|x| x.trigger == Trigger::Double).map(|x| fire(x, Do::Tap)));
            return out;
        }
        for x in b.chosen.iter().filter(|x| x.trigger == Trigger::Press && !waits(x, &b.chosen)) {
            let times = match apart {
                0..=QUICK_MS => x.faster,
                0..=BRISK_MS => x.faster.div_ceil(2),
                _ => 1,
            };
            out.push(if holds(x, &b.chosen) { fire(x, Do::Down) } else { Fire { times: times.max(1), ..fire(x, Do::Tap) } });
            if x.repeat {
                b.repeats_at = Some(now + REPEAT_AFTER_MS);
            }
        }
        out
    }

    fn release(&mut self, input: &Input, now: u64) -> Vec<Fire> {
        let Some(b) = self.buttons.get_mut(input).filter(|b| b.down) else { return Vec::new() };
        b.down = false;
        b.repeats_at = None;
        if b.chosen.is_empty() {
            // It was on before we looked, or before something was changed: off is still off.
            let follows = |x: &&Binding| is_at(x, input) && x.with.is_none() && matches!(x.action, Action::Function { mode: Mode::Follow, .. });
            return self.bindings.iter().filter(follows).map(|x| fire(x, Do::Up)).collect();
        }
        let mut out = Vec::new();
        for x in &b.chosen {
            if x.trigger == Trigger::Release {
                out.push(fire(x, Do::Tap));
            } else if holds(x, &b.chosen) {
                out.push(fire(x, Do::Up));
            }
        }
        let has = |t: Trigger| b.chosen.iter().any(|x| x.trigger == t);
        let long = b.long_done || (has(Trigger::Long) && now.saturating_sub(b.since) >= LONG_MS);
        if long && !b.long_done {
            out.extend(b.chosen.iter().filter(|x| x.trigger == Trigger::Long).map(|x| fire(x, Do::Tap)));
        }
        if !long && !b.second {
            if has(Trigger::Double) {
                b.waits_until = Some(now + DOUBLE_MS);
            } else {
                out.extend(singles(&b.chosen));
            }
        }
        out
    }

    /// Time goes by: long presses, single ones that turned out not to be double, and repeats.
    pub fn tick(&mut self, now: u64) -> Vec<Fire> {
        let mut out = Vec::new();
        for b in self.buttons.values_mut() {
            if b.waits_until.is_some_and(|t| now > t) {
                b.waits_until = None;
                out.extend(singles(&b.chosen));
            }
            if !b.down {
                continue;
            }
            if !b.long_done && !b.second && now.saturating_sub(b.since) >= LONG_MS {
                let long: Vec<Fire> = b.chosen.iter().filter(|x| x.trigger == Trigger::Long).map(|x| fire(x, Do::Tap)).collect();
                b.long_done = !long.is_empty();
                out.extend(long);
            }
            if b.repeats_at.is_some_and(|t| now >= t) {
                b.repeats_at = Some(now + REPEAT_MS);
                out.extend(b.chosen.iter().filter(|x| x.trigger == Trigger::Press && x.repeat).map(|x| fire(x, Do::Tap)));
            }
        }
        out
    }

    /// Something will happen by itself soon, so [`tick`](Self::tick) must be called often.
    pub fn busy(&self) -> bool {
        self.buttons.values().any(|b| b.waits_until.is_some() || (b.down && !b.chosen.is_empty()))
    }

    /// A lever is at `raw` (0..1) now.
    pub fn axis(&mut self, input: &Input, raw: f64, now: u64) -> Vec<Fire> {
        let mut out = self.zones(input, raw, now);
        let held = |i: &Input| self.buttons.get(i).is_some_and(|b| b.down);
        // Together with a held button goes before the lever by itself.
        let together = self.bindings.iter().any(|b| b.input == *input && b.zone.is_none() && b.with.as_ref().is_some_and(held));
        let lever = self.levers.get_mut(input).expect("made for its zones");
        if !lever.awake {
            if (raw - lever.rest).abs() < WAKE {
                return out;
            }
            lever.awake = true;
        }
        for b in self.bindings.iter().filter(|b| b.input == *input && b.zone.is_none()) {
            if if together { !b.with.as_ref().is_some_and(held) } else { b.with.is_some() } {
                // It takes over again as soon as it may.
                lever.sent.remove(&b.id);
                continue;
            }
            let v = match (&b.action, b.range) {
                (Action::Function { id, .. }, _) => match function(id).filter(|f| f.kind == FunctionKind::Axis) {
                    Some(f) => shape(raw, &b.shape, f.centre),
                    None => continue,
                },
                (Action::Custom { .. } | Action::Own { .. }, Some(_)) => shape(raw, &b.shape, false),
                _ => continue,
            };
            let before = lever.sent.get(&b.id).copied();
            let end = v == 0.0 || v.abs() == 1.0;
            if before.is_none_or(|s| (s - v).abs() >= STEP || (end && s != v)) {
                lever.sent.insert(b.id.clone(), v);
                let v = match (&b.action, b.range) {
                    (Action::Custom { .. } | Action::Own { .. }, Some([low, high])) => low + (high - low) * v,
                    _ => v,
                };
                out.push(fire(b, Do::Value(v)));
            }
        }
        out
    }

    /// Parts of the travel that work like a button.
    fn zones(&mut self, input: &Input, raw: f64, now: u64) -> Vec<Fire> {
        let new = !self.levers.contains_key(input);
        let lever = self.levers.entry(input.clone()).or_insert_with(|| Lever { rest: raw, awake: false, sent: HashMap::new(), inside: HashSet::new() });
        let mut turned = Vec::new();
        for b in self.bindings.iter().filter(|b| b.input == *input) {
            let Some([low, high]) = b.zone else { continue };
            let was = lever.inside.contains(&b.id);
            let edge = if was { EDGE } else { 0.0 };
            let is = raw >= low - edge && raw <= high + edge;
            if is != was {
                if is { lever.inside.insert(b.id.clone()) } else { lever.inside.remove(&b.id) };
                turned.push((zone_input(b), is));
            }
        }
        // Leaving one zone goes before entering the next.
        turned.sort_by_key(|(_, is)| *is);
        let mut out = Vec::new();
        for (i, is) in turned {
            if new {
                self.note(&i, is);
            } else {
                out.extend(self.button(&i, is, now));
            }
        }
        out
    }

    /// What makes the cockpit the same as the switches, given which are on. Only for what is certain:
    /// a button that switches something over says nothing about how it should be.
    pub fn positions(&self, connected: &dyn Fn(&str) -> bool, down: &dyn Fn(&Input) -> bool) -> Vec<Fire> {
        let sure = |b: &&Binding| b.trigger == Trigger::Press && b.with.is_none() && b.zone.is_none() && b.input.device != super::KEYBOARD && connected(&b.input.device);
        let what = |b: &Binding| match (&b.action, down(&b.input)) {
            (Action::Function { mode: Mode::Follow, .. }, true) => Some(Do::Down),
            (Action::Function { mode: Mode::Follow, .. }, false) => Some(Do::Up),
            (Action::Function { mode: Mode::On | Mode::Off, .. }, true) => Some(Do::Tap),
            (Action::Custom { kind: super::CustomKind::Variable | super::CustomKind::Dataref, add: false, .. }, true) => Some(Do::Tap),
            (Action::Own { change: super::Change::Set, .. }, true) => Some(Do::Tap),
            _ => None,
        };
        self.bindings.iter().filter(sure).filter_map(|b| what(b).map(|w| fire(b, w))).collect()
    }
}

/// A zone of a lever has a name of its own, so that it can be pressed like a button.
fn zone_input(b: &Binding) -> Input {
    Input { device: b.input.device.clone(), control: format!("{}@{}", b.input.control, b.id) }
}

fn is_at(b: &Binding, input: &Input) -> bool {
    if b.zone.is_some() { zone_input(b) == *input } else { b.input == *input }
}

/// A plain press has to wait until it is clear that it is not a long or a double one.
fn waits(b: &Binding, all: &[Binding]) -> bool {
    !b.repeat && all.iter().any(|x| matches!(x.trigger, Trigger::Long | Trigger::Double))
}

/// Has an end as well as a beginning: a key, or a switch that is followed.
fn holds(b: &Binding, all: &[Binding]) -> bool {
    let kind = match &b.action {
        Action::Keys { .. } => !b.repeat,
        Action::Function { mode, .. } => *mode == Mode::Follow,
        _ => false,
    };
    kind && b.trigger == Trigger::Press && !waits(b, all)
}

/// The plain presses that waited.
fn singles(chosen: &[Binding]) -> Vec<Fire> {
    chosen.iter().filter(|x| x.trigger == Trigger::Press && waits(x, chosen)).map(|x| fire(x, Do::Tap)).collect()
}

fn fire(b: &Binding, what: Do) -> Fire {
    let what = match (&b.action, what) {
        (Action::Function { mode: Mode::On, .. }, Do::Tap) => Do::On,
        (Action::Function { mode: Mode::Off, .. }, Do::Tap) => Do::Off,
        (Action::Function { mode: Mode::Follow, .. }, Do::Down | Do::Tap) => Do::On,
        (Action::Function { mode: Mode::Follow, .. }, Do::Up) => Do::Off,
        (_, w) => w,
    };
    Fire { binding: b.id.clone(), action: b.action.clone(), what, when: b.when.clone(), times: 1 }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{binding, does};
    use super::*;

    fn at(control: &str) -> Input {
        Input { device: "044F:0402".into(), control: control.into() }
    }

    fn on(id: &str, control: &str, trigger: Trigger) -> Binding {
        Binding { trigger, ..binding(id, control, does("gear")) }
    }

    fn engine(b: Vec<Binding>) -> Engine {
        let mut e = Engine::default();
        e.set(b);
        e
    }

    fn ids(f: Vec<Fire>) -> Vec<String> {
        f.into_iter().map(|f| f.binding).collect()
    }

    #[test]
    fn a_plain_press_is_immediate() {
        let mut e = engine(vec![on("a", "b1", Trigger::Press)]);
        assert_eq!(ids(e.button(&at("b1"), true, 0)), ["a"]);
        assert!(e.button(&at("b1"), true, 5).is_empty(), "still the same press");
        assert!(e.tick(5_000).is_empty());
        assert!(e.button(&at("b1"), false, 5_001).is_empty());
        assert!(e.button(&at("b2"), true, 6_000).is_empty(), "another button");
    }

    #[test]
    fn short_and_long_are_two_functions() {
        let mut e = engine(vec![on("short", "b1", Trigger::Press), on("long", "b1", Trigger::Long)]);
        assert!(e.button(&at("b1"), true, 0).is_empty(), "not known yet");
        assert_eq!(ids(e.button(&at("b1"), false, 200)), ["short"]);

        assert!(e.button(&at("b1"), true, 1_000).is_empty());
        assert!(e.tick(1_400).is_empty());
        assert_eq!(ids(e.tick(1_500)), ["long"]);
        assert!(e.tick(1_600).is_empty(), "only once");
        assert!(e.button(&at("b1"), false, 1_700).is_empty(), "and no short one after it");
    }

    #[test]
    fn a_long_press_counts_without_a_tick() {
        let mut e = engine(vec![on("short", "b1", Trigger::Press), on("long", "b1", Trigger::Long)]);
        e.button(&at("b1"), true, 0);
        assert_eq!(ids(e.button(&at("b1"), false, 900)), ["long"]);
    }

    #[test]
    fn single_and_double_are_two_functions() {
        let mut e = engine(vec![on("one", "b1", Trigger::Press), on("two", "b1", Trigger::Double)]);
        e.button(&at("b1"), true, 0);
        assert!(e.button(&at("b1"), false, 80).is_empty());
        assert_eq!(ids(e.button(&at("b1"), true, 200)), ["two"]);
        assert!(e.button(&at("b1"), false, 260).is_empty());
        assert!(e.tick(2_000).is_empty());

        e.button(&at("b1"), true, 3_000);
        e.button(&at("b1"), false, 3_080);
        assert!(e.tick(3_300).is_empty());
        assert_eq!(ids(e.tick(3_400)), ["one"]);
        assert!(e.tick(3_500).is_empty());
    }

    #[test]
    fn together_with_another_button() {
        let mut shifted = on("shifted", "b1", Trigger::Press);
        shifted.with = Some(at("b9"));
        let mut e = engine(vec![on("plain", "b1", Trigger::Press), shifted]);
        assert_eq!(ids(e.button(&at("b1"), true, 0)), ["plain"]);
        e.button(&at("b1"), false, 10);
        assert!(e.button(&at("b9"), true, 20).is_empty());
        assert_eq!(ids(e.button(&at("b1"), true, 30)), ["shifted"]);
        e.button(&at("b1"), false, 40);
        e.button(&at("b9"), false, 50);
        assert_eq!(ids(e.button(&at("b1"), true, 60)), ["plain"]);
    }

    #[test]
    fn a_switch_is_followed_both_ways() {
        let mut e = engine(vec![binding("s", "b1", Action::Function { id: "landing-lights".into(), mode: Mode::Follow })]);
        assert_eq!(e.button(&at("b1"), true, 0)[0].what, Do::On);
        assert!(e.tick(9_000).is_empty());
        assert_eq!(e.button(&at("b1"), false, 60_000)[0].what, Do::Off);
    }

    #[test]
    fn a_switch_that_was_on_already_does_nothing_until_it_moves() {
        let mut e = engine(vec![binding("s", "b1", Action::Function { id: "gear".into(), mode: Mode::Follow })]);
        e.note(&at("b1"), true);
        assert!(e.tick(5_000).is_empty());
        assert_eq!(e.button(&at("b1"), false, 6_000)[0].what, Do::Off);
        assert_eq!(e.button(&at("b1"), true, 7_000)[0].what, Do::On);
        // Changing the list does not flip the switch.
        let same = e.bindings().to_vec();
        assert!(e.set(same).is_empty());
        assert_eq!(e.button(&at("b1"), false, 8_000)[0].what, Do::Off);
    }

    #[test]
    fn a_key_is_held_as_long_as_the_button() {
        let keys = Action::Keys { keys: "KeyG".into() };
        let mut e = engine(vec![binding("k", "b1", keys.clone())]);
        assert_eq!(e.button(&at("b1"), true, 0)[0].what, Do::Down);
        assert_eq!(e.button(&at("b1"), false, 700)[0].what, Do::Up);
        // Changing something meanwhile never leaves a key down.
        e.button(&at("b1"), true, 1_000);
        assert_eq!(e.set(vec![])[0].what, Do::Up);
        assert!(e.button(&at("b1"), false, 1_100).is_empty());
    }

    #[test]
    fn held_buttons_repeat() {
        let mut b = on("t", "b1", Trigger::Press);
        b.repeat = true;
        let mut e = engine(vec![b]);
        assert_eq!(e.button(&at("b1"), true, 0).len(), 1);
        assert!(e.tick(300).is_empty());
        assert_eq!(e.tick(400).len(), 1);
        assert!(e.tick(450).is_empty());
        assert_eq!(e.tick(490).len(), 1);
        e.button(&at("b1"), false, 500);
        assert!(e.tick(2_000).is_empty());
    }

    #[test]
    fn a_dial_goes_faster_when_it_turns_fast() {
        let mut b = on("d", "b1", Trigger::Press);
        b.faster = 10;
        let mut e = engine(vec![b]);
        let mut click = |at_ms| {
            let f = e.button(&at("b1"), true, at_ms);
            e.button(&at("b1"), false, at_ms + 5);
            f[0].times
        };
        assert_eq!([click(0), click(500), click(530), click(600), click(900)], [1, 1, 10, 5, 1]);
    }

    #[test]
    fn a_zone_of_a_lever_is_a_button() {
        let mut low = binding("low", "x", Action::Function { id: "gear".into(), mode: Mode::Follow });
        low.zone = Some([0.0, 0.1]);
        let mut e = engine(vec![low, binding("t", "x", does("throttle"))]);
        assert!(e.axis(&at("x"), 0.05, 0).is_empty(), "it was there already");
        let f = e.axis(&at("x"), 0.5, 10);
        assert_eq!((f[0].binding.as_str(), &f[0].what), ("low", &Do::Off));
        assert_eq!(f[1].binding, "t");
        assert_eq!(e.axis(&at("x"), 0.09, 20)[0].what, Do::On);
        assert!(ids(e.axis(&at("x"), 0.105, 30)).iter().all(|b| b == "t"), "just over the edge");
        assert_eq!(e.axis(&at("x"), 0.2, 40)[0].what, Do::Off);
    }

    #[test]
    fn a_lever_sets_a_variable_and_has_a_second_layer() {
        let own = |id: &str| {
            let mut b = binding(id, "x", Action::Custom { kind: super::super::CustomKind::Variable, name: "L:LIGHT".into(), value: 0.0, add: false });
            b.shape.ends = 0.0;
            b.range = Some([0.0, 200.0]);
            b
        };
        let mut shifted = own("shifted");
        shifted.with = Some(at("b9"));
        let mut e = engine(vec![own("plain"), shifted]);
        e.axis(&at("x"), 0.0, 0);
        let f = e.axis(&at("x"), 0.5, 1);
        assert_eq!((f[0].binding.as_str(), &f[0].what), ("plain", &Do::Value(100.0)));
        e.button(&at("b9"), true, 2);
        assert_eq!(ids(e.axis(&at("x"), 0.6, 3)), ["shifted"]);
        e.button(&at("b9"), false, 4);
        assert_eq!(ids(e.axis(&at("x"), 0.7, 5)), ["plain"]);
    }

    #[test]
    fn the_cockpit_gets_the_position_of_the_switches() {
        let gear = |id, control, mode| binding(id, control, Action::Function { id: "gear".into(), mode });
        let e = engine(vec![gear("a", "b1", Mode::Follow), gear("b", "b2", Mode::Follow), gear("c", "b1", Mode::Toggle), gear("d", "b2", Mode::On)]);
        let is_down = |i: &Input| i.control == "b1";
        let f: Vec<_> = e.positions(&|_| true, &is_down).into_iter().map(|f| (f.binding, f.what)).collect();
        assert_eq!(f, [("a".to_string(), Do::On), ("b".to_string(), Do::Off)]);
        assert!(e.positions(&|_| false, &is_down).is_empty(), "not connected: nothing is known");
    }

    #[test]
    fn a_lever_waits_until_it_moves() {
        let mut e = engine(vec![binding("a", "x", does("throttle"))]);
        assert!(e.axis(&at("x"), 0.40, 0).is_empty());
        assert!(e.axis(&at("x"), 0.405, 0).is_empty(), "only noise");
        assert_eq!(e.axis(&at("x"), 0.5, 0).len(), 1);
        assert!(e.axis(&at("x"), 0.5005, 0).is_empty(), "too little to send");
        assert_eq!(e.axis(&at("x"), 1.0, 0)[0].what, Do::Value(1.0));
    }

    #[test]
    fn shapes() {
        let plain = Shape { ends: 0.0, ..Default::default() };
        assert_eq!(shape(0.25, &plain, false), 0.25);
        assert_eq!(shape(0.25, &plain, true), -0.5);
        assert_eq!(shape(0.25, &Shape { reverse: true, ..plain }, false), 0.75);
        // The dead zone does nothing, and the rest still reaches both ends without a jump.
        let dead = Shape { deadzone: 0.1, ..plain };
        assert_eq!(shape(0.54, &dead, true), 0.0);
        assert!(shape(0.551, &dead, true) < 0.01);
        assert_eq!((shape(0.0, &dead, true), shape(1.0, &dead, true)), (-1.0, 1.0));
        // Ends that the hardware does not reach.
        let ends = Shape { ends: 0.05, ..plain };
        assert_eq!((shape(0.04, &ends, false), shape(0.96, &ends, false)), (0.0, 1.0));
        // A curve is calm in the middle and keeps its ends.
        let calm = Shape { curve: 0.6, ..plain };
        assert!(shape(0.6, &calm, true) < shape(0.6, &plain, true));
        assert_eq!(shape(1.0, &calm, true), 1.0);
        let quick = Shape { curve: -0.6, ..plain };
        assert!(shape(0.6, &quick, true) > shape(0.6, &plain, true));
        assert!((shape(1.0, &quick, true) - 1.0).abs() < 1e-9);
    }
}
