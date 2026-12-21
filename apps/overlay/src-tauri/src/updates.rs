//! App updates through the Tauri updater (signed installers on GitHub Releases).
//!
//! The app checks at startup and every 30 minutes. With automatic updates on, a found
//! update installs once no game is running, so a session is never interrupted. With
//! them off, the user is asked (once per version, also only while no game runs) and
//! the launcher keeps offering it.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_store::StoreExt;
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use crate::analytics::{self, Problem};
use crate::link::{AgentLink, LinkState};
use crate::{lock, settings, worldmaps};

pub const EVENT: &str = "update-state";
const CHECK_INTERVAL: Duration = Duration::from_secs(30 * 60);
const TICK: Duration = Duration::from_secs(60);
/// A stalled server mustn't hold up checks and installs for good.
const CHECK_TIMEOUT: Duration = Duration::from_secs(60);
/// A download that gets nothing for this long has failed.
const STALL_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum UpdateState {
    /// Development builds don't update themselves.
    Disabled,
    Idle,
    Checking,
    UpToDate,
    Available { version: String, notes: Option<String> },
    Downloading { received: u64, total: Option<u64> },
    Installing,
    Error { message: String },
}

pub struct Updates {
    state: Mutex<UpdateState>,
    pending: Mutex<Option<Update>>,
    /// Serializes check/install.
    busy: tokio::sync::Mutex<()>,
}

impl Default for Updates {
    fn default() -> Self {
        let state = if cfg!(debug_assertions) { UpdateState::Disabled } else { UpdateState::Idle };
        Self { state: Mutex::new(state), pending: Mutex::new(None), busy: tokio::sync::Mutex::new(()) }
    }
}

impl Updates {
    pub fn state(&self) -> UpdateState {
        lock(&self.state).clone()
    }

    fn set(&self, app: &AppHandle, state: UpdateState) {
        *lock(&self.state) = state.clone();
        let _ = app.emit(EVENT, state);
    }

    fn pending_version(&self) -> Option<String> {
        lock(&self.pending).as_ref().map(|u| u.version.clone())
    }

    /// Looks for a newer version. `manual`: the user asked, so show progress and
    /// errors; background checks stay quiet unless they find something.
    pub async fn check(&self, app: &AppHandle, manual: bool) -> Result<(), String> {
        if cfg!(debug_assertions) {
            return Err("updates are disabled in development builds".into());
        }
        let _busy = self.busy.lock().await;
        if manual {
            self.set(app, UpdateState::Checking);
        }
        let result = async {
            // On Windows the installer ends the app without the usual exit, which is when the
            // store saves itself. In place of the default hook, so it does that hook's part too.
            let exiting = app.clone();
            let updater = app
                .updater_builder()
                .on_before_exit(move || {
                    if let Err(e) = save_user_data(&exiting) {
                        log::warn!("could not save before the update: {e}");
                    }
                    exiting.cleanup_before_exit();
                })
                .build()
                .map_err(|e| e.to_string())?;
            match tokio::time::timeout(CHECK_TIMEOUT, updater.check()).await.map_err(|_| "timed out".to_string())? {
                // A release can go out without Linux. This is the newest there is for it then.
                Err(Error::TargetNotFound(_) | Error::TargetsNotFound(_)) => Ok(None),
                checked => checked.map_err(|e| e.to_string()),
            }
        }
        .await;
        match result {
            Ok(Some(update)) => {
                log::info!("update available: {}", update.version);
                self.set(app, UpdateState::Available { version: update.version.clone(), notes: update.body.clone() });
                *lock(&self.pending) = Some(update);
                Ok(())
            }
            Ok(None) => {
                *lock(&self.pending) = None;
                self.set(app, UpdateState::UpToDate);
                Ok(())
            }
            Err(e) => {
                log::info!("update check failed: {e}");
                if manual {
                    self.set(app, UpdateState::Error { message: "Could not check for updates. Are you online?".into() });
                }
                Err(e)
            }
        }
    }

