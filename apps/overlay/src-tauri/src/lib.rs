//! Game Maps: a tray app with a small launcher window. It detects supported games,
//! loads the agent into them, shows the map overlay, and keeps itself and its map
//! data up to date.

mod analytics;
mod checks;
mod console;
mod files;
mod fog;
mod games;
mod installs;
mod launcher;
mod link;
mod map_window;
mod mappacks;
mod overlay;
mod platform;
mod recovery;
mod report;
#[cfg(target_os = "linux")]
mod rtc;
mod settings;
mod staging;
mod updates;
mod watcher;
mod worldmaps;

use std::io::Read;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use game_maps_protocol::{CompanionOrderOption, GamePin, GroundPoint, Hotkey, HotkeyAction, PathInfo, PlaceInfo, RouteCheck, TeleportNote, TeleportTarget, Vec3, WorldSnapshot};
use tauri::http::{header, Response, StatusCode};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_dialog::DialogExt as _;
use tokio::sync::Semaphore;

use analytics::Analytics;
use games::{AssetRoots, GameEntry};
use link::{AgentLink, LinkConfig, LinkStatus};
use mappacks::{MapPacks, PackStatus};
use overlay::{OverlayMode, OverlayState, PinConfig};
use platform::{AgentFiles, AgentHost};
use settings::{AppSettings, HookMode, SettingsState, ZoomKeys};
use updates::{UpdateState, Updates};

/// Passed when nobody asked to see the app, as when it's started at login: stay in the tray.
pub(crate) const BACKGROUND_ARG: &str = "--background";
const PROJECT_URL: &str = "https://github.com/HYPExMon5ter/game-maps";
const PRIVACY_URL: &str = "https://hypexmon5ter.github.io/game-maps/privacy";
const POSTHOG_URL: &str = "https://posthog.com";
const ISSUES_URL: &str = "https://github.com/HYPExMon5ter/game-maps/issues/new/choose";

struct Paths {
    /// Bundled game definitions (in development: the repository's `games/`).
    games: PathBuf,
    user: PathBuf,
    /// Maps made from the running game (see `worldmaps`).
    worlds: PathBuf,
    /// Each world's explored areas (see `fog`).
    fog: PathBuf,
}

struct Registry(Vec<GameEntry>);

/// Remember the launcher's choice across webview startup and pack reloads, for this run only.
#[derive(Default)]
struct RequestedMap(Mutex<Option<String>>);

/// Locks `mutex`, whatever happened to whoever had it last: nothing here is left half
/// changed by a panic, and one that's been caught mustn't take the rest of the app with it.
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

// --- Map overlay -------------------------------------------------------------------

#[tauri::command]
fn get_status(link: State<'_, Arc<AgentLink>>) -> LinkStatus {
    link.status()
}

#[tauri::command]
fn get_last_snapshot(link: State<'_, Arc<AgentLink>>) -> Option<Arc<WorldSnapshot>> {
    link.last_snapshot()
}

#[tauri::command]
async fn teleport(app: AppHandle, link: State<'_, Arc<AgentLink>>, target: TeleportTarget) -> Result<Option<TeleportNote>, String> {
    let note = link.inner().clone().teleport(&app, target).await;
    make_way_for_loading(&app, &note);
    note
}

/// A teleport into another area goes on through the game's loading screen, which The Long
/// Dark only gets through while it's in front: it holds the load as long as the map has the
/// focus, then carries it out whenever it gets the focus back. So the map makes way.
fn make_way_for_loading(app: &AppHandle, note: &Result<Option<TeleportNote>, String>) {
    if let Ok(Some(TeleportNote::LoadingArea { .. })) = note {
        overlay::hand_focus_to_game(app);
    }
}

/// Moves another player to `to`, or to the player without it, where the game lets us.
/// Whether they're there already, or on their way.
#[tauri::command]
async fn move_player(link: State<'_, Arc<AgentLink>>, player: String, to: Option<TeleportTarget>) -> Result<bool, String> {
    link.inner().clone().move_player(player, to).await
}

/// Brings everyone else in the world to the player.
#[tauri::command]
async fn gather_players(link: State<'_, Arc<AgentLink>>) -> Result<(), String> {
    link.inner().clone().gather_players().await
}

/// A walking route from the player to `to` on the game's navigation mesh.
#[tauri::command]
async fn find_path(link: State<'_, Arc<AgentLink>>, to: Vec3) -> Result<PathInfo, String> {
    let result = link.inner().clone().find_path(to).await;
    if let Err(e) = &result {
        // Routes are requested every 1.5 s: log each distinct failure once.
        static LAST: Mutex<Option<String>> = Mutex::new(None);
        let mut last = lock(&LAST);
        if last.as_deref() != Some(e.as_str()) {
            log::info!("route unavailable: {e}");
            *last = Some(e.clone());
        }
    }
    result
}

