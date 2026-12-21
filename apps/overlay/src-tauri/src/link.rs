//! Connection to the in-game agent: detect a supported game, inject the agent if it
//! isn't loaded yet, then relay messages between the agent and the UI.
//!
//! Games set to automatic hooking are connected as soon as they start; manual games
//! wait for [`AgentLink::request_connect`]. [`AgentLink::disconnect`] unloads the agent
//! and keeps it out until the user connects again or the game restarts.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use game_maps_protocol::{
    ConsoleAction, ConsoleStatus, PlaceInfo,
    decode_line, encode_line_into, AgentMessage, AppMessage, Capabilities, CompanionOrderOption, Hotkey, HotkeyAction, LogLevel, MovePlayers, TeleportNote, TeleportTarget,
    GamePin, GameWorld, GroundPoint, LocalPlayer, PathInfo, RouteCheck, SnapshotUpdate, Vec3, WorldExport, WorldKind, WorldMap, WorldSnapshot, PROTOCOL_VERSION,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot, Notify};

use crate::analytics::{self, Feature, HookFailure};
use crate::games::{self, GameEntry};
use crate::lock;
use crate::map_window;
use crate::mappacks;
use crate::overlay::{self, OverlayMode};
use crate::platform::{self, AgentHost, LoadError, OpenError, Pipe};
use crate::settings::{self, HookMode};
use crate::worldmaps;

pub const SNAPSHOT_HZ: u32 = 30;
/// Sampling while something is drawn over the game: each of its frames, so that markers stay
/// where they belong while the camera turns.
pub const OVER_GAME_SNAPSHOT_HZ: u32 = 120;
/// Sampling while nothing is on screen: the agent samples on the game's main thread.
pub const HIDDEN_SNAPSHOT_HZ: u32 = 2;
/// How often running games are looked for while none is. Mostly they're found as soon as
/// their window comes to the front (see [`AgentLink::look_for_games`]); this is for one that
/// starts behind something else.
const GAME_SCAN_INTERVAL: Duration = Duration::from_secs(15);
/// How much of what the agent sends is read at once: most messages fit.
const READ_BUFFER: usize = 64 * 1024;
/// A world export runs to many megabytes: the room it took isn't kept past this.
const MAX_RETAINED_BUFFER: usize = 1024 * 1024;
/// How long a write to the agent may take before the session counts as lost.
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const TELEPORT_TIMEOUT: Duration = Duration::from_secs(5);
/// A player this close (meters) is already where they're being moved to.
const BESIDE: f32 = 5.0;
const PATH_TIMEOUT: Duration = Duration::from_secs(3);
/// Drawing a world's terrain takes a moment, on top of the save.
const WORLD_MAP_TIMEOUT: Duration = Duration::from_secs(30);
/// Under the UI's 1.5 s between routes: a window asking again still gets a fresh one.
const ROUTE_SHARED_FOR: Duration = Duration::from_millis(1200);
/// Route checks and ground probes take a frame or two in the game.
const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
/// A console action can make a hundred items, or change the weather.
const CONSOLE_TIMEOUT: Duration = Duration::from_secs(5);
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

/// What one window has been sent of the world. Each window is told only what it shows: the
/// overlay's page would otherwise keep up with every sample while the map is open on
/// another monitor and nothing of the overlay is on screen.
#[derive(Debug, Default)]
struct Feed {
    missed: Missed,
    sent_at: Option<Instant>,
}

/// What a window doesn't have yet.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
enum Missed {
    #[default]
    Nothing,
    /// Only what every update has in it: the next one makes up for it.
    Passing,
    /// Something that's only sent when it changes. What it gets next has to be a whole
    /// snapshot: an update leaves such a thing as it was.
    Lasting,
}

impl Missed {
    /// What a window that doesn't get `update` misses.
    fn without(update: &SnapshotUpdate) -> Self {
        // Every field by name, so a new one can't be left out here.
        let SnapshotUpdate {
            frame: _,
            local: _,
            others: _,
            companions: _,
            environment: _,
            dropped_bag: _,
            dying: _,
            indoors: _,
            markers,
            creatures,
            progress,
            visited,
            moves,
        } = update;
        if markers.is_some() || creatures.is_some() || progress.is_some() || visited.is_some() || !moves.is_empty() {
            Self::Lasting
        } else {
            Self::Passing
        }
    }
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
    /// Whether the window gets what just arrived, or misses `without` it. `shown`: it's on
    /// screen, and gets everything. Otherwise it gets something every `trickle`, if at all.
    fn next(&mut self, without: Missed, shown: bool, trickle: Option<Duration>, now: Instant) -> Option<Delivery> {
        let due = trickle.is_some_and(|every| self.sent_at.is_none_or(|t| now.duration_since(t) >= every));
        if !shown && !due {
            self.missed = self.missed.max(without);
            return None;
        }
        self.sent_at = Some(now);
        Some(if std::mem::take(&mut self.missed) == Missed::Lasting { Delivery::Whole } else { Delivery::AsSent })
    }

    /// For a window that's on screen, with nothing new from the agent: whether it gets the
    /// world as it is now, as it missed something.
    fn catch_up(&mut self, now: Instant) -> Option<Delivery> {
        if std::mem::take(&mut self.missed) == Missed::Nothing {
            return None;
        }
        self.sent_at = Some(now);
        Some(Delivery::Whole)
    }
}

