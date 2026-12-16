//! Setup problems that stop the map from working, shown in the launcher:
//! - the game runs as administrator but the app doesn't (the agent can't be loaded);
//! - the game uses exclusive fullscreen (no window can be drawn over it);
//! - on Linux, the desktop draws nothing see-through, or the game isn't the Windows version.

use std::sync::{Arc, LazyLock, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::link::AgentLink;
use crate::{lock, platform};

#[derive(Debug, Clone, Default, Serialize)]
pub struct SetupChecks {
    /// The game is elevated and the app is not.
    pub needs_admin: bool,
    /// Last seen while the game was in front: it uses exclusive fullscreen.
    pub exclusive_fullscreen: bool,
    /// The game has updated since its map was made: pins may have moved.
    pub map_outdated: bool,
    /// Nothing can be drawn over the game: there's no compositor to see through windows.
    pub no_compositor: bool,
    /// The game that runs as its Linux version, which the agent can't be loaded into.
    pub linux_build: Option<String>,
}

/// Fullscreen state of the current game process, sampled while it is in front
/// (Windows only reports it for the foreground app).
#[derive(Default)]
pub struct FullscreenWatch(Mutex<Option<(u32, bool)>>);

struct CachedProcess {
    pid: u32,
    needs_admin: bool,
    steam_build: Option<String>,
}

/// Process-level properties that stay constant for the lifetime of a game PID.
static PROCESS_CACHE: LazyLock<Mutex<Option<CachedProcess>>> = LazyLock::new(Mutex::default);

pub fn current(app: &AppHandle) -> SetupChecks {
    let status = app.state::<Arc<AgentLink>>().status();
    let Some(pid) = status.pid else {
        let games = &app.state::<crate::Registry>().0;
        let names: Vec<&str> = games.iter().map(|g| g.process.as_str()).collect();
        let linux_build = platform::find_linux_build(&names).map(|index| games[index].id.clone());
        return SetupChecks { linux_build, ..Default::default() };
    };
    let exclusive_fullscreen = matches!(*lock(&app.state::<FullscreenWatch>().0), Some((p, true)) if p == pid);
    let (needs_admin, steam_build) = {
        let mut cache = lock(&PROCESS_CACHE);
        if cache.as_ref().is_none_or(|c| c.pid != pid) {
            let needs_admin = platform::needs_admin(pid);
            let app_id = status.game_id.as_deref().and_then(|id| app.state::<crate::Registry>().0.iter().find(|g| g.id == id)?.steam_app_id);
            let steam_build = app_id.and_then(|aid| platform::exe_path(pid).and_then(|exe| crate::games::steam_build(&exe, aid)));
            *cache = Some(CachedProcess { pid, needs_admin, steam_build });
        }
        let c = cache.as_ref().unwrap();
        (c.needs_admin, c.steam_build.clone())
    };
    let map_outdated = status
        .game_id
        .as_deref()
        .and_then(|id| app.state::<crate::mappacks::MapPacks>().installed_build(id))
        .is_some_and(|made_from| steam_build.as_deref().is_some_and(|now| now != made_from));
    SetupChecks { needs_admin, exclusive_fullscreen, map_outdated, no_compositor: !platform::can_show_hud(), linux_build: None }
}

/// Notes whether the game `pid`, which is in front now, uses exclusive fullscreen.
pub fn sample_fullscreen(app: &AppHandle, pid: u32) {
    *lock(&app.state::<FullscreenWatch>().0) = Some((pid, platform::is_exclusive_fullscreen()));
}
