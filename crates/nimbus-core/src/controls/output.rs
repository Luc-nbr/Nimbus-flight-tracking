//! From a function to what the simulator understands, and sending it there:
//! over a connection of its own to MSFS (so the tracker never notices), and as
//! UDP messages to X-Plane.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt, WriteHalf};
use tokio::net::UdpSocket;
use tokio::sync::{mpsc, oneshot};

use super::engine::Do;
use super::values::{Broadcast, Family, Place};
use super::{function, Action, CustomKind, Function, FunctionKind, Names};
use crate::simconnect::msfs::{connect, Stream};
use crate::simconnect::protocol::{self as p, DataType, InputEvent, Recv};
use crate::simconnect::MsfsOptions;
use crate::types::SimName;
use crate::xplane::{parse_rref, rref_request};

/// One message to a simulator.
#[derive(Debug, Clone, PartialEq)]
pub enum Wire {
    Event { name: String, data: i32 },
    Input { name: String, value: f64 },
    Variable { name: String, value: f64 },
    Command(String),
    Dataref { name: String, value: f32, take: Option<String> },
}

/// Full travel of an axis in MSFS.
const FULL: f64 = 16383.0;

fn names(f: &Function, sim: SimName) -> Option<&Names> {
    match sim {
        SimName::Msfs => f.msfs.as_ref(),
        SimName::Xplane => f.xplane.as_ref(),
        SimName::Replay => None,
    }
}

fn sim_label(sim: SimName) -> &'static str {
    match sim {
        SimName::Msfs => "Microsoft Flight Simulator",
        SimName::Xplane => "X-Plane",
        SimName::Replay => "The demo flight",
    }
}

/// "NAME" or "NAME:3".
fn named(text: &str, sim: SimName) -> Wire {
    if sim == SimName::Xplane {
        return Wire::Command(text.to_string());
    }
    match text.rsplit_once(':').and_then(|(n, v)| Some((n, v.parse().ok()?))) {
        Some((name, data)) => Wire::Event { name: name.to_string(), data },
        None => Wire::Event { name: text.to_string(), data: 0 },
    }
}

/// What to send for this; or, in words for the pilot, why nothing can be sent.
pub fn translate(action: &Action, what: &Do, sim: SimName) -> Result<Vec<Wire>, String> {
    let label = sim_label(sim);
    match action {
        Action::Custom { kind, name, value, .. } => {
            // A lever gives the value itself.
            let value = if let Do::Value(v) = what { v } else { value };
            let name = name.trim().to_string();
            let msfs = matches!(kind, CustomKind::Event | CustomKind::Input | CustomKind::Variable);
            if msfs != (sim == SimName::Msfs) || sim == SimName::Replay {
                return Err(format!("“{name}” is not for {label}."));
            }
            Ok(vec![match kind {
                CustomKind::Event => Wire::Event { name, data: value.round().clamp(i32::MIN as f64, u32::MAX as f64) as i64 as i32 },
                CustomKind::Input => Wire::Input { name, value: *value },
                CustomKind::Variable => Wire::Variable { name, value: *value },
                CustomKind::Command => Wire::Command(name),
                CustomKind::Dataref => Wire::Dataref { name, value: *value as f32, take: None },
            }])
        }
        Action::Function { id, .. } => {
            let f = function(id).ok_or("This function no longer exists.")?;
            let n = names(f, sim).ok_or_else(|| format!("{label} has no “{}”.", f.name))?;
            if f.kind == FunctionKind::Axis {
                let Do::Value(v) = what else { return Err("This function needs a lever.".into()) };
                return Ok(match sim {
                    SimName::Xplane => n.set.iter().map(|d| Wire::Dataref { name: d.clone(), value: *v as f32, take: n.take.clone() }).collect(),
                    _ => {
                        let [low, high] = n.range.unwrap_or([-FULL, FULL]);
                        let part = if f.centre { (v + 1.0) / 2.0 } else { *v };
                        let data = (low + (high - low) * part).round() as i32;
                        n.set.iter().map(|e| Wire::Event { name: e.clone(), data }).collect()
                    }
                });
            }
            let text = match what {
                Do::Value(_) => return Err("This function needs a button.".into()),
                Do::On => n.on.as_ref().or(n.toggle.as_ref()),
                Do::Off => n.off.as_ref().or(n.toggle.as_ref()),
                Do::Up => return Ok(Vec::new()),
                Do::Tap | Do::Down => n.toggle.as_ref(),
            };
            let text = text.or(n.press.as_ref()).ok_or_else(|| format!("{label} has no “{}”.", f.name))?;
            Ok(vec![named(text, sim)])
        }
        // These are done here, and not by the simulator.
        _ => Ok(Vec::new()),
    }
}

