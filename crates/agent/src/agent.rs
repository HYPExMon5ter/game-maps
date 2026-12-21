//! Agent state shared between the game's main thread (frame hook) and the pipe thread.
//!
//! The main thread never blocks: it uses `try_lock` and non-blocking channel sends, and
//! does no work at all while no app is connected.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use game_maps_protocol::{AgentMessage, ConsoleAction, ControllerState, GamePin, Vec3, Capabilities, Hotkey, HotkeyAction, LogLevel, TeleportTarget, WorldLayer, PROTOCOL_VERSION};
use tokio::sync::mpsc;
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
use windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, GetForegroundWindow, GetWindowThreadProcessId, ASFW_ANY};

use crate::hotkeys::{Hotkeys, KeyState};
use crate::engine::Engine;
use crate::gauge::Gauge;
use crate::lock;
use crate::provider::{to_unity, Provider};
use crate::sample::Sample;
use crate::walk::World;

const DEFAULT_MAX_HZ: u32 = 30;
const PENDING_LOG_CAP: usize = 200;
/// Main-thread time a route check may take in one frame.
const ROUTE_CHECK_BUDGET: Duration = Duration::from_millis(3);
/// Upper bounds on points per check/probe request (a long cave route is a few hundred).
const MAX_CHECK_POINTS: usize = 4000;
const MAX_PROBE_POINTS: usize = 64;

pub enum Command {
    SetHotkeys(Vec<Hotkey>),
    SetStreamRate(u32),
    MapOpened,
    Teleport { request_id: u32, target: TeleportTarget },
    MovePlayer { request_id: u32, player: String, to: Option<TeleportTarget> },
    GatherPlayers { request_id: u32 },
    ExportWorld { request_id: u32 },
    FindPath { request_id: u32, to: Vec3 },
    CheckRoute { request_id: u32, points: Vec<Vec3> },
    ProbeGround { request_id: u32, points: Vec<Vec3> },
    CompanionOrders { request_id: u32, companion: String },
    PlaceInfo { request_id: u32, position: Vec3 },
    CompanionOrder { request_id: u32, companion: String, order: String },
    Console { request_id: u32, action: ConsoleAction },
    ReadWorldMap { request_id: u32, dir: String, world: String, terrain: bool },
    SetGamePins(Vec<GamePin>),
    GamePing { request_id: u32, position: Vec3 },
    SurveyResource { request_id: u32, world: String, row: Option<String> },
    SetGameWaypoint(Option<Vec3>),
    SetGameOptions(std::collections::BTreeMap<String, bool>),
}

impl Command {
    /// Whether the app waits for an answer.
    fn is_request(&self) -> bool {
        match self {
            Self::Teleport { .. }
            | Self::MovePlayer { .. }
            | Self::GatherPlayers { .. }
            | Self::ExportWorld { .. }
            | Self::FindPath { .. }
            | Self::CheckRoute { .. }
            | Self::ProbeGround { .. }
            | Self::GamePing { .. }
            | Self::SurveyResource { .. }
            | Self::CompanionOrders { .. }
            | Self::PlaceInfo { .. }
            | Self::CompanionOrder { .. }
            | Self::Console { .. }
            | Self::ReadWorldMap { .. } => true,
            Self::SetHotkeys(_) | Self::SetStreamRate(_) | Self::MapOpened | Self::SetGamePins(_) | Self::SetGameWaypoint(_) | Self::SetGameOptions(_) => false,
        }
    }
}

/// Something for the app, and the connection it's for (see [`Shared::session`]): what was
/// meant for an app that has gone isn't sent to the next one, whose requests are numbered
/// from one again.
pub struct Outgoing {
    pub session: u64,
    pub content: Content,
}

#[derive(Debug)]
pub enum Content {
    Message(AgentMessage),
    /// The world as it is now. The pipe's thread works out what the app has to hear of it
    /// (see [`crate::diff::Stream`]).
    Sample(Box<Sample>),
}

/// Room kept in the outbox for the answer to a request. Taken before the request is carried
/// out: with the outbox full, nothing is done, rather than done and never answered.
struct Reply {
    session: u64,
    room: mpsc::OwnedPermit<Outgoing>,
}

impl Reply {
    fn send(self, message: AgentMessage) {
        self.room.send(Outgoing { session: self.session, content: Content::Message(message) });
    }
}

/// Answers a request, if it's one that's answered.
fn answer(reply: Option<Reply>, message: AgentMessage) {
    if let Some(reply) = reply {
        reply.send(message);
    }
}

/// A survey change may need two round trips (release our old slot, then add).
/// Keep the reply reserved while the game acknowledges each step.
struct SurveyJob {
    request_id: u32,
    world: String,
    row: Option<String>,
    reply: Reply,
    poll_at: Instant,
}

struct MainState<E: Engine> {
    provider: Option<Box<dyn Provider<E>>>,
    hotkeys: Hotkeys,
    last_frame: Option<i64>,
    frame: u64,
    min_interval: Duration,
    last_sample_at: Option<Instant>,
    /// Where the player was in the last sample, while in a world.
    last_local: Option<(Vec3, WorldLayer)>,
    /// Running world export: request id, start time and where its answer goes.
    export: Option<(u32, Instant, Option<Reply>)>,
    survey: Option<SurveyJob>,
    /// What's solid for walk checks, on the surface and underground (resolved on first use).
    solid: Option<[E::Solid; 2]>,
    /// An app was connected on the last tick.
    app_here: bool,
}

/// The main-thread side, for whichever engine the game runs on.
trait Ticker: Send + Sync {
    fn tick(&self, shared: &Shared);
}

