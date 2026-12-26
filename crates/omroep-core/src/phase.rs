//! Flight phase detection for the cabin: turns telemetry into announcement triggers.
//!
//! This is separate from the tracker's own flight phases on purpose: the cabin
//! cares about moments (doors closed, pushback, engine start, passing 10,000 ft,
//! the seatbelt sign), and each announcement plays at most once per flight.

use serde::Serialize;
use std::collections::HashSet;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Telemetry {
    /// Altitude on the altimeter (ft).
    pub alt_ft: f64,
    pub agl_ft: f64,
    pub on_ground: bool,
    pub gs_kt: f64,
    pub vs_fpm: f64,
    pub ias_kt: f64,
    /// Engines running.
    pub engines: u8,
    pub pushback: bool,
    pub parking_brake: bool,
    pub gear_down: bool,
    pub strobe: bool,
    pub seatbelt: Option<bool>,
    pub door_open: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Phase {
    #[default]
    Unknown,
    Gate,
    Pushback,
    EnginesRunning,
    TaxiOut,
    TakeoffRoll,
    Climb,
    Cruise,
    Descent,
    Approach,
    Rollout,
    TaxiIn,
    Arrived,
}

impl Phase {
    /// Fixed key for the frontend.
    pub fn key(self) -> &'static str {
        match self {
            Phase::Unknown => "unknown",
            Phase::Gate => "gate",
            Phase::Pushback => "pushback",
            Phase::EnginesRunning => "engines",
            Phase::TaxiOut => "taxi_out",
            Phase::TakeoffRoll => "takeoff",
            Phase::Climb => "climb",
            Phase::Cruise => "cruise",
            Phase::Descent => "descent",
            Phase::Approach => "approach",
            Phase::Rollout => "rollout",
            Phase::TaxiIn => "taxi_in",
            Phase::Arrived => "arrived",
        }
    }
}

const TRANSITION_FT: f64 = 10_000.0;

#[derive(Default)]
pub struct PhaseEngine {
    pub phase: Phase,
    fired: HashSet<&'static str>,
    prev: Option<Telemetry>,
    level_timer: f64,
    descend_timer: f64,
}

impl PhaseEngine {
    /// Start over (a new flight).
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// After a (re)connection: forget the last sample, so no false edges appear.
    pub fn forget_sample(&mut self) {
        self.prev = None;
    }

    /// The app was closed during this flight and carries it on: do not play again
    /// what belongs to an earlier part of it.
    pub fn rejoin(&mut self, landed: bool) {
        if self.phase != Phase::Unknown {
            return;
        }
        self.fired.insert("boarding");
        if landed {
            for id in ["doors_closed", "pushback", "engine_start", "taxi_out", "before_takeoff", "takeoff", "climb_10000", "cruise", "top_of_descent", "descent_10000", "approach", "landing", "taxi_in"] {
                self.fired.insert(id);
            }
            self.phase = Phase::TaxiIn;
        }
    }

    fn fire(&mut self, id: &'static str, out: &mut Vec<&'static str>) {
        if self.fired.insert(id) {
            out.push(id);
        }
    }

    fn infer(&mut self, t: &Telemetry) -> Phase {
        if t.on_ground {
            if t.engines == 0 {
                Phase::Gate
            } else if t.gs_kt > 3.0 {
                Phase::TaxiOut
            } else {
                Phase::EnginesRunning
            }
        } else {
            // Connected in mid-air: do not play the earlier announcements any more.
            for id in ["boarding", "doors_closed", "pushback", "engine_start", "taxi_out", "before_takeoff", "takeoff"] {
                self.fired.insert(id);
            }
            if t.alt_ft > TRANSITION_FT {
                self.fired.insert("climb_10000");
            }
            if t.vs_fpm > 500.0 {
                Phase::Climb
            } else if t.vs_fpm < -500.0 {
                self.fired.insert("cruise");
                self.fired.insert("top_of_descent");
                if t.agl_ft < 3000.0 {
                    Phase::Approach
                } else {
                    Phase::Descent
                }
            } else {
                self.fired.insert("cruise");
                Phase::Cruise
            }
        }
    }