/// Which legs of a route (floor points about a meter apart) can't be walked right now.
#[tauri::command]
async fn check_route(link: State<'_, Arc<AgentLink>>, points: Vec<Vec3>) -> Result<RouteCheck, String> {
    link.inner().clone().check_route(points).await
}

/// The floor under points near the player, and whether the game camera sees them.
#[tauri::command]
async fn probe_ground(link: State<'_, Arc<AgentLink>>, points: Vec<Vec3>) -> Result<Vec<GroundPoint>, String> {
    link.inner().clone().probe_ground(points).await
}

/// What the game says about the place at `position`.
#[tauri::command]
async fn place_info(link: State<'_, Arc<AgentLink>>, position: Vec3) -> Result<PlaceInfo, String> {
    link.inner().clone().place_info(position).await
}

/// What a companion can be told to do right now.
#[tauri::command]
async fn companion_orders(link: State<'_, Arc<AgentLink>>, companion: String) -> Result<Vec<CompanionOrderOption>, String> {
    link.inner().clone().companion_orders(companion).await
}

/// Tells a companion to do something (an id from `companion_orders`).
#[tauri::command]
async fn companion_order(link: State<'_, Arc<AgentLink>>, companion: String, order: String) -> Result<(), String> {
    link.inner().clone().companion_order(companion, order).await
}

/// Returns the player to where they were before their last teleport.
#[tauri::command]
async fn teleport_back(app: AppHandle, link: State<'_, Arc<AgentLink>>) -> Result<Option<TeleportNote>, String> {
    let note = link.inner().clone().teleport_back().await;
    make_way_for_loading(&app, &note);
    note
}

/// How many teleports "teleport back" can undo.
#[tauri::command]
fn teleport_back_steps(link: State<'_, Arc<AgentLink>>) -> usize {
    link.teleport_back_steps()
}

/// Sets the teleport back key (all games); `None` turns it off.
#[tauri::command]
fn set_back_key(app: AppHandle, link: State<'_, Arc<AgentLink>>, registry: State<'_, Registry>, key: Option<Hotkey>) -> Result<AppSettings, String> {
    if key.as_ref().is_some_and(|h| h.action != HotkeyAction::TeleportBack) {
        return Err("the key must be bound to teleport back".into());
    }
    let saved = settings::update(&app, |s| s.back_key = key)?;
    if let Some(game) = link.game_id().and_then(|id| registry.0.iter().find(|g| g.id == id)) {
        link.apply_hotkeys(&game.id, saved.hotkeys(game));
    }
    Ok(saved)
}

/// Sets the key of an action the map handles itself (all games); `None` turns it off.
#[tauri::command]
fn set_action_key(app: AppHandle, link: State<'_, Arc<AgentLink>>, registry: State<'_, Registry>, action: HotkeyAction, key: Option<Hotkey>) -> Result<AppSettings, String> {
    if key.as_ref().is_some_and(|h| h.action != action) {
        return Err("the key must be bound to its own action".into());
    }
    let saved = settings::update(&app, |s| {
        if let Some(slot) = s.action_keys.slot(action) {
            *slot = key;
        }
    })?;
    if let Some(game) = link.game_id().and_then(|id| registry.0.iter().find(|g| g.id == id)) {
        link.apply_hotkeys(&game.id, saved.hotkeys(game));
    }
    Ok(saved)
}

/// Asks where to save `contents`, then writes it. False when the user cancels.
async fn save_as(app: &AppHandle, name: &str, kind: (&str, &str), contents: String) -> Result<bool, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_file_name(name).add_filter(kind.0, &[kind.1]).save_file(move |path| {
        let _ = tx.send(path);
    });
    let Some(path) = rx.await.map_err(|e| e.to_string())? else { return Ok(false) };
    let path = path.into_path().map_err(|e| e.to_string())?;
    // It can be on any drive, however slow.
    let written = tauri::async_runtime::spawn_blocking(move || std::fs::write(path, contents)).await;
    written.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
async fn save_text_file(app: AppHandle, name: String, contents: String) -> Result<bool, String> {
    save_as(&app, &name, ("JSON", "json"), contents).await
}

