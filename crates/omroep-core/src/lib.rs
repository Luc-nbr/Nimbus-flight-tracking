//! Omroep: cabin announcements for Kronos Flight.
//!
//! [`phase::PhaseEngine`] turns the tracker's samples into announcement
//! triggers (boarding, pushback, passing 10,000 ft, seatbelt sign, landing, …).
//! [`joystick`] reads joystick and HOTAS buttons in the background, so the
//! pilot can play announcements from the controls while the simulator has focus.
//! Audio itself (the PA sound) is made in the web view.

pub mod joystick;
pub mod phase;

pub use phase::{Phase, PhaseEngine, Telemetry};

use nimbus_core::SimSample;

/// The values the phase engine works with, from a tracker sample.
pub fn telemetry(s: &SimSample) -> Telemetry {
    let engines = if s.engines_running_count > 0 { s.engines_running_count } else { u8::from(s.engines_running) };
    Telemetry {
        alt_ft: s.cabin.indicated_altitude_ft.unwrap_or(s.altitude_ft),
        agl_ft: s.altitude_agl_ft,
        on_ground: s.on_ground,
        gs_kt: s.ground_speed_kt,
        vs_fpm: s.vertical_speed_fpm,
        ias_kt: s.indicated_airspeed_kt,
        engines,
        pushback: s.cabin.pushback.unwrap_or(false),
        parking_brake: s.parking_brake,
        // Without a gear handle value, the approach is found by height alone.
        gear_down: s.cabin.gear_down.unwrap_or(false),
        strobe: s.cabin.strobe.unwrap_or(false),
        seatbelt: s.cabin.seatbelt_sign,
        door_open: s.cabin.door_open,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nimbus_core::replay::{generate_demo_flight, EGLL, EHAM};

    /// The tracker's own demo flight sets off every announcement once, in order.
    #[test]
    fn demo_flight_fires_all_events_in_order() {
        let mut engine = PhaseEngine::default();
        let mut events = Vec::new();
        for s in generate_demo_flight(EHAM, EGLL) {
            events.extend(engine.update(&telemetry(&s), 1.0));
        }
        let expected = [
            "boarding", "doors_closed", "engine_start", "taxi_out", "before_takeoff", "takeoff", "climb_10000", "seatbelt_off",
            "cruise", "top_of_descent", "seatbelt_on", "descent_10000", "approach", "landing", "taxi_in", "arrival",
        ];
        assert_eq!(events, expected);
    }
}
