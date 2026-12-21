//! Keeps the app usable when something goes wrong:
//! - panics are written to the log;
//! - corrupt save files are moved aside and the last good copy restored, so a damaged
//!   file can't stop the app from starting;
//! - when a window's web view crashes it reloads, and when all of them do at once (on
//!   Windows, the browser process they share) the app restarts, a limited number of times.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager, Runtime, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::analytics::{self, Problem};
use crate::files::write_atomic;
use crate::platform::{self, WebviewFailure};

/// Save files the app can't start properly without.
const SAVE_FILES: &[&str] = &["user-data.json", "app-settings.json"];
const RESTART_LOG: &str = "restarts.json";
/// At most this many automatic restarts per `RESTART_WINDOW`: past that, restarting isn't
/// helping and would only flash windows at the user.
const MAX_RESTARTS: usize = 3;
const RESTART_WINDOW: Duration = Duration::from_secs(600);

pub fn log_panics() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log::error!("panic: {info}");
        default(info);
    }));
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

/// The file's contents, if they're whole.
fn read_valid_json(path: &Path) -> Option<Vec<u8>> {
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice::<serde::de::IgnoredAny>(&bytes).is_ok().then_some(bytes)
}

/// Whether `backup` was made from `path` as it is now: nothing has been written to it since.
fn is_backed_up(path: &Path, backup: &Path) -> bool {
    let (Ok(file), Ok(copy)) = (std::fs::metadata(path), std::fs::metadata(backup)) else { return false };
    file.len() == copy.len() && file.modified().ok().zip(copy.modified().ok()).is_some_and(|(written, copied)| copied >= written)
}

/// A save file as it was when the app started, still to be written.
struct Backup {
    path: PathBuf,
    bytes: Vec<u8>,
    /// When the save file was written.
    written: SystemTime,
}

impl Backup {
    fn write(&self) -> std::io::Result<()> {
        // Whole or not at all: it may be all there is if the next start finds a bad file.
        write_atomic(&self.path, &self.bytes)?;
        // As old as what's in it: the app may have saved again since, and this isn't that.
        std::fs::File::options().write(true).open(&self.path)?.set_modified(self.written)
    }
}

/// Checks one save file: a good file is to be backed up unless it is already, a bad one is
/// moved aside and replaced by its backup if there is one (else the app starts with defaults).
fn protect_file(path: &Path) -> Option<Backup> {
    let backup = path.with_extension("json.bak");
    let written = std::fs::metadata(path).ok()?.modified().unwrap_or(UNIX_EPOCH);
    if let Some(bytes) = read_valid_json(path) {
        return (!is_backed_up(path, &backup)).then_some(Backup { path: backup, bytes, written });
    }
    restore(path, &backup);
    None
}

/// Moves a bad save file aside and puts its backup in its place.
fn restore(path: &Path, backup: &Path) {
    let aside = path.with_extension(format!("json.corrupt-{}", now_secs()));
    log::error!("{} is corrupt; moving it to {}", path.display(), aside.display());
    if let Err(e) = std::fs::rename(path, &aside) {
        log::error!("could not move {} aside: {e}", path.display());
        return;
    }
    if let Some(bytes) = read_valid_json(backup) {
        match write_atomic(path, &bytes) {
            Ok(()) => log::warn!("restored {} from its backup", path.display()),
            Err(e) => log::error!("could not restore {}: {e}", path.display()),
        }
    }
}

/// Run before anything reads the save files. The backups are written in the background: a
/// player's data can be megabytes, and nothing waits for them.
pub fn protect_save_files(app: &AppHandle) {
    let Ok(dir) = app.path().app_data_dir() else { return };
    let backups: Vec<Backup> = SAVE_FILES.iter().filter_map(|name| protect_file(&dir.join(name))).collect();
    tauri::async_runtime::spawn_blocking(move || {
        for backup in backups {
            if let Err(e) = backup.write() {
                log::warn!("could not write {}: {e}", backup.path.display());
            }
        }
    });
}