/// Saves a problem report (see [`report`]). `ui` is what the asking window knows.
#[tauri::command]
async fn save_report(app: AppHandle, ui: String) -> Result<bool, String> {
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
    // Before asking where to: it's about how things are now. It reads the logs.
    let handle = app.clone();
    let report = tauri::async_runtime::spawn_blocking(move || report::build(&handle, &ui)).await.map_err(|e| e.to_string())?;
    let saved = save_as(&app, &format!("game-maps-report-{stamp}.txt"), ("Text", "txt"), report).await?;
    if saved {
        log::info!("problem report saved");
    }
    Ok(saved)
}

/// Opens the project's page for reporting a problem.
#[tauri::command]
fn open_issue_page(app: AppHandle) -> Result<(), String> {
    platform::open_url(&app, ISSUES_URL)
}

/// Opens the project's page.
#[tauri::command]
fn open_project_page(app: AppHandle) -> Result<(), String> {
    platform::open_url(&app, PROJECT_URL)
}

/// Opens the list of what the usage counts contain.
#[tauri::command]
fn open_privacy_page(app: AppHandle) -> Result<(), String> {
    platform::open_url(&app, PRIVACY_URL)
}

/// Opens the site of the service that receives the usage counts.
#[tauri::command]
fn open_posthog_page(app: AppHandle) -> Result<(), String> {
    platform::open_url(&app, POSTHOG_URL)
}

/// For desktops without a tray to quit from.
#[tauri::command]
fn quit(app: AppHandle) {
    app.exit(0);
}

/// Puts the player's pins on the game's own map.
#[tauri::command]
fn set_game_pins(link: State<'_, Arc<AgentLink>>, pins: Vec<GamePin>) -> Result<(), String> {
    link.set_game_pins(pins)
}

#[tauri::command]
fn set_game_options(link: State<'_, Arc<AgentLink>>, options: std::collections::BTreeMap<String, bool>) -> Result<(), String> {
    link.set_game_options(options)
}

// On the main thread, like the rest: two lists sent close together are then taken in the
// order they came, for the world they came in, and the fuller one stays.
#[tauri::command]
fn save_host_pins(app: AppHandle, link: State<'_, Arc<AgentLink>>, pins: Vec<game_maps_protocol::WorldPin>) -> Result<(), String> {
    let (game, world) = link.game_id().zip(link.world_id()).ok_or("not in a world")?;
    worldmaps::save_host_pins(&app, &game, &world, pins)
}

#[tauri::command]
async fn game_ping(link: State<'_, Arc<AgentLink>>, position: Vec3) -> Result<(), String> {
    link.inner().clone().game_ping(position).await
}

#[tauri::command]
async fn survey_resource(link: State<'_, Arc<AgentLink>>, world: String, row: Option<String>) -> Result<(), String> {
    link.inner().clone().survey_resource(world, row).await
}

/// Sets the game's own waypoint to `position`, or clears it with `None`.
#[tauri::command]
fn set_game_waypoint(link: State<'_, Arc<AgentLink>>, position: Option<Vec3>) -> Result<(), String> {
    link.set_game_waypoint(position)
}

/// Dev tooling: scans the loaded world and saves it as JSON under `exports/`.
/// Returns the file path. `tools/pins` turns exports into a game's pin data.
#[tauri::command]
async fn export_world(link: State<'_, Arc<AgentLink>>, paths: State<'_, Paths>) -> Result<String, String> {
    let export = link.inner().clone().export_world().await?;
    let dir = paths.user.parent().unwrap().join("exports");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
    let file = dir.join(format!("{}-{stamp}.json", export.game));
    let json = serde_json::to_vec_pretty(&export).map_err(|e| e.to_string())?;
    std::fs::write(&file, json).map_err(|e| e.to_string())?;
    log::info!("world export: {} entries -> {}", export.entries.len(), file.display());
    Ok(file.display().to_string())
}

#[tauri::command]
fn get_overlay_mode(app: AppHandle) -> OverlayMode {
    overlay::mode(&app)
}

#[tauri::command]
fn requested_map(requested: State<'_, RequestedMap>) -> Option<String> {
    lock(&requested.0).clone()
}

/// Opens `game_id`'s map. A running game's map stays shown over any other.
#[tauri::command]
fn open_map(app: AppHandle, game_id: String, requested: State<'_, RequestedMap>) {
    *lock(&requested.0) = Some(game_id.clone());
    mappacks::request(&app, &game_id);
    let _ = app.emit("show-game", game_id);
    overlay::open(&app);
}

#[tauri::command]
fn close_overlay(app: AppHandle) {
    overlay::close(&app);
}