struct Main<E: Engine> {
    engine: E,
    state: Mutex<MainState<E>>,
}

pub struct Shared {
    main: Box<dyn Ticker>,
    /// What the app asked for, with the connection it asked on.
    inbox: Mutex<Vec<(u64, Command)>>,
    outbox: mpsc::Sender<Outgoing>,
    pending_logs: Mutex<VecDeque<AgentMessage>>,
    pub connected: AtomicBool,
    /// Changes whenever an app connects or goes: what one connection asked for, and the
    /// answers to it, are of no use to another.
    session: AtomicU64,
    resend: AtomicBool,
    /// A sample is in the outbox: until the pipe takes it, another is of no use.
    sample_waiting: AtomicBool,
    pub stopping: AtomicBool,
    /// Threads in a tick or a callback.
    pub in_tick: Gauge,
    game: Option<&'static str>,
    capabilities: Capabilities,
}

/// The answer to a request to move other players.
fn moved(s: &Shared, request_id: u32, result: Result<(), String>) -> AgentMessage {
    if let Err(e) = &result {
        s.log(LogLevel::Warn, format!("moving players failed: {e}"));
    }
    AgentMessage::TeleportResult { request_id, ok: result.is_ok(), error: result.err(), note: None }
}

fn split<T>(result: Result<T, String>) -> (Option<T>, Option<String>) {
    match result {
        Ok(v) => (Some(v), None),
        Err(e) => (None, Some(e)),
    }
}

fn interval_for(max_hz: u32) -> Duration {
    Duration::from_secs_f64(1.0 / max_hz.clamp(1, 120) as f64)
}

impl Shared {
    pub fn new<E: Engine>(engine: E, provider: Option<Box<dyn Provider<E>>>, outbox: mpsc::Sender<Outgoing>) -> Self {
        let game = provider.as_ref().map(|p| p.game_id());
        let capabilities = provider.as_ref().map(|p| p.capabilities()).unwrap_or(Capabilities { hotkeys: true, ..Default::default() });
        let state = Mutex::new(MainState {
            provider,
            hotkeys: Hotkeys::default(),
            last_frame: None,
            frame: 0,
            min_interval: interval_for(DEFAULT_MAX_HZ),
            last_sample_at: None,
            last_local: None,
            export: None,
            survey: None,
            solid: None,
            app_here: false,
        });
        Self {
            main: Box::new(Main { engine, state }),
            inbox: Mutex::new(Vec::new()),
            outbox,
            pending_logs: Mutex::new(VecDeque::new()),
            connected: AtomicBool::new(false),
            session: AtomicU64::new(0),
            resend: AtomicBool::new(false),
            sample_waiting: AtomicBool::new(false),
            stopping: AtomicBool::new(false),
            in_tick: Gauge::new(),
            game,
            capabilities,
        }
    }

    pub fn hello(&self) -> AgentMessage {
        AgentMessage::Hello {
            protocol_version: PROTOCOL_VERSION,
            agent_version: env!("CARGO_PKG_VERSION").into(),
            game: self.game.map(str::to_owned),
            capabilities: self.capabilities,
            module: crate::module_file_name(),
            controller: true,
        }
    }

    /// Both sticks were held down: opens the map, if the player is in the game.
    /// May run on any of the game's threads: never waits.
    pub fn map_chord(&self) {
        if game_has_focus() {
            self.toggle_map();
        }
    }

    /// Sends what's pressed on the controller while the map has it.
    pub fn send_controller(&self, state: ControllerState) {
        self.send(AgentMessage::Controller { state });
    }

    /// The game owns the foreground right now; hands that right to the overlay so it can
    /// take focus when it opens.
    fn toggle_map(&self) {
        unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }
        self.send(AgentMessage::HotkeyPressed { action: HotkeyAction::ToggleMap });
    }

    /// The connection there is now (see [`Outgoing`]).
    pub fn session(&self) -> u64 {
        self.session.load(Ordering::SeqCst)
    }

    /// Called by the pipe thread with what the connected app asks for.
    pub fn push_command(&self, cmd: Command) {
        lock(&self.inbox).push((self.session(), cmd));
    }

    /// Called by the pipe thread when an app connects/disconnects.
    pub fn set_connected(&self, connected: bool) {
        // First: nothing may be sent or carried out for the connection there was.
        self.session.fetch_add(1, Ordering::SeqCst);
        // What the last app's ticks saw of the game's text input says nothing to this one.
        crate::focus::set_typing(false);
        self.connected.store(connected, Ordering::SeqCst);
        if connected {
            self.resend.store(true, Ordering::SeqCst);
            let pending = std::mem::take(&mut *lock(&self.pending_logs));
            for msg in pending {
                self.send(msg);
            }
        }
    }

    /// May run on the game's main thread: never waits.
    pub fn log(&self, level: LogLevel, message: impl Into<String>) {
        let msg = AgentMessage::Log { level, message: message.into() };
        if self.connected.load(Ordering::Relaxed) {
            self.send(msg);
            return;
        }
        // Being emptied for an app that just connected: one line less, rather than wait.
        let Ok(mut pending) = self.pending_logs.try_lock() else { return };
        if pending.len() == PENDING_LOG_CAP {
            pending.pop_front();
        }
        pending.push_back(msg);
    }

    /// Queues `message` for the connected app, unless the outbox is full: never waits.
    fn send(&self, message: AgentMessage) {
        let _ = self.outbox.try_send(Outgoing { session: self.session(), content: Content::Message(message) });
    }

    /// Queues a sample of the world for the app connected as `session`. Whether there was
    /// room for it.
    fn send_sample(&self, session: u64, sample: Sample) -> bool {
        // First: the pipe may take it before this returns.
        self.sample_waiting.store(true, Ordering::SeqCst);
        let sent = self.outbox.try_send(Outgoing { session, content: Content::Sample(Box::new(sample)) }).is_ok();
        if !sent {
            self.sample_waiting.store(false, Ordering::SeqCst);
        }
        sent
    }

    /// Called by the pipe thread with everything it takes from the outbox. What it has to
    /// send of it: nothing, if it's for an app that has gone (an answer that took a while,
    /// say). The one there is now never asked, and numbers its own requests the same way.
    pub fn taken(&self, out: Outgoing) -> Option<Content> {
        if matches!(out.content, Content::Sample(_)) {
            self.sample_waiting.store(false, Ordering::SeqCst);
        }
        (out.session == self.session()).then_some(out.content)
    }

    /// Room in the outbox for one message to the app connected as `session`, if there is any.
    fn room_for(&self, session: u64) -> Option<Reply> {
        self.outbox.clone().try_reserve_owned().ok().map(|room| Reply { session, room })
    }

    /// Runs once per game frame on the main thread (from the frame hook).
    pub fn tick(&self) {
        if self.stopping.load(Ordering::Relaxed) {
            return;
        }
        self.main.tick(self);
    }
}