pub fn xplane_command(name: &str) -> Vec<u8> {
    let mut out = b"CMND\0".to_vec();
    out.extend_from_slice(name.as_bytes());
    out.push(0);
    out
}

pub fn xplane_dataref(name: &str, value: f32) -> Vec<u8> {
    let mut out = b"DREF\0".to_vec();
    out.extend_from_slice(&value.to_le_bytes());
    out.extend_from_slice(name.as_bytes());
    // X-Plane only takes messages of exactly this length, and there must be a zero at the end.
    out.resize(509, 0);
    out[508] = 0;
    out
}

/// Where the simulators are.
#[derive(Debug, Clone, Default)]
pub struct Targets {
    pub msfs: MsfsOptions,
    pub xplane: (String, u16),
}

pub type FindTargets = Arc<dyn Fn() -> Targets + Send + Sync>;

pub enum Order {
    /// This simulator is running now.
    Sim(Option<SimName>),
    Send { binding: Option<String>, action: Action, what: Do },
    /// The cockpit controls of the current aircraft (MSFS).
    Inputs(oneshot::Sender<Result<Vec<String>, String>>),
    /// Keep telling what these are; nothing else any more.
    Watch { places: Vec<Place>, family: Option<Family>, screens: bool },
    /// Another aircraft: its cockpit has other controls.
    Aircraft,
    /// Give back what we took over from X-Plane's own axes.
    GiveBack(Option<oneshot::Sender<()>>),
}

/// How it went; without a problem it was sent.
#[derive(Debug, Clone, PartialEq)]
pub struct Outcome {
    pub binding: Option<String>,
    pub what: Do,
    pub problem: Option<String>,
}

/// What comes back.
#[derive(Debug, Clone, PartialEq)]
pub enum Heard {
    Outcome(Outcome),
    Value(Place, f64),
    /// What is on the screen of a CDU of PMDG: the captain's or the other one.
    Screen(usize, Vec<u8>),
    /// Nothing is known any more.
    Lost,
}

enum FromMsfs {
    Body(Vec<u8>),
    Gone,
}

/// What a message to MSFS was about, for when it complains later.
struct About {
    binding: Option<String>,
    name: String,
}

struct Msfs {
    write: WriteHalf<Box<dyn Stream>>,
    from: mpsc::UnboundedReceiver<FromMsfs>,
    reader: tokio::task::JoinHandle<()>,
    send_id: u32,
    /// Numbers of events and variables that were told to MSFS before.
    events: HashMap<String, u32>,
    variables: HashMap<String, u32>,
    unknown: BTreeSet<String>,
    about: HashMap<u32, About>,
    inputs: Option<Vec<InputEvent>>,
    /// What is watched, by its number.
    watched: Vec<Place>,
    on: BTreeSet<usize>,
    family: Option<Family>,
    blocks: BTreeSet<u32>,
}

/// Numbers of definitions and requests: those below are for writing.
const WATCH: u32 = 10_000;
const BLOCK: u32 = 900_000;

impl Drop for Msfs {
    fn drop(&mut self) {
        self.reader.abort();
    }
}

