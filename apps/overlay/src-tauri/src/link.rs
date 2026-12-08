//! Connection to the in-game agent: detect a supported game, inject the agent if it
//! isn't loaded yet, then relay messages between the agent and the UI.
//!
//! Games set to automatic hooking are connected as soon as they start; manual games
//! wait for [`AgentLink::request_connect`]. [`AgentLink::disconnect`] unloads the agent
//! and keeps it out until the user connects again or the game restarts.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use game_maps_protocol::{
    PlaceInfo,
    decode_line, encode_line, pipe_name, AgentMessage, AppMessage, Capabilities, CompanionOrderOption, Hotkey, HotkeyAction, LogLevel, TeleportTarget,
    GamePin, GameWorld, GroundPoint, PathInfo, RouteCheck, Vec3, WorldExport, WorldKind, WorldLayer, WorldMap, WorldSnapshot, PROTOCOL_VERSION,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use tokio::sync::{mpsc, oneshot, Notify};

use crate::analytics::{self, Feature, HookFailure};
use crate::games::{self, GameEntry};
use crate::injector::{self, InjectError};
use crate::map_window;
use crate::overlay;
use crate::settings::{self, HookMode};
use crate::worldmaps;

pub const SNAPSHOT_HZ: u32 = 30;
/// Sampling while nothing is on screen: the agent samples on the game's main thread.
pub const HIDDEN_SNAPSHOT_HZ: u32 = 2;
/// How often running games are looked for while none is: walking the process list is the
/// one thing the app does all the time.
const GAME_SCAN_INTERVAL: Duration = Duration::from_secs(3);
/// How long a write to the agent may take before the session counts as lost.
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const TELEPORT_TIMEOUT: Duration = Duration::from_secs(5);
const PATH_TIMEOUT: Duration = Duration::from_secs(3);
/// Drawing a world's terrain takes a moment, on top of the save.
const WORLD_MAP_TIMEOUT: Duration = Duration::from_secs(30);
/// Under the UI's 1.5 s between routes: a window asking again still gets a fresh one.
const ROUTE_SHARED_FOR: Duration = Duration::from_millis(1200);
/// Route checks and ground probes take a frame or two in the game.
const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
/// How often the UI gets a snapshot while the map is hidden.
const HIDDEN_SNAPSHOT_INTERVAL: Duration = Duration::from_millis(500);
/// Places remembered for "teleport back" (most recent last).
const TELEPORT_HISTORY: usize = 20;
/// A world export scans every loaded object and every cave on the game's main thread.
const EXPORT_TIMEOUT: Duration = Duration::from_secs(600);
/// How long to keep trying to reach a freshly injected agent (it waits for the game's
/// scripting runtime, which can take a while during game startup).
const CONNECT_AFTER_INJECT: Duration = Duration::from_secs(180);
/// The agent sends something at least this often while it's working.
const LIVE_TIMEOUT: Duration = Duration::from_secs(5);
/// Silence this long means the game hung (or a load is taking very long): stop showing
/// live data that's out of date, and connect again.
const STALL_TIMEOUT: Duration = Duration::from_secs(20);
/// How long the game's window must have been up before injecting.
const GAME_SETTLE: Duration = Duration::from_secs(3);
/// Longest wait between attempts to get an agent going again.
const MAX_RETRY_DELAY: Duration = Duration::from_secs(60);
/// A session this long counts as a success: the next failure starts over.
const STABLE_SESSION: Duration = Duration::from_secs(30);
/// How long an outdated agent may take to unhook and unload after being told to detach.
const AGENT_UNLOAD_TIMEOUT: Duration = Duration::from_secs(15);
/// A connected agent ticks from the menus on: this long without data means it can't.
const NO_DATA_TIMEOUT: Duration = Duration::from_secs(120);

/// The world as it is now, and what changed in it since: to the windows that show it (see
/// `deliveries`), each of which listens for its own.
const SNAPSHOT_EVENT: &str = "world-snapshot";
const UPDATE_EVENT: &str = "world-update";

const ERROR_FILE_NOT_FOUND: i32 = 2;
const ERROR_PIPE_BUSY: i32 = 231;

/// What one window has been sent of the world. Each window is told only what it shows: the
/// overlay's page would otherwise keep up with every sample while the map is open on
/// another monitor and nothing of the overlay is on screen.
#[derive(Debug, Default)]
struct Feed {
    /// It missed something, so what it gets next has to be a whole snapshot: an update
    /// only means something on top of the one before.
    behind: bool,
    sent_at: Option<Instant>,
}

/// How a window gets what the agent just sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Delivery {
    /// As it came.
    AsSent,
    /// The whole snapshot as it is now.
    Whole,
}

impl Feed {
    /// Whether the window gets what just arrived. `shown`: it's on screen, and gets
    /// everything. Otherwise it gets something every `trickle`, if at all.
    fn next(&mut self, shown: bool, trickle: Option<Duration>, now: Instant) -> Option<Delivery> {
        let due = trickle.is_some_and(|every| self.sent_at.is_none_or(|t| now.duration_since(t) >= every));
        if !shown && !due {
            self.behind = true;
            return None;
        }
        self.sent_at = Some(now);
        Some(if std::mem::take(&mut self.behind) { Delivery::Whole } else { Delivery::AsSent })
    }
}

/// The windows that hear about what the agent just sent, and how.
fn deliveries(app: &AppHandle, inner: &mut Inner) -> Vec<(&'static str, Delivery)> {
    let now = Instant::now();
    // Out of sight, a slow trickle keeps the overlay's background features (marking
    // collectibles found, recording explored areas) working without busy-updating it.
    let overlay = inner.overlay_feed.next(overlay::is_visible(app), Some(HIDDEN_SNAPSHOT_INTERVAL), now);
    // The same for the map window while it's minimized: it records the path walked, and
    // comes back showing where the player is even if the game says nothing more just then.
    let map_window = inner.map_window_feed.next(map_window::is_shown(app), map_window::is_open(app).then_some(HIDDEN_SNAPSHOT_INTERVAL), now);
    [(overlay::WINDOW_LABEL, overlay), (map_window::WINDOW_LABEL, map_window)].into_iter().filter_map(|(label, how)| Some((label, how?))).collect()
}

