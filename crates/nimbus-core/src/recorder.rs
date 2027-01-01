//! Turns a stream of simulator samples into flights: start, phases, takeoff,
//! landing analysis and block times. Pure logic without I/O, so every
//! simulator shares it and it can be tested with synthetic samples.

use std::collections::VecDeque;

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::geo::{distance_nm, heading_diff};
use crate::types::{FlightEvent, FlightEventType, FlightPhase, SimSample};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FlightStatus {
    Active,
    Completed,
    Aborted,
}

impl FlightStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            FlightStatus::Active => "active",
            FlightStatus::Completed => "completed",
            FlightStatus::Aborted => "aborted",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlightSummary {
    pub status: FlightStatus,
    pub phase: FlightPhase,
    pub started_at: i64,
    pub block_off_at: Option<i64>,
    pub takeoff_at: Option<i64>,
    pub landing_at: Option<i64>,
    pub block_on_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub distance_nm: f64,
    pub max_altitude_ft: i64,
    pub fuel_used_kg: Option<f64>,
    pub landing_rate_fpm: Option<i64>,
    pub landing_g: Option<f64>,
    pub landing_pitch_deg: Option<f64>,
    pub landing_bank_deg: Option<f64>,
    pub landing_speed_kt: Option<i64>,
    pub bounces: i64,
    pub start_latitude: f64,
    pub start_longitude: f64,
    /// Part of the flight nobody tracked (the app or the simulator was gone), in ms.
    /// It counts in the flight's times like any other minute.
    #[serde(default)]
    pub untracked_ms: i64,
    /// The simulator was paused for this long since the flight left the gate (before
    /// that: since it started). It does not count in the flight time.
    #[serde(default)]
    pub paused_ms: i64,
    /// The part of it in the air, between takeoff and landing.
    #[serde(default)]
    pub paused_air_ms: i64,
    /// Paused right now, since when; not in the two above yet.
    #[serde(default)]
    pub pause_started_at: Option<i64>,
}

/// Everything needed to carry a flight on in another run of the app.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecorderState {
    summary: FlightSummary,
    last: SimSample,
    last_recorded: Option<SimSample>,
    liftoff_at: Option<i64>,
    liftoff_confirmed: bool,
    liftoff_after_landing: bool,
    pending_touchdown: Option<PendingTouchdown>,
    parked_since: Option<i64>,
    fuel_at_start: Option<f64>,
    was_airborne_ever: bool,
    manual: bool,
}

/// Something the caller should act on after feeding a sample.
#[derive(Debug, Clone, PartialEq)]
pub enum RecorderOutput {
    Started(FlightSummary, SimSample),
    Event(FlightEvent),
    /// A sample worth keeping in the flight path (throttled).
    Position(SimSample, FlightPhase),
    Ended(FlightSummary),
}

/// Tunables (milliseconds unless noted).
#[derive(Debug, Clone)]
pub struct RecorderOptions {
    /// A new airborne phase must hold this long before it is adopted.
    pub phase_hold_ms: i64,
    /// A liftoff becomes a takeoff after this long in the air or above `takeoff_confirm_agl_ft`.
    pub takeoff_confirm_ms: i64,
    pub takeoff_confirm_agl_ft: f64,
    /// Touchdowns this soon after a liftoff that followed a landing are bounces.
    pub bounce_window_ms: i64,
    /// How long after touchdown g-force keeps being collected.
    pub touchdown_settle_ms: i64,
    /// Parked (brake set or engines off) this long after landing ends the flight.
    pub arrived_hold_ms: i64,
    /// Engines off without ever taking off this long aborts the flight.
    pub abandon_hold_ms: i64,
    pub position_interval_air_ms: i64,
    pub position_interval_ground_ms: i64,
    /// Moves faster than this (knots) between samples are slews or teleports.
    pub teleport_speed_kt: f64,
    /// After an interruption: at another place this long means another flight was loaded
    /// (a simulator that is still loading may report other places first).
    pub elsewhere_hold_ms: i64,
    /// After an interruption: no more flying than this is assumed in between.
    pub max_gap_ms: i64,
}