impl<E: Engine> Main<E> {
    /// Runs `f` with the game's physics, treating as solid what the provider says is solid
    /// where the player is. Main thread only.
    fn with_world<T>(&self, s: &Shared, st: &mut MainState<E>, cx: &E::Cx<'_>, mut f: impl FnMut(&dyn World) -> T) -> Result<T, String> {
        let (_, layer) = st.last_local.ok_or("not in a world")?;
        let underground = layer == WorldLayer::Caves;
        let solid = match st.solid {
            Some(m) => m,
            None => {
                let m = unsafe {
                    match st.provider.as_mut() {
                        Some(p) => [p.solid(cx, false)?, p.solid(cx, true)?],
                        None => [E::default_solid(cx)?; 2],
                    }
                };
                s.log(LogLevel::Info, format!("walk checks: {}", unsafe { self.engine.describe_solid(m) }));
                st.solid = Some(m);
                m
            }
        };
        unsafe { self.engine.with_world(solid[underground as usize], &mut f) }
    }
}

impl<E: Engine> Ticker for Main<E> {
    fn tick(&self, s: &Shared) {
        let mut st = match self.state.try_lock() {
            Ok(st) => st,
            // A tick panicked with the lock held (see `hook::run_tick`): carry on.
            Err(std::sync::TryLockError::Poisoned(e)) => {
                self.state.clear_poison();
                e.into_inner()
            }
            Err(std::sync::TryLockError::WouldBlock) => return,
        };

        // The hooked method may be shared by several components (identical code
        // folding) or run several times per frame; only do work once per frame.
        let fc = self.engine.frame_count();
        if fc.is_some() && fc == st.last_frame {
            return;
        }
        st.last_frame = fc;
        // No app, and nothing one asked for still under way: the game is left alone. What
        // waits in the inbox was asked by an app that has gone, and isn't done anyway.
        let working = st.survey.is_some() || st.export.is_some() || st.provider.as_ref().is_some_and(|p| p.carrying_on());
        let connected = s.connected.load(Ordering::Relaxed);
        if !working && !st.app_here && !connected {
            return;
        }
        // Whether the game answers is asked of it (in Unreal, finding the player and calling
        // into the game) only when something is to be read or done: at a slow sample rate,
        // most ticks only look at the keys.
        let asked = working || !connected || s.inbox.try_lock().map_or(true, |inbox| !inbox.is_empty()) || sample_due(&st, s);
        if !asked {
            self.engine.unasked();
        } else if !unsafe { self.engine.answers() } {
            return;
        }
        st.frame += 1;

        // The pipe thread is adding to it right now: next frame, rather than wait.
        let commands = match s.inbox.try_lock() {
            Ok(mut inbox) if asked => std::mem::take(&mut *inbox),
            Err(std::sync::TryLockError::Poisoned(e)) if asked => std::mem::take(&mut *e.into_inner()),
            _ => Vec::new(),
        };
        let cx = self.engine.cx();
        let st = &mut *st;

        for (asked_on, cmd) in commands {
            // From a connection that has gone: nobody is waiting for it any more. Looked at
            // for each one: the app can go while the one before is being carried out.
            if asked_on != s.session() {
                continue;
            }
            let reply = if cmd.is_request() {
                // Nowhere to put the answer: not done, so "the game did not respond" is true.
                // The answer is for the connection that asked, whoever is there by then.
                let Some(reply) = s.room_for(asked_on) else { continue };
                Some(reply)
            } else {
                None
            };
            match cmd {
                Command::SetHotkeys(h) => {
                    crate::focus::set_hidden_hotkey(h.iter().find(|k| k.action == HotkeyAction::ToggleMap));
                    st.hotkeys.set(h);
                }
                Command::SetStreamRate(hz) => st.min_interval = interval_for(hz),
                Command::MapOpened => {
                    if let Some(p) = st.provider.as_mut() {
                        p.map_opened();
                    }
                }
                Command::Teleport { request_id, target } => {
                    let result = match st.provider.as_mut() {
                        Some(p) => unsafe { p.teleport(&cx, &target) },
                        None => Err("this game has no teleport support".into()),
                    };
                    if let Err(e) = &result {
                        s.log(LogLevel::Warn, format!("teleport failed: {e}"));
                    }
                    let (ok, note, error) = match result {
                        Ok(note) => (true, note, None),
                        Err(e) => (false, None, Some(e)),
                    };
                    answer(reply, AgentMessage::TeleportResult { request_id, ok, error, note });
                }
                Command::MovePlayer { request_id, player, to } => {
                    let result = match st.provider.as_mut() {
                        Some(p) => unsafe { p.move_other(&cx, &player, to.as_ref()) },
                        None => Err("this game has no teleport support".into()),
                    };
                    answer(reply, moved(s, request_id, result));
                }
                Command::GatherPlayers { request_id } => {
                    let result = match st.provider.as_mut() {
                        Some(p) => unsafe { p.gather_others(&cx) },
                        None => Err("this game has no teleport support".into()),
                    };
                    answer(reply, moved(s, request_id, result));
                }
                Command::FindPath { request_id, to } => {
                    let result = match (st.last_local, st.provider.as_mut()) {
                        (Some((from, _)), Some(p)) => match p.map_frame() {
                            // Asked and answered on the map; the game routes in its world.
                            Some(frame) => unsafe { p.find_path(&cx, frame.to_world(from), frame.to_world(to)) }.map(|mut path| {
                                path.corners.iter_mut().for_each(|c| *c = frame.to_map(*c));
                                path
                            }),
                            None => unsafe { p.find_path(&cx, from, to) },
                        }
                        .map_err(|e| format!("no route: {e}")),
                        (None, _) => Err("not in a world".into()),
                        (_, None) => Err("routes are not supported for this game".into()),
                    };
                    let (path, error) = match result {
                        Ok(p) => (Some(p), None),
                        Err(e) => (None, Some(e)),
                    };
                    answer(reply, AgentMessage::PathResult { request_id, path, error });
                }
                Command::CheckRoute { request_id, points } => {
                    let started = Instant::now();
                    let to_world = world_of(st.provider.as_deref());
                    let result = self.with_world(s, st, &cx, |world| {
                        let points: Vec<_> = points.iter().take(MAX_CHECK_POINTS).map(|&p| to_unity(to_world(p))).collect();
                        crate::walk::check_route(world, &points, ROUTE_CHECK_BUDGET)
                    });
                    if let Ok((check, blocks)) = &result {
                        if !blocks.is_empty() {
                            let at: Vec<String> = blocks.iter().map(|b| format!("{:?} at ({:.1}, {:.1}, {:.1})", b.blocker, b.at.x, b.at.y, b.at.z)).collect();
                            let ms = started.elapsed().as_secs_f32() * 1000.0;
                            s.log(LogLevel::Info, format!("route check: {} of {} legs in {ms:.1} ms; blocked: {}", check.checked, points.len().saturating_sub(1), at.join(", ")));
                        }
                    }
                    let (check, error) = split(result.map(|(check, _)| check));
                    answer(reply, AgentMessage::RouteCheckResult { request_id, check, error });
                }
                Command::ProbeGround { request_id, points } => {
                    let camera = unsafe { st.provider.as_mut().and_then(|p| p.camera(&cx)).or_else(|| self.engine.camera()) }.map(|c| to_unity(c.position));
                    let to_world = world_of(st.provider.as_deref());
                    let frame = st.provider.as_deref().and_then(|p| p.map_frame());
                    let result = self.with_world(s, st, &cx, |world| {
                        let points: Vec<_> = points.iter().take(MAX_PROBE_POINTS).map(|&p| to_unity(to_world(p))).collect();
                        let mut found = crate::walk::probe_ground(world, &points, camera);
                        // The heights on the map, where the app asked.
                        if let Some(frame) = frame {
                            found.iter_mut().for_each(|g| g.y = g.y.map(|y| frame.height_to_map(y)));
                        }
                        found
                    });
                    let (points, error) = split(result);
                    answer(reply, AgentMessage::GroundProbeResult { request_id, points, error });
                }
                Command::PlaceInfo { request_id, position } => {
                    let result = match st.provider.as_mut() {
                        Some(p) => unsafe { p.place_info(&cx, position) },
                        None => Err("this game has nothing to say about places".into()),
                    };
                    let (place, error) = split(result);
                    answer(reply, AgentMessage::PlaceInfoResult { request_id, place, error });
                }
                Command::Console { request_id, action } => {
                    let started = Instant::now();
                    let result = match st.provider.as_mut() {
                        Some(p) => unsafe { p.console(&cx, &action) },
                        None => Err("this game has no console".into()),
                    };
                    let ms = started.elapsed().as_secs_f32() * 1000.0;
                    match &result {
                        Err(e) => s.log(LogLevel::Warn, format!("console {action:?} refused: {e}")),
                        Ok(_) => s.log(LogLevel::Info, format!("console {action:?} in {ms:.1} ms")),
                    }
                    let (status, error) = split(result);
                    answer(reply, AgentMessage::ConsoleResult { request_id, status, error });
                }
                Command::CompanionOrders { request_id, companion } => {
                    let result = match st.provider.as_mut() {
                        Some(p) => unsafe { p.companion_orders(&cx, &companion) },
                        None => Err("this game has no companions".into()),
                    };
                    let (orders, error) = split(result);
                    answer(reply, AgentMessage::CompanionOrdersResult { request_id, orders, error });
                }
                Command::CompanionOrder { request_id, companion, order } => {
                    let result = match st.provider.as_mut() {
                        Some(p) => unsafe { p.companion_order(&cx, &companion, &order) },
                        None => Err("this game has no companions".into()),
                    };
                    match &result {
                        Ok(()) => s.log(LogLevel::Info, format!("{companion}: order {order} given")),
                        Err(e) => s.log(LogLevel::Warn, format!("{companion}: order {order} failed: {e}")),
                    }
                    answer(reply, AgentMessage::CompanionOrderResult { request_id, ok: result.is_ok(), error: result.err() });
                }
                Command::SetGamePins(pins) => {
                    if let Some(p) = st.provider.as_mut() {
                        unsafe { p.set_game_pins(&cx, pins) };
                    }
                }
                Command::GamePing { request_id, position } => {
                    let result = match st.provider.as_mut() {
                        Some(p) if position.is_finite() => unsafe { p.game_ping(&cx, position) },
                        Some(_) => Err("invalid destination".into()),
                        None => Err("this game has no pings".into()),
                    };
                    answer(reply, AgentMessage::MapActionResult { request_id, error: result.err() });
                }
                Command::SurveyResource { request_id, world, row } => {
                    let Some(reply) = reply else { continue };
                    if st.survey.is_some() {
                        reply.send(AgentMessage::MapActionResult { request_id, error: Some("Resource tracking is still updating".into()) });
                    } else {
                        st.survey = Some(SurveyJob { request_id, world, row, reply, poll_at: Instant::now() });
                    }
                }
                Command::SetGameWaypoint(position) => {
                    let result = st.provider.as_mut().map_or(Err("this game has no waypoint".to_owned()), |p| unsafe { p.set_game_waypoint(&cx, position) });
                    if let Err(e) = result {
                        s.log(LogLevel::Warn, format!("game waypoint failed: {e}"));
                    }
                }
                Command::SetGameOptions(options) => {
                    if let Some(p) = st.provider.as_mut() {
                        p.set_options(&options);
                    }
                }
                Command::ReadWorldMap { request_id, dir, world, terrain } => {
                    let capture = match st.provider.as_mut() {
                        Some(p) => unsafe { p.read_world_map(&cx, &world, terrain) },
                        None => Err("this game has no world maps".into()),
                    };
                    match capture {
                        Ok(capture) => crate::worldmap::save(capture, dir, move |result| {
                            let (map, error) = split(result);
                            answer(reply, AgentMessage::WorldMapResult { request_id, map, error });
                        }),
                        Err(e) => answer(reply, AgentMessage::WorldMapResult { request_id, map: None, error: Some(e) }),
                    }
                }
                Command::ExportWorld { request_id } => {
                    if st.export.is_some() {
                        answer(reply, AgentMessage::ExportResult { request_id, export: None, error: Some("an export is already running".into()) });
                        continue;
                    }
                    let started = match st.provider.as_mut() {
                        Some(p) => unsafe { p.begin_export(&cx) },
                        None => Err("this game has no export support".into()),
                    };
                    match started {
                        Ok(()) => st.export = Some((request_id, Instant::now(), reply)),
                        Err(e) => answer(reply, AgentMessage::ExportResult { request_id, export: None, error: Some(e) }),
                    }
                }
            }
        }

        if let Some(job) = st.survey.as_mut() {
            if job.reply.session != s.session() {
                st.survey = None;
            } else if Instant::now() >= job.poll_at {
                let result = match st.provider.as_mut() {
                    Some(p) => unsafe { p.survey_resource(&cx, &job.world, job.row.as_deref()) },
                    None => Err("resource tracking is unavailable".into()),
                };
                if matches!(result, Ok(std::task::Poll::Pending)) {
                    job.poll_at = Instant::now() + Duration::from_millis(50);
                } else if let Some(done) = st.survey.take() {
                    done.reply.send(AgentMessage::MapActionResult { request_id: done.request_id, error: result.err() });
                }
            }
        }
        if let Some(p) = st.provider.as_mut() {
            unsafe { p.every_frame(&cx) };
        }
        if st.export.is_some() {
            if let Some(result) = st.provider.as_mut().and_then(|p| unsafe { p.poll_export(&cx) }) {
                let (request_id, started, reply) = st.export.take().expect("an export is running");
                match result {
                    Ok(export) => {
                        s.log(
                            LogLevel::Info,
                            format!("world export: {} entries, {} caves in {:.1} s", export.entries.len(), export.caves.len(), started.elapsed().as_secs_f32()),
                        );
                        answer(reply, AgentMessage::ExportResult { request_id, export: Some(export), error: None });
                    }
                    Err(e) => answer(reply, AgentMessage::ExportResult { request_id, export: None, error: Some(e) }),
                }
            }
        }

        if let Some(p) = st.provider.as_mut() {
            for note in p.take_notes() {
                s.log(LogLevel::Info, note);
            }
        }

        if !s.connected.load(Ordering::Relaxed) {
            if std::mem::take(&mut st.app_here) {
                crate::focus::set_typing(false);
                if let Some(p) = st.provider.as_mut() {
                    unsafe { p.app_left(&cx) };
                }
            }
            return;
        }
        st.app_here = true;

        // Hotkeys: only while the game window has focus and isn't capturing text. While it
        // is, the map key isn't kept from the game either: it's a letter the player types.
        let typing = st.provider.as_mut().is_some_and(|p| unsafe { p.input_blocked(&cx) });
        crate::focus::set_typing(typing);
        let blocked = typing || !game_has_focus();
        if blocked {
            st.hotkeys.suppress();
            // Clear the "pressed since last check" bits, so typing the hotkey in another
            // app doesn't fire it when the game gets focus back.
            for vk in st.hotkeys.keys() {
                unsafe { GetAsyncKeyState(vk as i32) };
            }
        } else {
            let key = |vk: u16| {
                let s = unsafe { GetAsyncKeyState(vk as i32) } as u16;
                KeyState { down: s & 0x8000 != 0, tapped: s & 0x0001 != 0 }
            };
            for action in st.hotkeys.poll(key) {
                match action {
                    HotkeyAction::ToggleMap => s.toggle_map(),
                    _ => s.send(AgentMessage::HotkeyPressed { action }),
                }
            }
        }

        // World snapshot, rate-limited. With the last one still waiting, the app is slow to
        // read: a newer one is taken once it has caught up.
        let Some(provider) = st.provider.as_mut() else { return };
        // Not due when the tick began, or the app was still reading the last one.
        if !asked || s.sample_waiting.load(Ordering::SeqCst) {
            return;
        }
        let now = Instant::now();
        let Some(sampled) = next_sample(st.last_sample_at, now, st.min_interval) else { return };
        st.last_sample_at = Some(sampled);
        // Taken once per connection, before the provider is read: what it drops on
        // reconnecting is read again for this snapshot.
        if s.resend.swap(false, Ordering::SeqCst) {
            provider.reconnected();
        }
        // The connection this sample is for, read after the flag: an app connecting right
        // now is either this one, or gets its own sample next.
        let session = s.session();
        let mut sample = unsafe { provider.snapshot(&cx, st.frame) };
        if let Some(local) = sample.live.local.as_mut() {
            local.camera = unsafe { provider.camera(&cx).or_else(|| self.engine.camera()) };
            if let Some(frame) = provider.map_frame() {
                local.camera = local.camera.map(|c| frame.camera_to_map(c));
            }
        }
        st.last_local = sample.live.local.as_ref().filter(|l| l.position.is_finite()).map(|l| (l.position, l.layer));
        let in_world = sample.live.world.is_some();
        // What's around the player, after the sample that says which world it's in: the app
        // files it under the world it last heard of. With room for it kept first, since the
        // provider counts an area as told once it has been read.
        if s.send_sample(session, sample) && in_world {
            if let Ok(room) = s.outbox.try_reserve() {
                if let Some(zone) = unsafe { provider.next_zone_pins(&cx) } {
                    room.send(Outgoing { session, content: Content::Message(AgentMessage::ZonePins(zone)) });
                }
            }
        }
    }
}