    /// Feed one sample; `dt` is the simulated time since the previous one, in
    /// seconds. Returns the announcements to play now.
    pub fn update(&mut self, t: &Telemetry, dt: f64) -> Vec<&'static str> {
        let mut out = Vec::new();

        let Some(p) = self.prev.clone() else {
            if self.phase == Phase::Unknown {
                self.phase = self.infer(t);
                if self.phase == Phase::Gate && t.gs_kt < 1.0 {
                    self.fire("boarding", &mut out);
                }
            }
            self.prev = Some(t.clone());
            return out;
        };

        let eng = t.engines > 0;
        let was_eng = p.engines > 0;
        let airborne = !t.on_ground;
        let pushing = t.on_ground && ((t.pushback && t.gs_kt > 0.3) || (!eng && t.gs_kt > 1.0 && !t.parking_brake));

        // --- Events that can happen in any phase ---
        if let (Some(a), Some(b)) = (p.seatbelt, t.seatbelt) {
            if a != b && airborne && t.agl_ft > 500.0 {
                // The seatbelt sign may change more than once per flight.
                out.push(if b { "seatbelt_on" } else { "seatbelt_off" });
            }
        }
        if airborne {
            if p.alt_ft < TRANSITION_FT && t.alt_ft >= TRANSITION_FT && t.vs_fpm > 200.0 {
                self.fire("climb_10000", &mut out);
            }
            if p.alt_ft > TRANSITION_FT && t.alt_ft <= TRANSITION_FT && t.vs_fpm < -200.0 {
                self.fire("descent_10000", &mut out);
            }
        }

        // --- Phase machine ---
        use Phase::*;
        match self.phase {
            Unknown => self.phase = self.infer(t),
            Gate => {
                if p.door_open == Some(true) && t.door_open == Some(false) {
                    self.fire("doors_closed", &mut out);
                }
                if pushing {
                    self.fire("pushback", &mut out);
                    self.phase = Pushback;
                } else if eng {
                    if !was_eng {
                        self.fire("engine_start", &mut out);
                    }
                    self.phase = EnginesRunning;
                }
            }
            Pushback => {
                if p.door_open == Some(true) && t.door_open == Some(false) {
                    self.fire("doors_closed", &mut out);
                }
                if eng && !was_eng {
                    self.fire("engine_start", &mut out);
                }
                if eng && !t.pushback && t.gs_kt > 6.0 {
                    self.fire("taxi_out", &mut out);
                    self.phase = TaxiOut;
                } else if eng && !t.pushback && t.gs_kt < 1.0 {
                    self.phase = EnginesRunning;
                }
            }
            EnginesRunning => {
                if !eng {
                    self.phase = Gate;
                } else if pushing {
                    self.fire("pushback", &mut out);
                } else if !t.pushback && t.gs_kt > 6.0 {
                    self.fire("taxi_out", &mut out);
                    self.phase = TaxiOut;
                }
            }
            TaxiOut => {
                if t.strobe && !p.strobe {
                    self.fire("before_takeoff", &mut out);
                }
                if t.on_ground && t.gs_kt > 40.0 {
                    self.fire("takeoff", &mut out);
                    self.phase = TakeoffRoll;
                }
            }
            TakeoffRoll => {
                if airborne && t.agl_ft > 30.0 {
                    self.phase = Climb;
                    self.level_timer = 0.0;
                    self.descend_timer = 0.0;
                } else if t.on_ground && t.gs_kt < 25.0 {
                    self.phase = TaxiOut; // rejected takeoff
                }
            }
            Climb => {
                if t.vs_fpm.abs() < 300.0 && t.agl_ft > 2500.0 {
                    self.level_timer += dt;
                } else {
                    self.level_timer = 0.0;
                }
                if t.vs_fpm < -700.0 && t.agl_ft > 1000.0 {
                    self.descend_timer += dt;
                } else {
                    self.descend_timer = 0.0;
                }
                if self.level_timer > 45.0 {
                    self.fire("cruise", &mut out);
                    self.phase = Cruise;
                    self.descend_timer = 0.0;
                } else if self.descend_timer > 20.0 {
                    self.fire("top_of_descent", &mut out);
                    self.phase = Descent;
                }
            }
            Cruise => {
                if t.vs_fpm < -700.0 {
                    self.descend_timer += dt;
                } else {
                    self.descend_timer = 0.0;
                }
                if self.descend_timer > 15.0 {
                    self.fire("top_of_descent", &mut out);
                    self.phase = Descent;
                }
            }
            Descent => {
                if airborne && ((t.gear_down && t.agl_ft < 5000.0) || t.agl_ft < 2500.0) {
                    self.fire("approach", &mut out);
                    self.phase = Approach;
                }
            }
            Approach => {
                if t.agl_ft > 6000.0 {
                    self.phase = Descent; // go-around and high again
                }
            }
            Rollout => {
                if airborne && t.agl_ft > 200.0 {
                    self.phase = Climb; // touch-and-go
                } else if t.on_ground && t.gs_kt < 30.0 {
                    self.fire("taxi_in", &mut out);
                    self.phase = TaxiIn;
                }
            }
            TaxiIn => {
                if !eng {
                    self.fire("arrival", &mut out);
                    self.phase = Arrived;
                }
            }
            Arrived => {
                // Next leg: arm everything again except boarding.
                if (eng && !was_eng) || pushing {
                    self.fired.clear();
                    self.fired.insert("boarding");
                    if pushing {
                        self.fire("pushback", &mut out);
                        self.phase = Pushback;
                    } else {
                        self.fire("engine_start", &mut out);
                        self.phase = EnginesRunning;
                    }
                }
            }
        }