#[tauri::command]
fn set_pin_config(app: AppHandle, config: PinConfig) {
    overlay::set_pin_config(&app, config);
}

#[tauri::command]
fn list_games(registry: State<'_, Registry>) -> Vec<GameEntry> {
    registry.0.clone()
}

/// Stores a user-supplied pin icon and returns its asset path (`user/icons/<name>`).
#[tauri::command(async)]
fn save_user_icon(paths: State<'_, Paths>, file_name: String, bytes: Vec<u8>) -> Result<String, String> {
    const MAX_ICON_BYTES: usize = 2 * 1024 * 1024;
    if bytes.len() > MAX_ICON_BYTES {
        return Err("icon is larger than 2 MB".into());
    }
    let ext = std::path::Path::new(&file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .filter(|e| matches!(e.as_str(), "png" | "webp" | "jpg" | "jpeg" | "svg"))
        .ok_or("icons must be PNG, WebP, JPEG or SVG")?;
    let hash = bytes.iter().fold(0xcbf2_9ce4_8422_2325u64, |h, &b| (h ^ b as u64).wrapping_mul(0x100_0000_01b3));
    let dir = paths.user.join("icons");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = format!("{hash:016x}.{ext}");
    std::fs::write(dir.join(&name), &bytes).map_err(|e| e.to_string())?;
    Ok(format!("user/icons/{name}"))
}

// --- Launcher ------------------------------------------------------------------------

#[tauri::command]
fn get_app_settings(app: AppHandle) -> AppSettings {
    settings::get(&app)
}

#[tauri::command]
fn set_hook_mode(app: AppHandle, link: State<'_, Arc<AgentLink>>, game_id: String, mode: HookMode) -> Result<AppSettings, String> {
    let saved = settings::update(&app, |s| {
        s.hook_modes.insert(game_id, mode);
    })?;
    link.wake();
    Ok(saved)
}

#[tauri::command]
fn set_all_hook_modes(app: AppHandle, link: State<'_, Arc<AgentLink>>, mode: HookMode) -> Result<AppSettings, String> {
    let saved = settings::update(&app, |s| s.set_all_hook_modes(mode))?;
    link.wake();
    Ok(saved)
}

/// Sets (or with `None`, resets to the game's default) the key that opens a game's map.
#[tauri::command]
fn set_map_hotkey(
    app: AppHandle,
    link: State<'_, Arc<AgentLink>>,
    registry: State<'_, Registry>,
    game_id: String,
    hotkey: Option<Hotkey>,
) -> Result<AppSettings, String> {
    let game = registry.0.iter().find(|g| g.id == game_id).ok_or("unknown game")?;
    if hotkey.as_ref().is_some_and(|h| h.action != HotkeyAction::ToggleMap) {
        return Err("only the map hotkey can be set".into());
    }
    let saved = settings::update(&app, |s| match hotkey {
        Some(h) => {
            s.map_hotkeys.insert(game_id.clone(), h);
        }
        None => {
            s.map_hotkeys.remove(&game_id);
        }
    })?;
    link.apply_hotkeys(&game_id, saved.hotkeys(game));
    Ok(saved)
}

/// Sets the map zoom keys (all games), or with `None` restores the defaults.
#[tauri::command]
fn set_zoom_keys(app: AppHandle, link: State<'_, Arc<AgentLink>>, registry: State<'_, Registry>, keys: Option<ZoomKeys>) -> Result<AppSettings, String> {
    let keys = keys.unwrap_or_default();
    keys.validate()?;
    let saved = settings::update(&app, |s| s.zoom_keys = keys)?;
    if let Some(game) = link.game_id().and_then(|id| registry.0.iter().find(|g| g.id == id)) {
        link.apply_hotkeys(&game.id, saved.hotkeys(game));
    }
    Ok(saved)
}

/// Sets whether holding both of a controller's sticks down opens the map.
#[tauri::command]
fn set_controller_opens_map(app: AppHandle, link: State<'_, Arc<AgentLink>>, enabled: bool) -> Result<AppSettings, String> {
    let saved = settings::update(&app, |s| s.controller_opens_map = enabled)?;
    link.share_controller(&app);
    Ok(saved)
}

#[tauri::command]
fn screen_kind() -> platform::ScreenKind {
    platform::screen_kind()
}

#[tauri::command]
fn set_auto_update(app: AppHandle, enabled: bool) -> Result<AppSettings, String> {
    settings::update(&app, |s| s.auto_update = enabled)
}

/// Sets whether usage counts are sent.
#[tauri::command]
fn set_analytics(app: AppHandle, enabled: bool) -> Result<AppSettings, String> {
    let saved = settings::update(&app, |s| s.analytics = Some(enabled))?;
    analytics::app_started(&app);
    Ok(saved)
}

/// A feature used during play, for the session's usage counts.
#[tauri::command]
fn count_feature(app: AppHandle, feature: analytics::Feature) {
    analytics::count(&app, feature);
}

/// An error in a window's UI, for the log.
#[tauri::command]
fn log_ui_error(window: tauri::Window, message: String) {
    log::error!("[ui:{}] {message}", window.label());
}

/// Something that happened in a window's UI, for the log.
#[tauri::command]
fn log_ui_info(window: tauri::Window, message: String) {
    log::info!("[ui:{}] {message}", window.label());
}

/// Monitors the map window can be put on. Async: monitor and window calls wait for the
/// main thread, where synchronous commands run.
#[tauri::command]
async fn list_monitors(app: AppHandle) -> Vec<map_window::MonitorInfo> {
    map_window::monitors(&app)
}

/// Keeps the map window open on `monitor` (by name), or closes it (`None`).
#[tauri::command]
async fn set_map_window(app: AppHandle, monitor: Option<String>) -> Result<AppSettings, String> {
    map_window::apply(&app, monitor.as_deref())?;
    settings::update(&app, |s| s.map_window = monitor)
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let autolaunch = app.autolaunch();
    let result = if enabled { autolaunch.enable() } else { autolaunch.disable() };
    result.map_err(|e| e.to_string())?;
    platform::remember_location(&app);
    Ok(autolaunch.is_enabled().unwrap_or(enabled))
}

#[tauri::command]
fn connect_game(app: AppHandle, link: State<'_, Arc<AgentLink>>) -> Result<(), String> {
    link.request_connect()?;
    if let Some(id) = link.game_id() {
        mappacks::request(&app, &id);
    }
    Ok(())
}

#[tauri::command]
fn disconnect_game(link: State<'_, Arc<AgentLink>>) -> Result<(), String> {
    link.disconnect()
}

#[tauri::command]
fn launch_game(app: AppHandle, registry: State<'_, Registry>, game_id: String) -> Result<(), String> {
    let game = registry.0.iter().find(|g| g.id == game_id).ok_or("unknown game")?;
    let app_id = game.steam_app_id.ok_or("this game can't be started from Game Maps")?;
    mappacks::request(&app, &game_id);
    open_steam(&app, &format!("rungameid/{app_id}"))
}

/// Shows the game's properties in Steam: its launch options and compatibility are there.
#[tauri::command]
fn open_steam_properties(app: AppHandle, registry: State<'_, Registry>, game_id: String) -> Result<(), String> {
    let game = registry.0.iter().find(|g| g.id == game_id).ok_or("unknown game")?;
    let app_id = game.steam_app_id.ok_or("unknown game")?;
    open_steam(&app, &format!("gameproperties/{app_id}"))
}

fn open_steam(app: &AppHandle, what: &str) -> Result<(), String> {
    platform::open_url(app, &format!("steam://{what}")).map_err(|_| "Could not start Steam. Is it installed?".to_string())
}

/// The launch option that starts the app with a game, where that's needed.
#[tauri::command]
fn launch_option(app: AppHandle) -> Option<String> {
    platform::launch_option(&app)
}

/// Asked every couple of seconds while a game runs, and it reads files: not on the main thread.
#[tauri::command(async)]
fn get_setup_checks(app: AppHandle) -> checks::SetupChecks {
    checks::current(&app)
}

#[tauri::command]
fn get_map_packs(packs: State<'_, MapPacks>) -> Vec<PackStatus> {
    packs.statuses()
}

#[tauri::command]
async fn install_map_pack(app: AppHandle, packs: State<'_, MapPacks>, game_id: String) -> Result<(), String> {
    if packs.statuses().iter().any(|s| s.game_id == game_id && s.available.is_none()) {
        packs.refresh(&app).await?;
    }
    packs.install(&app, &game_id).await
}

/// Downloads an optional part of a game's map (`"3d"`), which the player asked for.
#[tauri::command]
async fn install_map_extra(app: AppHandle, packs: State<'_, MapPacks>, game_id: String, extra: String) -> Result<(), String> {
    packs.install_extra(&app, &game_id, &extra).await
}

/// Deletes an optional part of a game's map that nothing the player has needs any more.
#[tauri::command]
async fn remove_map_extra(app: AppHandle, packs: State<'_, MapPacks>, game_id: String, extra: String) -> Result<(), String> {
    packs.remove_extra(&app, &game_id, &extra).await
}

#[tauri::command]
fn get_update_state(updates: State<'_, Updates>) -> UpdateState {
    updates.state()
}

#[tauri::command]
async fn check_for_updates(app: AppHandle, updates: State<'_, Updates>) -> Result<(), String> {
    updates.check(&app, true).await
}

#[tauri::command]
async fn install_update(app: AppHandle, updates: State<'_, Updates>) -> Result<(), String> {
    updates.install(&app).await
}

#[tauri::command]
fn open_logs_folder(app: AppHandle) -> Result<(), String> {
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    platform::open_folder(&app, &dir)
}

// --- Setup ---------------------------------------------------------------------------

fn resolve_paths(app: &AppHandle) -> (Paths, AgentFiles) {
    let data = app.path().app_local_data_dir().expect("app data dir");
    let user = data.join("user");
    let staging_dir = data.join("agent");
    let (games, agent) = if cfg!(debug_assertions) {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let newest_build = |name: &str| {
            ["release", "debug"]
                .iter()
                .map(|p| root.join("target").join(p).join(name))
                .filter(|p| p.exists())
                .max_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok())
                .unwrap_or_else(|| root.join("target/release").join(name))
        };
        (root.join("games"), AgentFiles { dll: newest_build("game_maps_agent.dll"), helper: newest_build("game-maps-helper.exe"), staging_dir })
    } else {
        let res = app.path().resource_dir().expect("resource dir");
        let agent = res.join("agent");
        (res.join("games"), AgentFiles { dll: agent.join("game_maps_agent.dll"), helper: agent.join("game-maps-helper.exe"), staging_dir })
    };
    (Paths { games, user, worlds: data.join("worlds"), fog: data.join("fog") }, agent)
}

