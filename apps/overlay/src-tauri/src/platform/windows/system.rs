//! Facts about Windows and what runs on it, and small services it offers.

use std::path::PathBuf;
use std::sync::LazyLock;

use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt as _;
use windows::core::{w, PCWSTR};
use windows::Wdk::System::SystemServices::RtlGetVersion;
use windows::Win32::Foundation::{CloseHandle, ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION, HANDLE};
use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
use windows::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ};
use windows::Win32::System::WindowsProgramming::{DRIVE_FIXED, DRIVE_REMOVABLE};
use windows::Win32::System::SystemInformation::OSVERSIONINFOW;
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentThread, OpenProcess, OpenProcessToken, SetThreadPriority, PROCESS_QUERY_LIMITED_INFORMATION, THREAD_PRIORITY_BELOW_NORMAL,
};
use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_RUNNING_D3D_FULL_SCREEN};

pub const NAME: &str = "Windows";
pub const WEBVIEW_NAME: &str = "WebView2";
/// What stands in for the home folder in a problem report.
pub const HOME_PLACEHOLDER: &str = "%USERPROFILE%";
/// The agent sees for itself when one of the app's windows is in front.
pub const GAME_SEES_OTHER_WINDOWS: bool = true;
/// Whether to stay out of a game whose files can't be found. Not needed here: a process
/// that won't say where it is can't be loaded into either.
pub const MUST_SEE_GAME_FILES: bool = false;

/// Whether the launcher's page stays loaded while its window is closed, to open at once.
pub const KEEPS_LAUNCHER: bool = true;

/// Called first thing, before the app starts. Nothing to do here.
pub fn before_start() {}

/// Keeps what starts the app pointing at it. The installer sees to that here.
pub fn remember_location(_app: &AppHandle) {}

/// What goes into a game's launch options in Steam, to start the app with it. Not needed
/// here: games don't keep other programs from running.
pub fn launch_option(_app: &AppHandle) -> Option<String> {
    None
}

/// Quits the app when the game it was started with does. Steam doesn't start it here.
pub fn quit_with_game(_app: &AppHandle, _args: &[String]) {}

/// Called when the app ends. Nothing here outlasts it.
pub fn stop_listening() {}

/// The app was started once more while it runs.
pub fn started_again(_app: &AppHandle, _args: &[String]) {}

/// The player's home folder, as it's written in paths.
pub fn home() -> String {
    std::env::var("USERPROFILE").unwrap_or_default()
}

pub fn user_name() -> String {
    std::env::var("USERNAME").unwrap_or_default()
}

/// The log the agent keeps beside the running game, or the one before it.
pub fn agent_log(_game: Option<u32>) -> Option<PathBuf> {
    Some(std::env::temp_dir().join("game-maps-agent.log"))
}

/// Windows' major, minor and build number. Unlike `GetVersionEx`, this tells every program
/// the truth, also one whose manifest doesn't name the version.
fn windows_version() -> Option<[u32; 3]> {
    let mut info = OSVERSIONINFOW { dwOSVersionInfoSize: size_of::<OSVERSIONINFOW>() as u32, ..Default::default() };
    unsafe { RtlGetVersion(&mut info) }.is_ok().then_some([info.dwMajorVersion, info.dwMinorVersion, info.dwBuildNumber])
}

pub fn windows_build() -> Option<u32> {
    windows_version().map(|[_, _, build]| build)
}

/// The number of the last monthly update, after the build in what Windows says its version is.
fn windows_revision() -> Option<u32> {
    let (mut revision, mut size) = (0u32, size_of::<u32>() as u32);
    let key = w!(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
    let found = unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, key, w!("UBR"), RRF_RT_REG_DWORD, None, Some((&raw mut revision).cast()), Some(&mut size)) };
    found.is_ok().then_some(revision)
}

/// Which Windows this is, for a problem report.
pub fn describe() -> String {
    let Some([major, minor, build]) = windows_version() else { return "unknown".into() };
    let revision = windows_revision().map(|r| format!(".{r}")).unwrap_or_default();
    format!("{major}.{minor}.{build}{revision}")
}

