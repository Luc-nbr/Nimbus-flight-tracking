//! Kronos Flight tracking engine.
//!
//! Connects to Microsoft Flight Simulator (SimConnect) and X-Plane (UDP),
//! turns the sample stream into flights (phases, takeoff, landing analysis,
//! block times) and uploads them to the Kronos Flight Supabase backend with an
//! offline-safe queue. No GUI code lives here: the Tauri app and the headless
//! binary both drive it through [`tracker::Tracker`].

pub mod addons;
pub mod claude;
pub mod controls;
pub mod geo;
pub mod hangar;
pub mod local_api;
pub mod msfs_flight;
pub mod pc;
pub mod programs;
pub mod receipts;
pub mod recorder;
pub mod replay;
pub mod saved_flight;
pub mod sayintentions;
pub mod scenery;
pub mod screenshots;
pub mod simbrief;
pub mod simconnect;
pub mod supabase;
pub mod tracker;
pub mod types;
pub mod uploader;
pub mod xplane;

pub use types::*;

/// Re-exported so the app uses the same HTTP client version.
pub use reqwest;