/// Files whose contents never change under the same name: pin icons are named by their hash.
/// (A world's tiles aren't: they're made again in place.)
fn is_immutable_asset(decoded_path: &str) -> bool {
    decoded_path.trim_start_matches('/').starts_with("user/icons/")
}

fn file_etag(meta: &std::fs::Metadata) -> String {
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    format!("\"{:x}-{:x}\"", meta.len(), mtime)
}

/// How many asset files are read at once. The map asks for hundreds of tiles in one go, and
/// each would get a thread of its own.
const ASSET_READS: usize = 16;
static ASSET_READERS: Semaphore = Semaphore::const_new(ASSET_READS);

fn serve_asset(app: &AppHandle, uri_path: &str, is_head: bool, if_none_match: Option<&str>) -> Response<Vec<u8>> {
    let paths = app.state::<Paths>();
    let packs = app.state::<MapPacks>();
    let roots = AssetRoots { games: &paths.games, packs: packs.dir(), worlds: &paths.worlds, user: &paths.user, games_first: mappacks::local_data_first() };
    let decoded = percent_decode(uri_path);
    // What's said about the file is about the one opened, even if it's replaced meanwhile.
    let found = games::resolve_asset(&decoded, &roots).into_iter().find_map(|path| {
        let file = std::fs::File::open(&path).ok()?;
        let meta = file.metadata().ok()?;
        meta.is_file().then_some((path, file, meta))
    });
    let response = |cache_control: &str| Response::builder().header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*").header(header::CACHE_CONTROL, cache_control);
    // What's missing now may be downloaded or made in a moment. The status matters: the map
    // enlarges the tile above one that answers 404, but not for other errors. Worlds drawn
    // before 0.11 lack the closest tiles, and packs leave out those that show nothing more.
    let missing = || response("no-cache").status(StatusCode::NOT_FOUND).body(Vec::new()).unwrap();
    let Some((path, mut file, meta)) = found else { return missing() };
    let builder = response(if is_immutable_asset(&decoded) { "public, max-age=31536000, immutable" } else { "no-cache" });
    let etag = file_etag(&meta);
    if if_none_match.is_some_and(|tag| tag.trim() == etag) {
        return builder.status(StatusCode::NOT_MODIFIED).header(header::ETAG, etag).body(Vec::new()).unwrap();
    }
    let builder = builder
        .header(header::CONTENT_TYPE, games::content_type(&path))
        .header(header::ETAG, etag)
        .header(header::CONTENT_LENGTH, meta.len().to_string());
    if is_head {
        return builder.body(Vec::new()).unwrap();
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    match file.read_to_end(&mut bytes) {
        Ok(_) => builder.body(bytes).unwrap(),
        Err(_) => missing(),
    }
}

pub(crate) fn percent_decode(s: &str) -> std::borrow::Cow<'_, str> {
    let bytes = s.as_bytes();
    if !bytes.contains(&b'%') {
        return std::borrow::Cow::Borrowed(s);
    }
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        // By bytes: what follows a `%` can be anything, part of a longer character included.
        let escaped = (bytes[i] == b'%').then(|| bytes.get(i + 1..i + 3)).flatten();
        let hex = escaped.and_then(|pair| std::str::from_utf8(pair).ok()).and_then(|pair| u8::from_str_radix(pair, 16).ok());
        match hex {
            Some(byte) => {
                out.push(byte);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    std::borrow::Cow::Owned(String::from_utf8_lossy(&out).into_owned())
}

#[tauri::command]
fn system_locale() -> Option<String> {
    sys_locale::get_locale()
}

#[derive(Clone, serde::Deserialize)]
struct NativeText {
    launcher: String,
    map: String,
    quit: String,
    update: String,
    now: String,
    later: String,
    prompt: String,
    recovery: String,
}

struct DesktopLabels {
    launcher: MenuItem<tauri::Wry>,
    map: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
    text: std::sync::Mutex<Option<NativeText>>,
}

fn desktop_labels<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<NativeText> {
    app.try_state::<DesktopLabels>()?.text.lock().ok()?.clone()
}

#[tauri::command]
fn set_native_text(desktop: State<'_, DesktopLabels>, labels: NativeText) -> Result<(), String> {
    desktop.launcher.set_text(&labels.launcher).map_err(|e| e.to_string())?;
    desktop.map.set_text(&labels.map).map_err(|e| e.to_string())?;
    desktop.quit.set_text(&labels.quit).map_err(|e| e.to_string())?;
    *desktop.text.lock().map_err(|e| e.to_string())? = Some(labels);
    Ok(())
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let launcher_item = MenuItem::with_id(app, "launcher", "Open Game Maps", true, None::<&str>)?;
    let map_item = MenuItem::with_id(app, "map", "Open map", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Game Maps", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&launcher_item, &map_item, &quit_item])?;
    app.manage(DesktopLabels { launcher: launcher_item, map: map_item, quit: quit_item, text: Default::default() });
    TrayIconBuilder::new()
        .icon(app.default_window_icon().cloned().expect("app icon"))
        .tooltip("Game Maps")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "launcher" => launcher::show(app),
            "map" => overlay::open(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                launcher::show(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// Creates the window `label` as tauri.conf.json describes it.
pub(crate) fn create_window(app: &AppHandle, label: &str) -> tauri::Result<tauri::WebviewWindow> {
    let config = app.config().app.windows.iter().find(|w| w.label == label).ok_or(tauri::Error::WindowNotFound)?;
    let window = tauri::WebviewWindowBuilder::from_config(app, config)?.build()?;
    recovery::watch_webview(&window);
    Ok(window)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    recovery::log_panics();
    platform::before_start();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            platform::started_again(app, &args);
            if !args.iter().any(|a| a == BACKGROUND_ARG) {
                launcher::show(app);
            }
        }))
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                // The WebRTC library (Linux) logs other players' addresses, and logs get shared.
                .filter(|metadata| !metadata.target().starts_with("rtc") && !metadata.target().starts_with("webrtc"))
                .max_file_size(2_000_000)
                // The session a problem happened in may not be the newest file.
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(3))
                .build(),
        )
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::Builder::new().args([BACKGROUND_ARG]).build())
        .manage(OverlayState::default())
        .manage(RequestedMap::default())
        .manage(installs::Installs::default())
        .manage(Updates::default())
        .manage(checks::FullscreenWatch::default())
        .register_asynchronous_uri_scheme_protocol("gamemaps", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let path = request.uri().path().to_owned();
            let is_head = request.method() == tauri::http::Method::HEAD;
            let if_none_match = request.headers().get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()).map(str::to_owned);
            tauri::async_runtime::spawn(async move {
                let _reading = ASSET_READERS.acquire().await;
                let _ = tauri::async_runtime::spawn_blocking(move || responder.respond(serve_asset(&app, &path, is_head, if_none_match.as_deref()))).await;
            });
        })
        .on_window_event(|window, event| match window.label() {
            overlay::WINDOW_LABEL if matches!(event, tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)) => {
                overlay::enforce_placement(window.app_handle());
            }
            launcher::WINDOW_LABEL => launcher::on_window_event(window, event),
            map_window::WINDOW_LABEL => map_window::on_window_event(window, event),
            _ => {}
        })
        .setup(|app| {
            let handle = app.handle().clone();
            #[cfg(target_os = "linux")]
            handle.plugin(rtc::init())?;
            handle.plugin(console::init())?;
            recovery::protect_save_files(&handle);
            let (paths, agent) = resolve_paths(&handle);
            log::info!("Game Maps {} - games: {}, agent: {}", env!("CARGO_PKG_VERSION"), paths.games.display(), agent.dll.display());
            let registry = games::load_registry(&paths.games);
            let data_dir = paths.user.parent().unwrap().to_owned();
            // Generated worlds use the same download path for a small icons-only pack.
            let ids: Vec<String> = registry.iter().map(|g| g.id.clone()).collect();
            app.manage(MapPacks::new(data_dir.join("maps"), &paths.games, &ids));
            app.manage(SettingsState::load(&handle));
            app.manage(Analytics::default());
            analytics::app_started(&handle);
            app.manage(paths);

            let link = AgentLink::start(handle.clone(), LinkConfig { games: registry.clone(), agent: AgentHost::new(agent) });
            app.manage(link);
            // On a thread of its own: the launcher asks for it when it's there.
            installs::start(&handle, registry.clone());
            app.manage(Registry(registry));
            // The launcher and the map key do all the tray does, so it isn't worth stopping for.
            if let Err(e) = build_tray(app) {
                log::error!("no tray icon: {e}");
            }

            // A cached webview can invoke commands before setup runs. Both windows
            // use create=false so even the first request sees the restored stores,
            // settings, game registry and native menu items.
            platform::prepare_overlay(&create_window(&handle, overlay::WINDOW_LABEL)?);
            if platform::KEEPS_LAUNCHER {
                create_window(&handle, launcher::WINDOW_LABEL)?;
            }

            watcher::start(handle.clone());
            mappacks::start_background(handle.clone());
            updates::start_background(handle.clone());
            platform::remember_location(&handle);
            let args: Vec<String> = std::env::args().collect();
            platform::quit_with_game(&handle, &args);

            map_window::restore(&handle);
            if !args.iter().any(|a| a == BACKGROUND_ARG) {
                launcher::show(&handle);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_status,
            get_last_snapshot,
            set_game_pins,
            set_game_options,
            save_host_pins,
            game_ping,
            survey_resource,
            set_game_waypoint,
            teleport,
            move_player,
            gather_players,
            teleport_back,
            log_ui_error,
            log_ui_info,
            list_monitors,
            set_map_window,
            find_path,
            check_route,
            probe_ground,
            companion_orders,
            place_info,
            companion_order,
            teleport_back_steps,
            set_back_key,
            set_action_key,
            system_locale,
            set_native_text,
            save_text_file,
            save_report,
            open_issue_page,
            open_project_page,
            open_privacy_page,
            open_posthog_page,
            export_world,
            get_overlay_mode,
            requested_map,
            open_map,
            close_overlay,
            set_pin_config,
            list_games,
            save_user_icon,
            get_app_settings,
            set_hook_mode,
            set_all_hook_modes,
            set_map_hotkey,
            set_zoom_keys,
            set_controller_opens_map,
            screen_kind,
            set_auto_update,
            set_analytics,
            count_feature,
            get_autostart,
            set_autostart,
            connect_game,
            disconnect_game,
            launch_game,
            launch_option,
            open_steam_properties,
            get_setup_checks,
            get_map_packs,
            install_map_pack,
            install_map_extra,
            remove_map_extra,
            get_update_state,
            check_for_updates,
            install_update,
            open_logs_folder,
            quit,
            fog::load_fog,
            fog::save_fog,
            fog::delete_fog,
            fog::delete_unsaved_fog,
            installs::installed_games,
            installs::add_game_folder,
            installs::remove_game_folder,
        ])
        .build(tauri::generate_context!())
        .expect("error while starting Game Maps")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                worldmaps::save_all_remembered();
                platform::stop_listening();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::percent_decode;

    #[test]
    fn decodes_percent_escapes() {
        assert_eq!(percent_decode("/games/a%20b/c.png"), "/games/a b/c.png");
        assert_eq!(percent_decode("/x%2"), "/x%2");
        assert_eq!(percent_decode("/plain"), "/plain");
        assert_eq!(percent_decode("/end%20"), "/end ");
        assert_eq!(percent_decode("caf%C3%A9"), "café");
        // Not an escape, and what follows isn't a whole character's worth of bytes.
        assert_eq!(percent_decode("%aé"), "%aé");
        assert_eq!(percent_decode("%zz%"), "%zz%");
    }
}