/// Where a position on the app's map is in the game's world (see `Provider::map_frame`).
fn world_of<E: Engine>(provider: Option<&dyn Provider<E>>) -> impl Fn(Vec3) -> Vec3 {
    let frame = provider.and_then(|p| p.map_frame());
    move |p| frame.map_or(p, |f| f.to_world(p))
}

/// Whether a sample of the world would be taken now.
fn sample_due<E: Engine>(st: &MainState<E>, s: &Shared) -> bool {
    st.provider.is_some() && !s.sample_waiting.load(Ordering::SeqCst) && next_sample(st.last_sample_at, Instant::now(), st.min_interval).is_some()
}

/// When the sample taken at `now` counts as taken, if one is due `interval` after the `last`.
///
/// Frames don't land on the interval: at 60 frames a second and 30 samples, every other
/// frame is a hair early or late. Measured from the last sample, half of them would wait a
/// third frame and the player's arrow would move in uneven steps. So a sample is due a
/// quarter of an interval early, and the next is counted from when this one was due, which
/// keeps the average rate at what was asked for.
fn next_sample(last: Option<Instant>, now: Instant, interval: Duration) -> Option<Instant> {
    let Some(last) = last else { return Some(now) };
    let due = last + interval;
    if now + interval / 4 < due {
        return None;
    }
    // After a long gap (a loading screen), from now: no burst of samples to catch up.
    Some(if now > due + interval { now } else { due })
}