    /// Downloads and installs the pending update, then restarts the app.
    pub async fn install(&self, app: &AppHandle) -> Result<(), String> {
        let _busy = self.busy.lock().await;
        let update = lock(&self.pending).take().ok_or("no update to install")?;
        let so_far = AtomicU64::new(0);
        let mut last_emit: Option<Instant> = None;
        self.set(app, UpdateState::Downloading { received: 0, total: None });
        let download = update.download(
            |chunk, total| {
                let received = so_far.fetch_add(chunk as u64, Ordering::Relaxed) + chunk as u64;
                if last_emit.is_none_or(|t| t.elapsed() > Duration::from_millis(150)) {
                    last_emit = Some(Instant::now());
                    self.set(app, UpdateState::Downloading { received, total });
                }
            },
            || {},
        );
        // However long it takes, as long as something comes: a limit on the whole download
        // would never let a slow connection finish.
        let stalled = async {
            let mut before = None;
            loop {
                let now = so_far.load(Ordering::Relaxed);
                if before.replace(now) == Some(now) {
                    break;
                }
                tokio::time::sleep(STALL_TIMEOUT).await;
            }
        };
        let downloaded = tokio::select! {
            done = download => done.map_err(|e| e.to_string()),
            () = stalled => Err("the download stopped".into()),
        };
        // Installing ends the app: nothing the player did may still be unsaved by then.
        let (update, result) = match downloaded {
            Ok(bytes) => {
                if let Err(e) = save_user_data(app) {
                    (Some(update), Err(format!("your map data could not be saved first ({e})")))
                } else {
                    self.set(app, UpdateState::Installing);
                    match tauri::async_runtime::spawn_blocking(move || {
                        let res = update.install(bytes).map_err(|e| e.to_string());
                        (update, res)
                    })
                    .await
                    {
                        Ok((u, res)) => (Some(u), res),
                        Err(e) => (None, Err(e.to_string())),
                    }
                }
            }
            Err(e) => (Some(update), Err(e)),
        };
        match result {
            Ok(()) => {
                let version = update.as_ref().map(|u| u.version.as_str()).unwrap_or("unknown");
                log::info!("update {version} installed; restarting");
                app.restart();
            }
            Err(e) => {
                log::warn!("update install failed: {e}");
                analytics::problem(app, Problem::UpdateInstall);
                self.set(app, UpdateState::Error { message: format!("The update failed to install: {e}") });
                if let Some(u) = update {
                    *lock(&self.pending) = Some(u);
                }
                Err(e)
            }
        }
    }
}

/// The windows' save file (see `state/persist` in the UI).
const USER_DATA: &str = "user-data.json";

/// Writes what the windows have changed to disk (nothing to do if no window opened it), and
/// what was seen in the world just now.
fn save_user_data(app: &AppHandle) -> Result<(), String> {
    worldmaps::save_all_remembered();
    app.get_store(USER_DATA).map_or(Ok(()), |store| store.save().map_err(|e| e.to_string()))
}

/// Periodic checks; installs found updates automatically while no game is running.
pub fn start_background(app: AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let mut last_check: Option<Instant> = None;
        // One automatic install attempt per check; after a failure the user can retry.
        let mut auto_tried = false;
        // Ask about each version once; the launcher keeps offering it after that.
        let mut prompted: Option<String> = None;
        loop {
            let updates = app.state::<Updates>();
            if last_check.is_none_or(|t| t.elapsed() >= CHECK_INTERVAL) {
                last_check = Some(Instant::now());
                auto_tried = false;
                let _ = updates.check(&app, false).await;
            }
            let game_running = app.state::<std::sync::Arc<AgentLink>>().status().state != LinkState::WaitingForGame;
            if let (Some(version), false) = (updates.pending_version(), game_running) {
                if settings::read(&app, |s| s.auto_update) {
                    if !auto_tried {
                        auto_tried = true;
                        let _ = updates.install(&app).await;
                    }
                } else if prompted.as_ref() != Some(&version) {
                    prompted = Some(version.clone());
                    prompt(&app, &version);
                }
            }
            tokio::time::sleep(TICK).await;
        }
    });
}

/// Asks whether to install `version` now (automatic updates are off).
fn prompt(app: &AppHandle, version: &str) {
    let handle = app.clone();
    let (message, title, now, later) = match crate::desktop_labels(app) {
        Some(text) => (text.prompt.replace("{version}", version), text.update, text.now, text.later),
        None => (format!("Game Maps {version} is available. Install it now? Game Maps restarts when it's done."), "Update available".into(), "Update now".into(), "Later".into()),
    };
    app.dialog()
        .message(message)
        .title(title)
        .buttons(MessageDialogButtons::OkCancelCustom(now, later))
        .show(move |update_now| {
            if update_now {
                tauri::async_runtime::spawn(async move {
                    let _ = handle.state::<Updates>().install(&handle).await;
                });
            }
        });
}
