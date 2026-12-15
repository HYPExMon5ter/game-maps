//! Finding game processes and loading the agent DLL into them.
//!
//! Injection uses the standard `LoadLibraryW` remote-thread technique. The agent is
//! first copied to a content-addressed path, so the original can be rebuilt or
//! updated while a copy is loaded in a running game.

use std::ffi::c_void;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use windows::core::{s, w};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, WAIT_TIMEOUT};
use windows::Win32::System::Diagnostics::Debug::WriteProcessMemory;
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Module32FirstW, Module32NextW, Process32FirstW, Process32NextW, MODULEENTRY32W, PROCESSENTRY32W,
    TH32CS_SNAPMODULE, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
use windows::Win32::System::Memory::{VirtualAllocEx, VirtualFreeEx, MEM_COMMIT, MEM_RELEASE, MEM_RESERVE, PAGE_READWRITE};
use windows::Win32::System::Threading::{
    CreateRemoteThread, GetExitCodeProcess, GetExitCodeThread, OpenProcess, WaitForSingleObject, LPTHREAD_START_ROUTINE,
    PROCESS_CREATE_THREAD, PROCESS_QUERY_INFORMATION, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_OPERATION, PROCESS_VM_READ,
    PROCESS_VM_WRITE,
};
use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId, IsWindowVisible};
use windows::core::BOOL;

#[derive(Debug, thiserror::Error)]
pub enum InjectError {
    #[error("agent DLL not found at {0}")]
    MissingAgent(PathBuf),
    #[error("could not stage agent DLL: {0}")]
    Stage(std::io::Error),
    #[error("cannot open the game process (is it running as administrator?): {0}")]
    OpenProcess(windows::core::Error),
    #[error("injection failed: {0}")]
    Win32(windows::core::Error),
    #[error("the game did not load the agent")]
    LoadFailed,
}

/// Finds the running process for the earliest of `exe_names` that's running, as its index
/// and pid. One pass over the process list, which is the slow part, whatever their number.
pub fn find_first<S: AsRef<str>>(exe_names: &[S]) -> Option<(usize, u32)> {
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut found: Option<(usize, u32)> = None;
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                // Only names that would beat the one found.
                let better = &exe_names[..found.map_or(exe_names.len(), |(best, _)| best)];
                if let Some(index) = better.iter().position(|exe| same_name(&entry.szExeFile, exe.as_ref())) {
                    found = Some((index, entry.th32ProcessID));
                    if index == 0 {
                        break;
                    }
                }
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
        found
    }
}

/// Whether a file name as Windows gives it (UTF-16, ended by a zero) is `name`, ignoring
/// ASCII case as Windows does.
fn same_name(wide: &[u16], name: &str) -> bool {
    let wide = wide.iter().copied().take_while(|&c| c != 0);
    let chars = char::decode_utf16(wide).map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER));
    chars.map(|c| c.to_ascii_lowercase()).eq(name.chars().map(|c| c.to_ascii_lowercase()))
}

/// How often a process's module list is asked for before giving up, and how long between.
const MODULE_LIST_TRIES: u32 = 5;
const MODULE_LIST_RETRY: Duration = Duration::from_millis(20);

/// Whether process `pid` has a module (DLL) with this file name loaded. `None` if the
/// module list can't be read.
pub fn module_loaded(pid: u32, file_name: &str) -> Option<bool> {
    unsafe {
        // Windows says to ask again when the list changed while it was being read
        // (`ERROR_BAD_LENGTH`), which a game still loading its DLLs does all the time. An
        // answer matters here: taking "can't tell" for "not loaded" loads the agent twice.
        let snap = (0..MODULE_LIST_TRIES).find_map(|attempt| {
            if attempt > 0 {
                std::thread::sleep(MODULE_LIST_RETRY);
            }
            CreateToolhelp32Snapshot(TH32CS_SNAPMODULE, pid).ok()
        })?;
        let _snap = HandleGuard(snap);
        let mut entry = MODULEENTRY32W { dwSize: std::mem::size_of::<MODULEENTRY32W>() as u32, ..Default::default() };
        if Module32FirstW(snap, &mut entry).is_err() {
            return None;
        }
        loop {
            if same_name(&entry.szModule, file_name) {
                return Some(true);
            }
            if Module32NextW(snap, &mut entry).is_err() {
                return Some(false);
            }
        }
    }
}