fn game_has_focus() -> bool {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() {
            return false;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        pid == GetCurrentProcessId()
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::Arc;

    use game_maps_protocol::{CameraView, GameWorld, LocalPlayer, PathInfo, WorldKind, WorldSnapshot, ZonePins};

    use super::*;

    #[test]
    fn samples_keep_an_even_pace_at_any_frame_rate() {
        let interval = interval_for(30);
        let start = Instant::now();
        // Frames at 60, 120 and 144 a second, with the timer a little off either way.
        for (frame, samples_per_second) in [(16_667, 30), (8_333, 30), (6_944, 29)] {
            let mut last = None;
            let mut taken = Vec::new();
            for i in 0..600u64 {
                let jitter = if i % 2 == 0 { 40 } else { 0 };
                let now = start + Duration::from_micros(i * frame + jitter);
                if let Some(at) = next_sample(last, now, interval) {
                    last = Some(at);
                    taken.push(i);
                }
            }
            let gaps: Vec<u64> = taken.windows(2).map(|w| w[1] - w[0]).collect();
            let (min, max) = (gaps.iter().min().unwrap(), gaps.iter().max().unwrap());
            assert!(max - min <= 1, "uneven at {frame} µs a frame: {min} to {max} frames apart");
            let seconds = (600 * frame) as f64 / 1e6;
            let rate = taken.len() as f64 / seconds;
            assert!((rate - samples_per_second as f64).abs() < 1.5, "{rate} samples a second at {frame} µs a frame");
        }
    }

    #[test]
    fn a_long_gap_is_not_made_up_for() {
        let interval = interval_for(30);
        let start = Instant::now();
        let later = start + Duration::from_secs(5);
        assert_eq!(next_sample(Some(start), later, interval), Some(later));
        assert_eq!(next_sample(Some(later), later + interval / 2, interval), None);
        assert_eq!(next_sample(None, start, interval), Some(start));
    }

    /// An engine with nothing in it: the agent's own bookkeeping is what's tested.
    struct NoEngine(Arc<Mutex<Seen>>);

    impl Engine for NoEngine {
        type Cx<'a> = ();
        type Solid = ();

        fn cx(&self) {}

        fn frame_count(&self) -> Option<i64> {
            None
        }

        unsafe fn answers(&self) -> bool {
            let mut seen = self.0.lock().unwrap();
            seen.asked += 1;
            !seen.unresponsive
        }

        unsafe fn camera(&self) -> Option<CameraView> {
            None
        }

        unsafe fn find_path(_cx: &(), _from: Vec3, _to: Vec3) -> Result<PathInfo, String> {
            Err("no navigation".into())
        }

        unsafe fn default_solid(_cx: &()) -> Result<(), String> {
            Ok(())
        }

        unsafe fn with_world<T>(&self, _solid: (), _f: &mut dyn FnMut(&dyn World) -> T) -> Result<T, String> {
            Err("no physics".into())
        }
    }

    /// What the game was asked to do, and whether it answers.
    #[derive(Default)]
    pub struct Seen {
        unresponsive: bool,
        /// How many ticks asked whether the game answers, and the provider's work carried
        /// on over frames.
        asked: u32,
        carrying_on: bool,
        frames_worked: u32,
        pub teleports: u32,
        survey_polls: u32,
        reconnects: u32,
        zones_read: u32,
    }

    struct Game(Arc<Mutex<Seen>>);

    impl Provider<NoEngine> for Game {
        fn game_id(&self) -> &'static str {
            "test"
        }

        fn capabilities(&self) -> Capabilities {
            Capabilities::default()
        }

        fn take_notes(&mut self) -> Vec<String> {
            Vec::new()
        }

        fn reconnected(&mut self) {
            self.0.lock().unwrap().reconnects += 1;
        }

        fn carrying_on(&self) -> bool {
            self.0.lock().unwrap().carrying_on
        }

        unsafe fn every_frame(&mut self, _cx: &()) {
            self.0.lock().unwrap().frames_worked += 1;
        }

        unsafe fn snapshot(&mut self, _cx: &(), frame: u64) -> Sample {
            let live = WorldSnapshot {
                frame,
                local: Some(LocalPlayer { position: Vec3::new(1.0, 2.0, 3.0), forward: None, layer: WorldLayer::Surface, camera: None, color: None, character: None, scene: None }),
                world: Some(GameWorld { id: "world-1".into(), name: None, kind: WorldKind::SinglePlayer }),
                ..Default::default()
            };
            Sample { live, ..Default::default() }
        }

        unsafe fn teleport(&mut self, _cx: &(), _target: &TeleportTarget) -> Result<Option<game_maps_protocol::TeleportNote>, String> {
            self.0.lock().unwrap().teleports += 1;
            Ok(None)
        }

        unsafe fn survey_resource(&mut self, _cx: &(), world: &str, row: Option<&str>) -> Result<std::task::Poll<()>, String> {
            assert_eq!(world, "world-1");
            assert_eq!(row, Some("Sap"));
            let mut seen = self.0.lock().unwrap();
            seen.survey_polls += 1;
            Ok(if seen.survey_polls == 1 { std::task::Poll::Pending } else { std::task::Poll::Ready(()) })
        }

        unsafe fn next_zone_pins(&mut self, _cx: &()) -> Option<ZonePins> {
            self.0.lock().unwrap().zones_read += 1;
            Some(ZonePins { x: 0, y: 0, pins: Vec::new() })
        }
    }

    /// An agent whose outbox holds `room` messages, with an app connected.
    pub fn connected(room: usize) -> (Shared, mpsc::Receiver<Outgoing>, Arc<Mutex<Seen>>) {
        let (tx, rx) = mpsc::channel(room);
        let seen = Arc::new(Mutex::new(Seen::default()));
        let shared = Shared::new(NoEngine(seen.clone()), Some(Box::new(Game(seen.clone()))), tx);
        shared.set_connected(true);
        (shared, rx, seen)
    }

    fn teleport(request_id: u32) -> Command {
        Command::Teleport { request_id, target: TeleportTarget::Position { position: Vec3::ZERO, snap_to_ground: false, layer: WorldLayer::Surface, scene: None } }
    }

    /// Everything in the outbox for the app there is, as the pipe takes it.
    fn drain(shared: &Shared, outbox: &mut mpsc::Receiver<Outgoing>) -> Vec<Content> {
        std::iter::from_fn(|| outbox.try_recv().ok()).filter_map(|out| shared.taken(out)).collect()
    }

    /// A tick that's due another sample of the world.
    fn tick_with_sample(shared: &Shared) {
        std::thread::sleep(interval_for(DEFAULT_MAX_HZ) + Duration::from_millis(5));
        shared.tick();
    }

    #[test]
    fn survey_reply_waits_for_the_game_and_is_scoped_to_the_connection() {
        for disconnect in [false, true] {
            let (shared, mut outbox, seen) = connected(16);
            shared.push_command(Command::SurveyResource { request_id: 9, world: "world-1".into(), row: Some("Sap".into()) });
            shared.tick();
            let replied = |m: &Content| matches!(m, Content::Message(AgentMessage::MapActionResult { request_id: 9, error: None }));
            assert!(!drain(&shared, &mut outbox).iter().any(replied));
            assert_eq!(seen.lock().unwrap().survey_polls, 1);
            if disconnect {
                shared.set_connected(false);
                shared.set_connected(true);
            }
            std::thread::sleep(Duration::from_millis(65));
            shared.tick();
            assert_eq!(drain(&shared, &mut outbox).iter().any(replied), !disconnect);
            assert_eq!(seen.lock().unwrap().survey_polls, if disconnect { 1 } else { 2 });
        }
    }

    #[test]
    fn the_game_is_left_alone_while_no_app_is_there() {
        let (shared, _outbox, seen) = connected(16);
        shared.tick();
        shared.set_connected(false);
        // The tick the app is found gone still tells the provider.
        shared.tick();
        let asked = seen.lock().unwrap().asked;
        shared.tick();
        shared.tick();
        assert_eq!(seen.lock().unwrap().asked, asked);

        // A teleport still landing is seen through.
        seen.lock().unwrap().carrying_on = true;
        let worked = seen.lock().unwrap().frames_worked;
        shared.tick();
        assert_eq!(seen.lock().unwrap().asked, asked + 1);
        assert_eq!(seen.lock().unwrap().frames_worked, worked + 1);
    }

    #[test]
    fn ticks_with_nothing_to_read_leave_the_game_alone() {
        let (shared, _outbox, seen) = connected(16);
        shared.tick();
        let (asked, worked) = { let s = seen.lock().unwrap(); (s.asked, s.frames_worked) };
        // No sample due yet, nothing asked for.
        shared.tick();
        assert_eq!(seen.lock().unwrap().asked, asked);
        assert_eq!(seen.lock().unwrap().frames_worked, worked + 1);

        shared.push_command(teleport(1));
        shared.tick();
        assert_eq!(seen.lock().unwrap().asked, asked + 1);
        assert_eq!(seen.lock().unwrap().teleports, 1);
    }

    #[test]
    fn a_request_that_cannot_be_answered_is_not_carried_out() {
        let (shared, mut outbox, seen) = connected(1);
        shared.log(LogLevel::Info, "fills the outbox");
        shared.push_command(teleport(1));
        shared.tick();
        assert_eq!(seen.lock().unwrap().teleports, 0);

        drain(&shared, &mut outbox);
        shared.push_command(teleport(2));
        shared.tick();
        assert_eq!(seen.lock().unwrap().teleports, 1);
        assert!(drain(&shared, &mut outbox).iter().any(|m| matches!(m, Content::Message(AgentMessage::TeleportResult { request_id: 2, ok: true, .. }))));
    }

    #[test]
    fn a_game_that_does_not_answer_is_asked_again_later() {
        let (shared, mut outbox, seen) = connected(16);
        seen.lock().unwrap().unresponsive = true;
        shared.push_command(teleport(1));
        tick_with_sample(&shared);
        assert_eq!(seen.lock().unwrap().teleports, 0);
        assert!(drain(&shared, &mut outbox).is_empty());

        seen.lock().unwrap().unresponsive = false;
        tick_with_sample(&shared);
        assert_eq!(seen.lock().unwrap().teleports, 1);
        assert!(!drain(&shared, &mut outbox).is_empty());
    }

    #[test]
    fn what_a_connection_asked_for_dies_with_it() {
        let (shared, mut outbox, seen) = connected(8);
        shared.push_command(teleport(1));
        shared.set_connected(false);
        shared.set_connected(true);
        shared.tick();
        assert_eq!(seen.lock().unwrap().teleports, 0);

        // An answer already on its way isn't for the app that connects next.
        shared.push_command(teleport(1));
        shared.tick();
        shared.set_connected(false);
        shared.set_connected(true);
        assert_eq!(seen.lock().unwrap().teleports, 1);
        assert_eq!(drain(&shared, &mut outbox).len(), 0);
    }

    #[test]
    fn a_sample_is_tried_until_it_is_on_its_way() {
        let (shared, mut outbox, seen) = connected(1);
        shared.log(LogLevel::Info, "fills the outbox");
        shared.tick();
        assert!(!drain(&shared, &mut outbox).iter().any(|m| matches!(m, Content::Sample(_))));
        // Nothing about the world before the app knows which world it is.
        assert_eq!(seen.lock().unwrap().zones_read, 0);

        tick_with_sample(&shared);
        assert!(drain(&shared, &mut outbox).iter().any(|m| matches!(m, Content::Sample(_))));
        // The provider heard of the app connecting once, not with every try.
        assert_eq!(seen.lock().unwrap().reconnects, 1);
    }

    #[test]
    fn samples_do_not_pile_up_for_an_app_that_is_not_reading() {
        let (shared, mut outbox, _) = connected(64);
        let samples = |contents: Vec<Content>| contents.iter().filter(|c| matches!(c, Content::Sample(_))).count();
        for _ in 0..3 {
            tick_with_sample(&shared);
        }
        assert_eq!(samples(drain(&shared, &mut outbox)), 1);
        tick_with_sample(&shared);
        assert_eq!(samples(drain(&shared, &mut outbox)), 1);

        // One left for an app that has gone doesn't hold up the next app's.
        tick_with_sample(&shared);
        shared.set_connected(false);
        shared.set_connected(true);
        assert_eq!(samples(drain(&shared, &mut outbox)), 0);
        tick_with_sample(&shared);
        assert_eq!(samples(drain(&shared, &mut outbox)), 1);
    }

    #[test]
    fn an_area_is_only_read_with_room_to_send_it() {
        let (shared, mut outbox, seen) = connected(1);
        // The sample takes the only place in the outbox.
        shared.tick();
        assert!(matches!(drain(&shared, &mut outbox).as_slice(), [Content::Sample(_)]));
        assert_eq!(seen.lock().unwrap().zones_read, 0);

        let (shared, mut outbox, seen) = connected(2);
        shared.tick();
        assert_eq!(seen.lock().unwrap().zones_read, 1);
        assert!(matches!(drain(&shared, &mut outbox).as_slice(), [Content::Sample(_), Content::Message(AgentMessage::ZonePins(_))]));
    }
}
