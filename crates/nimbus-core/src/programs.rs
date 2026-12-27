//! Other programs on this PC: starting and closing them, whether they run, and
//! when the simulator starts, connects and closes.

use std::path::Path;
use std::time::{Duration, Instant};

/// The simulators a program can go with, by the name of their file.
const SIMULATORS: [&str; 3] = ["FlightSimulator2024.exe", "FlightSimulator.exe", "X-Plane.exe"];
/// After its process is gone this long, the simulator is closed.
const CLOSED: Duration = Duration::from_secs(10);
/// A simulator on another PC is only seen by its connection, which may drop for a while.
const CLOSED_ELSEWHERE: Duration = Duration::from_secs(120);
/// A connection this soon after Kronos Flight opened is with a simulator that ran already.
const RAN_ALREADY: Duration = Duration::from_secs(30);

/// Whether a simulator runs on this PC.
pub fn any_simulator_runs() -> bool {
    #[cfg(windows)]
    return processes().iter().any(|(_, name)| SIMULATORS.iter().any(|s| name.eq_ignore_ascii_case(s)));
    #[cfg(not(windows))]
    false
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Moment {
    Started,
    Connected,
    Closed,
}

/// Follows the simulator from its start until it closes. Each moment comes once,
/// also when the connection drops in between. One that ran before Kronos Flight
/// opened does not start or connect: else what the pilot closed would come back
/// after each restart of Kronos Flight.
#[derive(Default)]
pub struct SimWatch {
    begun: Option<Instant>,
    open: Option<Open>,
}

struct Open {
    ran_already: bool,
    /// Its process was seen, so it is on this PC.
    here: bool,
    connected: bool,
    last: Instant,
}

impl SimWatch {
    pub fn look(&mut self, now: Instant, process: bool, connected: bool) -> Vec<Moment> {
        let first = self.begun.is_none();
        let begun = *self.begun.get_or_insert(now);
        let mut moments = Vec::new();
        if process || connected {
            let open = self.open.get_or_insert_with(|| {
                let ran_already = first || (!process && now - begun < RAN_ALREADY);
                if !ran_already {
                    moments.push(Moment::Started);
                }
                Open { ran_already, here: false, connected: false, last: now }
            });
            open.last = now;
            open.here |= process;
            if connected && !open.connected {
                open.connected = true;
                if !open.ran_already {
                    moments.push(Moment::Connected);
                }
            }
        } else if self.open.as_ref().is_some_and(|o| now - o.last >= if o.here { CLOSED } else { CLOSED_ELSEWHERE }) {
            self.open = None;
            moments.push(Moment::Closed);
        }
        moments
    }

    /// The simulator that is open now was there before Kronos Flight.
    pub fn ran_already(&self) -> bool {
        self.open.as_ref().is_some_and(|o| o.ran_already)
    }
}

/// A program Kronos Flight started. While this is kept, Windows does not give
/// its number to another process.
pub struct Started {
    #[cfg(windows)]
    process: Option<std::os::windows::io::OwnedHandle>,
    #[cfg(not(windows))]
    process: std::sync::Mutex<std::process::Child>,
}

/// Start a program in its own folder, where many look for their files. It opens
/// as from Explorer: that also starts programs that ask for administrator
/// rights, and waits for the answer. So call it on a thread of its own.
#[cfg(windows)]
pub fn start(path: &Path, args: &str) -> anyhow::Result<Started> {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_CANCELLED, ERROR_NO_ASSOCIATION, GetLastError};
    use windows_sys::Win32::System::Com::{COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize};
    use windows_sys::Win32::UI::Shell::{SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW};
    anyhow::ensure!(path.exists(), "It is not there any more.");
    let wide = |s: &std::ffi::OsStr| s.encode_wide().chain([0]).collect::<Vec<u16>>();
    let (verb, file, args) = (wide("open".as_ref()), wide(path.as_os_str()), wide(args.as_ref()));
    let folder = path.parent().map(|f| wide(f.as_os_str()));
    // SAFETY: the strings end with a zero and live until the call returns; the
    // process it gives is ours to close, which OwnedHandle does.
    let (ok, error, process) = unsafe {
        let com = CoInitializeEx(std::ptr::null(), (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32);
        let mut info: SHELLEXECUTEINFOW = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
        info.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
        info.lpVerb = verb.as_ptr();
        info.lpFile = file.as_ptr();
        info.lpParameters = args.as_ptr();
        info.lpDirectory = folder.as_ref().map_or(std::ptr::null(), |f| f.as_ptr());
        info.nShow = 1;
        let ok = ShellExecuteExW(&mut info) != 0;
        let error = if ok { 0 } else { GetLastError() };
        let process = (!info.hProcess.is_null()).then(|| OwnedHandle::from_raw_handle(info.hProcess));
        if com >= 0 {
            CoUninitialize();
        }
        (ok, error, process)
    };
    match error {
        _ if ok => Ok(Started { process }),
        ERROR_CANCELLED => anyhow::bail!("You did not allow it to start."),
        ERROR_ACCESS_DENIED => anyhow::bail!("Windows did not allow it."),
        ERROR_NO_ASSOCIATION => anyhow::bail!("Windows does not know how to open this file."),
        _ => anyhow::bail!("Windows could not start it (error {error})."),
    }
}

#[cfg(not(windows))]
pub fn start(path: &Path, args: &str) -> anyhow::Result<Started> {
    anyhow::ensure!(path.exists(), "It is not there any more.");
    // The shell only splits the options; the path is handed over as it is.
    let line = if cfg!(target_os = "macos") { format!("exec open \"$0\" --args {args}") } else { format!("exec \"$0\" {args}") };
    let mut c = std::process::Command::new("sh");
    c.arg("-c").arg(line).arg(path);
    if let Some(folder) = path.parent() {
        c.current_dir(folder);
    }
    Ok(Started { process: c.spawn()?.into() })
}

#[cfg(windows)]
impl Started {
    pub fn runs(&self) -> bool {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Foundation::WAIT_TIMEOUT;
        use windows_sys::Win32::System::Threading::WaitForSingleObject;
        // SAFETY: the handle is open as long as self.
        self.process.as_ref().is_some_and(|p| unsafe { WaitForSingleObject(p.as_raw_handle(), 0) } == WAIT_TIMEOUT)
    }

    /// Ask it to close, as with the cross of its window: it may still ask to
    /// save something. False when it has no window to ask, such as one in the
    /// system tray; that one stays open.
    pub fn close(&self) -> bool {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Foundation::{HWND, LPARAM};
        use windows_sys::Win32::System::Threading::GetProcessId;
        use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GW_OWNER, GetWindow, GetWindowThreadProcessId, IsWindowVisible, PostMessageW, WM_CLOSE};
        struct Ask {
            process: u32,
            asked: bool,
        }
        unsafe extern "system" fn ask(window: HWND, to: LPARAM) -> i32 {
            // SAFETY: `to` is the Ask below, which lives until EnumWindows returns.
            unsafe {
                let to = &mut *(to as *mut Ask);
                let mut process = 0;
                GetWindowThreadProcessId(window, &mut process);
                if process == to.process && IsWindowVisible(window) != 0 && GetWindow(window, GW_OWNER).is_null() {
                    to.asked |= PostMessageW(window, WM_CLOSE, 0, 0) != 0;
                }
            }
            1
        }
        let Some(p) = self.process.as_ref().filter(|_| self.runs()) else { return false };
        // SAFETY: the handle is open, and `to` outlives the call.
        unsafe {
            let mut to = Ask { process: GetProcessId(p.as_raw_handle()), asked: false };
            if to.process != 0 {
                EnumWindows(Some(ask), &raw mut to as LPARAM);
            }
            to.asked
        }
    }
}