/// The game's executable.
pub fn exe_path(pid: u32) -> Option<PathBuf> {
    use windows::core::PWSTR;
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION};
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buffer = [0u16; 1024];
        let mut len = buffer.len() as u32;
        let found = QueryFullProcessImageNameW(process, PROCESS_NAME_FORMAT(0), PWSTR(buffer.as_mut_ptr()), &mut len);
        let _ = windows::Win32::Foundation::CloseHandle(process);
        found.ok()?;
        Some(PathBuf::from(String::from_utf16_lossy(&buffer[..len as usize])))
    }
}

pub fn is_alive(pid: u32) -> bool {
    const STILL_ACTIVE: u32 = 259;
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return false };
        let _h = HandleGuard(h);
        let mut code = 0u32;
        GetExitCodeProcess(h, &mut code).is_ok() && code == STILL_ACTIVE
    }
}

/// The game's largest visible top-level window, used to place the overlay and to give
/// focus back when the map closes.
pub fn main_window(pid: u32) -> Option<HWND> {
    struct Search {
        pid: u32,
        best: Option<(HWND, i64)>,
    }
    unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let s = &mut *(lparam.0 as *mut Search);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == s.pid && IsWindowVisible(hwnd).as_bool() {
            let mut r = Default::default();
            if windows::Win32::UI::WindowsAndMessaging::GetWindowRect(hwnd, &mut r).is_ok() {
                let area = (r.right - r.left) as i64 * (r.bottom - r.top) as i64;
                if s.best.is_none_or(|(_, a)| area > a) {
                    s.best = Some((hwnd, area));
                }
            }
        }
        BOOL(1)
    }
    let mut search = Search { pid, best: None };
    unsafe {
        let _ = EnumWindows(Some(visit), LPARAM(&mut search as *mut Search as isize));
    }
    search.best.map(|(h, _)| h)
}

/// Copies the agent to `<staging_dir>/game_maps_agent-<hash>.dll` and returns that path.
pub fn stage_agent(agent: &Path, staging_dir: &Path) -> Result<PathBuf, InjectError> {
    let bytes = std::fs::read(agent).map_err(|_| InjectError::MissingAgent(agent.to_owned()))?;
    let hash = fnv1a64(&bytes);
    std::fs::create_dir_all(staging_dir).map_err(InjectError::Stage)?;
    let staged = staging_dir.join(format!("game_maps_agent-{hash:016x}.dll"));
    if !staged.exists() {
        let tmp = staged.with_extension("tmp");
        std::fs::write(&tmp, &bytes).map_err(InjectError::Stage)?;
        std::fs::rename(&tmp, &staged).map_err(InjectError::Stage)?;
    }
    remove_stale_agents(staging_dir, &staged);
    Ok(staged)
}

/// Deletes older staged agents. Copies still loaded in a running game are locked by
/// Windows and simply skipped until a later run.
fn remove_stale_agents(staging_dir: &Path, keep: &Path) {
    let Ok(entries) = std::fs::read_dir(staging_dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        if path != keep && name.starts_with("game_maps_agent-") && name.ends_with(".dll") {
            let _ = std::fs::remove_file(&path);
        }
    }
}