/// Whether the game runs as administrator and the app doesn't: the agent can't be loaded.
pub fn needs_admin(pid: u32) -> bool {
    /// Own elevation never changes while the app runs.
    static SELF_ELEVATED: LazyLock<bool> = LazyLock::new(|| is_elevated(std::process::id()).unwrap_or(false));
    !*SELF_ELEVATED && is_elevated(pid).unwrap_or(false)
}

/// Finds one of these games running as its Linux version, which only Linux has.
pub fn find_linux_build(_exe_names: &[&str]) -> Option<usize> {
    None
}

fn is_elevated(pid: u32) -> Option<bool> {
    unsafe {
        let process = if pid == std::process::id() {
            GetCurrentProcess()
        } else {
            OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?
        };
        let mut token = HANDLE::default();
        let opened = OpenProcessToken(process, TOKEN_QUERY, &mut token);
        if pid != std::process::id() {
            let _ = CloseHandle(process);
        }
        opened.ok()?;
        let mut elevation = TOKEN_ELEVATION::default();
        let mut len = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            Some(&mut elevation as *mut _ as *mut _),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut len,
        );
        let _ = CloseHandle(token);
        ok.ok()?;
        Some(elevation.TokenIsElevated != 0)
    }
}

/// Whether the app in front uses exclusive fullscreen: no window can be drawn over it.
pub fn is_exclusive_fullscreen() -> bool {
    unsafe { SHQueryUserNotificationState() }.is_ok_and(|s| s == QUNS_RUNNING_D3D_FULL_SCREEN)
}

/// Whether another program has a file open, so trying again soon can work.
pub fn is_in_use(error: &std::io::Error) -> bool {
    let sharing = |code: i32| code == ERROR_SHARING_VIOLATION.0 as i32 || code == ERROR_LOCK_VIOLATION.0 as i32;
    error.raw_os_error().is_some_and(sharing)
}

/// Has the calling thread stand back for the game.
pub fn lower_thread_priority() {
    let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL) };
}

/// Opens a web page or a `steam://` link.
pub fn open_url<R: Runtime>(app: &AppHandle<R>, url: &str) -> Result<(), String> {
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

/// Shows a folder in the file manager.
pub fn open_folder<R: Runtime>(app: &AppHandle<R>, folder: &std::path::Path) -> Result<(), String> {
    app.opener().open_path(folder.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

/// Where Steam is, as it wrote down for this user the last time it ran.
pub fn steam_path() -> Option<PathBuf> {
    let mut buffer = [0u16; 1024];
    let mut size = size_of_val(&buffer) as u32;
    let found = unsafe { RegGetValueW(HKEY_CURRENT_USER, w!(r"Software\Valve\Steam"), w!("SteamPath"), RRF_RT_REG_SZ, None, Some(buffer.as_mut_ptr().cast()), Some(&mut size)) };
    found.is_ok().then(|| {
        let len = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
        PathBuf::from(String::from_utf16_lossy(&buffer[..len]))
    })
}

/// The root of each drive in this computer or plugged into it: not network drives, which
/// can take long to answer, nor CD drives.
pub fn local_drives() -> Vec<PathBuf> {
    let present = unsafe { GetLogicalDrives() };
    (0..26u8)
        .filter(|i| present & (1 << i) != 0)
        .map(|i| format!("{}:\\", char::from(b'A' + i)))
        .filter(|root| {
            let wide: Vec<u16> = root.encode_utf16().chain([0]).collect();
            let kind = unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) };
            kind == DRIVE_FIXED || kind == DRIVE_REMOVABLE
        })
        .map(PathBuf::from)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_own_elevation() {
        assert!(is_elevated(std::process::id()).is_some());
    }

    #[test]
    fn knows_which_windows_it_runs_on() {
        let [major, _, build] = windows_version().unwrap();
        assert!(major >= 10 && build > 10_000, "{major} build {build}");
        assert!(describe().starts_with(&format!("{major}.")));
    }
}