#[cfg(not(windows))]
impl Started {
    pub fn runs(&self) -> bool {
        let mut child = self.process.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        matches!(child.try_wait(), Ok(None))
    }

    pub fn close(&self) -> bool {
        let id = self.process.lock().unwrap_or_else(std::sync::PoisonError::into_inner).id();
        self.runs() && std::process::Command::new("kill").arg(id.to_string()).status().is_ok_and(|s| s.success())
    }
}

/// The processes there are now: their number and the name of their file.
#[cfg(windows)]
pub(crate) fn processes() -> Vec<(u32, String)> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS};
    let mut all = Vec::new();
    // SAFETY: a snapshot of the processes, read entry by entry and closed again.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return all;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snapshot, &mut entry) != 0;
        while more {
            let end = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
            all.push((entry.th32ProcessID, String::from_utf16_lossy(&entry.szExeFile[..end])));
            more = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
    }
    all
}

/// The file a process was started from, when Windows tells.
#[cfg(windows)]
fn file_of(process: u32) -> Option<std::path::PathBuf> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW};
    let mut buffer = vec![0u16; 32_768];
    let mut size = buffer.len() as u32;
    // SAFETY: the buffer is as long as `size` says, and the handle is closed again.
    let ok = unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process);
        if handle.is_null() {
            return None;
        }
        let ok = QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut size) != 0;
        CloseHandle(handle);
        ok
    };
    ok.then(|| String::from_utf16_lossy(&buffer[..size as usize]).into())
}

/// For each program whether it runs now. Always false for what is not a program
/// itself, such as a shortcut or a batch file.
#[cfg(windows)]
pub fn running(paths: &[&Path]) -> Vec<bool> {
    let all = processes();
    let same = |a: &Path, b: &Path| match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => a.as_os_str().eq_ignore_ascii_case(b),
    };
    let runs = |path: &&Path| {
        let Some(name) = path.file_name().map(|n| n.to_string_lossy().to_lowercase()) else { return false };
        // Many programs are called Launcher.exe: the folder decides, where it can be read.
        all.iter().filter(|(_, n)| n.to_lowercase() == name).any(|(id, _)| file_of(*id).is_none_or(|f| same(&f, path)))
    };
    paths.iter().map(runs).collect()
}

