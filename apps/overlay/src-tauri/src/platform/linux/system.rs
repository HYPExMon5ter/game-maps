//! Facts about the Linux system and what runs on it, and small services it offers.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;

use tauri::{AppHandle, Runtime};

use super::startup::environment_for_others;
use super::wine::{lasting, Wine};
use crate::lock;

pub const NAME: &str = "Linux";
pub const WEBVIEW_NAME: &str = "WebKitGTK";
/// What stands in for the home folder in a problem report.
pub const HOME_PLACEHOLDER: &str = "$HOME";
/// To the agent in Wine, the app's windows aren't there: the app says when one is in front.
pub const GAME_SEES_OTHER_WINDOWS: bool = false;
/// Whether to stay out of a game whose files can't be found. Here, a game can be running
/// where the app can't look.
pub const MUST_SEE_GAME_FILES: bool = true;
/// Whether the launcher's page stays loaded while its window is closed. Here each page has a
/// process of its own, with memory a Steam Deck's game can use.
pub const KEEPS_LAUNCHER: bool = false;

/// How far the app's background work stands back for the game, of 19.
const BACKGROUND_NICENESS: i32 = 5;

/// The `C:` drive of the last game the app looked into.
static LAST_PREFIX: Mutex<Option<PathBuf>> = Mutex::new(None);

pub fn remember_prefix(drive_c: &Path) {
    *lock(&LAST_PREFIX) = Some(drive_c.to_owned());
}

fn variable(name: &str) -> String {
    std::env::var(name).unwrap_or_default()
}

/// The player's home folder, as it's written in paths.
pub fn home() -> String {
    variable("HOME")
}

pub fn user_name() -> String {
    variable("USER")
}

/// The log the agent keeps beside the running game, or the one before it. It's in the
/// temporary folder of the game's Wine, whatever that calls its user.
pub fn agent_log(game: Option<u32>) -> Option<PathBuf> {
    let running = game.and_then(|pid| Wine::of(pid).ok()?.drive_c().ok()).map(|drive| lasting(&drive));
    let users = running.or_else(|| lock(&LAST_PREFIX).clone())?.join("users");
    let logs = std::fs::read_dir(users).ok()?.flatten().flat_map(|user| ["AppData/Local/Temp", "Temp"].map(|temp| user.path().join(temp).join("game-maps-agent.log")));
    logs.filter_map(|log| Some((std::fs::metadata(&log).ok()?.modified().ok()?, log))).max().map(|(_, log)| log)
}

/// Only Windows has one.
pub fn windows_build() -> Option<u32> {
    None
}

/// Which Linux this is, for a problem report.
pub fn describe() -> String {
    let release = std::fs::read_to_string("/etc/os-release").unwrap_or_default();
    let name = release_name(&release).unwrap_or("unknown");
    let kernel = rustix::system::uname();
    let desktop = [variable("XDG_CURRENT_DESKTOP"), variable("XDG_SESSION_TYPE")].join(" ");
    format!("{name}, kernel {}, {}", kernel.release().to_string_lossy(), desktop.trim())
}

fn release_name(os_release: &str) -> Option<&str> {
    os_release.lines().find_map(|line| line.strip_prefix("PRETTY_NAME=")).map(|name| name.trim_matches('"'))
}

/// Whether the game has more rights than the app. A game in Wine has the player's.
pub fn needs_admin(_pid: u32) -> bool {
    false
}

/// Whether the app in front uses exclusive fullscreen: no window can be drawn over it. Here
/// one always can.
pub fn is_exclusive_fullscreen() -> bool {
    false
}

/// Whether another program has a file open, so trying again soon can work. That doesn't
/// stop anyone here.
pub fn is_in_use(_error: &std::io::Error) -> bool {
    false
}

/// Has the calling thread stand back for the game.
pub fn lower_thread_priority() {
    let _ = rustix::process::setpriority_process(Some(rustix::thread::gettid()), BACKGROUND_NICENESS);
}

/// Opens a web page or a `steam://` link.
pub fn open_url<R: Runtime>(_app: &AppHandle<R>, url: &str) -> Result<(), String> {
    open(url)
}

/// Shows a folder in the file manager.
pub fn open_folder<R: Runtime>(_app: &AppHandle<R>, folder: &Path) -> Result<(), String> {
    open(folder)
}

/// Not with the opener plugin: what this starts would look for its libraries in the AppImage.
fn open(what: impl AsRef<OsStr>) -> Result<(), String> {
    let mut command = Command::new("xdg-open");
    command.arg(what).env_clear().envs(environment_for_others()).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let mut opener = command.spawn().map_err(|e| format!("xdg-open: {e}"))?;
    // It can stay for as long as what it opened does.
    std::thread::spawn(move || match opener.wait() {
        Ok(status) if !status.success() => log::warn!("xdg-open ended with {status}"),
        _ => {}
    });
    Ok(())
}

/// Where Steam is, beyond the folders `steamlocate` knows. Nothing else says so here.
pub fn steam_path() -> Option<PathBuf> {
    None
}

/// Drives with an Xbox app's games folder: Windows only.
pub fn local_drives() -> Vec<PathBuf> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_name_of_the_distribution() {
        assert_eq!(release_name("ID=steamos\nPRETTY_NAME=\"SteamOS\"\n"), Some("SteamOS"));
        assert_eq!(release_name("PRETTY_NAME=Arch\n"), Some("Arch"));
        assert_eq!(release_name(""), None);
        assert!(describe().contains("kernel"));
    }

    #[test]
    fn finds_the_agents_log_in_the_last_prefix() {
        let drive = std::env::temp_dir().join(format!("game-maps-prefix-{}", std::process::id()));
        let temp = drive.join("users/steamuser/AppData/Local/Temp");
        std::fs::create_dir_all(&temp).unwrap();
        std::fs::create_dir_all(drive.join("users/Public")).unwrap();
        std::fs::write(temp.join("game-maps-agent.log"), b"").unwrap();
        remember_prefix(&drive);
        assert_eq!(agent_log(None), Some(temp.join("game-maps-agent.log")));
        std::fs::remove_dir_all(&drive).unwrap();
    }
}
