//! Microsoft Flight Simulator 2020/2024 via SimConnect, implemented directly
//! on the SimConnect wire protocol (named pipe on Windows, or TCP). No SDK,
//! DLL or C bindings needed, so the tracker builds and tests on any platform.

pub mod msfs;
pub mod protocol;

pub use msfs::{run, MsfsOptions};
