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
        }
    }
}

#[derive(Debug, Clone)]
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
    out: Vec<RecorderOutput>,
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
            out: Vec::new(),
        }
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

    pub fn update(&mut self, sample: SimSample) -> Vec<RecorderOutput> {
        if sample.paused || !sample.latitude.is_finite() || !sample.longitude.is_finite() {
            return Vec::new();
        }
        let just_started = !self.tracking;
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
        if self.end_on_teleport && !just_started && prev.as_ref().is_some_and(|p| self.is_teleport(p, &sample)) {
            if self.pending_touchdown.is_some() {
                self.finalize_touchdown();
            }
            let status = if self.summ().landing_at.is_some() { FlightStatus::Completed } else { FlightStatus::Aborted };
            let ended_at = prev.as_ref().map_or(sample.time, |p| p.time);
            self.end(status, ended_at);
            if let Some(FlightEvent { data, .. }) = self.out.iter_mut().rev().find_map(|o| match o {
                RecorderOutput::Event(e) if matches!(e.kind, FlightEventType::FlightCompleted | FlightEventType::FlightAborted) => Some(e),
                _ => None,
            }) {
                data["reason"] = json!("teleport");
            }
            self.last = Some(sample);
            return std::mem::take(&mut self.out);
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
        let status = if self.summ().landing_at.is_some() { FlightStatus::Completed } else { FlightStatus::Aborted };
        self.end(status, time);
        std::mem::take(&mut self.out)
    }

    // ------------------------------------------------------------------

    fn summ(&self) -> &FlightSummary {
        self.s.as_ref().expect("tracking without summary")
    }

    fn summ_mut(&mut self) -> &mut FlightSummary {
        self.s.as_mut().expect("tracking without summary")
    }

    fn begin(&mut self, sample: &SimSample) {
        self.tracking = true;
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