/// The world the game has loaded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedWorld {
    /// What the map knows it by (see `keep_joined_world`).
    pub id: String,
    /// What the agent calls it: its `GameWorld::id` as reported, for asking the agent about it.
    pub agent_id: String,
}

/// The save of someone else's game the player joined.
struct JoinedWorld {
    pid: u32,
    session: String,
    world: GameWorld,
}

/// Sons of the Forest only gives a client its save id around joining, so an agent attached
/// later reports the same world as unsaved, and the map would drop the player's pins and
/// found items for an empty world. The same game process in the same multiplayer session
/// is still that save.
fn keep_joined_world(joined: &mut Option<JoinedWorld>, pid: u32, snapshot: &mut WorldSnapshot) {
    let (Some(world), Some(session)) = (&snapshot.world, &snapshot.session) else { return };
    if !world.id.starts_with("unsaved:") {
        if world.kind == WorldKind::Joined {
            *joined = Some(JoinedWorld { pid, session: session.id.clone(), world: world.clone() });
        }
    } else if let Some(known) = joined.as_ref().filter(|j| j.pid == pid && j.session == session.id) {
        snapshot.world = Some(known.world.clone());
    }
}

/// Wait before the next attempt after `failures` failed ones: 5 s, doubling up to a minute.
fn retry_delay(failures: u32) -> Duration {
    Duration::from_secs(5u64.saturating_mul(1u64 << failures.min(10))).min(MAX_RETRY_DELAY)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SessionEnd {
    Disconnected,
    /// An outdated agent was told to unload; the current build should be injected.
    AgentReplaced,
    /// The agent went silent.
    Stalled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkState {
    WaitingForGame,
    /// The game is running but not connected: hooking is manual, or the user disconnected.
    Ready,
    Connecting,
    Connected,
    Error,
}

#[derive(Debug, Clone, Serialize)]
pub struct LinkStatus {
    pub state: LinkState,
    pub game_id: Option<String>,
    pub pid: Option<u32>,
    pub capabilities: Option<Capabilities>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentLog {
    pub level: LogLevel,
    pub message: String,
}

struct Inner {
    status: LinkStatus,
    snapshot: Option<WorldSnapshot>,
    sender: Option<mpsc::UnboundedSender<AppMessage>>,
    /// Where the player was before each teleport this session (most recent last).
    teleported_from: Vec<(Vec3, WorldLayer)>,
    /// Counts the times `teleported_from` started over (another world, another session):
    /// a teleport that began before one doesn't add to the history after it.
    history_of: u64,
    /// What the overlay and the map window have been sent of `snapshot`.
    overlay_feed: Feed,
    map_window_feed: Feed,
    /// Last message from the agent.
    last_message: Option<Instant>,
    /// The world the player is in, for telling when they're in another one.
    world: Option<LoadedWorld>,
    /// Outlives the agent connection (see `keep_joined_world`).
    joined_world: Option<JoinedWorld>,
    /// The last route found: every window showing the map asks for it.
    route: Option<(Vec3, Instant, PathInfo)>,
}

/// Per-process hooking decisions.
#[derive(Default)]
struct Control {
    /// Processes the agent was injected into (never injected twice).
    injected: HashSet<u32>,
    /// Processes the user disconnected from.
    detached: HashSet<u32>,
    connect_requested: Option<u32>,
    /// A game process and when its window was first seen.
    window_seen: Option<(u32, Instant)>,
    /// Processes already counted as connected: reconnects aren't new sessions.
    counted_connected: HashSet<u32>,
    /// Failures already counted: attempts repeat every minute while one lasts.
    counted_failures: HashSet<(u32, HookFailure)>,
}

enum ConnectError {
    /// No agent in the game, and injecting wasn't allowed.
    NotLoaded,
    /// The game is still starting: too early to inject.
    Starting,
    /// The game closed while connecting: nothing failed, and there's nothing to say.
    GameExited,
    /// What to show the player, and what to count (`None`: nothing went wrong with the app).
    Failed(String, Option<HookFailure>),
}

impl From<InjectError> for ConnectError {
    fn from(e: InjectError) -> Self {
        let failure = match e {
            InjectError::MissingAgent(_) | InjectError::Stage(_) => HookFailure::AgentFiles,
            InjectError::OpenProcess(_) => HookFailure::ProcessAccess,
            InjectError::Win32(_) | InjectError::LoadFailed => HookFailure::Injection,
        };
        Self::Failed(e.to_string(), Some(failure))
    }
}

pub struct AgentLink {
    inner: Mutex<Inner>,
    control: Mutex<Control>,
    /// The agent build staged for injecting.
    staged: Mutex<Option<PathBuf>>,
    /// Wakes the link loop early (connect requests, hook mode changes).
    wake: Notify,
    /// Each answer is the note on what the game did instead, if anything.
    teleports: Pending<Option<String>>,
    exports: Pending<WorldExport>,
    world_maps: Pending<WorldMap>,
    paths: Pending<PathInfo>,
    route_checks: Pending<RouteCheck>,
    ground_probes: Pending<Vec<GroundPoint>>,
    companion_orders: Pending<Vec<CompanionOrderOption>>,
    places: Pending<PlaceInfo>,
    companion_results: Pending<()>,
    next_request: AtomicU32,
}

/// Requests waiting for the agent's answer, by request id.
struct Pending<T>(Mutex<HashMap<u32, oneshot::Sender<Result<T, String>>>>);

impl<T> Default for Pending<T> {
    fn default() -> Self {
        Self(Mutex::new(HashMap::new()))
    }
}

impl<T> Pending<T> {
    /// Hands the agent's answer to whoever is waiting for it (unless they gave up).
    fn resolve(&self, request_id: u32, result: Option<T>, error: Option<String>, fallback: &str) {
        if let Some(tx) = self.0.lock().unwrap().remove(&request_id) {
            let _ = tx.send(result.ok_or_else(|| error.unwrap_or_else(|| fallback.into())));
        }
    }

    fn fail_all(&self, error: &str) {
        for (_, tx) in self.0.lock().unwrap().drain() {
            let _ = tx.send(Err(error.into()));
        }
    }
}

#[derive(Clone)]
pub struct LinkConfig {
    pub games: Vec<GameEntry>,
    pub agent_dll: PathBuf,
    pub staging_dir: PathBuf,
}

impl AgentLink {
    pub fn start(app: AppHandle, config: LinkConfig) -> Arc<Self> {
        let link = Arc::new(Self {
            inner: Mutex::new(Inner {
                status: LinkStatus { state: LinkState::WaitingForGame, game_id: None, pid: None, capabilities: None, message: None },
                snapshot: None,
                sender: None,
                teleported_from: Vec::new(),
                history_of: 0,
                overlay_feed: Feed::default(),
                map_window_feed: Feed::default(),
                last_message: None,
                world: None,
                joined_world: None,
                route: None,
            }),
            control: Mutex::new(Control::default()),
            staged: Mutex::new(None),
            wake: Notify::new(),
            teleports: Pending::default(),
            exports: Pending::default(),
            world_maps: Pending::default(),
            paths: Pending::default(),
            route_checks: Pending::default(),
            ground_probes: Pending::default(),
            companion_orders: Pending::default(),
            places: Pending::default(),
            companion_results: Pending::default(),
            next_request: AtomicU32::new(1),
        });
        let l = link.clone();
        // The link is what everything live depends on: if it ever panics, start it again.
        tauri::async_runtime::spawn(async move {
            loop {
                let (run, app, config) = (l.clone(), app.clone(), config.clone());
                match tauri::async_runtime::spawn(async move { run.run(app, config).await }).await {
                    Ok(()) => break,
                    Err(e) => log::error!("agent link stopped: {e}; restarting it"),
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        });
        link
    }

    pub fn status(&self) -> LinkStatus {
        self.inner.lock().unwrap().status.clone()
    }

    pub fn last_snapshot(&self) -> Option<WorldSnapshot> {
        self.inner.lock().unwrap().snapshot.clone()
    }

    /// Connects to the running game now, injecting the agent if needed.
    pub fn request_connect(&self) -> Result<(), String> {
        let pid = self.status().pid.ok_or("the game is not running")?;
        let mut control = self.control.lock().unwrap();
        control.connect_requested = Some(pid);
        // Retry after a failed injection (`connect` won't load a copy that's still there).
        control.injected.remove(&pid);
        drop(control);
        self.wake.notify_one();
        Ok(())
    }

    /// Unloads the agent from the running game and stays disconnected.
    pub fn disconnect(&self) -> Result<(), String> {
        let pid = self.status().pid.ok_or("the game is not running")?;
        {
            let mut control = self.control.lock().unwrap();
            control.detached.insert(pid);
            control.injected.remove(&pid);
            control.connect_requested = None;
        }
        if let Some(tx) = &self.inner.lock().unwrap().sender {
            let _ = tx.send(AppMessage::Detach);
        }
        self.wake.notify_one();
        Ok(())
    }

    /// How often the agent should sample the game.
    pub fn set_stream_rate(&self, max_hz: u32) {
        if let Some(tx) = &self.inner.lock().unwrap().sender {
            let _ = tx.send(AppMessage::SetStreamRate { max_hz });
        }
    }

    pub fn map_opened(&self) {
        if let Some(tx) = &self.inner.lock().unwrap().sender {
            let _ = tx.send(AppMessage::MapOpened);
        }
    }

    /// Re-evaluates hooking right away (e.g. after a hook mode change).
    pub fn wake(&self) {
        self.wake.notify_one();
    }

    async fn idle(&self, duration: Duration) {
        tokio::select! {
            _ = tokio::time::sleep(duration) => {}
            _ = self.wake.notified() => {}
        }
    }

    /// Sends new hotkeys to the agent if it is connected to `game_id`. New sessions
    /// read them from the settings.
    pub fn apply_hotkeys(&self, game_id: &str, hotkeys: Vec<Hotkey>) {
        let inner = self.inner.lock().unwrap();
        if let (Some(tx), Some(current)) = (&inner.sender, &inner.status.game_id) {
            if current == game_id {
                let _ = tx.send(AppMessage::SetHotkeys { hotkeys });
            }
        }
    }

    /// Whether the agent is connected and working (it can be connected with its frame
    /// hooks failing, or stuck). Without it, the map still opens as a plain map.
    pub fn is_live(&self) -> bool {
        let inner = self.inner.lock().unwrap();
        inner.status.state == LinkState::Connected && inner.last_message.is_some_and(|t| t.elapsed() < LIVE_TIMEOUT)
    }

    /// Teleports the player, remembering where they were for [`AgentLink::teleport_back`].
    /// Answers with the game's note on what it did instead of an exact teleport, if any.
    pub async fn teleport(&self, app: &AppHandle, target: TeleportTarget) -> Result<Option<String>, String> {
        let (from, world) = {
            let inner = self.inner.lock().unwrap();
            (inner.snapshot.as_ref().and_then(|s| s.local.as_ref()).map(|l| (l.position, l.layer)), inner.history_of)
        };
        let note = self.send_teleport(target).await?;
        analytics::count(app, Feature::Teleport);
        if let Some(from) = from {
            let mut inner = self.inner.lock().unwrap();
            // Where they were is somewhere in the world they were in then.
            if inner.history_of == world {
                if inner.teleported_from.len() == TELEPORT_HISTORY {
                    inner.teleported_from.remove(0);
                }
                inner.teleported_from.push(from);
            }
        }
        Ok(note)
    }

    /// Returns the player to where they were before their last teleport. Each call goes
    /// one teleport further back.
    pub async fn teleport_back(&self) -> Result<Option<String>, String> {
        let (from, world) = {
            let mut inner = self.inner.lock().unwrap();
            (inner.teleported_from.pop().ok_or("no teleport to go back from")?, inner.history_of)
        };
        let (position, layer) = from;
        let result = self.send_teleport(TeleportTarget::Position { position, snap_to_ground: false, layer }).await;
        if result.is_err() {
            let mut inner = self.inner.lock().unwrap();
            // Still somewhere to go back to, unless the history has started over since.
            if inner.history_of == world {
                inner.teleported_from.push(from);
            }
        }
        result
    }

    /// How many teleports can be undone with [`AgentLink::teleport_back`].
    pub fn teleport_back_steps(&self) -> usize {
        self.inner.lock().unwrap().teleported_from.len()
    }

    async fn send_teleport(&self, target: TeleportTarget) -> Result<Option<String>, String> {
        if !self.inner.lock().unwrap().status.capabilities.is_some_and(|c| c.teleport) {
            return Err("teleport is not supported for this game".into());
        }
        self.request(&self.teleports, TELEPORT_TIMEOUT, |request_id| AppMessage::Teleport { request_id, target }).await
    }

    /// Asks the agent to scan the loaded world for items and points of interest.
    pub async fn export_world(&self) -> Result<WorldExport, String> {
        self.request(&self.exports, EXPORT_TIMEOUT, |request_id| AppMessage::ExportWorld { request_id }).await
    }

    /// The world the player is in.
    pub fn world(&self) -> Option<LoadedWorld> {
        self.inner.lock().unwrap().world.clone()
    }

    /// The world the player is in, as the map knows it.
    pub fn world_id(&self) -> Option<String> {
        self.world().map(|w| w.id)
    }

    /// Asks the agent to read the map of `world` (its `LoadedWorld::agent_id`) into `dir`
    /// (see `worldmaps`). Fails if the game is in another world by then.
    pub async fn read_world_map(&self, dir: String, world: String, terrain: bool) -> Result<WorldMap, String> {
        self.request(&self.world_maps, WORLD_MAP_TIMEOUT, |request_id| AppMessage::ReadWorldMap { request_id, dir, world, terrain }).await
    }

    /// Puts the player's pins on the game's own map.
    pub fn set_game_pins(&self, pins: Vec<GamePin>) -> Result<(), String> {
        self.send(AppMessage::SetGamePins { pins })
    }

    /// The player's options for this game that the agent acts on.
    pub fn set_game_options(&self, options: std::collections::BTreeMap<String, bool>) -> Result<(), String> {
        self.send(AppMessage::SetGameOptions { options })
    }

    /// Pings a spot the way the game does, for everyone in the world.
    pub fn game_ping(&self, position: Vec3) -> Result<(), String> {
        self.send(AppMessage::GamePing { position })
    }

    /// Sets the game's own waypoint, or clears it.
    pub fn set_game_waypoint(&self, position: Option<Vec3>) -> Result<(), String> {
        self.send(AppMessage::SetGameWaypoint { position })
    }

    fn send(&self, message: AppMessage) -> Result<(), String> {
        let inner = self.inner.lock().unwrap();
        let sender = inner.sender.as_ref().ok_or("not connected to the game")?;
        sender.send(message).map_err(|_| "connection closed".to_owned())
    }

    /// A walking route from the player to `to` on the game's navigation mesh.
    pub async fn find_path(&self, to: Vec3) -> Result<PathInfo, String> {
        // Finding a route blocks the game's main thread: two windows can share one.
        if let Some((_, _, path)) = self.inner.lock().unwrap().route.as_ref().filter(|(target, at, _)| *target == to && at.elapsed() < ROUTE_SHARED_FOR) {
            return Ok(path.clone());
        }
        let path = self.request(&self.paths, PATH_TIMEOUT, |request_id| AppMessage::FindPath { request_id, to }).await?;
        self.inner.lock().unwrap().route = Some((to, Instant::now(), path.clone()));
        Ok(path)
    }

    /// Which legs of a route (floor points about a meter apart) can't be walked now.
    pub async fn check_route(&self, points: Vec<Vec3>) -> Result<RouteCheck, String> {
        self.request(&self.route_checks, PROBE_TIMEOUT, |request_id| AppMessage::CheckRoute { request_id, points }).await
    }

    /// The floor under points near the player, and whether the camera sees them.
    pub async fn probe_ground(&self, points: Vec<Vec3>) -> Result<Vec<GroundPoint>, String> {
        self.request(&self.ground_probes, PROBE_TIMEOUT, |request_id| AppMessage::ProbeGround { request_id, points }).await
    }

    /// What the game says about the place at `position`.
    pub async fn place_info(&self, position: Vec3) -> Result<PlaceInfo, String> {
        self.request(&self.places, PROBE_TIMEOUT, |request_id| AppMessage::PlaceInfo { request_id, position }).await
    }

    /// What `companion` can be told to do right now.
    pub async fn companion_orders(&self, companion: String) -> Result<Vec<CompanionOrderOption>, String> {
        self.request(&self.companion_orders, PROBE_TIMEOUT, |request_id| AppMessage::CompanionOrders { request_id, companion }).await
    }

    /// Tells `companion` to do `order`.
    pub async fn companion_order(&self, companion: String, order: String) -> Result<(), String> {
        self.request(&self.companion_results, PROBE_TIMEOUT, |request_id| AppMessage::CompanionOrder { request_id, companion, order }).await
    }

    /// Sends the message `make` builds for a new request id and waits for its answer.
    async fn request<T>(&self, pending: &Pending<T>, timeout: Duration, make: impl FnOnce(u32) -> AppMessage) -> Result<T, String> {
        struct PendingGuard<'a, T>(&'a Pending<T>, u32, bool);
        impl<T> Drop for PendingGuard<'_, T> {
            fn drop(&mut self) {
                if self.2 {
                    self.0 .0.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.1);
                }
            }
        }
        let request_id = self.next_request.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        {
            let inner = self.inner.lock().unwrap();
            let sender = inner.sender.as_ref().ok_or("not connected to the game")?;
            pending.0.lock().unwrap().insert(request_id, tx);
            if sender.send(make(request_id)).is_err() {
                pending.0.lock().unwrap().remove(&request_id);
                return Err("connection closed".into());
            }
        }
        let mut guard = PendingGuard(pending, request_id, true);
        let result = match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(result)) => {
                guard.2 = false;
                result
            }
            Ok(Err(_)) => {
                guard.2 = false;
                Err("connection closed".into())
            }
            Err(_) => Err("the game did not respond".into()),
        };
        result
    }

    /// Counts `failure` once per game process.
    fn count_failure(&self, app: &AppHandle, game: &GameEntry, pid: u32, failure: HookFailure) {
        if self.control.lock().unwrap().counted_failures.insert((pid, failure)) {
            analytics::hook_failed(app, &game.id, failure);
        }
    }

    fn set_status(&self, app: &AppHandle, status: LinkStatus) {
        let changed = {
            let mut inner = self.inner.lock().unwrap();
            let changed = inner.status.state != status.state
                || inner.status.game_id != status.game_id
                || inner.status.message != status.message
                || inner.status.capabilities != status.capabilities;
            inner.status = status.clone();
            changed
        };
        if changed {
            log::info!("agent link: {:?} {:?}", status.state, status.message);
            let _ = app.emit("agent-status", status);
        }
    }

    async fn run(self: Arc<Self>, app: AppHandle, config: LinkConfig) {
        // Failed attempts in a row.
        let mut failures: u32 = 0;
        // The anti-cheat found in the running game's folder.
        let mut protection: Option<(u32, Option<&'static str>)> = None;
        loop {
            let names: Vec<&str> = config.games.iter().map(|g| g.process.as_str()).collect();
            let found = injector::find_first(&names).map(|(index, pid)| (&config.games[index], pid));
            let Some((game, pid)) = found else {
                analytics::game_closed(&app);
                // The next game starts with a clean slate, not this one's long waits.
                failures = 0;
                *self.control.lock().unwrap() = Control::default();
                // Places from a game that's gone mean nothing in the next one.
                self.inner.lock().unwrap().teleported_from.clear();
                self.set_status(&app, LinkStatus { state: LinkState::WaitingForGame, game_id: None, pid: None, capabilities: None, message: None });
                self.idle(GAME_SCAN_INTERVAL).await;
                continue;
            };
            overlay::set_game_window(&app, pid);
            if protection.is_none_or(|(p, _)| p != pid) {
                let found = injector::exe_path(pid).and_then(|exe| games::anti_cheat_for(&exe));
                if let Some(product) = found {
                    log::warn!("{}: {product} found, not connecting", game.id);
                }
                protection = Some((pid, found));
            }
            if let Some((_, Some(product))) = protection {
                let message = format!("{product} found, so Game Maps won't connect to this game. The map still works by itself.");
                self.set_status(&app, LinkStatus { state: LinkState::Ready, game_id: Some(game.id.clone()), pid: Some(pid), capabilities: None, message: Some(message) });
                self.idle(GAME_SCAN_INTERVAL).await;
                continue;
            }
            let status = |state: LinkState, message: Option<String>| LinkStatus {
                state,
                game_id: Some(game.id.clone()),
                pid: Some(pid),
                capabilities: None,
                message,
            };

            let (may_inject, detached, requested) = {
                let mut control = self.control.lock().unwrap();
                if control.connect_requested.take() == Some(pid) {
                    control.detached.remove(&pid);
                    (true, false, true)
                } else {
                    let detached = control.detached.contains(&pid);
                    (!detached && settings::get(&app).hook_mode(&game.id) == HookMode::Auto, detached, false)
                }
            };
            if detached {
                // Don't even reattach to an agent that is still unloading.
                self.set_status(&app, status(LinkState::Ready, Some("Disconnected".into())));
                self.idle(Duration::from_secs(2)).await;
                continue;
            }
            if may_inject {
                self.set_status(&app, status(LinkState::Connecting, None));
            }

            match self.connect(pid, &config, may_inject).await {
                Ok((pipe, expected_module)) => {
                    let started = Instant::now();
                    let end = self.session(&app, game, pid, pipe, &expected_module).await;
                    if end == SessionEnd::AgentReplaced {
                        // The outdated agent unloads itself; inject the current one next.
                        self.control.lock().unwrap().injected.remove(&pid);
                    }
                    let stable = started.elapsed() >= STABLE_SESSION;
                    if stable {
                        failures = 0;
                    }
                    if end == SessionEnd::Stalled {
                        self.set_status(&app, status(LinkState::Error, Some("The game stopped responding (it may be loading). Reconnecting…".into())));
                    }
                    // A session that ends right away is a failure too, not a reason to spin.
                    if end == SessionEnd::Stalled || (end == SessionEnd::Disconnected && !stable) {
                        self.idle(retry_delay(failures)).await;
                        failures = failures.saturating_add(1);
                    }
                }
                Err(ConnectError::NotLoaded) => {
                    self.set_status(&app, status(LinkState::Ready, None));
                    self.idle(Duration::from_secs(2)).await;
                    continue;
                }
                Err(ConnectError::Starting) => {
                    // Keeps a Connect click waiting too, in games connected by hand.
                    if requested {
                        self.control.lock().unwrap().connect_requested = Some(pid);
                    }
                    self.idle(Duration::from_secs(1)).await;
                    continue;
                }
                // The next pass finds no game (or the next one) and says so.
                Err(ConnectError::GameExited) => continue,
                Err(ConnectError::Failed(message, failure)) => {
                    log::warn!("cannot connect to {}: {message}", game.id);
                    if let Some(failure) = failure {
                        self.count_failure(&app, game, pid, failure);
                    }
                    self.set_status(&app, status(LinkState::Error, Some(message)));
                    // Keep trying, less often the longer it fails. The agent may have died:
                    // inject it again (`connect` skips this if it's still loaded).
                    self.control.lock().unwrap().injected.remove(&pid);
                    self.idle(retry_delay(failures)).await;
                    failures = failures.saturating_add(1);
                }
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }

    /// The agent build to inject, staged once: hashing it on every poll is wasted work.
    fn staged_agent(&self, config: &LinkConfig) -> Result<PathBuf, InjectError> {
        let mut staged = self.staged.lock().unwrap();
        if let Some(dll) = staged.as_ref().filter(|p| p.exists()) {
            return Ok(dll.clone());
        }
        let dll = injector::stage_agent(&config.agent_dll, &config.staging_dir)?;
        *staged = Some(dll.clone());
        Ok(dll)
    }

    /// Whether the game has been up long enough to inject into. An agent injected the
    /// moment the process starts can hang the game before its window ever opens.
    fn game_settled(&self, pid: u32) -> bool {
        let mut control = self.control.lock().unwrap();
        if injector::main_window(pid).is_none() {
            control.window_seen = None;
            return false;
        }
        match control.window_seen {
            Some((seen_pid, at)) if seen_pid == pid => at.elapsed() >= GAME_SETTLE,
            _ => {
                control.window_seen = Some((pid, Instant::now()));
                false
            }
        }
    }

    /// Connects to the agent in `pid`, injecting it first if allowed and needed. Also
    /// returns the file name of the current agent build, to detect outdated agents.
    async fn connect(&self, pid: u32, config: &LinkConfig, may_inject: bool) -> Result<(NamedPipeClient, String), ConnectError> {
        let name = pipe_name(pid);
        let dll = self.staged_agent(config)?;
        let expected = dll.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let mut deadline = Instant::now() + Duration::from_secs(2);
        loop {
            // The player disconnected while this was waiting.
            if self.control.lock().unwrap().detached.contains(&pid) {
                return Err(ConnectError::NotLoaded);
            }
            match ClientOptions::new().open(&name) {
                Ok(pipe) => return Ok((pipe, expected)),
                Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) => {}
                Err(e) if e.raw_os_error() == Some(ERROR_FILE_NOT_FOUND) => {
                    if !may_inject {
                        return Err(ConnectError::NotLoaded);
                    }
                    let injected = self.control.lock().unwrap().injected.contains(&pid);
                    if !injected && !self.game_settled(pid) {
                        return Err(ConnectError::Starting);
                    }
                    let first = self.control.lock().unwrap().injected.insert(pid);
                    if first {
                        // A second load of a loaded DLL does nothing but keep it from ever
                        // unloading. It may be waiting for the game's runtime: give it time.
                        if injector::module_loaded(pid, &expected) == Some(true) {
                            log::info!("the agent is already in pid {pid}; waiting for it");
                        } else {
                            let dll = dll.clone();
                            log::info!("injecting {} into pid {pid}", dll.display());
                            tokio::task::spawn_blocking(move || injector::inject(pid, &dll))
                                .await
                                .map_err(|e| ConnectError::Failed(e.to_string(), Some(HookFailure::Injection)))??;
                        }
                        deadline = Instant::now() + CONNECT_AFTER_INJECT;
                    }
                }
                Err(e) => return Err(ConnectError::Failed(format!("cannot open agent pipe: {e}"), Some(HookFailure::Pipe))),
            }
            // First: a game that closed while this waited isn't a failed agent.
            if !injector::is_alive(pid) {
                return Err(ConnectError::GameExited);
            }
            if Instant::now() > deadline {
                return Err(ConnectError::Failed("the game is running but the agent did not start; is it still loading?".into(), Some(HookFailure::AgentTimeout)));
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }

    async fn session(&self, app: &AppHandle, game: &GameEntry, pid: u32, pipe: NamedPipeClient, expected_module: &str) -> SessionEnd {
        let (read_half, mut write_half) = tokio::io::split(pipe);
        let mut lines = BufReader::new(read_half).lines();
        let (tx, mut rx) = mpsc::unbounded_channel::<AppMessage>();

        let hotkeys = settings::get(app).hotkeys(game);
        for msg in [
            AppMessage::Hello { protocol_version: PROTOCOL_VERSION },
            AppMessage::SetHotkeys { hotkeys },
            AppMessage::SetStreamRate { max_hz: overlay::stream_rate(app) },
        ] {
            let _ = tx.send(msg);
        }
        {
            let mut inner = self.inner.lock().unwrap();
            inner.sender = Some(tx);
            inner.last_message = Some(Instant::now());
        }

        let mut end = SessionEnd::Disconnected;
        let mut replaced_module = None;
        let started = Instant::now();
        let mut watchdog = tokio::time::interval(Duration::from_secs(1));
        loop {
            tokio::select! {
                _ = watchdog.tick() => {
                    // Only once snapshots have come: an agent that can't tick at all (an
                    // unknown game version) is connected, just not live.
                    let inner = self.inner.lock().unwrap();
                    let silent = inner.snapshot.as_ref().and(inner.last_message).map(|t| t.elapsed());
                    // A game it doesn't recognize is counted as that, on hello.
                    let no_data = inner.snapshot.is_none() && inner.status.state == LinkState::Connected && inner.status.message.is_none();
                    drop(inner);
                    if no_data && started.elapsed() >= NO_DATA_TIMEOUT {
                        self.count_failure(app, game, pid, HookFailure::NoGameData);
                    }
                    // Long main-thread operations (world map read, world export) legitimately
                    // pause snapshots past STALL_TIMEOUT.
                    let busy_long_op = !self.exports.0.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
                        || !self.world_maps.0.lock().unwrap_or_else(|e| e.into_inner()).is_empty();
                    if !busy_long_op && silent.is_some_and(|t| t >= STALL_TIMEOUT) {
                        log::warn!("no word from the agent in {}: reconnecting", game.id);
                        end = SessionEnd::Stalled;
                        break;
                    }
                }
                msg = rx.recv() => {
                    let Some(msg) = msg else { break };
                    if !matches!(tokio::time::timeout(WRITE_TIMEOUT, write_half.write_all(&encode_line(&msg))).await, Ok(Ok(()))) {
                        break;
                    }
                }
                line = lines.next_line() => {
                    let Ok(Some(line)) = line else { break };
                    match decode_line::<AgentMessage>(line.as_bytes()) {
                        Ok(AgentMessage::Hello { module, agent_version, .. }) if module.as_deref() != Some(expected_module) => {
                            log::info!("replacing outdated agent {agent_version} ({module:?}) with {expected_module}");
                            let _ = tokio::time::timeout(WRITE_TIMEOUT, write_half.write_all(&encode_line(&AppMessage::Detach))).await;
                            end = SessionEnd::AgentReplaced;
                            replaced_module = module;
                            break;
                        }
                        Ok(msg) => self.handle(app, game, pid, msg),
                        Err(e) => log::warn!("bad agent message: {e}"),
                    }
                }
            }
        }

        {
            let mut inner = self.inner.lock().unwrap();
            inner.sender = None;
            inner.snapshot = None;
            // Whatever the next agent reports first, it isn't in this world until it says so.
            inner.world = None;
            inner.teleported_from.clear();
            inner.history_of += 1;
        }
        self.teleports.fail_all("connection closed");
        self.exports.fail_all("connection closed");
        self.world_maps.fail_all("connection closed");
        self.paths.fail_all("connection closed");
        self.route_checks.fail_all("connection closed");
        self.ground_probes.fail_all("connection closed");
        self.companion_orders.fail_all("connection closed");
        self.places.fail_all("connection closed");
        self.companion_results.fail_all("connection closed");
        let _ = app.emit(SNAPSHOT_EVENT, WorldSnapshot::default());
        if end == SessionEnd::AgentReplaced {
            // Inject the new agent only once the old one has unhooked and unloaded: a copy
            // injected earlier sees the old one still loaded and exits.
            let deadline = Instant::now() + AGENT_UNLOAD_TIMEOUT;
            loop {
                tokio::time::sleep(Duration::from_millis(250)).await;
                let gone = match &replaced_module {
                    Some(m) => injector::module_loaded(pid, m) != Some(true),
                    None => true,
                };
                if gone || Instant::now() > deadline || !injector::is_alive(pid) {
                    if !gone {
                        log::warn!("outdated agent {replaced_module:?} did not unload in time");
                    }
                    break;
                }
            }
        }
        end
    }

    fn handle(&self, app: &AppHandle, game: &GameEntry, pid: u32, msg: AgentMessage) {
        self.inner.lock().unwrap().last_message = Some(Instant::now());
        match msg {
            AgentMessage::Hello { protocol_version, agent_version, game: agent_game, capabilities, .. } => {
                let (state, message) = if protocol_version != PROTOCOL_VERSION {
                    self.count_failure(app, game, pid, HookFailure::ProtocolMismatch);
                    (LinkState::Error, Some(format!("agent protocol {protocol_version} is incompatible; restart the game to load the new agent")))
                } else if agent_game.as_deref() != Some(game.id.as_str()) {
                    self.count_failure(app, game, pid, HookFailure::GameNotRecognized);
                    (LinkState::Connected, Some("live features are not available for this game yet".into()))
                } else {
                    if self.control.lock().unwrap().counted_connected.insert(pid) {
                        analytics::game_connected(app, &game.id);
                    }
                    (LinkState::Connected, None)
                };
                log::info!("agent {agent_version} attached (game={agent_game:?}, caps={capabilities:?})");
                self.set_status(app, LinkStatus { state, game_id: Some(game.id.clone()), pid: Some(pid), capabilities: Some(capabilities), message });
            }
            AgentMessage::Snapshot(mut snap) => {
                let mut inner = self.inner.lock().unwrap();
                let agent_id = snap.world.as_ref().map(|w| w.id.clone());
                keep_joined_world(&mut inner.joined_world, pid, &mut snap);
                let world = snap.world.as_ref().zip(agent_id).map(|(w, agent_id)| LoadedWorld { id: w.id.clone(), agent_id });
                if world != inner.world {
                    // "Teleport back" has nowhere to go in another world, or in none. A world
                    // not yet saved that turns into its save is the same world.
                    if world_changed(inner.world.as_ref().map(|w| w.id.as_str()), world.as_ref().map(|w| w.id.as_str())) {
                        inner.teleported_from.clear();
                        inner.history_of += 1;
                    }
                    inner.world = world.clone();
                    if let Some(world) = world.filter(|_| game.world_maps) {
                        worldmaps::refresh_soon(app, &game.id, &world);
                    }
                }
                // Copied only for a window that gets it. A whole snapshot is whole either way.
                let windows = deliveries(app, &mut inner);
                if windows.is_empty() {
                    inner.snapshot = Some(*snap);
                } else {
                    inner.snapshot = Some((*snap).clone());
                    drop(inner);
                    for (window, _) in windows {
                        let _ = app.emit_to(window, SNAPSHOT_EVENT, &snap);
                    }
                }
            }
            AgentMessage::SnapshotUpdate(update) => {
                let mut inner = self.inner.lock().unwrap();
                if inner.snapshot.is_none() {
                    return;
                }
                let windows = deliveries(app, &mut inner);
                let Some(snapshot) = inner.snapshot.as_mut() else { return };
                let wanted = |how: Delivery| windows.iter().any(|(_, h)| *h == how);
                let as_sent = wanted(Delivery::AsSent).then(|| update.clone());
                update.apply(snapshot);
                let whole = wanted(Delivery::Whole).then(|| snapshot.clone());
                drop(inner);
                for (window, how) in windows {
                    let _ = match how {
                        Delivery::AsSent => app.emit_to(window, UPDATE_EVENT, &as_sent),
                        Delivery::Whole => app.emit_to(window, SNAPSHOT_EVENT, &whole),
                    };
                }
            }
            AgentMessage::HotkeyPressed { action: HotkeyAction::ToggleMap } => overlay::toggle(app),
            AgentMessage::HotkeyPressed { action: HotkeyAction::ZoomIn } => overlay::zoom(app, 1),
            AgentMessage::HotkeyPressed { action: HotkeyAction::ZoomOut } => overlay::zoom(app, -1),
            // The map does these itself.
            AgentMessage::HotkeyPressed { action: action @ (HotkeyAction::QuickMark | HotkeyAction::NearestUnfound | HotkeyAction::AcceptRequest) } => {
                let _ = app.emit("hotkey-action", action);
            }
            AgentMessage::HotkeyPressed { action: HotkeyAction::TeleportBack } => {
                // Runs outside this handler: the result arrives through this same session.
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let link = app.state::<Arc<AgentLink>>().inner().clone();
                    let result = link.teleport_back().await;
                    if let Err(e) = &result {
                        log::info!("teleport back: {e}");
                    }
                    // The game's note, when it went somewhere else than asked (see `TeleportResult`).
                    let (note, error) = match result {
                        Ok(note) => (note, None),
                        Err(e) => (None, Some(e)),
                    };
                    let _ = app.emit("teleport-back", TeleportBack { error, note });
                });
            }
            AgentMessage::TeleportResult { request_id, ok, error, note } => self.teleports.resolve(request_id, ok.then_some(note), error, "teleport failed"),
            AgentMessage::PathResult { request_id, path, error } => self.paths.resolve(request_id, path, error, "no route"),
            AgentMessage::RouteCheckResult { request_id, check, error } => self.route_checks.resolve(request_id, check, error, "route check failed"),
            AgentMessage::GroundProbeResult { request_id, points, error } => self.ground_probes.resolve(request_id, points, error, "ground probe failed"),
            AgentMessage::PlaceInfoResult { request_id, place, error } => self.places.resolve(request_id, place, error, "nothing known about this place"),
            AgentMessage::CompanionOrdersResult { request_id, orders, error } => self.companion_orders.resolve(request_id, orders, error, "no orders"),
            AgentMessage::CompanionOrderResult { request_id, ok, error } => self.companion_results.resolve(request_id, ok.then_some(()), error, "order failed"),
            AgentMessage::ExportResult { request_id, export, error } => self.exports.resolve(request_id, export, error, "export failed"),
            AgentMessage::ZonePins(zone) => {
                if let Some(world) = self.world_id() {
                    worldmaps::remember(app, &game.id, &world, zone);
                }
            }
            AgentMessage::WorldMapResult { request_id, map, error } => self.world_maps.resolve(request_id, map, error, "could not read the map"),
            AgentMessage::Log { level, message } => {
                match level {
                    LogLevel::Debug => log::debug!("[agent] {message}"),
                    LogLevel::Info => log::info!("[agent] {message}"),
                    LogLevel::Warn => log::warn!("[agent] {message}"),
                    LogLevel::Error => log::error!("[agent] {message}"),
                }
                let _ = app.emit("agent-log", AgentLog { level, message });
            }
        }
    }
}

/// How a teleport back asked for in the game went, for the overlay to say.
#[derive(Debug, Clone, serde::Serialize)]
struct TeleportBack {
    error: Option<String>,
    note: Option<String>,
}

/// Whether the loaded world went from `before` to another: not when a world the game hadn't
/// saved yet (`unsaved:`) turns into its save, which is the same world.
fn world_changed(before: Option<&str>, now: Option<&str>) -> bool {
    match (before, now) {
        (Some(b), Some(n)) if b.starts_with("unsaved:") && !n.starts_with("unsaved:") => false,
        _ => before != now,
    }
}

#[cfg(test)]
mod tests {
    use game_maps_protocol::MultiplayerSession;

    use super::*;

    #[test]
    fn a_world_turning_into_its_save_is_the_same_world() {
        assert!(!world_changed(Some("unsaved:1-1"), Some("save:ab")));
        assert!(world_changed(Some("unsaved:1-1"), Some("unsaved:1-2")));
        assert!(world_changed(Some("save:ab"), Some("save:cd")));
        assert!(world_changed(Some("save:ab"), None));
        assert!(world_changed(None, Some("save:ab")));
        assert!(!world_changed(Some("save:ab"), Some("save:ab")));
    }

    fn snapshot(world: &str, kind: WorldKind, session: Option<&str>) -> WorldSnapshot {
        WorldSnapshot {
            world: Some(GameWorld { id: world.into(), name: None, kind }),
            session: session.map(|id| MultiplayerSession { id: id.into(), player_name: None }),
            ..Default::default()
        }
    }

    fn world_after(joined: &mut Option<JoinedWorld>, pid: u32, mut snap: WorldSnapshot) -> String {
        keep_joined_world(joined, pid, &mut snap);
        snap.world.unwrap().id
    }

    #[test]
    fn a_window_on_screen_gets_everything_as_it_comes() {
        let mut feed = Feed::default();
        let start = Instant::now();
        for i in 0..5 {
            assert_eq!(feed.next(true, None, start + Duration::from_millis(i * 33)), Some(Delivery::AsSent));
        }
    }

    #[test]
    fn a_window_that_missed_something_gets_the_whole_world_next() {
        let mut feed = Feed::default();
        let start = Instant::now();
        assert_eq!(feed.next(true, None, start), Some(Delivery::AsSent));
        assert_eq!(feed.next(false, None, start + Duration::from_millis(33)), None);
        assert_eq!(feed.next(false, None, start + Duration::from_millis(66)), None);
        // Back on screen: once whole, then updates again.
        assert_eq!(feed.next(true, None, start + Duration::from_millis(99)), Some(Delivery::Whole));
        assert_eq!(feed.next(true, None, start + Duration::from_millis(132)), Some(Delivery::AsSent));
    }

    #[test]
    fn a_hidden_overlay_still_hears_now_and_then() {
        let mut feed = Feed::default();
        let start = Instant::now();
        let trickle = Some(Duration::from_millis(500));
        // The first thing there is, then nothing until the trickle is due again.
        assert_eq!(feed.next(false, trickle, start), Some(Delivery::AsSent));
        assert_eq!(feed.next(false, trickle, start + Duration::from_millis(33)), None);
        assert_eq!(feed.next(false, trickle, start + Duration::from_millis(499)), None);
        assert_eq!(feed.next(false, trickle, start + Duration::from_millis(500)), Some(Delivery::Whole));
        assert_eq!(feed.next(false, trickle, start + Duration::from_millis(600)), None);
        assert_eq!(feed.next(true, trickle, start + Duration::from_millis(633)), Some(Delivery::Whole));
    }

    #[test]
    fn reconnecting_in_the_same_session_keeps_the_joined_save() {
        let mut joined = None;
        assert_eq!(world_after(&mut joined, 1, snapshot("client:7", WorldKind::Joined, Some("lobby:1"))), "client:7");
        assert_eq!(world_after(&mut joined, 1, snapshot("unsaved:1-1", WorldKind::Joined, Some("lobby:1"))), "client:7");
    }

    #[test]
    fn another_session_or_process_is_not_that_save() {
        let mut joined = None;
        world_after(&mut joined, 1, snapshot("client:7", WorldKind::Joined, Some("lobby:1")));
        assert_eq!(world_after(&mut joined, 1, snapshot("unsaved:1-2", WorldKind::Joined, Some("lobby:2"))), "unsaved:1-2");
        assert_eq!(world_after(&mut joined, 2, snapshot("unsaved:2-1", WorldKind::Joined, Some("lobby:1"))), "unsaved:2-1");
    }

    #[test]
    fn only_joined_saves_are_remembered() {
        let mut joined = None;
        world_after(&mut joined, 1, snapshot("mp:7", WorldKind::Hosted, Some("lobby:1")));
        assert_eq!(world_after(&mut joined, 1, snapshot("unsaved:1-1", WorldKind::Hosted, Some("lobby:1"))), "unsaved:1-1");
    }
}
