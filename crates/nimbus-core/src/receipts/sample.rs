//! A sample OFP (KLM1001 Amsterdam - London), for the style preview in
//! the printer settings and for the tests.

use serde_json::{json, Value};

/// A short A320neo flight with takeoff and landing performance.
pub fn sample_ofp() -> Value {
    json!({
        "params": { "units": "kgs", "time_generated": "1765458000" },
        "general": { "icao_airline": "KLM", "flight_number": "1001", "costindex": "30", "initial_altitude": "36000",
                     "route": "LOPIK2S LOPIK L980 LOGAN DCT BIG1E", "route_distance": "203", "avg_wind_comp": "-12",
                     "passengers": "168", "sid_ident": "LOPIK2S", "star_ident": "BIG1E" },
        "origin": { "icao_code": "EHAM", "name": "Amsterdam Schiphol", "plan_rwy": "24", "trans_alt": "3000", "trans_level": "60",
                    "metar": "EHAM 111355Z 23012KT 9999 FEW030 08/04 Q1013 NOSIG" },
        "destination": { "icao_code": "EGLL", "name": "London Heathrow", "plan_rwy": "27L" },
        "alternate": [{ "icao_code": "EGKK" }],
        "atc": { "callsign": "KLM1001" },
        "aircraft": { "icaocode": "A20N", "reg": "PH-NXA" },
        "times": { "sched_out": "1765461900", "sched_off": "1765462800", "sched_on": "1765466100", "sched_in": "1765466400", "est_time_enroute": "3300" },
        "fuel": { "taxi": "200", "enroute_burn": "2600", "contingency": "130", "alternate_burn": "900", "reserve": "1100",
                  "extra": "0", "min_takeoff": "4730", "plan_takeoff": "4730", "plan_ramp": "4930", "plan_landing": "2130" },
        "weights": { "oew": "44200", "pax_count": "168", "bag_count": "150", "cargo": "1200", "payload": "16380",
                     "est_zfw": "60580", "max_zfw": "64300", "est_tow": "65310", "max_tow": "79000", "est_ldw": "62710", "max_ldw": "67400" },
        "tlr": {
            "takeoff": {
                "conditions": { "airport_icao": "EHAM", "planned_runway": "24", "planned_weight": "65310", "wind_direction": "230", "wind_speed": "12", "temperature": "8", "altimeter": "1013", "surface_condition": "dry" },
                "runway": [
                    { "identifier": "24", "length": "11483", "flap_setting": "1+F", "thrust_setting": "FLEX", "bleed_setting": "ON", "anti_ice_setting": "OFF",
                      "flex_temperature": "58", "max_weight": "77800", "limit_code": "F", "speeds_v1": "139", "speeds_vr": "141", "speeds_v2": "145",
                      "distance_decide": "6200", "distance_reject": "7900", "distance_margin": "3583", "headwind_component": "12", "crosswind_component": "1" },
                    { "identifier": "18L", "length": "11155", "flap_setting": "1+F", "thrust_setting": "FLEX", "flex_temperature": "54",
                      "max_weight": "76400", "speeds_v1": "140", "speeds_vr": "142", "speeds_v2": "146" }
                ]
            },
            "landing": {
                "conditions": { "airport_icao": "EGLL", "planned_runway": "27L", "planned_weight": "62710", "flap_setting": "FULL", "wind_direction": "250", "wind_speed": "9", "temperature": "10", "altimeter": "1009" },
                "distance_dry": { "weight": "62710", "flap_setting": "FULL", "brake_setting": "LOW", "reverser_credit": "YES", "speeds_vref": "134", "actual_distance": "3950", "factored_distance": "6720" },
                "distance_wet": { "weight": "62710", "flap_setting": "FULL", "brake_setting": "MED", "reverser_credit": "YES", "speeds_vref": "134", "actual_distance": "4540", "factored_distance": "7720" },
                "runway": [
                    { "identifier": "27L", "length": "12799", "length_lda": "12008", "max_weight_dry": "79400", "max_weight_wet": "77200", "ils_frequency": "109.50", "magnetic_course": "271" },
                    { "identifier": "27R", "length": "12001", "max_weight_dry": "78900", "max_weight_wet": "76600", "ils_frequency": "110.30", "magnetic_course": "271" }
                ]
            }
        }
    })
}