        // Touchdown from any flying phase
        if matches!(self.phase, Climb | Cruise | Descent | Approach) && t.on_ground && !p.on_ground {
            self.fire("landing", &mut out);
            self.phase = Rollout;
        }

        self.prev = Some(t.clone());
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gate() -> Telemetry {
        Telemetry { on_ground: true, parking_brake: true, door_open: Some(true), ..Default::default() }
    }

    #[test]
    fn pushback_without_a_pushback_state_is_found_by_movement() {
        let mut e = PhaseEngine::default();
        assert_eq!(e.update(&gate(), 1.0), ["boarding"]);
        assert_eq!(e.update(&Telemetry { door_open: Some(false), ..gate() }, 1.0), ["doors_closed"]);
        let pushing = Telemetry { parking_brake: false, gs_kt: 2.0, door_open: Some(false), ..gate() };
        assert_eq!(e.update(&pushing, 1.0), ["pushback"]);
        assert_eq!(e.phase, Phase::Pushback);
    }

    #[test]
    fn rejoining_after_landing_goes_on_with_the_arrival() {
        let taxiing = Telemetry { parking_brake: false, gs_kt: 12.0, engines: 2, door_open: Some(false), ..gate() };
        let mut e = PhaseEngine::default();
        e.rejoin(true);
        assert!(e.update(&taxiing, 1.0).is_empty());
        assert_eq!(e.phase, Phase::TaxiIn);
        assert_eq!(e.update(&gate(), 1.0), ["arrival"]);
        // At the gate before the flight: boarding was announced already.
        let mut e = PhaseEngine::default();
        e.rejoin(false);
        assert!(e.update(&gate(), 1.0).is_empty());
        assert_eq!(e.update(&Telemetry { door_open: Some(false), ..gate() }, 1.0), ["doors_closed"]);
    }

    #[test]
    fn joining_in_cruise_skips_the_ground_announcements() {
        let mut e = PhaseEngine::default();
        let cruise = Telemetry { alt_ft: 35_000.0, agl_ft: 34_000.0, gs_kt: 450.0, engines: 2, ..Default::default() };
        assert!(e.update(&cruise, 1.0).is_empty());
        assert_eq!(e.phase, Phase::Cruise);
        assert!(e.update(&cruise, 1.0).is_empty());
    }
}
