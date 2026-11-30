//! The Rust SimConnect encoder must produce exactly the bytes of the
//! battle-tested node-simconnect library. Fixtures come from
//! tests/fixtures/generate_simconnect_packets.cjs.

use nimbus_core::simconnect::protocol::*;

fn fixture(name: &str) -> Vec<u8> {
    let json: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/simconnect_packets.json")).unwrap();
    let hex = json[name].as_str().unwrap();
    (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect()
}

#[test]
fn open_matches_reference() {
    assert_eq!(open("Nimbus Tracker", 0), fixture("open"));
}

#[test]
fn add_to_data_definition_matches_reference() {
    assert_eq!(add_to_data_definition(0, "PLANE LATITUDE", Some("degrees"), DataType::Float64, 1), fixture("add_latitude"));
    assert_eq!(add_to_data_definition(1, "TITLE", None, DataType::String256, 2), fixture("add_title"));
}

#[test]
fn request_data_matches_reference() {
    assert_eq!(
        request_data_on_sim_object(0, 0, OBJECT_ID_USER, Period::SimFrame, 0, 0, 3, 0, 3),
        fixture("request_main")
    );
    assert_eq!(
        request_data_on_sim_object(2, 2, OBJECT_ID_USER, Period::VisualFrame, DATA_REQUEST_FLAG_CHANGED, 0, 0, 0, 4),
        fixture("request_touchdown")
    );
}

#[test]
fn subscribe_matches_reference() {
    assert_eq!(subscribe_to_system_event(0, "Pause", 5), fixture("subscribe_pause"));
}

#[test]
fn request_traffic_matches_reference() {
    assert_eq!(request_data_on_sim_object_type(3, 3, 100_000, SIMOBJECT_TYPE_AIRCRAFT, 6), fixture("request_traffic"));
}