impl Msfs {
    async fn open(options: &MsfsOptions) -> anyhow::Result<Self> {
        let stream = connect(options).await?;
        let (mut read, mut write) = tokio::io::split(stream);
        write.write_all(&p::open("Kronos Flight Controls", 0)).await?;
        let (tx, from) = mpsc::unbounded_channel();
        let reader = tokio::spawn(async move {
            loop {
                let mut size = [0u8; 4];
                if read.read_exact(&mut size).await.is_err() {
                    break;
                }
                let len = u32::from_le_bytes(size) as usize;
                if !(12..=1 << 22).contains(&len) {
                    break;
                }
                let mut body = vec![0u8; len - 4];
                if read.read_exact(&mut body).await.is_err() || tx.send(FromMsfs::Body(body)).is_err() {
                    break;
                }
            }
            let _ = tx.send(FromMsfs::Gone);
        });
        let mut m = Self { write, from, reader, send_id: 1, events: HashMap::new(), variables: HashMap::new(), unknown: BTreeSet::new(), about: HashMap::new(), inputs: None, watched: Vec::new(), on: BTreeSet::new(), family: None, blocks: BTreeSet::new() };
        let opened = async {
            loop {
                match m.from.recv().await {
                    Some(FromMsfs::Body(b)) if matches!(p::decode(&b), Some(Recv::Open { .. })) => return true,
                    Some(FromMsfs::Body(_)) => {}
                    _ => return false,
                }
            }
        };
        if !tokio::time::timeout(Duration::from_secs(5), opened).await.unwrap_or(false) {
            anyhow::bail!("SimConnect did not answer");
        }
        Ok(m)
    }

    fn next(&mut self, binding: &Option<String>, name: &str) -> u32 {
        let id = self.send_id;
        self.send_id += 1;
        self.about.insert(id, About { binding: binding.clone(), name: name.to_string() });
        // MSFS complains at once or never.
        self.about.remove(&id.wrapping_sub(512));
        id
    }

    async fn send(&mut self, wire: &Wire, binding: &Option<String>) -> Result<(), String> {
        let mut out = Vec::new();
        match wire {
            Wire::Event { name, data } => {
                if self.unknown.contains(name) {
                    return Err(unknown(name));
                }
                let event = match self.events.get(name) {
                    Some(e) => *e,
                    None => {
                        let e = self.events.len() as u32 + 1;
                        let id = self.next(binding, name);
                        out.extend(p::map_client_event(e, name, id));
                        self.events.insert(name.clone(), e);
                        e
                    }
                };
                let id = self.next(binding, name);
                out.extend(p::transmit_client_event(event, *data as u32, id));
            }
            Wire::Variable { name, value } => {
                if self.unknown.contains(name) {
                    return Err(unknown(name));
                }
                let def = match self.variables.get(name) {
                    Some(d) => *d,
                    None => {
                        let d = self.variables.len() as u32 + 1;
                        let id = self.next(binding, name);
                        out.extend(p::add_to_data_definition(d, name, Some("number"), DataType::Float64, id));
                        self.variables.insert(name.clone(), d);
                        d
                    }
                };
                let id = self.next(binding, name);
                out.extend(p::set_number(def, *value, id));
            }
            Wire::Input { name, value } => {
                let list = self.inputs().await?;
                let hash = list.iter().find(|e| e.name == *name).map(|e| e.hash).ok_or_else(|| format!("This aircraft has no “{name}”."))?;
                let id = self.next(binding, name);
                out.extend(p::set_input_event(hash, *value, id));
            }
            Wire::Command(_) | Wire::Dataref { .. } => return Err("That is for X-Plane.".into()),
        }
        self.write.write_all(&out).await.map_err(|_| "The connection with Microsoft Flight Simulator was lost.".to_string())
    }

    /// Have MSFS tell what these are, and stop with what is no longer needed.
    async fn watch(&mut self, places: &[Place], family: Option<Family>, screens: bool) -> std::io::Result<()> {
        let mut out = Vec::new();
        let request = |i: usize, period, id| p::request_data_on_sim_object(WATCH + i as u32, WATCH + i as u32, p::OBJECT_ID_USER, period, p::DATA_REQUEST_FLAG_CHANGED, 0, 0, 0, id);
        for i in self.on.clone() {
            if !places.contains(&self.watched[i]) {
                self.on.remove(&i);
                let id = self.next(&None, "");
                out.extend(request(i, p::Period::Never, id));
            }
        }
        for place in places {
            let Place::Msfs { name, unit } = place else { continue };
            let i = match self.watched.iter().position(|w| w == place) {
                Some(i) => i,
                None => {
                    self.watched.push(place.clone());
                    let i = self.watched.len() - 1;
                    let id = self.next(&None, name);
                    out.extend(p::add_to_data_definition(WATCH + i as u32, name, Some(unit), DataType::Float64, id));
                    i
                }
            };
            if self.on.insert(i) {
                let id = self.next(&None, name);
                out.extend(request(i, p::Period::VisualFrame, id));
            }
        }
        if let Some(b) = family.and_then(Broadcast::of) {
            let mut want = Vec::new();
            if places.iter().any(|p| matches!(p, Place::Pmdg(_))) {
                want.push((0, b.name, b.size));
            }
            if screens {
                want.extend(b.screens.iter().enumerate().map(|(i, name)| (i as u32 + 1, *name, SCREEN)));
            }
            // The 737 and the 777 each have their own numbers.
            let first = BLOCK + if family == Some(Family::B777) { 10 } else { 0 };
            for (i, name, size) in want {
                let n = first + i;
                if self.blocks.insert(n) {
                    let ids = [(); 3].map(|()| self.next(&None, ""));
                    out.extend(p::map_client_data(n, name, ids[0]));
                    out.extend(p::add_to_client_data_definition(n, size, ids[1]));
                    out.extend(p::request_client_data(n, n, n, ids[2]));
                }
            }
        }
        self.family = family;
        if out.is_empty() { Ok(()) } else { self.write.write_all(&out).await }
    }