/// Loads `dll` into process `pid` and waits for `LoadLibraryW` to return.
pub fn inject(pid: u32, dll: &Path) -> Result<(), InjectError> {
    let path: Vec<u16> = dll.as_os_str().encode_wide().chain([0]).collect();
    let bytes = path.len() * 2;
    unsafe {
        let process = OpenProcess(
            PROCESS_CREATE_THREAD | PROCESS_QUERY_INFORMATION | PROCESS_VM_OPERATION | PROCESS_VM_WRITE | PROCESS_VM_READ,
            false,
            pid,
        )
        .map_err(InjectError::OpenProcess)?;
        let _process = HandleGuard(process);

        let remote = VirtualAllocEx(process, None, bytes, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
        if remote.is_null() {
            return Err(InjectError::Win32(windows::core::Error::from_thread()));
        }
        let mut still_loading = false;
        let result = (|| {
            WriteProcessMemory(process, remote, path.as_ptr() as *const c_void, bytes, None).map_err(InjectError::Win32)?;
            // kernel32 is mapped at the same address in every process of a boot session.
            let kernel32 = GetModuleHandleW(w!("kernel32.dll")).map_err(InjectError::Win32)?;
            let load_library = GetProcAddress(kernel32, s!("LoadLibraryW")).ok_or(InjectError::LoadFailed)?;
            let start: LPTHREAD_START_ROUTINE = Some(std::mem::transmute::<
                unsafe extern "system" fn() -> isize,
                unsafe extern "system" fn(*mut c_void) -> u32,
            >(load_library));
            let thread = CreateRemoteThread(process, None, 0, start, Some(remote), 0, None).map_err(InjectError::Win32)?;
            let _thread = HandleGuard(thread);
            if WaitForSingleObject(thread, 15_000) == WAIT_TIMEOUT {
                // The thread still needs the path: freeing it could crash the game.
                still_loading = true;
                return Err(InjectError::LoadFailed);
            }
            let mut code = 0u32;
            GetExitCodeThread(thread, &mut code).map_err(InjectError::Win32)?;
            // The exit code is only the low half of the module's address, or 0 if it didn't
            // load. An address can end in 32 zero bits too: then the module is there.
            let loaded = code != 0 || dll.file_name().is_some_and(|name| module_loaded(pid, &name.to_string_lossy()) == Some(true));
            loaded.then_some(()).ok_or(InjectError::LoadFailed)
        })();
        if !still_loading {
            let _ = VirtualFreeEx(process, remote, 0, MEM_RELEASE);
        }
        result
    }
}

struct HandleGuard(HANDLE);

impl Drop for HandleGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

fn fnv1a64(data: &[u8]) -> u64 {
    data.iter().fold(0xcbf2_9ce4_8422_2325, |h, &b| (h ^ b as u64).wrapping_mul(0x0000_0100_0000_01b3))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_own_process() {
        let exe = std::env::current_exe().unwrap();
        let name = exe.file_name().unwrap().to_string_lossy().into_owned();
        let missing = "definitely-not-running-xyz.exe";
        assert_eq!(find_first(&[&name]).map(|(index, _)| index), Some(0));
        assert_eq!(find_first(&[missing, &name]).map(|(index, _)| index), Some(1));
        assert!(find_first(&[missing]).is_none());
    }

    #[test]
    fn names_match_whatever_their_case() {
        let wide = |s: &str| s.encode_utf16().chain([0, 'x' as u16]).collect::<Vec<u16>>();
        assert!(same_name(&wide("Valheim.EXE"), "valheim.exe"));
        assert!(same_name(&wide("Café.exe"), "CAFé.exe"));
        assert!(!same_name(&wide("valheim.exe"), "valheim.ex"));
        assert!(!same_name(&wide("valheim.ex"), "valheim.exe"));
        // A buffer filled to the end has no zero.
        assert!(same_name(&"a.exe".encode_utf16().collect::<Vec<u16>>(), "A.exe"));
    }

    #[test]
    fn finds_own_modules() {
        let pid = std::process::id();
        assert_eq!(module_loaded(pid, "KERNEL32.DLL"), Some(true));
        assert_eq!(module_loaded(pid, "definitely-not-loaded.dll"), Some(false));
    }

    #[test]
    fn staging_is_content_addressed_and_idempotent() {
        let dir = std::env::temp_dir().join(format!("gm-stage-test-{}", std::process::id()));
        let src = dir.join("agent.dll");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&src, b"abc").unwrap();
        let a = stage_agent(&src, &dir.join("staged")).unwrap();
        let b = stage_agent(&src, &dir.join("staged")).unwrap();
        assert_eq!(a, b);
        std::fs::write(&src, b"abcd").unwrap();
        let c = stage_agent(&src, &dir.join("staged")).unwrap();
        assert_ne!(a, c);
        assert!(!a.exists(), "stale staged agent is cleaned up");
        assert!(c.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
