//! Letting Claude set up the controls: the pilot's switch for it, and telling
//! the Claude app where Kronos Flight is. The tools are in `nimbus_core::claude`.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use nimbus_core::claude::Claude;
use nimbus_core::controls::runtime::Controls;
use nimbus_core::tracker::TrackerStatus;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};

use crate::shell::{Shell, ShellSettings};

/// Under this name it is in the list of Claude.
const NAME: &str = "kronos-flight";

pub fn tools(app: &AppHandle, controls: Arc<Controls>, status: tokio::sync::watch::Receiver<TrackerStatus>) -> Arc<Claude> {
    let shell = app.state::<Arc<Shell>>().inner().clone();
    Arc::new(Claude::new(controls, status, Arc::new(move || shell.settings().claude)))
}

#[derive(Serialize)]
pub struct ClaudeState {
    on: bool,
    /// The Claude app is on this computer.
    app: bool,
    connected: bool,
    /// For Claude Code, in a terminal.
    command: String,
}

fn program() -> Result<String, String> {
    std::env::current_exe().map(|p| p.display().to_string()).map_err(|e| e.to_string())
}

/// The port of a copy that is being developed, next to a Kronos Flight that is open.
fn own_port() -> Option<u16> {
    Some(nimbus_core::local_api::port()).filter(|p| *p != nimbus_core::local_api::PORT)
}

/// Where the Claude app keeps its list; the one from the Microsoft Store may have a place of its own.
fn lists() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("APPDATA").map(|d| PathBuf::from(d).join("Claude")).into_iter().collect();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let packages = std::fs::read_dir(PathBuf::from(local).join("Packages")).into_iter().flatten().flatten();
        dirs.extend(packages.filter(|p| p.file_name().to_string_lossy().starts_with("Claude_")).map(|p| p.path().join("LocalCache").join("Roaming").join("Claude")));
    }
    dirs.into_iter().filter(|d| d.is_dir()).map(|d| d.join("claude_desktop_config.json")).collect()
}

/// The list as it is; empty when there is none yet.
fn read(path: &Path) -> Result<Value, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(json!({})),
        Err(e) => return Err(format!("The settings of Claude could not be read: {e}")),
    };
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_str(text).ok().filter(Value::is_object).ok_or_else(|| "The settings of Claude cannot be understood, so nothing was changed.".into())
}

fn is_in(path: &Path, program: &str) -> bool {
    read(path).is_ok_and(|v| v["mcpServers"][NAME]["command"] == program)
}

/// Add Kronos Flight and leave everything else as it is.
fn add(path: &Path, program: &str) -> Result<(), String> {
    let mut v = read(path)?;
    let servers = v.as_object_mut().expect("read gives an object").entry("mcpServers").or_insert_with(|| json!({}));
    let servers = servers.as_object_mut().ok_or("The settings of Claude cannot be understood, so nothing was changed.")?;
    let mut entry = json!({ "command": program, "args": ["mcp"] });
    if let Some(p) = own_port() {
        entry["env"] = json!({ "KRONOS_PORT": p.to_string() });
    }
    servers.insert(NAME.into(), entry);
    let text = serde_json::to_string_pretty(&v).map_err(|e| e.to_string())?;
    let part = path.with_extension("json.kronos");
    std::fs::write(&part, text).and_then(|()| std::fs::rename(&part, path)).map_err(|e| format!("The settings of Claude could not be saved: {e}"))
}

#[tauri::command]
pub fn claude_state(shell: State<'_, Arc<Shell>>) -> Result<ClaudeState, String> {
    let (program, lists) = (program()?, lists());
    Ok(ClaudeState {
        on: shell.settings().claude,
        app: !lists.is_empty(),
        connected: !lists.is_empty() && lists.iter().all(|l| is_in(l, &program)),
        command: format!("claude mcp add {}--scope user {NAME} \"{program}\" mcp", own_port().map(|p| format!("--env KRONOS_PORT={p} ")).unwrap_or_default()),
    })
}

#[tauri::command]
pub fn claude_switch(shell: State<'_, Arc<Shell>>, on: bool) -> Result<(), String> {
    shell.save(ShellSettings { claude: on, ..shell.settings() })
}

#[tauri::command]
pub fn claude_connect() -> Result<(), String> {
    let (program, lists) = (program()?, lists());
    if lists.is_empty() {
        return Err("The Claude app was not found on this computer.".into());
    }
    lists.iter().try_for_each(|l| add(l, &program))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_what_claude_has_already() {
        let dir = std::env::temp_dir().join(format!("kronos-claude-list-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("claude_desktop_config.json");
        let program = r"C:\Users\A pilot\Kronos Flight\nimbus.exe";
        add(&path, program).unwrap();
        assert!(is_in(&path, program));

        std::fs::write(&path, "\u{feff}{\"preferences\":{\"a\":1},\"mcpServers\":{\"files\":{\"command\":\"npx\"}}}").unwrap();
        assert!(!is_in(&path, program));
        add(&path, program).unwrap();
        let v = read(&path).unwrap();
        assert_eq!((&v["preferences"]["a"], &v["mcpServers"]["files"]["command"]), (&json!(1), &json!("npx")));
        assert_eq!(v["mcpServers"][NAME], json!({ "command": program, "args": ["mcp"] }));

        for broken in ["{ nothing", "[]", "{\"mcpServers\":[]}"] {
            std::fs::write(&path, broken).unwrap();
            assert!(add(&path, program).is_err());
            assert_eq!(std::fs::read_to_string(&path).unwrap(), broken);
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
