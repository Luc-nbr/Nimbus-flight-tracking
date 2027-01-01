//! What kind of PC this is and how it is doing, for the log file.

/// Memory of the whole PC, in GB: free and total, and what programs may still
/// ask for (with the page file): at none left they fall over.
#[derive(Debug, Clone, Copy)]
pub struct Memory {
    pub free: f64,
    pub total: f64,
    pub to_ask: f64,
}

#[cfg(windows)]
pub fn memory() -> Option<Memory> {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut m = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    // SAFETY: a struct of ours, with its size filled in.
    if unsafe { GlobalMemoryStatusEx(&mut m) } == 0 {
        return None;
    }
    let gb = |b: u64| b as f64 / f64::from(1 << 30);
    Some(Memory { free: gb(m.ullAvailPhys), total: gb(m.ullTotalPhys), to_ask: gb(m.ullAvailPageFile) })
}

#[cfg(not(windows))]
pub fn memory() -> Option<Memory> {
    None
}

/// The name of the processor, as Windows knows it.
#[cfg(windows)]
pub fn processor() -> Option<String> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let mut text = [0u16; 128];
    let mut size = std::mem::size_of_val(&text) as u32;
    let key = wide("HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0");
    // SAFETY: the buffer is ours, with its size in bytes.
    let r = unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, key.as_ptr(), wide("ProcessorNameString").as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), text.as_mut_ptr().cast(), &mut size) };
    (r == 0).then(|| String::from_utf16_lossy(&text[..(size as usize / 2).saturating_sub(1)]).trim().to_string()).filter(|s| !s.is_empty())
}

#[cfg(not(windows))]
pub fn processor() -> Option<String> {
    None
}

/// "Windows build 26300.1234".
#[cfg(windows)]
pub fn system() -> String {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ};
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let key = wide("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion");
    let mut text = [0u16; 64];
    let mut size = std::mem::size_of_val(&text) as u32;
    // SAFETY: the buffers are ours, with their sizes in bytes.
    let build = unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, key.as_ptr(), wide("CurrentBuild").as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), text.as_mut_ptr().cast(), &mut size) };
    let build = if build == 0 { String::from_utf16_lossy(&text[..(size as usize / 2).saturating_sub(1)]) } else { "unknown".into() };
    let mut revision = 0u32;
    let mut size = 4u32;
    // SAFETY: as above.
    unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, key.as_ptr(), wide("UBR").as_ptr(), RRF_RT_REG_DWORD, std::ptr::null_mut(), (&mut revision as *mut u32).cast(), &mut size) };
    format!("Windows build {build}.{revision}")
}

#[cfg(not(windows))]
pub fn system() -> String {
    std::env::consts::OS.into()
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn knows_this_pc() {
        let m = super::memory().unwrap();
        assert!(m.total > 1.0 && m.free <= m.total, "{m:?}");
        assert!(super::processor().is_some());
        assert!(super::system().starts_with("Windows build 1") || super::system().starts_with("Windows build 2"), "{}", super::system());
    }
}