/// The windows that hear about what the agent just sent, and how.
type Deliveries = [(&'static str, Option<Delivery>); 2];

/// `without`: what a window misses that doesn't get it.
fn deliveries(app: &AppHandle, inner: &mut Inner, without: Missed) -> Deliveries {
    let now = Instant::now();
    // Out of sight, a slow trickle keeps the overlay's background features (marking
    // collectibles found, recording explored areas) working without busy-updating it.
    let overlay = inner.overlay_feed.next(without, overlay::is_shown(app), Some(HIDDEN_SNAPSHOT_INTERVAL), now);
    // The same for the map window while it's minimized: it records the path walked, and
    // comes back showing where the player is even if the game says nothing more just then.
    let map_window = inner.map_window_feed.next(without, map_window::is_shown(), map_window::is_open().then_some(HIDDEN_SNAPSHOT_INTERVAL), now);
    [(overlay::WINDOW_LABEL, overlay), (map_window::WINDOW_LABEL, map_window)]
}

/// Sends `windows` what they're due: the update as the agent wrote it, `as_sent`, or the
/// world as it is now. Each is put into words once, however many windows get it.
fn deliver(app: &AppHandle, windows: Deliveries, as_sent: Option<&[u8]>, whole: &WorldSnapshot) {
    let due = |wanted: Delivery| -> Vec<&str> { windows.iter().filter(|(_, how)| *how == Some(wanted)).map(|(window, _)| *window).collect() };
    let (mut updated, mut renewed) = (due(Delivery::AsSent), due(Delivery::Whole));
    match as_sent {
        Some(update) if !updated.is_empty() => emit_to_windows(app, &updated, UPDATE_EVENT, String::from_utf8_lossy(update).into_owned()),
        Some(_) => {}
        // What came was a whole snapshot itself.
        None => renewed.append(&mut updated),
    }
    if !renewed.is_empty() {
        emit_to_windows(app, &renewed, SNAPSHOT_EVENT, serde_json::to_string(whole).expect("a snapshot always serializes"));
    }
}

fn emit_to_windows(app: &AppHandle, windows: &[&str], event: &str, payload: String) {
    let sent = app.emit_str_filter(event, payload, |target| matches!(target, EventTarget::WebviewWindow { label } if windows.contains(&label.as_str())));
    if let Err(e) = sent {
        log::warn!("could not send {event}: {e}");
    }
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

/// Grounded 2 and Subnautica 2 both report meters with Y up. Snapped destinations have no
/// known altitude on the app side. A fresh sample is required even for a short hop.
struct Arrival {
    /// The other player who travels; `None` for the player.
    player: Option<String>,
    frame: u64,
    origin: Vec3,
    destination: Vec3,
    snap: bool,
}

impl Arrival {
    fn requested(snapshot: &WorldSnapshot, player: Option<String>, target: &TeleportTarget) -> Result<Self, String> {
        let other = |id: &str| snapshot.others.iter().find(|p| p.id == id).map(|p| p.position).ok_or("player not found");
        let (destination, snap) = match target {
            TeleportTarget::Position { position, snap_to_ground, .. } => (*position, *snap_to_ground),
            TeleportTarget::Player { id } => (other(id)?, false),
        };
        let local = snapshot.local.as_ref().ok_or("not in a world")?.position;
        let origin = player.as_deref().map_or(Ok(local), other)?;
        if snapshot.dying || !origin.is_finite() || !destination.is_finite() {
            return Err("Cannot travel right now. Check your character and destination.".into());
        }
        Ok(Self { player, frame: snapshot.frame, origin, destination, snap })
    }

    /// Whether they were at the destination before the trip.
    fn was_beside(&self) -> bool {
        let mut origin = self.origin;
        if self.snap {
            origin.y = self.destination.y;
        }
        origin.distance_sq(self.destination) <= BESIDE * BESIDE
    }

    fn observed(&self, snapshot: &WorldSnapshot) -> bool {
        let traveller = match &self.player {
            Some(id) => snapshot.others.iter().find(|p| &p.id == id).map(|p| p.position),
            None => snapshot.local.as_ref().filter(|_| !snapshot.dying).map(|l| l.position),
        };
        let Some(mut position) = traveller.filter(|p| p.is_finite() && snapshot.frame > self.frame) else { return false };
        let mut origin = self.origin;
        if self.snap {
            position.y = self.destination.y;
            origin.y = self.destination.y;
        }
        // A server can ignore a request even when the target is already close.
        // Require movement, with room for the landing height and the offset beside a friend.
        let radius = (origin.distance_sq(self.destination).sqrt() * 0.5).clamp(2.0, 5.0);
        position.distance_sq(origin) > 0.25 * 0.25 && position.distance_sq(self.destination) <= radius * radius
    }
}

/// Where the player is, as somewhere to bring others.
fn here(snapshot: &WorldSnapshot) -> Result<TeleportTarget, String> {
    let local = snapshot.local.as_ref().ok_or("not in a world")?;
    Ok(TeleportTarget::Position { position: local.position, snap_to_ground: false, layer: local.layer, scene: None })
}

/// Where the player is, to bring them back to: in the part of the world they're in, where
/// two parts' areas overlap on the map.
fn where_they_are(local: &LocalPlayer) -> TeleportTarget {
    TeleportTarget::Position { position: local.position, snap_to_ground: false, layer: local.layer, scene: local.scene.clone() }
}

struct Inner {
    status: LinkStatus,
    snapshot: Option<Arc<WorldSnapshot>>,
    sender: Option<mpsc::UnboundedSender<AppMessage>>,
    /// The connected agent can lend the map the player's controller.
    controller: bool,
    /// Where the player was before each teleport this session (most recent last).
    teleported_from: Vec<TeleportTarget>,
    /// Counts the times `teleported_from` started over (another world, another session):
    /// a teleport that began before one doesn't add to the history after it.
    history_of: u64,
    /// What the overlay and the map window have been sent of `snapshot`.
    overlay_feed: Feed,
    map_window_feed: Feed,
    /// The world the player is in, for telling when they're in another one.
    world: Option<LoadedWorld>,
    /// Outlives the agent connection (see `keep_joined_world`).
    joined_world: Option<JoinedWorld>,
    /// The last route found: every window showing the map asks for it.
    route: Option<(Vec3, Instant, PathInfo)>,
}

impl Inner {
    /// What the connected game can do, and the world being played in it.
    fn playing(&self) -> Result<(Capabilities, &WorldSnapshot), String> {
        let snapshot = self.snapshot.as_deref().filter(|_| self.status.state == LinkState::Connected);
        Ok(self.status.capabilities.zip(snapshot).ok_or("not in a world")?)
    }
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

impl From<LoadError> for ConnectError {
    fn from(e: LoadError) -> Self {
        let failure = match e {
            LoadError::Files(_) => HookFailure::AgentFiles,
            LoadError::Access(_) => HookFailure::ProcessAccess,
            LoadError::Injection(_) => HookFailure::Injection,
        };
        Self::Failed(e.to_string(), Some(failure))
    }
}

pub struct AgentLink {
    inner: Mutex<Inner>,
    control: Mutex<Control>,
    /// Wakes the link loop early (connect requests, hook mode changes).
    wake: Notify,
    started: Instant,
    /// When the agent last sent something, in milliseconds after `started`.
    heard_at: AtomicU64,
    /// Each answer is the note on what the game did instead, if anything.
    teleports: Pending<Option<TeleportNote>>,
    // Both the hotkey and the map windows use the same history. A second
    // request must not be mistaken for the first one's arrival.
    travel: tokio::sync::Mutex<()>,
    exports: Pending<WorldExport>,
    world_maps: Pending<WorldMap>,
    paths: Pending<PathInfo>,
    route_checks: Pending<RouteCheck>,
    ground_probes: Pending<Vec<GroundPoint>>,
    map_actions: Pending<()>,
    companion_orders: Pending<Vec<CompanionOrderOption>>,
    places: Pending<PlaceInfo>,
    companion_results: Pending<()>,
    console: Pending<ConsoleStatus>,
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
        if let Some(tx) = lock(&self.0).remove(&request_id) {
            let _ = tx.send(result.ok_or_else(|| error.unwrap_or_else(|| fallback.into())));
        }
    }

    fn fail_all(&self, error: &str) {
        for (_, tx) in lock(&self.0).drain() {
            let _ = tx.send(Err(error.into()));
        }
    }
}

pub struct LinkConfig {
    pub games: Vec<GameEntry>,
    pub agent: AgentHost,
}

impl AgentLink {
    fn new() -> Self {
        Self {
            inner: Mutex::new(Inner {
                status: LinkStatus { state: LinkState::WaitingForGame, game_id: None, pid: None, capabilities: None, message: None },
                snapshot: None,
                sender: None,
                controller: false,
                teleported_from: Vec::new(),
                history_of: 0,
                overlay_feed: Feed::default(),
                map_window_feed: Feed::default(),
                world: None,
                joined_world: None,
                route: None,
            }),
            control: Mutex::new(Control::default()),
            wake: Notify::new(),
            started: Instant::now(),
            heard_at: AtomicU64::new(0),
            teleports: Pending::default(),
            travel: tokio::sync::Mutex::new(()),
            exports: Pending::default(),
            world_maps: Pending::default(),
            paths: Pending::default(),
            route_checks: Pending::default(),
            ground_probes: Pending::default(),
            map_actions: Pending::default(),
            companion_orders: Pending::default(),
            places: Pending::default(),
            companion_results: Pending::default(),
            console: Pending::default(),
            next_request: AtomicU32::new(1),
        }
    }

    pub fn start(app: AppHandle, config: LinkConfig) -> Arc<Self> {
        let link = Arc::new(Self::new());
        let l = link.clone();
        let config = Arc::new(config);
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
        lock(&self.inner).status.clone()
    }

    /// The game that's running, if any.
    pub fn game_id(&self) -> Option<String> {
        lock(&self.inner).status.game_id.clone()
    }

    pub fn last_snapshot(&self) -> Option<Arc<WorldSnapshot>> {
        lock(&self.inner).snapshot.clone()
    }

    /// Connects to the running game now, injecting the agent if needed.
    pub fn request_connect(&self) -> Result<(), String> {
        let pid = self.status().pid.ok_or("the game is not running")?;
        let mut control = lock(&self.control);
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
            let mut control = lock(&self.control);
            control.detached.insert(pid);
            control.injected.remove(&pid);
            control.connect_requested = None;
        }
        if let Some(tx) = &lock(&self.inner).sender {
            let _ = tx.send(AppMessage::Detach);
        }
        self.wake.notify_one();
        Ok(())
    }

    /// What's on screen changed: `max_hz` is how often the agent should sample the game now.
    /// A window that comes back gets what it missed right away, as a player standing still
    /// gives the agent nothing more to say.
    pub fn shown_changed(&self, app: &AppHandle, max_hz: u32) {
        let mut inner = lock(&self.inner);
        if let Some(tx) = &inner.sender {
            let _ = tx.send(AppMessage::SetStreamRate { max_hz });
        }
        let Some(snapshot) = inner.snapshot.clone() else { return };
        let now = Instant::now();
        let overlay = overlay::is_shown(app).then(|| inner.overlay_feed.catch_up(now)).flatten();
        let map_window = map_window::is_shown().then(|| inner.map_window_feed.catch_up(now)).flatten();
        // Sent before letting go of the lock: the next update builds on this.
        deliver(app, [(overlay::WINDOW_LABEL, overlay), (map_window::WINDOW_LABEL, map_window)], None, &snapshot);
    }

    /// Tells the agent whether the open map has the keyboard, where it can't see that itself.
    pub fn map_in_front(&self, in_front: bool) {
        if !platform::GAME_SEES_OTHER_WINDOWS {
            let _ = self.send(AppMessage::MapInFront { in_front });
        }
    }

    /// Tells the agent who the controller is for: the map while it's open, else the game.
    pub fn share_controller(&self, app: &AppHandle) {
        let opens_map = settings::read(app, |s| s.controller_opens_map);
        let inner = lock(&self.inner);
        if let Some(tx) = inner.sender.as_ref().filter(|_| inner.controller) {
            let _ = tx.send(AppMessage::Controller { to_map: overlay::mode(app) == OverlayMode::Open, opens_map });
        }
    }

    pub fn map_opened(&self) {
        if let Some(tx) = &lock(&self.inner).sender {
            let _ = tx.send(AppMessage::MapOpened);
        }
    }

    /// Re-evaluates hooking right away (e.g. after a hook mode change).
    pub fn wake(&self) {
        self.wake.notify_one();
    }

    /// A game's window came to the front: looks for it now, if none has been found yet.
    /// (With one found, the wait may be for an attempt that failed, and means something.)
    pub fn look_for_games(&self) {
        if self.status().state == LinkState::WaitingForGame {
            self.wake();
        }
    }

    fn heard(&self) {
        self.heard_at.store(self.started.elapsed().as_millis() as u64, Ordering::Relaxed);
    }

    /// How long the agent has been silent.
    fn silent_for(&self) -> Duration {
        self.started.elapsed().saturating_sub(Duration::from_millis(self.heard_at.load(Ordering::Relaxed)))
    }

    /// Waits, unless woken: false then.
    async fn idle(&self, duration: Duration) -> bool {
        tokio::select! {
            _ = tokio::time::sleep(duration) => true,
            _ = self.wake.notified() => false,
        }
    }

    /// Waits beside a game that isn't to be connected, until that may have changed: the
    /// player says so, or the game closes. Now and then it ends by itself, for another game,
    /// or an agent from before that only answers now.
    async fn stay_out(&self, pid: u32) {
        let until = Instant::now() + GAME_SCAN_INTERVAL;
        while self.idle(Duration::from_secs(2)).await && platform::is_alive(pid) && Instant::now() < until {}
    }

    /// Sends new hotkeys to the agent if it is connected to `game_id`. New sessions
    /// read them from the settings.
    pub fn apply_hotkeys(&self, game_id: &str, hotkeys: Vec<Hotkey>) {
        let inner = lock(&self.inner);
        if let (Some(tx), Some(current)) = (&inner.sender, &inner.status.game_id) {
            if current == game_id {
                let _ = tx.send(AppMessage::SetHotkeys { hotkeys });
            }
        }
    }

    /// Whether the agent is connected and working (it can be connected with its frame
    /// hooks failing, or stuck). Without it, the map still opens as a plain map.
    pub fn is_live(&self) -> bool {
        self.silent_for() < LIVE_TIMEOUT && lock(&self.inner).status.state == LinkState::Connected
    }

    /// Teleports the player, remembering where they were for [`AgentLink::teleport_back`].
    /// Answers with the game's note on what it did instead of an exact teleport, if any.
    pub async fn teleport(&self, app: &AppHandle, target: TeleportTarget) -> Result<Option<TeleportNote>, String> {
        let _travel = self.travel.try_lock().map_err(|_| "Teleport already in progress")?;
        let (from, world) = {
            let inner = lock(&self.inner);
            (inner.snapshot.as_ref().and_then(|s| s.local.as_ref()).map(where_they_are), inner.history_of)
        };
        let note = self.send_teleport(target).await?;
        analytics::count(app, Feature::Teleport);
        if let Some(from) = from {
            let mut inner = lock(&self.inner);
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
    pub async fn teleport_back(&self) -> Result<Option<TeleportNote>, String> {
        let _travel = self.travel.try_lock().map_err(|_| "Teleport already in progress")?;
        let (from, world) = {
            let mut inner = lock(&self.inner);
            (inner.teleported_from.pop().ok_or("no teleport to go back from")?, inner.history_of)
        };
        let result = self.send_teleport(from.clone()).await;
        if result.is_err() {
            let mut inner = lock(&self.inner);
            // Still somewhere to go back to, unless the history has started over since.
            if inner.history_of == world {
                inner.teleported_from.push(from);
            }
        }
        result
    }

    /// How many teleports can be undone with [`AgentLink::teleport_back`].
    pub fn teleport_back_steps(&self) -> usize {
        lock(&self.inner).teleported_from.len()
    }

    async fn send_teleport(&self, target: TeleportTarget) -> Result<Option<TeleportNote>, String> {
        let (world, arrival) = {
            let inner = lock(&self.inner);
            if !inner.status.capabilities.is_some_and(|c| c.teleport) {
                return Err("teleport is not supported for this game".into());
            }
            if inner.status.state != LinkState::Connected || inner.snapshot.as_ref().is_none_or(|s| s.local.is_none() || s.dying) {
                return Err("Load your character in this world to teleport".into());
            }
            let guest = matches!(inner.status.game_id.as_deref(), Some("grounded-2" | "subnautica-2"))
                && inner.snapshot.as_ref().and_then(|s| s.world.as_ref()).is_some_and(|w| w.kind == WorldKind::Joined);
            let arrival = if guest {
                let snapshot = inner.snapshot.as_ref().ok_or("not in a world")?;
                Some(Arrival::requested(snapshot, None, &target)?)
            } else {
                None
            };
            (inner.history_of, arrival)
        };
        let note = self.request(&self.teleports, TELEPORT_TIMEOUT, |request_id| AppMessage::Teleport { request_id, target }).await?;
        // A successful request or local prediction can still be reversed by the
        // server. Wait for movement before recording the guest's Return location.
        if let Some(arrival) = arrival {
            if !self.arrived(&[arrival], world, Duration::from_millis(150)).await? {
                return Err("The game did not confirm arrival. Check your position before trying again.".into());
            }
        }
        Ok(note)
    }

    /// Moves another player to `to`, or to the player (`None`), whether or not they have
    /// the app. True once they're there; false when it's up to their own game, which takes
    /// them through its loading screen.
    pub async fn move_player(&self, player: String, to: Option<TeleportTarget>) -> Result<bool, String> {
        let _travel = self.travel.try_lock().map_err(|_| "Teleport already in progress")?;
        let (world, arrival) = {
            let inner = lock(&self.inner);
            let (capabilities, snapshot) = inner.playing()?;
            let hosted = snapshot.world.as_ref().is_some_and(|w| w.kind == WorldKind::Hosted);
            let placed = match capabilities.move_players {
                MovePlayers::Nobody => return Err("moving other players is not supported for this game".into()),
                MovePlayers::Host if !hosted => return Err("Only the host can move another player in this game".into()),
                MovePlayers::Host => true,
                MovePlayers::Anyone => false,
            };
            let arrival = match &to {
                Some(target) => Arrival::requested(snapshot, Some(player.clone()), target)?,
                None => Arrival::requested(snapshot, Some(player.clone()), &here(snapshot)?)?,
            };
            (inner.history_of, placed.then_some(arrival))
        };
        self.request(&self.teleports, TELEPORT_TIMEOUT, |request_id| AppMessage::MovePlayer { request_id, player, to }).await?;
        let Some(arrival) = arrival else { return Ok(false) };
        self.all_moved(vec![arrival], world).await.map(|()| true)
    }

    /// Brings everyone else in the world to the player, as a guest can in some games.
    pub async fn gather_players(&self) -> Result<(), String> {
        let _travel = self.travel.try_lock().map_err(|_| "Teleport already in progress")?;
        let (world, arrivals) = {
            let inner = lock(&self.inner);
            let (capabilities, snapshot) = inner.playing()?;
            if !capabilities.gather_players {
                return Err("moving other players is not supported for this game".into());
            }
            let here = here(snapshot)?;
            let arrivals: Vec<_> = snapshot.others.iter().map(|o| Arrival::requested(snapshot, Some(o.id.clone()), &here)).collect::<Result<_, _>>()?;
            (inner.history_of, arrivals)
        };
        self.request(&self.teleports, TELEPORT_TIMEOUT, |request_id| AppMessage::GatherPlayers { request_id }).await?;
        self.all_moved(arrivals, world).await
    }

    /// Waits until the game's host has the moved players where they were sent. Their own
    /// games can put them back where they thought they were, a round trip later.
    async fn all_moved(&self, mut arrivals: Vec<Arrival>, world: u64) -> Result<(), String> {
        // Whoever was beside the place already may not move at all.
        arrivals.retain(|a| !a.was_beside());
        if arrivals.is_empty() || self.arrived(&arrivals, world, Duration::from_secs(1)).await? {
            Ok(())
        } else {
            Err("The game did not confirm the move. Check where they are before trying again.".into())
        }
    }

    /// Waits for the travellers to be where they were sent, and to still be there after
    /// `settle` in a newer frame: what was first seen can be a prediction the game takes
    /// back. False when they aren't in time.
    async fn arrived(&self, arrivals: &[Arrival], world: u64, settle: Duration) -> Result<bool, String> {
        let until = Instant::now() + TELEPORT_TIMEOUT;
        let mut first_seen = None;
        loop {
            {
                let inner = lock(&self.inner);
                if inner.history_of != world {
                    return Err("the map changed to another world".into());
                }
                match inner.snapshot.as_deref().filter(|s| arrivals.iter().all(|a| a.observed(s))) {
                    Some(s) => {
                        let (frame, since) = *first_seen.get_or_insert_with(|| (s.frame, Instant::now()));
                        if s.frame > frame && since.elapsed() >= settle {
                            return Ok(true);
                        }
                    }
                    None => first_seen = None,
                }
            }
            if Instant::now() >= until {
                return Ok(false);
            }
            tokio::time::sleep(Duration::from_millis(80)).await;
        }
    }

    /// Asks the agent to scan the loaded world for items and points of interest.
    pub async fn export_world(&self) -> Result<WorldExport, String> {
        self.request(&self.exports, EXPORT_TIMEOUT, |request_id| AppMessage::ExportWorld { request_id }).await
    }

    /// The world the player is in.
    pub fn world(&self) -> Option<LoadedWorld> {
        lock(&self.inner).world.clone()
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
    pub async fn game_ping(&self, position: Vec3) -> Result<(), String> {
        self.request(&self.map_actions, PROBE_TIMEOUT, |request_id| AppMessage::GamePing { request_id, position }).await
    }

    pub async fn survey_resource(&self, world: String, row: Option<String>) -> Result<(), String> {
        let loaded = self.world().filter(|w| w.id == world).ok_or("the map changed to another world")?;
        // Reserve enough time for an old slot to clear and a new one to replicate.
        self.request(&self.map_actions, Duration::from_secs(4), |request_id| AppMessage::SurveyResource { request_id, world: loaded.agent_id, row }).await
    }

    /// Sets the game's own waypoint, or clears it.
    pub fn set_game_waypoint(&self, position: Option<Vec3>) -> Result<(), String> {
        self.send(AppMessage::SetGameWaypoint { position })
    }

    fn send(&self, message: AppMessage) -> Result<(), String> {
        let inner = lock(&self.inner);
        let sender = inner.sender.as_ref().ok_or("not connected to the game")?;
        sender.send(message).map_err(|_| "connection closed".to_owned())
    }

    /// A walking route from the player to `to` on the game's navigation mesh.
    pub async fn find_path(&self, to: Vec3) -> Result<PathInfo, String> {
        // Finding a route blocks the game's main thread: two windows can share one.
        if let Some((_, _, path)) = lock(&self.inner).route.as_ref().filter(|(target, at, _)| *target == to && at.elapsed() < ROUTE_SHARED_FOR) {
            return Ok(path.clone());
        }
        let path = self.request(&self.paths, PATH_TIMEOUT, |request_id| AppMessage::FindPath { request_id, to }).await?;
        lock(&self.inner).route = Some((to, Instant::now(), path.clone()));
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

    /// Does `action` in the game the way its developer console does, and how the player is
    /// after it.
    pub async fn console(&self, action: ConsoleAction) -> Result<ConsoleStatus, String> {
        if !lock(&self.inner).status.capabilities.is_some_and(|c| c.console) {
            return Err("this game has no console".into());
        }
        self.request(&self.console, CONSOLE_TIMEOUT, |request_id| AppMessage::Console { request_id, action }).await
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
                    lock(&self.0 .0).remove(&self.1);
                }
            }
        }
        let request_id = self.next_request.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        {
            let inner = lock(&self.inner);
            let sender = inner.sender.as_ref().ok_or("not connected to the game")?;
            lock(&pending.0).insert(request_id, tx);
            if sender.send(make(request_id)).is_err() {
                lock(&pending.0).remove(&request_id);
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
        if lock(&self.control).counted_failures.insert((pid, failure)) {
            analytics::hook_failed(app, &game.id, failure);
        }
    }

    fn set_status(&self, app: &AppHandle, status: LinkStatus) {
        let changed = {
            let mut inner = lock(&self.inner);
            let changed = inner.status.state != status.state
                || inner.status.pid != status.pid
                || inner.status.game_id != status.game_id
                || inner.status.message != status.message
                || inner.status.capabilities != status.capabilities;
            inner.status = status.clone();
            changed
        };
        if changed {
            log::info!("agent link: {:?} {:?}", status.state, status.message);
            if let (LinkState::Connecting | LinkState::Ready, Some(game)) = (status.state, &status.game_id) {
                // A game just started: pick up a map published since the last check, and its
                // map if there is none yet and the player wants the app connecting to it.
                mappacks::sync_soon(app);
                if settings::read(app, |s| s.hook_mode(game)) == HookMode::Auto {
                    mappacks::request(app, game);
                }
            }
            let _ = app.emit("agent-status", status);
        }
    }

    async fn run(self: Arc<Self>, app: AppHandle, config: Arc<LinkConfig>) {
        // Failed attempts in a row.
        let mut failures: u32 = 0;
        // The anti-cheat found in the running game's folder.
        let mut protection: Option<(u32, Option<&'static str>)> = None;
        let names: Arc<[String]> = config.games.iter().map(|g| g.process.clone()).collect();
        loop {
            let found = {
                let names = names.clone();
                blocking(move || platform::find_first(&names)).await.map(|(index, pid)| (&config.games[index], pid))
            };
            let Some((game, pid)) = found else {
                analytics::game_closed(&app);
                // The next game starts with a clean slate, not this one's long waits.
                failures = 0;
                *lock(&self.control) = Control::default();
                // Places from a game that's gone mean nothing in the next one.
                lock(&self.inner).teleported_from.clear();
                self.set_status(&app, LinkStatus { state: LinkState::WaitingForGame, game_id: None, pid: None, capabilities: None, message: None });
                self.idle(GAME_SCAN_INTERVAL).await;
                continue;
            };
            overlay::set_game_window(&app, pid);
            if protection.is_none_or(|(p, _)| p != pid) {
                let exe = blocking(move || platform::exe_path(pid)).await;
                if exe.is_none() && platform::MUST_SEE_GAME_FILES {
                    // Not knowing isn't the same as having none: look again, and stay out until then.
                    let message = "Game Maps can't see this game's files to check for anti-cheat, so it won't connect. The map still works by itself.";
                    self.set_status(&app, LinkStatus { state: LinkState::Ready, game_id: Some(game.id.clone()), pid: Some(pid), capabilities: None, message: Some(message.into()) });
                    self.idle(GAME_SCAN_INTERVAL).await;
                    continue;
                }
                let found = blocking(move || exe.and_then(|exe| games::anti_cheat_for(&exe))).await;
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
                let mut control = lock(&self.control);
                if control.connect_requested.take() == Some(pid) {
                    control.detached.remove(&pid);
                    (true, false, true)
                } else {
                    let detached = control.detached.contains(&pid);
                    (!detached && settings::read(&app, |s| s.hook_mode(&game.id)) == HookMode::Auto, detached, false)
                }
            };
            if detached {
                // Don't even reattach to an agent that is still unloading.
                self.set_status(&app, status(LinkState::Ready, Some("Disconnected".into())));
                self.stay_out(pid).await;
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
                        lock(&self.control).injected.remove(&pid);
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
                    self.stay_out(pid).await;
                    continue;
                }
                Err(ConnectError::Starting) => {
                    // Keeps a Connect click waiting too, in games connected by hand.
                    if requested {
                        lock(&self.control).connect_requested = Some(pid);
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
                    lock(&self.control).injected.remove(&pid);
                    self.idle(retry_delay(failures)).await;
                    failures = failures.saturating_add(1);
                }
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }

    /// Whether the game has been up long enough to inject into. An agent injected the
    /// moment the process starts can hang the game before its window ever opens.
    fn game_settled(&self, pid: u32) -> bool {
        let mut control = lock(&self.control);
        if !platform::has_window(pid) {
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
    async fn connect(self: &Arc<Self>, pid: u32, config: &Arc<LinkConfig>, may_inject: bool) -> Result<(Pipe, String), ConnectError> {
        let dll = {
            let config = config.clone();
            blocking(move || config.agent.stage(pid)).await?
        };
        let expected = dll.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let mut deadline = Instant::now() + Duration::from_secs(2);
        loop {
            // The player disconnected while this was waiting.
            if lock(&self.control).detached.contains(&pid) {
                return Err(ConnectError::NotLoaded);
            }
            match config.agent.open(pid).await {
                Ok(pipe) => return Ok((pipe, expected)),
                Err(OpenError::Busy) => {}
                Err(OpenError::NoPipe) => {
                    if !may_inject {
                        return Err(ConnectError::NotLoaded);
                    }
                    let injected = lock(&self.control).injected.contains(&pid);
                    if !injected {
                        let link = self.clone();
                        if !blocking(move || link.game_settled(pid)).await {
                            return Err(ConnectError::Starting);
                        }
                    }
                    let first = lock(&self.control).injected.insert(pid);
                    if first {
                        // A second load of a loaded DLL does nothing but keep it from ever
                        // unloading. It may be waiting for the game's runtime: give it time.
                        let module = expected.clone();
                        if blocking(move || platform::module_loaded(pid, &module)).await == Some(true) {
                            log::info!("the agent is already in pid {pid}; waiting for it");
                        } else {
                            log::info!("injecting {} into pid {pid}", dll.display());
                            config.agent.inject(pid, &dll).await?;
                        }
                        deadline = Instant::now() + CONNECT_AFTER_INJECT;
                    }
                }
                Err(OpenError::Failed(e)) => return Err(ConnectError::Failed(format!("cannot open agent pipe: {e}"), Some(HookFailure::Pipe))),
            }
            // First: a game that closed while this waited isn't a failed agent.
            if !platform::is_alive(pid) {
                return Err(ConnectError::GameExited);
            }
            if Instant::now() > deadline {
                return Err(ConnectError::Failed("the game is running but the agent did not start; is it still loading?".into(), Some(HookFailure::AgentTimeout)));
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }

    async fn session(&self, app: &AppHandle, game: &GameEntry, pid: u32, pipe: Pipe, expected_module: &str) -> SessionEnd {
        let (read_half, write_half) = tokio::io::split(pipe);
        let mut reader = BufReader::with_capacity(READ_BUFFER, read_half);
        // What's been read of the next message. Kept when something else comes up before the
        // rest of it does: only a whole one is ever cleared.
        let mut line: Vec<u8> = Vec::new();
        let (tx, rx) = mpsc::unbounded_channel::<AppMessage>();
        let mut writer = tokio::spawn(write_messages(write_half, rx));

        let hotkeys = settings::read(app, |s| s.hotkeys(game));
        for msg in [
            AppMessage::Hello { protocol_version: PROTOCOL_VERSION },
            AppMessage::SetHotkeys { hotkeys },
            AppMessage::SetStreamRate { max_hz: overlay::stream_rate(app) },
        ] {
            let _ = tx.send(msg);
        }
        self.heard();
        lock(&self.inner).sender = Some(tx);
        self.map_in_front(overlay::mode(app) == OverlayMode::Open);

        let mut end = SessionEnd::Disconnected;
        let mut replaced_module = None;
        let started = Instant::now();
        let mut watchdog = tokio::time::interval(Duration::from_secs(1));
        loop {
            tokio::select! {
                _ = watchdog.tick() => {
                    // Only once snapshots have come: an agent that can't tick at all (an
                    // unknown game version) is connected, just not live.
                    let inner = lock(&self.inner);
                    let silent = inner.snapshot.is_some().then(|| self.silent_for());
                    // A game it doesn't recognize is counted as that, on hello.
                    let no_data = inner.snapshot.is_none() && inner.status.state == LinkState::Connected && inner.status.message.is_none();
                    drop(inner);
                    if no_data && started.elapsed() >= NO_DATA_TIMEOUT {
                        self.count_failure(app, game, pid, HookFailure::NoGameData);
                    }
                    // Long main-thread operations (world map read, world export) legitimately
                    // pause snapshots past STALL_TIMEOUT.
                    let busy_long_op = !lock(&self.exports.0).is_empty() || !lock(&self.world_maps.0).is_empty();
                    if !busy_long_op && silent.is_some_and(|t| t >= STALL_TIMEOUT) {
                        log::warn!("no word from the agent in {}: reconnecting", game.id);
                        end = SessionEnd::Stalled;
                        break;
                    }
                }
                // The game stopped taking what it's sent.
                _ = &mut writer => break,
                read = reader.read_until(b'\n', &mut line) => {
                    if read.is_err() || line.last() != Some(&b'\n') {
                        break;
                    }
                    match decode_line::<AgentMessage>(&line) {
                        Ok(AgentMessage::Hello { module, agent_version, .. }) if module.as_deref() != Some(expected_module) => {
                            log::info!("replacing outdated agent {agent_version} ({module:?}) with {expected_module}");
                            let _ = self.send(AppMessage::Detach);
                            end = SessionEnd::AgentReplaced;
                            replaced_module = module;
                            break;
                        }
                        Ok(msg) => self.handle(app, game, pid, msg, line.trim_ascii_end()),
                        Err(e) => log::warn!("bad agent message: {e}"),
                    }
                    line.clear();
                    if line.capacity() > MAX_RETAINED_BUFFER {
                        line.shrink_to(READ_BUFFER);
                    }
                }
            }
        }

        // An outdated agent still has to hear that it's to go. Otherwise nothing that's left
        // matters, and a write that's stuck would keep the pipe from being opened again.
        if end != SessionEnd::AgentReplaced {
            writer.abort();
        }
        {
            let mut inner = lock(&self.inner);
            inner.sender = None;
            inner.controller = false;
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
        self.map_actions.fail_all("connection closed");
        self.companion_orders.fail_all("connection closed");
        self.places.fail_all("connection closed");
        self.companion_results.fail_all("connection closed");
        self.console.fail_all("connection closed");
        let _ = app.emit(SNAPSHOT_EVENT, WorldSnapshot::default());
        if end == SessionEnd::AgentReplaced {
            // Inject the new agent only once the old one has unhooked and unloaded: a copy
            // injected earlier sees the old one still loaded and exits.
            let deadline = Instant::now() + AGENT_UNLOAD_TIMEOUT;
            loop {
                tokio::time::sleep(Duration::from_millis(250)).await;
                let gone = match replaced_module.clone() {
                    Some(m) => blocking(move || platform::module_loaded(pid, &m)).await != Some(true),
                    None => true,
                };
                if gone || Instant::now() > deadline || !platform::is_alive(pid) {
                    if !gone {
                        log::warn!("outdated agent {replaced_module:?} did not unload in time");
                    }
                    break;
                }
            }
        }
        end
    }

    /// `line` is the message as the agent wrote it.
    fn handle(&self, app: &AppHandle, game: &GameEntry, pid: u32, msg: AgentMessage, line: &[u8]) {
        self.heard();
        match msg {
            AgentMessage::Hello { protocol_version, agent_version, game: agent_game, capabilities, controller, .. } => {
                lock(&self.inner).controller = controller;
                self.share_controller(app);
                let (state, message) = if protocol_version != PROTOCOL_VERSION {
                    self.count_failure(app, game, pid, HookFailure::ProtocolMismatch);
                    (LinkState::Error, Some(format!("agent protocol {protocol_version} is incompatible; restart the game to load the new agent")))
                } else if agent_game.as_deref() != Some(game.id.as_str()) {
                    self.count_failure(app, game, pid, HookFailure::GameNotRecognized);
                    (LinkState::Connected, Some("live features are not available for this game yet".into()))
                } else {
                    if lock(&self.control).counted_connected.insert(pid) {
                        analytics::game_connected(app, &game.id);
                    }
                    (LinkState::Connected, None)
                };
                log::info!("agent {agent_version} attached (game={agent_game:?}, caps={capabilities:?})");
                self.set_status(app, LinkStatus { state, game_id: Some(game.id.clone()), pid: Some(pid), capabilities: Some(capabilities), message });
            }
            AgentMessage::Snapshot(mut snap) => {
                let mut inner = lock(&self.inner);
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
                // Not passed on as it came: `keep_joined_world` may have changed it.
                let windows = deliveries(app, &mut inner, Missed::Lasting);
                let snap: Arc<WorldSnapshot> = Arc::from(snap);
                inner.snapshot = Some(snap.clone());
                drop(inner);
                deliver(app, windows, None, &snap);
            }
            AgentMessage::SnapshotUpdate(update) => {
                let mut inner = lock(&self.inner);
                if inner.snapshot.is_none() {
                    return;
                }
                let windows = deliveries(app, &mut inner, Missed::without(&update));
                let Some(snapshot) = inner.snapshot.as_mut() else { return };
                // Copies it only if someone's still holding on to the last one.
                update.apply(Arc::make_mut(snapshot));
                let snapshot = snapshot.clone();
                drop(inner);
                deliver(app, windows, Some(line), &snapshot);
            }
            AgentMessage::Controller { state } => {
                let _ = app.emit_to(overlay::WINDOW_LABEL, "controller", state);
            }
            AgentMessage::HotkeyPressed { action: HotkeyAction::ToggleMap } => overlay::toggle(app),
            AgentMessage::HotkeyPressed { action: HotkeyAction::ZoomIn } => overlay::zoom(app, 1),
            AgentMessage::HotkeyPressed { action: HotkeyAction::ZoomOut } => overlay::zoom(app, -1),
            // The map does these itself.
            AgentMessage::HotkeyPressed { action: action @ (HotkeyAction::QuickMark | HotkeyAction::NearestUnfound | HotkeyAction::AcceptRequest | HotkeyAction::DismissRequest | HotkeyAction::BringEveryone) } => {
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
            AgentMessage::MapActionResult { request_id, error } => self.map_actions.resolve(request_id, error.is_none().then_some(()), error, "map action failed"),
            AgentMessage::CompanionOrdersResult { request_id, orders, error } => self.companion_orders.resolve(request_id, orders, error, "no orders"),
            AgentMessage::CompanionOrderResult { request_id, ok, error } => self.companion_results.resolve(request_id, ok.then_some(()), error, "order failed"),
            AgentMessage::ConsoleResult { request_id, status, error } => self.console.resolve(request_id, status, error, "the game did nothing"),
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

/// Runs `f`, which waits on Windows or the disk, where it doesn't hold up everything else.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    match tokio::task::spawn_blocking(f).await {
        Ok(result) => result,
        Err(e) if e.is_panic() => std::panic::resume_unwind(e.into_panic()),
        // The app is closing: so is whoever asked.
        Err(_) => std::future::pending().await,
    }
}

/// Writes the app's messages to the agent until there are no more to come, or one can't be
/// delivered.
async fn write_messages(mut pipe: impl AsyncWrite + Unpin, mut messages: mpsc::UnboundedReceiver<AppMessage>) {
    let mut line = Vec::new();
    while let Some(message) = messages.recv().await {
        encode_line_into(&message, &mut line);
        if !matches!(tokio::time::timeout(WRITE_TIMEOUT, pipe.write_all(&line)).await, Ok(Ok(()))) {
            return;
        }
    }
}

/// How a teleport back asked for in the game went, for the overlay to say.
#[derive(Debug, Clone, serde::Serialize)]
struct TeleportBack {
    error: Option<String>,
    note: Option<TeleportNote>,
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
    use game_maps_protocol::{MultiplayerSession, WorldLayer};

    use super::*;

    fn guest_link(game: &str) -> (Arc<AgentLink>, mpsc::UnboundedReceiver<AppMessage>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let link = Arc::new(AgentLink::new());
        let mut s = snapshot("session:7", WorldKind::Joined, Some("party"));
        s.local = Some(game_maps_protocol::LocalPlayer { position: Vec3::ZERO, forward: None, layer: WorldLayer::Surface, camera: None, color: None, character: None, scene: None });
        {
            let mut inner = lock(&link.inner);
            inner.status = LinkStatus {
                state: LinkState::Connected,
                game_id: Some(game.to_owned()),
                pid: Some(7),
                capabilities: Some(game_maps_protocol::Capabilities { teleport: true, resource_survey: game == "grounded-2", ..Default::default() }),
                message: None,
            };
            inner.world = Some(LoadedWorld { id: "park".into(), agent_id: "session:7".into() });
            inner.snapshot = Some(Arc::new(s));
            inner.sender = Some(tx);
            inner.teleported_from.push(TeleportTarget::Position { position: Vec3::new(42.0, 2.0, -15.0), snap_to_ground: false, layer: WorldLayer::Surface, scene: None });
        }
        (link, rx)
    }

    async fn next_guest_request(rx: &mut mpsc::UnboundedReceiver<AppMessage>) -> AppMessage {
        tokio::time::timeout(Duration::from_secs(2), rx.recv()).await.expect("request timed out").expect("connection closed")
    }

    fn guest_frame(link: &AgentLink, position: Vec3) {
        let mut inner = lock(&link.inner);
        let s = Arc::make_mut(inner.snapshot.as_mut().unwrap());
        s.frame += 1;
        s.local.as_mut().unwrap().position = position;
    }

    #[tokio::test]
    async fn joined_return_waits_for_two_real_frames_and_blocks_overlapping_requests() {
        for game in ["grounded-2", "subnautica-2"] {
            let (link, mut rx) = guest_link(game);
            let caller = link.clone();
            let trip = tokio::spawn(async move { caller.teleport_back().await });
            let AppMessage::Teleport { request_id, target: TeleportTarget::Position { position, .. } } = next_guest_request(&mut rx).await else { panic!("missing travel request") };
            assert_eq!(position, Vec3::new(42.0, 2.0, -15.0));
            link.teleports.resolve(request_id, Some(None), None, "");
            guest_frame(&link, position);
            tokio::time::sleep(Duration::from_millis(240)).await;
            assert!(!trip.is_finished(), "one position cannot confirm the trip");
            assert_eq!(link.teleport_back().await.unwrap_err(), "Teleport already in progress");
            guest_frame(&link, position);
            assert_eq!(trip.await.unwrap(), Ok(None));
            assert_eq!(link.teleport_back_steps(), 0);
            assert!(rx.try_recv().is_err());
        }
    }

    #[tokio::test]
    async fn joined_return_keeps_history_after_a_server_correction() {
        let (link, mut rx) = guest_link("grounded-2");
        let caller = link.clone();
        let trip = tokio::spawn(async move { caller.teleport_back().await });
        let AppMessage::Teleport { request_id, target: TeleportTarget::Position { position, .. } } = next_guest_request(&mut rx).await else { panic!("missing travel request") };
        link.teleports.resolve(request_id, Some(None), None, "");
        guest_frame(&link, position);
        tokio::time::sleep(Duration::from_millis(100)).await;
        guest_frame(&link, Vec3::ZERO);
        assert!(trip.await.unwrap().unwrap_err().contains("did not confirm arrival"));
        assert_eq!(link.teleport_back_steps(), 1);
        assert!(rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn a_different_world_never_inherits_a_pending_return() {
        let (link, mut rx) = guest_link("subnautica-2");
        let caller = link.clone();
        let trip = tokio::spawn(async move { caller.teleport_back().await });
        let AppMessage::Teleport { request_id, .. } = next_guest_request(&mut rx).await else { panic!("missing travel request") };
        lock(&link.inner).history_of += 1;
        link.teleports.resolve(request_id, Some(None), None, "");
        assert_eq!(trip.await.unwrap().unwrap_err(), "the map changed to another world");
        assert_eq!(link.teleport_back_steps(), 0);
    }

    #[test]
    fn going_back_is_to_the_part_of_the_world_they_were_in() {
        let local = LocalPlayer {
            position: Vec3::new(1.0, 2.0, 3.0),
            forward: None,
            layer: WorldLayer::Surface,
            camera: None,
            color: None,
            character: None,
            scene: Some("TracksRegion".into()),
        };
        let TeleportTarget::Position { position, snap_to_ground, scene, .. } = where_they_are(&local) else { panic!("not a position") };
        assert_eq!((position, snap_to_ground, scene.as_deref()), (local.position, false, Some("TracksRegion")));
    }

    /// A hosted world with a friend 100 m away.
    fn host_link() -> (Arc<AgentLink>, mpsc::UnboundedReceiver<AppMessage>) {
        let (link, rx) = guest_link("grounded-2");
        {
            let mut inner = lock(&link.inner);
            let capabilities = inner.status.capabilities.as_mut().unwrap();
            (capabilities.move_players, capabilities.gather_players) = (MovePlayers::Host, true);
            let s = Arc::make_mut(inner.snapshot.as_mut().unwrap());
            s.world.as_mut().unwrap().kind = WorldKind::Hosted;
            s.others.push(game_maps_protocol::RemotePlayer { id: "friend".into(), name: "Friend".into(), color: None, character: None, position: Vec3::new(100.0, 0.0, 0.0), forward: None });
        }
        (link, rx)
    }

    fn friend_frame(link: &AgentLink, position: Vec3) {
        let mut inner = lock(&link.inner);
        let s = Arc::make_mut(inner.snapshot.as_mut().unwrap());
        s.frame += 1;
        s.others[0].position = position;
    }

    #[tokio::test]
    async fn a_host_moves_a_friend_and_waits_until_they_stay() {
        let (link, mut rx) = host_link();
        let caller = link.clone();
        let trip = tokio::spawn(async move { caller.move_player("friend".into(), None).await });
        let AppMessage::MovePlayer { request_id, player, to: None } = next_guest_request(&mut rx).await else { panic!("missing move request") };
        assert_eq!(player, "friend");
        link.teleports.resolve(request_id, Some(None), None, "");
        friend_frame(&link, Vec3::new(1.0, 0.5, 0.0));
        tokio::time::sleep(Duration::from_millis(300)).await;
        friend_frame(&link, Vec3::new(1.0, 0.0, 0.0));
        assert!(!trip.is_finished(), "their own game may still put them back");
        tokio::time::sleep(Duration::from_millis(900)).await;
        assert_eq!(trip.await.unwrap(), Ok(true));
        assert_eq!(link.teleport_back_steps(), 1, "it isn't the player's own trip");
    }

    #[tokio::test]
    async fn a_friend_who_goes_back_has_not_been_moved() {
        let (link, mut rx) = host_link();
        let caller = link.clone();
        let trip = tokio::spawn(async move { caller.move_player("friend".into(), None).await });
        let AppMessage::MovePlayer { request_id, .. } = next_guest_request(&mut rx).await else { panic!("missing move request") };
        link.teleports.resolve(request_id, Some(None), None, "");
        friend_frame(&link, Vec3::new(1.0, 0.5, 0.0));
        tokio::time::sleep(Duration::from_millis(200)).await;
        friend_frame(&link, Vec3::new(100.0, 0.0, 0.0));
        assert!(trip.await.unwrap().unwrap_err().contains("did not confirm the move"));
    }

    #[tokio::test]
    async fn a_friend_already_beside_the_player_needs_no_move() {
        let (link, mut rx) = host_link();
        friend_frame(&link, Vec3::new(1.0, 0.0, 0.0));
        let caller = link.clone();
        let trip = tokio::spawn(async move { caller.move_player("friend".into(), None).await });
        let AppMessage::MovePlayer { request_id, .. } = next_guest_request(&mut rx).await else { panic!("missing move request") };
        link.teleports.resolve(request_id, Some(None), None, "");
        assert_eq!(trip.await.unwrap(), Ok(true));
    }

    fn join(link: &AgentLink) {
        Arc::make_mut(lock(&link.inner).snapshot.as_mut().unwrap()).world.as_mut().unwrap().kind = WorldKind::Joined;
    }

    #[tokio::test]
    async fn a_guest_moves_a_player_only_where_the_game_lets_anyone() {
        let (link, mut rx) = host_link();
        assert_eq!(link.move_player("gone".into(), None).await.unwrap_err(), "player not found");
        join(&link);
        assert_eq!(link.move_player("friend".into(), None).await.unwrap_err(), "Only the host can move another player in this game");
        assert!(rx.try_recv().is_err());

        lock(&link.inner).status.capabilities.as_mut().unwrap().move_players = MovePlayers::Anyone;
        let caller = link.clone();
        let trip = tokio::spawn(async move { caller.move_player("friend".into(), None).await });
        let AppMessage::MovePlayer { request_id, .. } = next_guest_request(&mut rx).await else { panic!("missing move request") };
        link.teleports.resolve(request_id, Some(None), None, "");
        assert_eq!(trip.await.unwrap(), Ok(false), "their own game takes them there in its own time");
    }

    #[tokio::test]
    async fn a_guest_brings_everyone_and_waits_for_those_who_were_away() {
        let (link, mut rx) = host_link();
        join(&link);
        {
            let mut inner = lock(&link.inner);
            let others = &mut Arc::make_mut(inner.snapshot.as_mut().unwrap()).others;
            let beside = game_maps_protocol::RemotePlayer { id: "beside".into(), position: Vec3::new(2.0, 0.0, 0.0), ..others[0].clone() };
            others.push(beside);
        }
        let caller = link.clone();
        let trip = tokio::spawn(async move { caller.gather_players().await });
        let AppMessage::GatherPlayers { request_id } = next_guest_request(&mut rx).await else { panic!("missing gather request") };
        link.teleports.resolve(request_id, Some(None), None, "");
        friend_frame(&link, Vec3::new(1.0, 0.5, 0.0));
        tokio::time::sleep(Duration::from_millis(200)).await;
        friend_frame(&link, Vec3::new(1.0, 0.0, 0.0));
        assert_eq!(trip.await.unwrap(), Ok(()));
    }

    #[tokio::test]
    async fn surveys_use_the_agent_world_id_and_return_native_errors() {
        let (link, mut rx) = guest_link("grounded-2");
        assert!(link.survey_resource("old".into(), None).await.is_err());
        assert!(rx.try_recv().is_err());
        let caller = link.clone();
        let request = tokio::spawn(async move { caller.survey_resource("park".into(), Some("Sap".into())).await });
        let AppMessage::SurveyResource { request_id, world, row } = next_guest_request(&mut rx).await else { panic!("missing survey request") };
        assert_eq!(world, "session:7");
        assert_eq!(row.as_deref(), Some("Sap"));
        link.map_actions.resolve(request_id, None, Some("locked".to_owned()), "");
        assert_eq!(request.await.unwrap().unwrap_err(), "locked");
    }

    #[test]
    fn guest_arrival_requires_a_new_snapshot_near_the_target() {
        let mut s = snapshot("park", WorldKind::Joined, None);
        s.local = Some(game_maps_protocol::LocalPlayer { position: Vec3::ZERO, forward: None, layer: WorldLayer::Surface, camera: None, color: None, character: None, scene: None });
        let target = |snap| TeleportTarget::Position { position: Vec3::new(100.0, 0.0, 50.0), snap_to_ground: snap, layer: WorldLayer::Surface, scene: None };
        let exact = Arrival::requested(&s, None, &target(false)).unwrap();
        let ground = Arrival::requested(&s, None, &target(true)).unwrap();
        assert!(Arrival::requested(&s, None, &TeleportTarget::Player { id: "gone".into() }).is_err());
        s.frame += 1;
        assert!(!ground.observed(&s));
        s.local.as_mut().unwrap().position = Vec3::new(100.0, -80.0, 50.0);
        assert!(ground.observed(&s));
        assert!(!exact.observed(&s));
        s.local.as_mut().unwrap().position.y = 0.5;
        assert!(exact.observed(&s));
        s.frame = exact.frame;
        assert!(!exact.observed(&s));
    }

    #[test]
    fn nearby_target_needs_real_movement_from_a_live_character() {
        let mut s = snapshot("park", WorldKind::Joined, None);
        let target = TeleportTarget::Position { position: Vec3::new(3.0, 0.0, 0.0), snap_to_ground: true, layer: WorldLayer::Surface, scene: None };
        assert!(Arrival::requested(&s, None, &target).is_err());
        s.local = Some(game_maps_protocol::LocalPlayer { position: Vec3::ZERO, forward: None, layer: WorldLayer::Surface, camera: None, color: None, character: None, scene: None });
        let trip = Arrival::requested(&s, None, &target).unwrap();
        s.frame += 1;
        assert!(!trip.observed(&s));
        s.local.as_mut().unwrap().position = Vec3::new(0.01, 2.0, 0.0);
        assert!(!trip.observed(&s));
        s.local.as_mut().unwrap().position = Vec3::new(3.0, 20.0, 0.0);
        assert!(trip.observed(&s));
        s.dying = true;
        assert!(!trip.observed(&s));
        assert!(Arrival::requested(&s, None, &target).is_err());
    }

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
            assert_eq!(feed.next(Missed::Lasting, true, None, start + Duration::from_millis(i * 33)), Some(Delivery::AsSent));
        }
    }

    #[test]
    fn a_window_that_missed_something_lasting_gets_the_whole_world_next() {
        let mut feed = Feed::default();
        let start = Instant::now();
        assert_eq!(feed.next(Missed::Passing, true, None, start), Some(Delivery::AsSent));
        assert_eq!(feed.next(Missed::Lasting, false, None, start + Duration::from_millis(33)), None);
        // Still missing it, whatever else it misses after that.
        assert_eq!(feed.next(Missed::Passing, false, None, start + Duration::from_millis(66)), None);
        // Back on screen: once whole, then updates again.
        assert_eq!(feed.next(Missed::Passing, true, None, start + Duration::from_millis(99)), Some(Delivery::Whole));
        assert_eq!(feed.next(Missed::Passing, true, None, start + Duration::from_millis(132)), Some(Delivery::AsSent));
    }

    #[test]
    fn a_hidden_overlay_still_hears_now_and_then() {
        let mut feed = Feed::default();
        let start = Instant::now();
        let trickle = Some(Duration::from_millis(500));
        // The first thing there is, then nothing until the trickle is due again.
        assert_eq!(feed.next(Missed::Passing, false, trickle, start), Some(Delivery::AsSent));
        assert_eq!(feed.next(Missed::Passing, false, trickle, start + Duration::from_millis(33)), None);
        assert_eq!(feed.next(Missed::Passing, false, trickle, start + Duration::from_millis(499)), None);
        // The latest makes up for the ones before it.
        assert_eq!(feed.next(Missed::Passing, false, trickle, start + Duration::from_millis(500)), Some(Delivery::AsSent));
        assert_eq!(feed.next(Missed::Lasting, false, trickle, start + Duration::from_millis(600)), None);
        assert_eq!(feed.next(Missed::Passing, false, trickle, start + Duration::from_millis(1000)), Some(Delivery::Whole));
    }

    #[test]
    fn a_window_that_comes_back_is_brought_up_to_date_once() {
        for missed in [Missed::Passing, Missed::Lasting] {
            let mut feed = Feed::default();
            let start = Instant::now();
            assert_eq!(feed.catch_up(start), None, "it has everything");
            assert_eq!(feed.next(missed, false, None, start), None);
            assert_eq!(feed.catch_up(start), Some(Delivery::Whole));
            assert_eq!(feed.catch_up(start), None);
            assert_eq!(feed.next(Missed::Passing, true, None, start), Some(Delivery::AsSent));
        }
    }

    /// Nobody in the world, and nothing that's only sent when it changes.
    fn update() -> SnapshotUpdate {
        SnapshotUpdate {
            frame: 7,
            local: None,
            others: Vec::new(),
            markers: None,
            creatures: None,
            moves: Vec::new(),
            companions: Vec::new(),
            environment: None,
            dropped_bag: None,
            dying: false,
            indoors: false,
            progress: None,
            visited: None,
        }
    }

    #[test]
    fn the_next_update_only_makes_up_for_what_every_one_has() {
        assert_eq!(Missed::without(&SnapshotUpdate { frame: 8, dropped_bag: Some(Vec3::ZERO), dying: true, indoors: true, ..update() }), Missed::Passing);
        // A list that's empty now is news, too.
        for update in [
            SnapshotUpdate { markers: Some(Vec::new()), ..update() },
            SnapshotUpdate { creatures: Some(Vec::new()), ..update() },
            SnapshotUpdate { progress: Some(Vec::new()), ..update() },
            SnapshotUpdate { visited: Some(Vec::new()), ..update() },
            SnapshotUpdate { moves: vec![game_maps_protocol::CreatureMove { id: "ant".into(), position: Vec3::ZERO }], ..update() },
        ] {
            assert_eq!(Missed::without(&update), Missed::Lasting, "{update:?}");
        }
    }

    #[test]
    fn updates_are_passed_on_as_the_agent_wrote_them() {
        // What the windows get is the agent's own line, so it has to read as an update there:
        // the same fields, plus the message's `type`.
        let update = SnapshotUpdate { dropped_bag: Some(Vec3 { x: 0.1, y: 2.0, z: -3.3 }), indoors: true, ..update() };
        let line = game_maps_protocol::encode_line(&AgentMessage::SnapshotUpdate(Box::new(update.clone())));
        let mut sent: serde_json::Value = serde_json::from_slice(line.trim_ascii_end()).unwrap();
        assert_eq!(sent.as_object_mut().unwrap().remove("type"), Some("snapshot_update".into()));
        // By text: the numbers are the agent's `f32`s.
        assert_eq!(sent, serde_json::from_str::<serde_json::Value>(&serde_json::to_string(&update).unwrap()).unwrap());
    }

    #[tokio::test]
    async fn the_writer_sends_everything_and_stops() {
        let (ours, theirs) = tokio::io::duplex(16);
        let (tx, rx) = mpsc::unbounded_channel();
        let writer = tokio::spawn(write_messages(ours, rx));
        tx.send(AppMessage::MapOpened).unwrap();
        tx.send(AppMessage::Detach).unwrap();
        drop(tx);
        let mut lines = BufReader::new(theirs).lines();
        let mut got = Vec::new();
        while let Some(line) = lines.next_line().await.unwrap() {
            got.push(decode_line::<AppMessage>(line.as_bytes()).unwrap());
        }
        assert_eq!(got, [AppMessage::MapOpened, AppMessage::Detach]);
        writer.await.unwrap();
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
