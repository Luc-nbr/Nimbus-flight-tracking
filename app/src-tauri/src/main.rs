// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Started by Claude, to set up the controls: no window, only its questions and our answers.
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        return nimbus_core::claude::stdio();
    }
    nimbus_lib::run()
}