    /// What a message says about the things that are watched.
    fn news(&self, body: &[u8], places: &[Place]) -> Vec<Heard> {
        let Some(Recv::SimObjectData { request_id, data, .. }) = p::decode(body) else { return Vec::new() };
        if request_id >= BLOCK {
            let n = request_id - BLOCK;
            let b777 = n >= 10;
            if (self.family == Some(Family::B777)) != b777 {
                return Vec::new();
            }
            return match (n % 10, self.family.and_then(Broadcast::of)) {
                (0, Some(b)) => places.iter().filter_map(|w| match w {
                    Place::Pmdg(field) => Some(Heard::Value(w.clone(), b.get(&data, field)?)),
                    _ => None,
                }).collect(),
                (i, Some(_)) => vec![Heard::Screen(i as usize - 1, data)],
                _ => Vec::new(),
            };
        }
        let place = request_id.checked_sub(WATCH).and_then(|i| self.watched.get(i as usize));
        let value = p::Reader::new(&data).f64();
        place.filter(|_| value.is_finite()).map(|w| Heard::Value(w.clone(), value)).into_iter().collect()
    }

    /// The controls in the cockpit, asked once for every aircraft.
    async fn inputs(&mut self) -> Result<Vec<InputEvent>, String> {
        if let Some(list) = &self.inputs {
            return Ok(list.clone());
        }
        const WHY: &str = "Microsoft Flight Simulator did not give the controls of this cockpit.";
        let id = self.next(&None, "");
        self.write.write_all(&p::enumerate_input_events(1, id)).await.map_err(|_| WHY.to_string())?;
        let mut all = Vec::new();
        let ask = async {
            loop {
                match self.from.recv().await {
                    Some(FromMsfs::Body(b)) => {
                        if let Some((mut part, last)) = p::decode_input_events(&b) {
                            all.append(&mut part);
                            if last {
                                return true;
                            }
                        } else if let Some(Recv::Exception { send_id, .. }) = p::decode(&b) {
                            if send_id == id {
                                return false;
                            }
                        }
                    }
                    _ => return false,
                }
            }
        };
        if !tokio::time::timeout(Duration::from_secs(4), ask).await.unwrap_or(false) {
            return Err(WHY.into());
        }
        all.sort_by(|a, b| a.name.cmp(&b.name));
        self.inputs = Some(all.clone());
        Ok(all)
    }

    /// A complaint about something that was sent before.
    fn complaint(&mut self, body: &[u8]) -> Option<Outcome> {
        const NAME_UNRECOGNIZED: u32 = 7;
        let Some(Recv::Exception { exception, send_id, .. }) = p::decode(body) else { return None };
        let about = self.about.remove(&send_id)?;
        let again = self.unknown.contains(&about.name);
        let problem = if exception == NAME_UNRECOGNIZED {
            self.unknown.insert(about.name.clone());
            unknown(&about.name)
        } else {
            format!("Microsoft Flight Simulator refused “{}”.", about.name)
        };
        // One complaint for a name is enough, and what is only looked at has no value then.
        let looked_at = about.binding.is_none() && self.watched.iter().any(|w| matches!(w, Place::Msfs { name, .. } if *name == about.name));
        (!again && !about.name.is_empty() && !looked_at).then_some(Outcome { binding: about.binding, what: Do::Tap, problem: Some(problem) })
    }
}

