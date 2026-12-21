//! Which of the supported games are installed, so the launcher can leave out the others.
//!
//! Read from what each store keeps about the games it installed, plus folders the player
//! added:
//!
//! - Steam ([`steam`]): every library in `libraryfolders.vdf`, and each game's
//!   `appmanifest_<id>.acf`. A library on a drive that isn't connected still counts the games
//!   `libraryfolders.vdf` lists in it.
//! - Epic ([`epic`], Windows): the launcher's `.item` manifests.
//! - The Xbox app ([`xbox`], Windows): the game folders named in each drive's `.GamingRoot`.
//! - Folders the player added ([`folders`]): searched a few levels down for a game's exe.
//!
//! Nothing here writes anything. A detection runs on a thread of its own, when the app starts,
//! when the launcher is opened and when the folders change; the last one is kept for whoever
//! asks, and announced as [`EVENT`] when it differs from the one before.

mod epic;
mod folders;
mod steam;
mod xbox;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt as _;
use tokio::sync::watch;

use crate::games::GameEntry;
use crate::lock;
use crate::settings::{self, AppSettings};

pub const EVENT: &str = "installed-games";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Store {
    Steam,
    Epic,
    Xbox,
    /// A folder the player added.
    Folder,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Install {
    pub game_id: String,
    pub store: Store,
    /// The game's folder; for a game found in a folder the player added, its exe.
    pub path: PathBuf,
    /// On a drive that isn't there right now, as a library on an unplugged drive or SD card.
    pub offline: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Detection {
    /// Every place a game is installed: one game can be in more than one store.
    pub installs: Vec<Install>,
    /// Folders the player added that aren't there now.
    pub missing_folders: Vec<PathBuf>,
    /// How long it took.
    pub millis: u64,
    /// It went wrong, so nothing can be said about what's installed.
    pub failed: bool,
}

impl Detection {
    /// The same games in the same places: how long it took doesn't matter.
    fn same_as(&self, other: &Self) -> bool {
        self.installs == other.installs && self.missing_folders == other.missing_folders && self.failed == other.failed
    }
}

/// Where to look.
#[derive(Debug, Default)]
pub struct Sources {
    /// Steam's own folders, each with `steamapps/libraryfolders.vdf`.
    pub steam: Vec<PathBuf>,
    /// The Epic Games Launcher's manifests folder.
    pub epic: Option<PathBuf>,
    /// The Xbox app's game folders (`C:\XboxGames`).
    pub xbox: Vec<PathBuf>,
    pub folders: Vec<PathBuf>,
}

impl Sources {
    /// Where this computer's stores keep their games, and the player's own `folders`.
    pub fn system(folders: Vec<PathBuf>) -> Self {
        Self { steam: steam::roots(), epic: epic::manifests_dir(), xbox: xbox::roots(), folders }
    }
}

/// Every install of `games` that `sources` know of.
pub fn detect(sources: &Sources, games: &[GameEntry]) -> Detection {
    let mut installs = steam::installs(&sources.steam, games);
    if let Some(dir) = &sources.epic {
        installs.extend(epic::installs(dir, games));
    }
    installs.extend(xbox::installs(&sources.xbox, games));
    let (found, missing_folders) = folders::installs(&sources.folders, games);
    // A folder the player added may hold a store's library: those games are known already.
    let known = |found: &Install| installs.iter().any(|i| i.game_id == found.game_id && found.path.starts_with(&i.path));
    let found: Vec<Install> = found.into_iter().filter(|f| !known(f)).collect();
    installs.extend(found);
    Detection { installs, missing_folders, millis: 0, failed: false }
}

/// A game's name for comparing with a store's: lower case, letters and digits only, and
/// without what's in brackets, like the Xbox app's "(Game Preview)".
pub(crate) fn plain_name(name: &str) -> String {
    let mut plain = String::with_capacity(name.len());
    let mut depth = 0u32;
    for c in name.chars() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.saturating_sub(1),
            c if depth == 0 && c.is_alphanumeric() => plain.extend(c.to_lowercase()),
            _ => {}
        }
    }
    plain
}