/// Times of recent restarts (seconds), with this one added if another is allowed.
fn allow_restart(previous: &[u64], now: u64) -> Option<Vec<u64>> {
    let mut recent: Vec<u64> = previous.iter().copied().filter(|&t| now.saturating_sub(t) < RESTART_WINDOW.as_secs()).collect();
    if recent.len() >= MAX_RESTARTS {
        return None;
    }
    recent.push(now);
    Some(recent)
}

/// Restarts the app, unless it has been restarting too often.
fn restart<R: Runtime>(app: &AppHandle<R>) {
    // Every window reports the same failure.
    static RESTARTING: AtomicBool = AtomicBool::new(false);
    if RESTARTING.swap(true, Ordering::SeqCst) {
        return;
    }
    let Ok(dir) = app.path().app_data_dir() else { return };
    let file = dir.join(RESTART_LOG);
    let previous: Vec<u64> = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let Some(recent) = allow_restart(&previous, now_secs()) else {
        log::error!("the web view keeps failing; not restarting again (more than {MAX_RESTARTS} times in {} minutes)", RESTART_WINDOW.as_secs() / 60);
        // Every window is dead at this point: this is the only way left to say so.
        let message = crate::desktop_labels(app).map(|s| s.recovery).unwrap_or_else(|| "Game Maps keeps crashing and stopped restarting itself. Close it from the tray and start it again. If this keeps happening, please report it with the log files.".into());
        app.dialog().message(message).title("Game Maps").show(|_| {});
        return;
    };
    if let Ok(json) = serde_json::to_vec(&recent) {
        let _ = std::fs::write(&file, json);
    }
    log::warn!("restarting after a web view failure");
    let app = app.clone();
    // Not from inside the web view's own event.
    std::thread::spawn(move || app.restart());
}

/// Watches a window's web view for crashes.
pub fn watch_webview(window: &WebviewWindow) {
    let app = window.app_handle().clone();
    let result = platform::watch_webview(window, move |failure| {
        analytics::problem(&app, Problem::WebviewCrash);
        if failure == WebviewFailure::All {
            restart(&app);
        }
    });
    if let Err(e) = result {
        log::warn!("cannot watch {}: {e}", window.label());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_restarts_within_the_window() {
        let now = 10_000;
        assert_eq!(allow_restart(&[], now), Some(vec![now]));
        assert_eq!(allow_restart(&[now - 100, now - 50], now), Some(vec![now - 100, now - 50, now]));
        assert_eq!(allow_restart(&[now - 100, now - 50, now - 10], now), None);
        // Old restarts no longer count.
        assert_eq!(allow_restart(&[now - 5000, now - 4000, now - 10], now), Some(vec![now - 10, now]));
    }

    #[test]
    fn replaces_a_corrupt_file_with_its_backup() {
        let dir = std::env::temp_dir().join(format!("game-maps-recovery-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("user-data.json");

        std::fs::write(&file, br#"{"a":1}"#).unwrap();
        protect_file(&file).unwrap().write().unwrap();
        let backup = dir.join("user-data.json.bak");
        assert!(is_backed_up(&file, &backup));
        assert!(protect_file(&file).is_none(), "nothing new to back up");

        // As long as before, but written since.
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&file, br#"{"a":2}"#).unwrap();
        assert!(!is_backed_up(&file, &backup));
        let pending = protect_file(&file).unwrap();
        // Saved again before the backup got written: that's still to be backed up.
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&file, br#"{"a":1}"#).unwrap();
        pending.write().unwrap();
        assert_eq!(std::fs::read(&backup).unwrap(), br#"{"a":2}"#);
        assert!(!is_backed_up(&file, &backup));
        protect_file(&file).unwrap().write().unwrap();

        std::fs::write(&file, b"{broken").unwrap();
        assert!(protect_file(&file).is_none());
        assert_eq!(std::fs::read(&file).unwrap(), br#"{"a":1}"#);
        assert!(std::fs::read_dir(&dir).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains("corrupt")));

        // No backup to fall back on: the file goes and the app starts with defaults.
        std::fs::remove_file(dir.join("user-data.json.bak")).unwrap();
        std::fs::write(&file, b"{broken").unwrap();
        protect_file(&file);
        assert!(!file.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