/// The screen of a CDU: 24 columns of 14 characters of three bytes, and whether it has power.
const SCREEN: u32 = 24 * 14 * 3 + 1;

fn unknown(name: &str) -> String {
    format!("Microsoft Flight Simulator does not know “{name}”.")
}

struct Sender {
    targets: FindTargets,
    sim: Option<SimName>,
    msfs: Option<Msfs>,
    /// Do not keep the pilot's buttons waiting when MSFS does not answer.
    tried: Option<Instant>,
    udp: Option<UdpSocket>,
    /// Datarefs that hand an axis of X-Plane to us.
    taken: BTreeSet<String>,
    places: Vec<Place>,
    family: Option<Family>,
    screens: bool,
    /// How many datarefs X-Plane has been asked for.
    asked: usize,
}

const EVERY: Duration = Duration::from_secs(5);

impl Sender {
    async fn msfs(&mut self) -> Result<&mut Msfs, String> {
        const WHY: &str = "There is no connection with Microsoft Flight Simulator.";
        if self.msfs.is_none() {
            if self.tried.is_some_and(|t| t.elapsed() < Duration::from_secs(3)) {
                return Err(WHY.into());
            }
            self.tried = Some(Instant::now());
            let options = (self.targets)().msfs;
            self.msfs = Msfs::open(&options).await.ok();
        }
        self.msfs.as_mut().ok_or_else(|| WHY.into())
    }