/// Whether `file` is the name of `game`'s exe.
pub(crate) fn is_exe_of(file: &str, game: &GameEntry) -> bool {
    file.eq_ignore_ascii_case(&game.process)
}

/// Whether `path` is somewhere the app can read now. A drive that's gone answers at once.
pub(crate) fn reachable(path: &Path) -> bool {
    path.is_dir()
}

// --- Keeping the last one ------------------------------------------------------------------

#[derive(Default)]
struct Run {
    running: bool,
    /// Asked for again while running: the folders may have changed after it read them.
    again: bool,
}

pub struct Installs {
    games: Mutex<Vec<GameEntry>>,
    latest: watch::Sender<Option<Arc<Detection>>>,
    run: Mutex<Run>,
}

impl Default for Installs {
    fn default() -> Self {
        Self { games: Mutex::default(), latest: watch::Sender::new(None), run: Mutex::default() }
    }
}

/// Starts finding `games`: once the registry is known.
pub fn start(app: &AppHandle, games: Vec<GameEntry>) {
    *lock(&app.state::<Installs>().games) = games;
    refresh(app);
}

/// Looks again, as the launcher opens: unless it's looking already, which is as recent.
pub fn look_again(app: &AppHandle) {
    run(app, false);
}

/// Looks again after what it goes by changed: if it's looking already, it looks once more.
pub fn refresh(app: &AppHandle) {
    run(app, true);
}

/// Looks on a thread of its own.
fn run(app: &AppHandle, after_running: bool) {
    let state = app.state::<Installs>();
    // Before `start`, there's nothing to look for: having none would say none are installed.
    if lock(&state.games).is_empty() {
        return;
    }
    {
        let mut run = lock(&state.run);
        if run.running {
            run.again |= after_running;
            return;
        }
        run.running = true;
    }
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("installs".into()).spawn(move || loop {
        let detection = run_once(&app);
        let state = app.state::<Installs>();
        let changed = state.latest.send_if_modified(|latest| {
            let changed = latest.as_ref().is_none_or(|l| !l.same_as(&detection));
            *latest = Some(Arc::new(detection));
            changed
        });
        if changed {
            let _ = app.emit(EVENT, state.latest.borrow().clone());
        }
        let mut run = lock(&state.run);
        if !std::mem::take(&mut run.again) {
            run.running = false;
            return;
        }
    });
    if let Err(e) = spawned {
        log::error!("cannot look for installed games: {e}");
        lock(&state.run).running = false;
        state.latest.send_replace(Some(Arc::new(Detection { failed: true, ..Detection::default() })));
    }
}

fn run_once(app: &AppHandle) -> Detection {
    let games = lock(&app.state::<Installs>().games).clone();
    let folders = settings::read(app, |s| s.game_folders.clone());
    let started = Instant::now();
    // Store files are other programs' and can be anything: whatever happens, the launcher
    // goes on, with every game.
    let detection = std::panic::catch_unwind(|| detect(&Sources::system(folders), &games));
    let millis = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    match detection {
        Ok(detection) => {
            let mut ids: Vec<&str> = detection.installs.iter().map(|i| i.game_id.as_str()).collect();
            ids.dedup();
            log::info!("{} of {} games installed, found in {millis} ms: {}", ids.len(), games.len(), describe(&detection.installs));
            Detection { millis, ..detection }
        }
        Err(_) => {
            log::error!("looking for installed games failed");
            Detection { millis, failed: true, ..Detection::default() }
        }
    }
}

/// For the log: where each game is, without the player's folders (logs get shared).
fn describe(installs: &[Install]) -> String {
    let list: Vec<String> = installs.iter().map(|i| format!("{} ({:?}{})", i.game_id, i.store, if i.offline { ", offline" } else { "" })).collect();
    if list.is_empty() { "none".into() } else { list.join(", ") }
}

// --- Commands ---------------------------------------------------------------------------