impl Default for RecorderOptions {
    fn default() -> Self {
        Self {
            phase_hold_ms: 4_000,
            takeoff_confirm_ms: 3_000,
            takeoff_confirm_agl_ft: 50.0,
            bounce_window_ms: 15_000,
            touchdown_settle_ms: 2_000,
            arrived_hold_ms: 10_000,
            abandon_hold_ms: 90_000,
            position_interval_air_ms: 4_000,
            position_interval_ground_ms: 10_000,
            teleport_speed_kt: 1_200.0,
            elsewhere_hold_ms: 20_000,
            max_gap_ms: 15 * 60_000,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PendingTouchdown {
    time: i64,
    rate_fpm: f64,
    pitch_deg: f64,
    bank_deg: f64,
    speed_kt: f64,
    max_g: f64,
    latitude: f64,
    longitude: f64,
}

pub struct FlightRecorder {
    opts: RecorderOptions,
    tracking: bool,
    s: Option<FlightSummary>,
    recent: VecDeque<SimSample>,
    last: Option<SimSample>,
    last_recorded: Option<SimSample>,
    candidate_phase: Option<FlightPhase>,
    candidate_since: i64,
    liftoff_at: Option<i64>,
    liftoff_confirmed: bool,
    liftoff_after_landing: bool,
    pending_touchdown: Option<PendingTouchdown>,
    parked_since: Option<i64>,
    engine_off_since: Option<i64>,
    fuel_at_start: Option<f64>,
    was_airborne_ever: bool,
    /// After a flight ends, only movement (not running engines) starts the next one.
    require_movement: bool,
    /// Start flights by themselves (engines on or moving). Off: only [`FlightRecorder::start_now`].
    auto_start: bool,
    /// With auto start: start as soon as the simulator sends a position, even cold and dark.
    start_on_connect: bool,
    /// End the flight by itself once parked after landing (brake set or engines off).
    auto_end: bool,
    /// End the flight when the aircraft is moved to another place (slew, teleport, new flight loaded).
    end_on_teleport: bool,
    /// Started by the pilot: not aborted for standing cold and dark at the gate.
    manual: bool,
    /// Samples stopped mid-flight (the app or the simulator went away): the next
    /// one closes the gap, or shows that another flight was loaded.
    interrupted: bool,
    elsewhere_since: Option<i64>,
    out: Vec<RecorderOutput>,
}

/// Off the ground at zero height and speed: the simulator is still loading.
fn still_loading(s: &SimSample) -> bool {
    !s.on_ground && s.altitude_agl_ft < 10.0 && s.ground_speed_kt < 10.0
}

/// Where MSFS puts the aircraft while its main menu is open.
fn in_menu(s: &SimSample) -> bool {
    s.latitude.abs() < 0.5 && (s.longitude.abs() < 0.5 || (s.longitude.abs() - 90.0).abs() < 0.5)
}

impl Default for FlightRecorder {
    fn default() -> Self {
        Self::new(RecorderOptions::default())
    }
}

impl FlightRecorder {
    pub fn new(opts: RecorderOptions) -> Self {
        Self {
            opts,
            tracking: false,
            s: None,
            recent: VecDeque::new(),
            last: None,
            last_recorded: None,
            candidate_phase: None,
            candidate_since: 0,
            liftoff_at: None,
            liftoff_confirmed: false,
            liftoff_after_landing: false,
            pending_touchdown: None,
            parked_since: None,
            engine_off_since: None,
            fuel_at_start: None,
            was_airborne_ever: false,
            require_movement: false,
            auto_start: true,
            start_on_connect: false,
            auto_end: true,
            end_on_teleport: true,
            manual: false,
            interrupted: false,
            elsewhere_since: None,
            out: Vec::new(),
        }
    }

    /// The running flight as it is now, to carry on later with [`FlightRecorder::restore`].
    pub fn snapshot(&self) -> Option<RecorderState> {
        if !self.tracking {
            return None;
        }
        Some(RecorderState {
            summary: self.s.clone()?,
            last: self.last.clone()?,
            last_recorded: self.last_recorded.clone(),
            liftoff_at: self.liftoff_at,
            liftoff_confirmed: self.liftoff_confirmed,
            liftoff_after_landing: self.liftoff_after_landing,
            pending_touchdown: self.pending_touchdown.clone(),
            parked_since: self.parked_since,
            fuel_at_start: self.fuel_at_start,
            was_airborne_ever: self.was_airborne_ever,
            manual: self.manual,
        })
    }

    /// Carry a saved flight on; the next sample closes the gap.
    pub fn restore(&mut self, state: RecorderState) {
        self.tracking = true;
        self.s = Some(state.summary);
        self.last = Some(state.last);
        self.last_recorded = state.last_recorded;
        self.liftoff_at = state.liftoff_at;
        self.liftoff_confirmed = state.liftoff_confirmed;
        self.liftoff_after_landing = state.liftoff_after_landing;
        self.pending_touchdown = state.pending_touchdown;
        self.parked_since = state.parked_since;
        self.fuel_at_start = state.fuel_at_start;
        self.was_airborne_ever = state.was_airborne_ever;
        self.manual = state.manual;
        self.interrupt();
    }

    /// The samples stopped mid-flight: keep the flight and wait for the next one.
    pub fn interrupt(&mut self) {
        self.interrupted = self.tracking;
        self.elsewhere_since = None;
    }

    /// Waiting to carry on after an interruption.
    pub fn is_interrupted(&self) -> bool {
        self.tracking && self.interrupted
    }

    pub fn is_tracking(&self) -> bool {
        self.tracking
    }

    /// Whether flights start by themselves when the engines run or the aircraft moves.
    pub fn set_auto_start(&mut self, on: bool) {
        self.auto_start = on;
    }

    /// With auto start on: start right away when the simulator connects, even cold and dark.
    pub fn set_start_on_connect(&mut self, on: bool) {
        self.start_on_connect = on;
    }

    /// Whether a flight ends by itself once parked after landing.
    pub fn set_auto_end(&mut self, on: bool) {
        self.auto_end = on;
    }

    /// Whether moving the aircraft to another place ends the flight.
    pub fn set_end_on_teleport(&mut self, on: bool) {
        self.end_on_teleport = on;
    }

    /// Too far between two samples to have flown it: a slew, teleport or newly loaded flight.
    fn is_teleport(&self, prev: &SimSample, cur: &SimSample) -> bool {
        let d = distance_nm(prev.latitude, prev.longitude, cur.latitude, cur.longitude);
        if d < 2.0 {
            return false;
        }
        let dt_h = (cur.time - prev.time) as f64 / 3_600_000.0;
        dt_h <= 0.0 || d / dt_h > self.opts.teleport_speed_kt
    }

    /// Start a flight now, at the latest sample (the pilot pressed Start).
    /// Empty when a flight is already running or no sample has arrived yet.
    pub fn start_now(&mut self) -> Vec<RecorderOutput> {
        if self.tracking {
            return Vec::new();
        }
        let Some(sample) = self.last.clone() else { return Vec::new() };
        self.begin(&sample);
        self.manual = true;
        self.record_position(&sample);
        std::mem::take(&mut self.out)
    }

    /// The current (or last finished) flight.
    pub fn summary(&self) -> Option<&FlightSummary> {
        self.s.as_ref()
    }

    pub fn last_sample(&self) -> Option<&SimSample> {
        self.last.as_ref()
    }

    /// The simulator was paused at this moment (or runs again): the flight time stands still in between.
    pub fn set_paused(&mut self, since: Option<i64>, now: i64) {
        // Gone in between: the first sample after it decides.
        if !self.tracking || self.interrupted {
            return;
        }
        match since {
            Some(t) => {
                let s = self.summ_mut();
                let t = t.max(s.started_at);
                s.pause_started_at.get_or_insert(t);
            }
            None => {
                self.count_pause(now);
            }
        }
    }

    pub fn is_paused(&self) -> bool {
        self.tracking && self.s.as_ref().is_some_and(|s| s.pause_started_at.is_some())
    }

    /// The pause is over: leave it out of the flight time. Returns how long it was.
    fn count_pause(&mut self, until: i64) -> i64 {
        let Some(since) = self.summ_mut().pause_started_at.take() else { return 0 };
        let ms = (until - since).max(0);
        // Things that take a while do not go on during a pause.
        self.candidate_phase = None;
        self.engine_off_since = self.engine_off_since.map(|t| t + ms);
        let parked = self.parked_since.is_some();
        let in_air = self.last.as_ref().is_some_and(|l| !l.on_ground);
        let s = self.summ_mut();
        // At the gate again the flight time is over already.
        if s.block_on_at.is_none() && !parked {
            s.paused_ms += ms;
            if in_air && s.takeoff_at.is_some() {
                s.paused_air_ms += ms;
            }
        }
        ms
    }

    pub fn update(&mut self, sample: SimSample) -> Vec<RecorderOutput> {
        if sample.paused {
            self.set_paused(Some(sample.time), sample.time);
            return Vec::new();
        }
        if !sample.latitude.is_finite() || !sample.longitude.is_finite() {
            return Vec::new();
        }
        let bridged = self.is_interrupted();
        if bridged {
            if still_loading(&sample) || in_menu(&sample) {
                self.elsewhere_since = None;
                return Vec::new();
            }
            if self.end_on_teleport && self.is_elsewhere(&sample) {
                let since = *self.elsewhere_since.get_or_insert(sample.time);
                if sample.time - since < self.opts.elsewhere_hold_ms {
                    return Vec::new();
                }
                return self.end_moved(sample);
            }
            self.bridge_gap(&sample);
        } else {
            self.set_paused(None, sample.time);
        }
        let just_started = !self.tracking;
        // The main menu, or an aircraft that is still being put in its place: no flight to begin.
        if !self.tracking && (in_menu(&sample) || still_loading(&sample)) {
            self.last = None;
            return Vec::new();
        }
        if !self.tracking {
            let moving = sample.ground_speed_kt > 3.0 || !sample.on_ground;
            let ready = sample.engines_running || self.start_on_connect;
            if self.auto_start && (moving || (ready && !self.require_movement)) {
                self.begin(&sample);
                // Started at the gate before the engines run: wait for the pilot, like a manual start.
                self.manual = self.start_on_connect;
            } else {
                self.last = Some(sample);
                return Vec::new();
            }
        }

        let prev = self.last.clone();
        if self.end_on_teleport && !just_started && !bridged && prev.as_ref().is_some_and(|p| self.is_teleport(p, &sample)) {
            return self.end_moved(sample);
        }
        self.recent.push_back(sample.clone());
        while self.recent.front().is_some_and(|r| r.time < sample.time - 20_000) {
            self.recent.pop_front();
        }

        if let Some(prev) = &prev {
            self.accumulate(prev, &sample);
        }
        if !sample.on_ground {
            let s = self.s.as_mut().unwrap();
            s.max_altitude_ft = s.max_altitude_ft.max(sample.altitude_ft.round() as i64);
        }
        if let Some(prev) = &prev {
            self.handle_ground_transitions(prev, &sample);
        }
        self.handle_pending_touchdown(&sample);
        self.handle_block_off(&sample);
        self.update_phase(&sample);
        self.record_position(&sample);
        self.last = Some(sample.clone());
        self.handle_end(&sample);
        std::mem::take(&mut self.out)
    }

    /// Stop tracking now, e.g. because the simulator closed or the app quits.
    pub fn finish(&mut self, time: i64) -> Vec<RecorderOutput> {
        if !self.tracking {
            return Vec::new();
        }
        if self.pending_touchdown.is_some() {
            self.finalize_touchdown();
        }
        self.count_pause(time);
        let status = if self.summ().landing_at.is_some() { FlightStatus::Completed } else { FlightStatus::Aborted };
        self.end(status, time);
        std::mem::take(&mut self.out)
    }

    // ------------------------------------------------------------------

    /// The aircraft is at another place now: end the flight where it was.
    fn end_moved(&mut self, sample: SimSample) -> Vec<RecorderOutput> {
        if self.pending_touchdown.is_some() {
            self.finalize_touchdown();
        }
        let status = if self.summ().landing_at.is_some() { FlightStatus::Completed } else { FlightStatus::Aborted };
        let ended_at = self.last.as_ref().map_or(sample.time, |p| p.time);
        // It ends before the pause.
        self.summ_mut().pause_started_at = None;
        self.end(status, ended_at);
        if let Some(FlightEvent { data, .. }) = self.out.iter_mut().rev().find_map(|o| match o {
            RecorderOutput::Event(e) if matches!(e.kind, FlightEventType::FlightCompleted | FlightEventType::FlightAborted) => Some(e),
            _ => None,
        }) {
            data["reason"] = json!("teleport");
        }
        self.last = Some(sample);
        std::mem::take(&mut self.out)
    }

    /// After an interruption: too far away to have been flown in the meantime at
    /// about the speed before or after it, so another flight was loaded.
    fn is_elsewhere(&self, cur: &SimSample) -> bool {
        let Some(prev) = &self.last else { return false };
        let d = distance_nm(prev.latitude, prev.longitude, cur.latitude, cur.longitude);
        if d < 2.0 {
            return false;
        }
        let dt_h = (cur.time - prev.time).clamp(0, self.opts.max_gap_ms) as f64 / 3_600_000.0;
        let speed = (prev.ground_speed_kt.max(cur.ground_speed_kt) * 2.5 + 60.0).min(self.opts.teleport_speed_kt);
        // Plus the length of a long taxi or an autosave made a little earlier.
        d > speed * dt_h + 3.0
    }

    /// Carry on after an interruption. The time in between counts; what happened
    /// in it (leaving the gate, takeoff, landing) is estimated from both ends.
    fn bridge_gap(&mut self, cur: &SimSample) {
        self.interrupted = false;
        self.elsewhere_since = None;
        let Some(prev) = self.last.clone() else { return };
        self.recent.clear();
        self.candidate_phase = None;
        self.engine_off_since = None;
        if self.pending_touchdown.is_some() {
            self.finalize_touchdown();
        }
        let d = distance_nm(prev.latitude, prev.longitude, cur.latitude, cur.longitude);
        // Paused when it went away, and still about there: it stood still all that time.
        let mut paused = 0;
        if d < 3.0 {
            paused = self.count_pause(cur.time);
        }
        if paused == 0 {
            self.summ_mut().pause_started_at = None;
            self.summ_mut().untracked_ms += (cur.time - prev.time).max(0);
        }
        let estimated = |kind, time, at: &SimSample| {
            RecorderOutput::Event(FlightEvent { kind, time, latitude: at.latitude, longitude: at.longitude, data: json!({ "estimated": true }) })
        };

        // Left the gate somewhere in between.
        let left = !cur.on_ground || cur.ground_speed_kt > 1.0 || d > 0.05;
        if prev.on_ground && left && self.summ().block_off_at.is_none() && self.summ().takeoff_at.is_none() {
            self.summ_mut().block_off_at = Some(prev.time);
            self.summ_mut().paused_ms = paused;
            self.out.push(estimated(FlightEventType::BlockOff, prev.time, &prev));
        }
        if prev.on_ground && !cur.on_ground {
            // Took off: as long ago as climbing to this height takes.
            let climb_ms = (cur.altitude_agl_ft.max(0.0) / 2_000.0 * 60_000.0) as i64;
            let liftoff = (cur.time - climb_ms).max(prev.time);
            self.liftoff_after_landing = self.summ().landing_at.is_some();
            self.liftoff_at = Some(liftoff);
            self.liftoff_confirmed = true;
            self.was_airborne_ever = true;
            if self.summ().takeoff_at.is_none() {
                self.summ_mut().takeoff_at = Some(liftoff);
                self.out.push(estimated(FlightEventType::Takeoff, liftoff, &prev));
            }
        } else if !prev.on_ground && cur.on_ground {
            let was_flying = std::mem::replace(&mut self.liftoff_confirmed, false);
            self.liftoff_at = None;
            if was_flying {
                // Landed: when descending from the last known height would have brought it
                // down. How hard is unknown, so there is no landing rate.
                let descent_ms = (prev.altitude_agl_ft.max(0.0) / 1_500.0 * 60_000.0) as i64;
                let landing = (prev.time + descent_ms).min(cur.time);
                let s = self.summ_mut();
                s.landing_at = Some(landing);
                s.landing_rate_fpm = None;
                s.landing_g = None;
                s.landing_pitch_deg = None;
                s.landing_bank_deg = None;
                s.landing_speed_kt = None;
                s.bounces = 0;
                if cur.ground_speed_kt <= 1.0 {
                    s.distance_nm += d; // parked by now: the normal count skips a standing aircraft
                }
                self.out.push(estimated(FlightEventType::Touchdown, landing, cur));
            }
        }
        // The change between ground and air is dealt with here, not as a landing of 0 fpm.
        self.last = Some(SimSample { on_ground: cur.on_ground, ..prev });
    }

    fn summ(&self) -> &FlightSummary {
        self.s.as_ref().expect("tracking without summary")
    }

    fn summ_mut(&mut self) -> &mut FlightSummary {
        self.s.as_mut().expect("tracking without summary")
    }

    fn begin(&mut self, sample: &SimSample) {
        self.tracking = true;
        self.interrupted = false;
        self.manual = false;
        self.recent.clear();
        self.last_recorded = None;
        self.candidate_phase = None;
        self.liftoff_at = if sample.on_ground { None } else { Some(sample.time) };
        self.liftoff_confirmed = !sample.on_ground;
        self.liftoff_after_landing = false;
        self.pending_touchdown = None;
        self.parked_since = None;
        self.engine_off_since = None;
        self.fuel_at_start = sample.fuel_kg;
        self.was_airborne_ever = !sample.on_ground;
        let phase = if !sample.on_ground {
            FlightPhase::Cruise
        } else if sample.ground_speed_kt > 1.0 {
            FlightPhase::TaxiOut
        } else {
            FlightPhase::Preflight
        };
        let s = FlightSummary {
            status: FlightStatus::Active,
            phase,
            started_at: sample.time,
            block_off_at: None,
            takeoff_at: None,
            landing_at: None,
            block_on_at: None,
            ended_at: None,
            distance_nm: 0.0,
            max_altitude_ft: if sample.on_ground { 0 } else { sample.altitude_ft.round() as i64 },
            fuel_used_kg: None,
            landing_rate_fpm: None,
            landing_g: None,
            landing_pitch_deg: None,
            landing_bank_deg: None,
            landing_speed_kt: None,
            bounces: 0,
            start_latitude: sample.latitude,
            start_longitude: sample.longitude,
            untracked_ms: 0,
            paused_ms: 0,
            paused_air_ms: 0,
            pause_started_at: None,
        };
        self.out.push(RecorderOutput::Started(s.clone(), sample.clone()));
        self.s = Some(s);
        self.emit(FlightEventType::FlightStarted, sample, json!({ "onGround": sample.on_ground }));
    }

    fn accumulate(&mut self, prev: &SimSample, cur: &SimSample) {
        let dt_h = (cur.time - prev.time) as f64 / 3_600_000.0;
        if dt_h <= 0.0 {
            return;
        }
        let d = distance_nm(prev.latitude, prev.longitude, cur.latitude, cur.longitude);
        if d / dt_h > self.opts.teleport_speed_kt {
            return; // slew, teleport or sim reload
        }
        if cur.ground_speed_kt > 1.0 || !cur.on_ground {
            self.summ_mut().distance_nm += d;
        }
    }

    fn handle_ground_transitions(&mut self, prev: &SimSample, cur: &SimSample) {
        // Ground -> air
        if prev.on_ground && !cur.on_ground {
            self.liftoff_at = Some(cur.time);
            self.liftoff_confirmed = false;
            self.liftoff_after_landing = self.summ().landing_at.is_some();
        }

        // Confirm a takeoff once clearly airborne (filters ground bumps).
        if let (false, Some(liftoff), false) = (cur.on_ground, self.liftoff_at, self.liftoff_confirmed) {
            if cur.time - liftoff >= self.opts.takeoff_confirm_ms || cur.altitude_agl_ft > self.opts.takeoff_confirm_agl_ft {
                self.liftoff_confirmed = true;
                self.was_airborne_ever = true;
                if self.summ().takeoff_at.is_none() {
                    self.summ_mut().takeoff_at = Some(liftoff);
                    self.set_phase(FlightPhase::Takeoff, cur);
                    self.emit(
                        FlightEventType::Takeoff,
                        cur,
                        json!({
                            "indicatedAirspeedKt": cur.indicated_airspeed_kt.round(),
                            "headingDeg": cur.heading_deg.round(),
                        }),
                    );
                }
            }
        }

        // Air -> ground
        if !prev.on_ground && cur.on_ground {
            let Some(liftoff) = self.liftoff_at.take() else { return };
            let airborne_ms = cur.time - liftoff;
            let confirmed = std::mem::replace(&mut self.liftoff_confirmed, false);
            if !confirmed && !self.liftoff_after_landing && self.summ().landing_at.is_none() {
                return; // a bump during the takeoff roll or taxi, not a flight
            }
            if self.summ().landing_at.is_some() && self.liftoff_after_landing && airborne_ms < self.opts.bounce_window_ms {
                self.summ_mut().bounces += 1;
                let n = self.summ().bounces;
                let rate = self.touchdown_rate(cur).round();
                self.emit(FlightEventType::Bounce, cur, json!({ "verticalSpeedFpm": rate, "number": n }));
                return;
            }
            self.start_touchdown(prev, cur);
        }
    }

    fn touchdown_rate(&self, cur: &SimSample) -> f64 {
        if let Some(td) = cur.touchdown {
            return td.vertical_speed_fpm;
        }
        // Most negative vertical speed in the 2 seconds before contact.
        let min = self
            .recent
            .iter()
            .filter(|r| r.time >= cur.time - 2_000 && r.time <= cur.time && !r.on_ground)
            .map(|r| r.vertical_speed_fpm)
            .fold(f64::INFINITY, f64::min);
        let min = if min.is_finite() { min } else { cur.vertical_speed_fpm };
        min.min(0.0)
    }

    fn start_touchdown(&mut self, prev: &SimSample, cur: &SimSample) {
        if self.pending_touchdown.is_some() {
            self.finalize_touchdown();
        }
        // A new landing (or the next one after a touch-and-go).
        let s = self.summ_mut();
        s.bounces = 0;
        s.landing_at = Some(cur.time);
        let max_g = self
            .recent
            .iter()
            .filter(|r| r.time >= cur.time - 1_000)
            .map(|r| r.g_force)
            .fold(cur.g_force, f64::max);
        self.pending_touchdown = Some(PendingTouchdown {
            time: cur.time,
            rate_fpm: self.touchdown_rate(cur),
            pitch_deg: cur.touchdown.and_then(|t| t.pitch_deg).unwrap_or(prev.pitch_deg),
            bank_deg: cur.touchdown.and_then(|t| t.bank_deg).unwrap_or(prev.bank_deg),
            speed_kt: prev.indicated_airspeed_kt,
            max_g,
            latitude: cur.latitude,
            longitude: cur.longitude,
        });
        self.set_phase(FlightPhase::Landing, cur);
    }

    fn handle_pending_touchdown(&mut self, cur: &SimSample) {
        let settle = self.opts.touchdown_settle_ms;
        let Some(td) = self.pending_touchdown.as_mut() else { return };
        td.max_g = td.max_g.max(cur.g_force);
        if let Some(sim_td) = cur.touchdown {
            if cur.time - td.time <= settle {
                // MSFS may deliver its own touchdown values a moment after contact.
                td.rate_fpm = sim_td.vertical_speed_fpm;
                if let Some(p) = sim_td.pitch_deg {
                    td.pitch_deg = p;
                }
                if let Some(b) = sim_td.bank_deg {
                    td.bank_deg = b;
                }
            }
        }
        if cur.time - td.time >= settle {
            self.finalize_touchdown();
        }
    }

    fn finalize_touchdown(&mut self) {
        let Some(td) = self.pending_touchdown.take() else { return };
        let rate = td.rate_fpm.round() as i64;
        let g = (td.max_g * 100.0).round() / 100.0;
        let pitch = (td.pitch_deg * 10.0).round() / 10.0;
        let bank = (td.bank_deg * 10.0).round() / 10.0;
        let speed = td.speed_kt.round() as i64;
        let s = self.summ_mut();
        s.landing_rate_fpm = Some(rate);
        s.landing_g = Some(g);
        s.landing_pitch_deg = Some(pitch);
        s.landing_bank_deg = Some(bank);
        s.landing_speed_kt = Some(speed);
        self.out.push(RecorderOutput::Event(FlightEvent {
            kind: FlightEventType::Touchdown,
            time: td.time,
            latitude: td.latitude,
            longitude: td.longitude,
            data: json!({
                "verticalSpeedFpm": rate,
                "gForce": g,
                "pitchDeg": pitch,
                "bankDeg": bank,
                "speedKt": speed,
                "rating": rate_landing(Some(rate)),
            }),
        }));
    }

    fn handle_block_off(&mut self, cur: &SimSample) {
        let s = self.summ();
        if s.block_off_at.is_none() && s.takeoff_at.is_none() && cur.on_ground && cur.ground_speed_kt > 1.0 {
            self.summ_mut().block_off_at = Some(cur.time);
            // The flight time starts here: what was paused before it does not matter.
            self.summ_mut().paused_ms = 0;
            if cur.fuel_kg.is_some() {
                self.fuel_at_start = cur.fuel_kg;
            }
            self.emit(FlightEventType::BlockOff, cur, json!({}));
        }
    }

    fn average_vs(&self, now: i64) -> f64 {
        let (sum, n) = self
            .recent
            .iter()
            .filter(|r| r.time >= now - 6_000)
            .fold((0.0, 0usize), |(s, n), r| (s + r.vertical_speed_fpm, n + 1));
        if n == 0 { 0.0 } else { sum / n as f64 }
    }

    fn air_phase(&self, cur: &SimSample) -> FlightPhase {
        use FlightPhase::*;
        let vs = self.average_vs(cur.time);
        let phase = self.summ().phase;
        let agl = cur.altitude_agl_ft;
        if phase == Takeoff && agl < 1_000.0 && vs > -200.0 {
            return Takeoff;
        }
        if vs > 400.0 {
            return Climb;
        }
        if vs < -400.0 {
            return if agl < 3_000.0 { Approach } else { Descent };
        }
        // Level flight
        if phase == Approach || ((phase == Descent || phase == Landing) && agl < 3_000.0) {
            return Approach;
        }
        if phase == Descent {
            return Descent;
        }
        Cruise
    }

    fn ground_phase(&self, cur: &SimSample) -> FlightPhase {
        use FlightPhase::*;
        let s = self.summ();
        if s.landing_at.is_none() {
            if cur.ground_speed_kt > 40.0 {
                return Takeoff;
            }
            if cur.ground_speed_kt > 1.0 || s.block_off_at.is_some() {
                return TaxiOut;
            }
            return Preflight;
        }
        if s.phase == Arrived {
            return Arrived;
        }
        if cur.ground_speed_kt > 40.0 { Landing } else { TaxiIn }
    }

    fn update_phase(&mut self, cur: &SimSample) {
        if cur.on_ground {
            self.candidate_phase = None;
            let next = self.ground_phase(cur);
            // Bounces keep the landing phase until the touchdown is settled.
            let holding_landing = self.summ().phase == FlightPhase::Landing && self.pending_touchdown.is_some();
            if next != self.summ().phase && !holding_landing {
                self.set_phase(next, cur);
            }
            return;
        }
        if !self.liftoff_confirmed && self.liftoff_at.is_some() {
            return; // wait for takeoff confirmation
        }
        let next = self.air_phase(cur);
        if next == self.summ().phase {
            self.candidate_phase = None;
            return;
        }
        if self.candidate_phase != Some(next) {
            self.candidate_phase = Some(next);
            self.candidate_since = cur.time;
            return;
        }
        if cur.time - self.candidate_since >= self.opts.phase_hold_ms {
            let from = self.summ().phase;
            self.candidate_phase = None;
            if from == FlightPhase::Approach && next == FlightPhase::Climb && cur.altitude_agl_ft < 2_500.0 {
                self.emit(FlightEventType::GoAround, cur, json!({ "altitudeAglFt": cur.altitude_agl_ft.round() }));
            }
            self.set_phase(next, cur);
        }
    }

    fn set_phase(&mut self, phase: FlightPhase, cur: &SimSample) {
        let from = self.summ().phase;
        if from == phase {
            return;
        }
        self.summ_mut().phase = phase;
        self.emit(FlightEventType::Phase, cur, json!({ "from": from.as_str(), "to": phase.as_str() }));
    }

    fn record_position(&mut self, cur: &SimSample) {
        let interval = if cur.on_ground { self.opts.position_interval_ground_ms } else { self.opts.position_interval_air_ms };
        let keep = match &self.last_recorded {
            None => true,
            Some(last) => {
                let elapsed = cur.time - last.time;
                let mut keep = elapsed >= interval || last.on_ground != cur.on_ground;
                if !keep && elapsed >= 1_000 {
                    keep = heading_diff(last.heading_deg, cur.heading_deg).abs() > 15.0
                        || (cur.altitude_ft - last.altitude_ft).abs() > 500.0;
                }
                let standing = cur.on_ground && last.on_ground && cur.ground_speed_kt < 1.0 && last.ground_speed_kt < 1.0;
                if standing && elapsed < 60_000 {
                    keep = false; // standing still: one point a minute is plenty
                }
                keep
            }
        };
        if keep {
            self.last_recorded = Some(cur.clone());
            let phase = self.summ().phase;
            self.out.push(RecorderOutput::Position(cur.clone(), phase));
        }
    }

    fn handle_end(&mut self, cur: &SimSample) {
        if !self.tracking {
            return;
        }
        let stopped = cur.on_ground && cur.ground_speed_kt < 1.0;
        if self.summ().landing_at.is_some() && self.pending_touchdown.is_none() {
            if stopped && (cur.parking_brake || !cur.engines_running) {
                let since = *self.parked_since.get_or_insert(cur.time);
                if cur.time - since >= self.opts.arrived_hold_ms {
                    if self.summ().phase != FlightPhase::Arrived {
                        self.summ_mut().block_on_at = Some(since);
                        self.set_phase(FlightPhase::Arrived, cur);
                        self.emit(FlightEventType::BlockOn, cur, json!({}));
                    }
                    if self.auto_end {
                        self.end(FlightStatus::Completed, cur.time);
                    }
                }
            } else {
                self.parked_since = None;
            }
            return;
        }
        if !self.was_airborne_ever && !self.manual && stopped && !cur.engines_running {
            let since = *self.engine_off_since.get_or_insert(cur.time);
            if cur.time - since >= self.opts.abandon_hold_ms {
                self.end(FlightStatus::Aborted, cur.time);
            }
        } else {
            self.engine_off_since = None;
        }
    }

    fn end(&mut self, status: FlightStatus, time: i64) {
        let last_fuel = self.last.as_ref().and_then(|l| l.fuel_kg);
        let fuel_at_start = self.fuel_at_start;
        let s = self.summ_mut();
        if let (Some(start), Some(end)) = (fuel_at_start, last_fuel) {
            let used = start - end;
            s.fuel_used_kg = (used >= 0.0).then(|| (used * 10.0).round() / 10.0);
        }
        s.status = status;
        s.ended_at = Some(time);
        s.distance_nm = (s.distance_nm * 10.0).round() / 10.0;
        let distance = s.distance_nm;
        if let Some(last) = self.last.clone() {
            let kind = if status == FlightStatus::Completed { FlightEventType::FlightCompleted } else { FlightEventType::FlightAborted };
            self.emit(kind, &last, json!({ "distanceNm": distance }));
        }
        self.tracking = false;
        self.interrupted = false;
        self.require_movement = true;
        self.out.push(RecorderOutput::Ended(self.summ().clone()));
    }

    fn emit(&mut self, kind: FlightEventType, sample: &SimSample, data: serde_json::Value) {
        self.out.push(RecorderOutput::Event(FlightEvent {
            kind,
            time: sample.time,
            latitude: sample.latitude,
            longitude: sample.longitude,
            data,
        }));
    }
}

/// Human rating for a landing rate in fpm (negative = descending).
pub fn rate_landing(fpm: Option<i64>) -> &'static str {
    match fpm.map(|v| v.abs()) {
        None => "unknown",
        Some(v) if v < 60 => "butter",
        Some(v) if v < 180 => "smooth",
        Some(v) if v < 300 => "firm",
        Some(v) if v < 600 => "hard",
        Some(_) => "very hard",
    }
}