    async fn udp(&mut self, packet: &[u8]) -> Result<(), String> {
        const WHY: &str = "X-Plane could not be reached.";
        if self.udp.is_none() {
            let (host, port) = (self.targets)().xplane;
            let to = tokio::net::lookup_host((host.as_str(), port)).await.ok().and_then(|mut a| a.next()).ok_or(WHY)?;
            let socket = UdpSocket::bind(if to.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" }).await.map_err(|_| WHY)?;
            socket.connect(to).await.map_err(|_| WHY)?;
            self.udp = Some(socket);
        }
        let sent = self.udp.as_ref().unwrap().send(packet).await;
        if sent.is_err() {
            // On Windows an earlier message that nobody received makes the next one fail once.
            self.udp = None;
        }
        sent.map(|_| ()).map_err(|_| WHY.into())
    }

    async fn send(&mut self, action: &Action, what: &Do, binding: &Option<String>) -> Result<(), String> {
        let sim = self.sim.ok_or("No simulator is connected.")?;
        if sim == SimName::Replay {
            return Err("A demo flight has no simulator to send this to.".into());
        }
        for wire in translate(action, what, sim)? {
            match &wire {
                Wire::Command(name) => self.udp(&xplane_command(name)).await?,
                Wire::Dataref { name, value, take } => {
                    if let Some(t) = take.as_ref().filter(|t| !self.taken.contains(*t)) {
                        self.udp(&xplane_dataref(t, 1.0)).await?;
                        self.taken.insert(t.clone());
                    }
                    self.udp(&xplane_dataref(name, *value)).await?;
                }
                _ => {
                    let sent = self.msfs().await?.send(&wire, binding).await;
                    if sent.as_ref().is_err_and(|e| e.contains("was lost")) {
                        self.msfs = None;
                    }
                    sent?;
                }
            }
        }
        Ok(())
    }

    /// Have the simulator tell what is watched. It is asked again now and then, for when it was not
    /// there yet or was started again.
    async fn look(&mut self) {
        match self.sim {
            Some(SimName::Msfs) if !self.places.is_empty() || self.screens => {
                let (places, family, screens) = (self.places.clone(), self.family, self.screens);
                if let Ok(m) = self.msfs().await {
                    if m.watch(&places, family, screens).await.is_err() {
                        self.msfs = None;
                    }
                }
            }
            Some(SimName::Xplane) => {
                let refs: Vec<String> = self.places.iter().filter_map(|p| if let Place::Xplane(d) = p { Some(d.clone()) } else { None }).collect();
                for i in 0..refs.len().max(self.asked) {
                    let hz = if i < refs.len() { 20 } else { 0 };
                    let name = refs.get(i).map(String::as_str).unwrap_or("sim/none");
                    if self.udp(&rref_request(hz, i as i32, name)).await.is_err() {
                        return;
                    }
                }
                self.asked = refs.len();
            }
            _ => {}
        }
    }

    async fn give_back(&mut self) {
        for t in std::mem::take(&mut self.taken) {
            let _ = self.udp(&xplane_dataref(&t, 0.0)).await;
        }
    }
}

/// Runs until the last sender of orders is gone.
pub async fn run(targets: FindTargets, mut orders: mpsc::UnboundedReceiver<Order>, heard: mpsc::UnboundedSender<Heard>) {
    let mut s = Sender { targets, sim: None, msfs: None, tried: None, udp: None, taken: BTreeSet::new(), places: Vec::new(), family: None, screens: false, asked: 0 };
    let mut again = tokio::time::interval(EVERY);
    again.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut packet = vec![0u8; 4096];
    loop {
        let Sender { msfs, udp, .. } = &mut s;
        let from_msfs = async {
            match msfs {
                Some(m) => m.from.recv().await,
                None => std::future::pending().await,
            }
        };
        let from_xplane = async {
            match udp {
                Some(u) => u.recv(&mut packet).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            biased;
            m = from_msfs => match m {
                Some(FromMsfs::Body(body)) => {
                    let Some(m) = s.msfs.as_mut() else { continue };
                    if let Some(o) = m.complaint(&body) {
                        let _ = heard.send(Heard::Outcome(o));
                    }
                    for n in m.news(&body, &s.places) {
                        let _ = heard.send(n);
                    }
                }
                _ => {
                    s.msfs = None;
                    let _ = heard.send(Heard::Lost);
                }
            },
            n = from_xplane => match n {
                Ok(n) => for (i, v) in parse_rref(&packet[..n]).unwrap_or_default() {
                    let place = s.places.iter().filter(|p| matches!(p, Place::Xplane(_))).nth(i.max(0) as usize);
                    if let Some(p) = place.filter(|_| v.is_finite()) {
                        let _ = heard.send(Heard::Value(p.clone(), v as f64));
                    }
                },
                // X-Plane is not there: Windows says so once for every message that nobody received.
                Err(_) => s.udp = None,
            },
            _ = again.tick() => s.look().await,
            order = orders.recv() => match order {
                None => return,
                Some(Order::Sim(sim)) => {
                    if s.sim != sim {
                        s.give_back().await;
                        (s.sim, s.msfs, s.udp, s.tried, s.asked) = (sim, None, None, None, 0);
                        let _ = heard.send(Heard::Lost);
                    }
                }
                Some(Order::Send { binding, action, what }) => {
                    let problem = s.send(&action, &what, &binding).await.err();
                    let _ = heard.send(Heard::Outcome(Outcome { binding, what, problem }));
                }
                Some(Order::Watch { places, family, screens }) => {
                    (s.places, s.family, s.screens) = (places, family, screens);
                    s.look().await;
                }
                Some(Order::Inputs(answer)) => {
                    let list = if s.sim == Some(SimName::Msfs) {
                        match s.msfs().await {
                            Ok(m) => m.inputs().await.map(|l| l.into_iter().map(|e| e.name).collect()),
                            Err(e) => Err(e),
                        }
                    } else {
                        Err("Start a flight in Microsoft Flight Simulator to see the controls of its cockpit.".into())
                    };
                    let _ = answer.send(list);
                }
                Some(Order::Aircraft) => if let Some(m) = &mut s.msfs { m.inputs = None },
                Some(Order::GiveBack(done)) => {
                    s.give_back().await;
                    if let Some(done) = done {
                        let _ = done.send(());
                    }
                }
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::{functions, tests::does, Mode};
    use super::*;

    fn event(name: &str, data: i32) -> Vec<Wire> {
        vec![Wire::Event { name: name.into(), data }]
    }

    #[test]
    fn switches() {
        let gear = |mode| Action::Function { id: "gear".into(), mode };
        assert_eq!(translate(&gear(Mode::Toggle), &Do::Tap, SimName::Msfs).unwrap(), event("GEAR_TOGGLE", 0));
        assert_eq!(translate(&gear(Mode::On), &Do::On, SimName::Msfs).unwrap(), event("GEAR_DOWN", 0));
        assert_eq!(translate(&gear(Mode::Follow), &Do::Off, SimName::Msfs).unwrap(), event("GEAR_UP", 0));
        assert_eq!(translate(&gear(Mode::Follow), &Do::Off, SimName::Xplane).unwrap(), [Wire::Command("sim/flight_controls/landing_gear_up".into())]);
    }

    #[test]
    fn levers_use_the_full_travel() {
        let at = |id: &str, v| translate(&does(id), &Do::Value(v), SimName::Msfs).unwrap();
        assert_eq!(at("throttle-1", 0.0), event("THROTTLE1_AXIS_SET_EX1", -16383));
        assert_eq!(at("throttle-1", 1.0), event("THROTTLE1_AXIS_SET_EX1", 16383));
        assert_eq!(at("roll", 0.0), event("AXIS_AILERONS_SET", 0));
        assert_eq!(at("roll", -1.0), event("AXIS_AILERONS_SET", -16383));
        assert_eq!(at("spoilers-axis", 0.0), event("SPOILERS_SET", 0));
        assert_eq!(at("throttle-12", 0.5).len(), 2);
        let x = translate(&does("roll"), &Do::Value(-0.5), SimName::Xplane).unwrap();
        assert_eq!(x, [Wire::Dataref { name: "sim/joystick/yoke_roll_ratio".into(), value: -0.5, take: Some("sim/operation/override/override_joystick_roll".into()) }]);
    }

    #[test]
    fn a_value_can_be_part_of_the_name() {
        assert_eq!(named("AP_X:3", SimName::Msfs), event("AP_X", 3)[0]);
        assert_eq!(named("AP_X", SimName::Msfs), event("AP_X", 0)[0]);
    }

    #[test]
    fn own_names_only_go_to_their_own_simulator() {
        let c = |kind, name: &str| Action::Custom { kind, name: name.into(), value: 1.0, add: false };
        assert_eq!(translate(&c(CustomKind::Variable, "L:MY_VAR"), &Do::Tap, SimName::Msfs).unwrap(), [Wire::Variable { name: "L:MY_VAR".into(), value: 1.0 }]);
        assert!(translate(&c(CustomKind::Variable, "L:MY_VAR"), &Do::Tap, SimName::Xplane).is_err());
        assert!(translate(&c(CustomKind::Command, "sim/x"), &Do::Tap, SimName::Msfs).is_err());
        assert!(translate(&c(CustomKind::Command, "sim/x"), &Do::Tap, SimName::Xplane).is_ok());
    }

    #[test]
    fn every_function_can_be_sent() {
        for f in functions() {
            for sim in [SimName::Msfs, SimName::Xplane] {
                if names(f, sim).is_none() {
                    continue;
                }
                let tries: &[Do] = match f.kind {
                    FunctionKind::Axis => &[Do::Value(0.0), Do::Value(1.0)],
                    FunctionKind::Switch => &[Do::Tap, Do::On, Do::Off],
                    FunctionKind::Button => &[Do::Tap],
                };
                for d in tries {
                    assert!(!translate(&does(&f.id), d, sim).unwrap().is_empty(), "{} {d:?}", f.id);
                }
            }
        }
    }

    #[test]
    fn xplane_messages() {
        assert_eq!(xplane_command("sim/a"), b"CMND\0sim/a\0");
        let d = xplane_dataref("sim/b", 0.5);
        assert_eq!((d.len(), &d[5..9], &d[9..15]), (509, &0.5f32.to_le_bytes()[..], &b"sim/b\0"[..]));
        assert_eq!(xplane_dataref(&"x".repeat(600), 1.0).len(), 509);
    }

    /// X-Plane gets the override before the first position, and gets it back at the end.
    #[tokio::test]
    async fn xplane_is_taken_over_and_given_back() {
        let sim = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let port = sim.local_addr().unwrap().port();
        let targets: FindTargets = Arc::new(move || Targets { xplane: ("127.0.0.1".into(), port), ..Default::default() });
        let (tx, rx) = mpsc::unbounded_channel();
        let (otx, mut orx) = mpsc::unbounded_channel();
        tokio::spawn(run(targets, rx, otx));
        let send = |v| Order::Send { binding: None, action: does("roll"), what: Do::Value(v) };
        tx.send(send(0.1)).ok();
        assert!(matches!(orx.recv().await, Some(Heard::Outcome(Outcome { problem: Some(_), .. }))), "no simulator yet");
        tx.send(Order::Sim(Some(SimName::Xplane))).ok();
        tx.send(send(0.2)).ok();
        tx.send(send(0.3)).ok();
        tx.send(Order::GiveBack(None)).ok();
        let mut got = Vec::new();
        let mut buf = [0u8; 600];
        for _ in 0..4 {
            let n = tokio::time::timeout(Duration::from_secs(5), sim.recv(&mut buf)).await.unwrap().unwrap();
            let name = String::from_utf8_lossy(&buf[9..n]).trim_end_matches('\0').to_string();
            got.push((name.rsplit('/').next().unwrap().to_string(), f32::from_le_bytes(buf[5..9].try_into().unwrap())));
        }
        let want = [("override_joystick_roll", 1.0), ("yoke_roll_ratio", 0.2), ("yoke_roll_ratio", 0.3), ("override_joystick_roll", 0.0)];
        assert_eq!(got, want.map(|(n, v)| (n.to_string(), v)));
    }

    #[tokio::test]
    async fn xplane_tells_what_is_watched() {
        let sim = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let port = sim.local_addr().unwrap().port();
        let targets: FindTargets = Arc::new(move || Targets { xplane: ("127.0.0.1".into(), port), ..Default::default() });
        let (tx, rx) = mpsc::unbounded_channel();
        let (htx, mut heard) = mpsc::unbounded_channel();
        tokio::spawn(run(targets, rx, htx));
        tx.send(Order::Sim(Some(SimName::Xplane))).ok();
        assert_eq!(heard.recv().await, Some(Heard::Lost));
        let gear = Place::Xplane("sim/gear".into());
        tx.send(Order::Watch { places: vec![gear.clone()], family: None, screens: false }).ok();
        let mut buf = [0u8; 600];
        let (n, from) = tokio::time::timeout(Duration::from_secs(5), sim.recv_from(&mut buf)).await.unwrap().unwrap();
        assert_eq!((&buf[..4], n, &buf[13..21]), (&b"RREF"[..], 413, &b"sim/gear"[..]));
        let mut answer = b"RREF,".to_vec();
        answer.extend(0i32.to_le_bytes());
        answer.extend(1.0f32.to_le_bytes());
        sim.send_to(&answer, from).await.unwrap();
        let got = tokio::time::timeout(Duration::from_secs(5), heard.recv()).await.unwrap();
        assert_eq!(got, Some(Heard::Value(gear, 1.0)));
    }

    /// By hand, with MSFS running: only looks.
    #[tokio::test]
    #[ignore]
    async fn values_of_msfs_on_this_pc() {
        use super::super::values::{place, values, Source};
        let mut m = Msfs::open(&MsfsOptions::default()).await.unwrap();
        let family = std::env::var("FAMILY").ok().and_then(|f| Family::of(&f));
        let all: Vec<(String, Place)> = values().iter().filter_map(|v| Some((v.id.clone(), place(&Source::Value { id: v.id.clone() }, SimName::Msfs, family)?.0))).collect();
        let places: Vec<Place> = all.iter().map(|a| a.1.clone()).collect();
        m.watch(&places, family, true).await.unwrap();
        let mut got = HashMap::new();
        let until = tokio::time::Instant::now() + Duration::from_secs(3);
        while let Ok(Some(FromMsfs::Body(b))) = tokio::time::timeout_at(until, m.from.recv()).await {
            if let Some(o) = m.complaint(&b) {
                println!("{o:?}");
            }
            for h in m.news(&b, &places) {
                match h {
                    Heard::Value(p, v) => drop(got.insert(p, v)),
                    Heard::Screen(i, d) => println!("screen {i}: {} bytes", d.len()),
                    _ => {}
                }
            }
        }
        println!("unknown: {:?}", m.unknown);
        for (id, p) in all {
            println!("{id} = {:?}", got.get(&p));
        }
    }

    /// By hand, with MSFS running: only asks, and sends nothing to the aircraft.
    #[tokio::test]
    #[ignore]
    async fn cockpit_of_msfs_on_this_pc() {
        let mut m = Msfs::open(&MsfsOptions::default()).await.unwrap();
        let list = m.inputs().await;
        println!("{:?} controls", list.as_ref().map(Vec::len));
        for e in list.unwrap_or_default().iter().step_by(20) {
            println!("{} {:x}", e.name, e.hash);
        }
    }
}