/// What's installed, once it's known: the first detection may still be running.
#[tauri::command]
pub async fn installed_games(installs: State<'_, Installs>) -> Result<Arc<Detection>, String> {
    let mut latest = installs.latest.subscribe();
    let known = latest.wait_for(Option::is_some).await.map_err(|e| e.to_string())?;
    Ok(known.clone().unwrap_or_default())
}

/// Asks for a folder with games in it and adds it. `None` when the player cancels.
#[tauri::command]
pub async fn add_game_folder(app: AppHandle, window: tauri::Window) -> Result<Option<AppSettings>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_parent(&window).pick_folder(move |folder| {
        let _ = tx.send(folder);
    });
    let Some(folder) = rx.await.map_err(|e| e.to_string())? else { return Ok(None) };
    let folder = folder.into_path().map_err(|e| e.to_string())?;
    let saved = settings::update(&app, |s| {
        if !s.game_folders.contains(&folder) {
            s.game_folders.push(folder);
        }
    })?;
    refresh(&app);
    Ok(Some(saved))
}

#[tauri::command]
pub fn remove_game_folder(app: AppHandle, folder: PathBuf) -> Result<AppSettings, String> {
    let saved = settings::update(&app, |s| s.game_folders.retain(|f| *f != folder))?;
    refresh(&app);
    Ok(saved)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A temporary folder, removed when it's dropped.
    pub struct Scratch(pub PathBuf);

    impl Scratch {
        pub fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("game-maps-installs-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        /// Writes `contents` to `path` inside, with the folders it needs.
        pub fn file(&self, path: &str, contents: impl AsRef<[u8]>) -> PathBuf {
            let file = self.0.join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, contents).unwrap();
            file
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// The games as the app has them.
    pub fn games() -> Vec<GameEntry> {
        crate::games::load_registry(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../games"))
    }

    /// A fixture file from `installs/fixtures`.
    pub fn fixture(name: &str) -> String {
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/installs/fixtures").join(name)).unwrap()
    }

    #[test]
    fn names_compare_without_marks_case_or_brackets() {
        assert_eq!(plain_name("Grounded 2 (Game Preview)"), "grounded2");
        assert_eq!(plain_name("The Long Dark™"), "thelongdark");
        assert_eq!(plain_name("Sons Of The Forest"), plain_name("Sons of the Forest"));
        assert_ne!(plain_name("The Long Dark: WINTERMUTE"), plain_name("The Long Dark"));
    }

    #[test]
    fn a_folder_inside_a_steam_library_adds_nothing() {
        let dir = Scratch::new("overlap");
        let library = dir.0.join("lib");
        dir.file("lib/steamapps/libraryfolders.vdf", format!("\"libraryfolders\" {{ \"0\" {{ \"path\" \"{}\" }} }}", library.display().to_string().replace('\\', "\\\\")));
        dir.file("lib/steamapps/appmanifest_892970.acf", "\"AppState\" { \"appid\" \"892970\" \"installdir\" \"Valheim\" \"StateFlags\" \"4\" }");
        dir.file("lib/steamapps/common/Valheim/valheim.exe", "");
        let sources = Sources { steam: vec![library.clone()], folders: vec![library.join("steamapps")], ..Sources::default() };
        let found = detect(&sources, &games());
        assert_eq!(found.installs.len(), 1);
        assert_eq!(found.installs[0].store, Store::Steam);
    }

    /// What this computer has: `cargo test -p game-maps-overlay installs::tests::this_computer -- --ignored --nocapture`.
    /// Added folders, as the player would, in `GAME_MAPS_FOLDERS` (separated as in `PATH`).
    #[test]
    #[ignore = "reads this computer's stores"]
    fn this_computer() {
        let games = games();
        let folders: Vec<PathBuf> = std::env::var_os("GAME_MAPS_FOLDERS").map(|f| std::env::split_paths(&f).collect()).unwrap_or_default();
        for _ in 0..2 {
            let started = Instant::now();
            let sources = Sources::system(folders.clone());
            let found = detect(&sources, &games);
            println!("{} ms, sources: {sources:#?}", started.elapsed().as_secs_f64() * 1000.0);
            for install in &found.installs {
                println!("{install:?}");
            }
        }
    }
}