#[cfg(not(windows))]
pub fn running(paths: &[&Path]) -> Vec<bool> {
    // Linux; a Mac has no /proc, but "open" does not start an app twice.
    let all: Vec<_> = std::fs::read_dir("/proc").into_iter().flatten().flatten().filter_map(|p| std::fs::read_link(p.path().join("exe")).ok()).collect();
    paths.iter().map(|p| p.canonicalize().is_ok_and(|p| all.contains(&p))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_when_a_program_is_gone() {
        assert!(start(Path::new("no-such-folder/tool.exe"), "").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn knows_what_runs_by_its_folder_too() {
        let me = std::env::current_exe().unwrap();
        let elsewhere = Path::new("C:\\elsewhere").join(me.file_name().unwrap());
        assert_eq!(running(&[&me, &elsewhere, Path::new("C:\\tools\\start.bat")]), [true, false, false]);
    }

    const S: Duration = Duration::from_secs(1);

    #[test]
    fn each_moment_of_the_simulator_comes_once() {
        let (mut w, t) = (SimWatch::default(), Instant::now());
        assert_eq!(w.look(t, false, false), []);
        assert_eq!(w.look(t + 3 * S, true, false), [Moment::Started]);
        assert_eq!(w.look(t + 90 * S, true, true), [Moment::Connected]);
        // The connection drops for a while.
        assert_eq!(w.look(t + 93 * S, true, false), []);
        assert_eq!(w.look(t + 400 * S, true, true), []);
        // One look that misses it is not a simulator that closed.
        assert_eq!(w.look(t + 403 * S, false, false), []);
        assert_eq!(w.look(t + 406 * S, true, true), []);
        assert_eq!(w.look(t + 409 * S, false, false), []);
        assert_eq!(w.look(t + 416 * S, false, false), [Moment::Closed]);
        assert_eq!(w.look(t + 419 * S, false, false), []);
        assert_eq!(w.look(t + 500 * S, true, false), [Moment::Started]);
    }

    #[test]
    fn a_simulator_that_ran_already_starts_nothing() {
        let (mut w, t) = (SimWatch::default(), Instant::now());
        assert_eq!(w.look(t, true, false), []);
        assert!(w.ran_already());
        assert_eq!(w.look(t + 60 * S, true, true), []);
        assert_eq!(w.look(t + 71 * S, false, false), [Moment::Closed]);
        assert_eq!(w.look(t + 80 * S, true, false), [Moment::Started]);
        assert!(!w.ran_already());
    }

    #[test]
    fn a_simulator_on_another_pc_may_drop_its_connection() {
        let (mut w, t) = (SimWatch::default(), Instant::now());
        assert_eq!(w.look(t, false, false), []);
        assert_eq!(w.look(t + 60 * S, false, true), [Moment::Started, Moment::Connected]);
        assert_eq!(w.look(t + 120 * S, false, false), []);
        assert_eq!(w.look(t + 121 * S, false, true), []);
        assert_eq!(w.look(t + 241 * S, false, false), [Moment::Closed]);
        // It answers right after Kronos Flight opened: it was there before.
        let mut w = SimWatch::default();
        w.look(t, false, false);
        assert_eq!(w.look(t + 6 * S, false, true), []);
        assert!(w.ran_already());
    }

    /// Opens a real window for a moment: cargo test closes_a_window -- --ignored
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn closes_a_window() {
        let p = start(Path::new("C:\\Windows\\System32\\charmap.exe"), "").unwrap();
        assert!(p.runs());
        let until = Instant::now() + 10 * S;
        while !p.close() && Instant::now() < until {
            std::thread::sleep(S / 5);
        }
        while p.runs() && Instant::now() < until {
            std::thread::sleep(S / 5);
        }
        assert!(!p.runs());
    }

    /// Spaces in the folder, the options, and the folder it starts in.
    #[cfg(windows)]
    #[test]
    fn starts_in_the_folder_of_the_program() {
        let dir = std::env::temp_dir().join(format!("kronos programs {}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let tool = dir.join("my tool.bat");
        std::fs::write(&tool, "@echo %~1> part.txt\r\n@ren part.txt out.txt\r\n@exit\r\n").unwrap();
        let started = start(&tool, "\"two words\"").unwrap();
        let out = dir.join("out.txt");
        for _ in 0..100 {
            if out.exists() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        assert_eq!(std::fs::read_to_string(&out).unwrap().trim(), "two words");
        drop(started);
        std::thread::sleep(std::time::Duration::from_millis(500));
        let _ = std::fs::remove_dir_all(dir);
    }
}
