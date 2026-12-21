//! Enshrouded (Keen Games' Holistic engine).
//!
//! Everything is read on the client side, so it works the same in single player, hosting
//! and joined to someone else's server: the client's own ECS world has the players and
//! the camera in every mode. Reads happen at the entry of reflected client systems (see
//! `crate::keen`); see `docs/games/enshrouded.md`.
//!
//! - `player_ui`: its query has every player's `RenderTransform`, and its own local player
//!   check says which row is the local player.
//! - `player_camera_transform`: the camera's world transform is the resource it copies
//!   whole.
//! - `replicate_map_markers_for_ui`: the map's markers (`markers`), for the fast travel
//!   destinations.
//! - `client_update_daytime`: the time of day, from the client's clock it passes on.
//! - Offline and hosting, the server's own systems too (`server`): every player's waypoint
//!   and pings, and the fast travel to adjust for an exact teleport.
//!
//! Waypoints, pings and fast travel are requests to the server, made the way the game's map
//! makes them (`input`). A teleport is fast travel to the destination nearest the spot, and
//! where the server is here and the spot has a height, to the spot itself.
//!
//! Which world is loaded: the client's simulation tick (`RenderTransform`'s newest
//! interpolation tick) counts on through fast travel, death and a pause, and starts again
//! from zero in a world just loaded. A tick lower than the last one seen is a new world;
//! what was read from the old one goes.

mod input;
mod markers;
mod saves;
mod server;

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use game_maps_protocol::{Capabilities, Environment, GameWorld, LocalPlayer, Marker, MarkerKind, MovePlayers, MultiplayerSession, RemotePlayer, TeleportNote, TeleportTarget, WorldKind, WorldLayer};
use keen_runtime::{mem, Keen, QueryView};

use super::Provider;
use crate::keen::{rotate, to_proto, Camera, KeenCx, KeenEngine, FRESH};
use crate::sample::Sample;
use crate::steam::{Lobby, Steam};
use input::{InputLayout, Request, Requests, Written};
use markers::MapMarkers;
use server::Server;

const PLAYERS: &str = "player_ui";
/// Icons of the server's waypoints and pings: the app's, as for Valheim's pings, so the app
/// knows its own pings when they come back.
const WAYPOINT_ICON: &str = "builtin:flag";
const PING_ICON: &str = "builtin:radio";
const CAMERA: &str = "player_camera_transform";
/// How often the Steam session is looked at.
const SESSION_EVERY: Duration = Duration::from_secs(1);
/// How often Steam is looked for again while the game hasn't started it.
const STEAM_EVERY: Duration = Duration::from_secs(5);
/// How often the save folder is looked at for the loaded world's save.
const SAVE_LOOK_EVERY: Duration = Duration::from_secs(5);
/// The server takes every fast travel request but ignores one asked for within about 10 s of
/// the last (5 s and 10 s after were ignored, 13 s after was taken), and once ignored one
/// six minutes after; nothing readable says so. So the agent watches for the player to
/// arrive, and asks again this often until then.
const TRAVEL_AGAIN: Duration = Duration::from_secs(6);
/// A fast travel the player hasn't arrived from after this long is given up.
const TRAVEL_GIVE_UP: Duration = Duration::from_secs(30);
/// Within this of the destination (or the exact spot) the player has arrived, in metres.
const ARRIVED_METRES: f64 = 50.0;
/// Room for the players `player_ui` sees, kept so its callback doesn't allocate.
const PLAYER_ROOM: usize = 16;

/// A position and a rotation, as the game keeps them.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Pose {
    position: [i64; 3],
    orientation: [f32; 4],
}

impl Pose {
    /// The pose, if `orientation` is a rotation.
    fn checked(position: [i64; 3], orientation: [f32; 4]) -> Option<Self> {
        let norm: f32 = orientation.iter().map(|v| v * v).sum();
        ((norm - 1.0).abs() < 0.05).then_some(Self { position, orientation })
    }
}

/// Where a `keen::WorldPosition` and the `keen::Quaternion` with it sit in a struct.
#[derive(Debug, Clone, Copy)]
struct PoseFields {
    position: usize,
    orientation: usize,
}

impl PoseFields {
    /// The fields `position` and `orientation` of `ty`, `base` bytes into what's read.
    fn of(keen: &Keen, ty: &str, position: &str, orientation: &str, base: usize) -> Result<Self, String> {
        let p = keen.field(ty, position, Some("keen::WorldPosition")).map_err(|e| e.to_string())?;
        let o = keen.field(ty, orientation, Some("keen::Quaternion")).map_err(|e| e.to_string())?;
        // Read as [i64; 3] and [f32; 4]: x, y, z and x, y, z, w in that order.
        let xyz: Result<Vec<usize>, String> = ["x", "y", "z"].iter().map(|f| keen.field("keen::WorldPosition", f, Some("keen::sint64")).map_err(|e| e.to_string())).collect();
        let xyzw: Result<Vec<usize>, String> = ["x", "y", "z", "w"].iter().map(|f| keen.field("keen::Quaternion", f, Some("keen::float32")).map_err(|e| e.to_string())).collect();
        if xyz? != [0, 8, 16] || xyzw? != [0, 4, 8, 12] {
            return Err("WorldPosition or Quaternion changed layout".into());
        }
        Ok(Self { position: base + p, orientation: base + o })
    }

    /// The `keen::WorldTransform` fields of a struct that starts with one.
    fn transform(keen: &Keen) -> Result<Self, String> {
        Self::of(keen, "keen::WorldTransform", "position", "orientation", 0)
    }

    /// Reads the pose at `at`.
    fn read(&self, at: usize) -> Option<Pose> {
        Pose::checked(mem::try_read(at + self.position)?, mem::try_read(at + self.orientation)?)
    }

    /// Reads the pose in component `column` of `row`.
    fn read_row(&self, view: &QueryView, row: usize, column: usize) -> Option<Pose> {
        Pose::checked(view.read(row, column, self.position)?, view.read(row, column, self.orientation)?)
    }
}

/// Where the camera's vertical field of view is in the local player's `ClientPlayerInput`
/// (`data.camera.fovY`, radians): the camera the client sends the server.
fn fov_field(keen: &Keen) -> Result<usize, String> {
    let f = |ty: &str, field: &str, want: &str| keen.field(ty, field, Some(want)).map_err(|e| e.to_string());
    Ok(f("keen::ecs::ClientPlayerInput", "data", "keen::ecs::ClientPlayerInputData")?
        + f("keen::ecs::ClientPlayerInputData", "camera", "keen::ecs::ClientCamera")?
        + f("keen::ecs::ClientCamera", "fovY", "keen::float32")?)
}

/// What `player_ui` saw. The system may be entered several times a frame with part of its
/// rows each time, so players are updated in place, each with when it was last seen.
#[derive(Debug, Default, Clone)]
struct Players {
    /// The local player, its simulation tick, and when it was seen.
    local: Option<(u32, Pose, u32, Instant)>,
    /// The local player's health is 0: dying or dead.
    dying: bool,
    others: Vec<(u32, Pose, Instant)>,
    /// Tells a world loaded anew from the same world going on, as the system sees the
    /// local player: in the system, so an app connecting later doesn't look like time away.
    session: Session,
    /// Worlds loaded since the agent started (counted up by `session`).
    worlds: u32,
}

impl Players {
    fn with_room() -> Self {
        Self { local: None, dying: false, others: Vec::with_capacity(PLAYER_ROOM), session: Session::default(), worlds: 0 }
    }

    /// Notes `entity` at `pose`; the local player with its simulation tick `tick`.
    fn saw(&mut self, entity: u32, pose: Pose, local: Option<u32>, now: Instant) {
        if let Some(tick) = local {
            if self.session.saw(tick, now) {
                self.worlds += 1;
                // The players of the world before aren't in this one.
                self.others.clear();
            }
            self.local = Some((entity, pose, tick, now));
            return;
        }
        match self.others.iter().position(|(e, _, _)| *e == entity) {
            Some(i) => self.others[i] = (entity, pose, now),
            None => {
                // Players who left give up their place: entities come and go for as long as
                // the game runs, and the room (kept, so nothing allocates here) isn't for
                // everyone ever seen.
                if self.others.len() >= PLAYER_ROOM {
                    self.others.retain(|(_, _, at)| now.saturating_duration_since(*at) <= FRESH);
                }
                if self.others.len() < PLAYER_ROOM {
                    self.others.push((entity, pose, now));
                }
            }
        }
    }

    /// The players seen within [`FRESH`], or `None` while the local player isn't.
    fn fresh(&self) -> Option<Self> {
        let local = self.local.filter(|(_, _, _, at)| at.elapsed() <= FRESH)?;
        Some(Self { local: Some(local), dying: self.dying, others: self.others.iter().filter(|(_, _, at)| at.elapsed() <= FRESH).copied().collect(), session: Session::default(), worlds: self.worlds })
    }
}

/// What the systems read, for the tick to pick up.
struct Reads {
    players: Mutex<Players>,
    /// The camera's vertical field of view, radians (as `f32` bits; 0 for none), as the
    /// client sends it.
    fov_y: AtomicU32,
    notes: Mutex<Vec<String>>,
    camera: Arc<Mutex<Option<Camera>>>,
    /// The time of day (nanoseconds since midnight) as the client's clock last had it, and
    /// when that was.
    clock: Mutex<Option<(i64, Instant)>>,
}

impl Reads {
    fn note(&self, note: String) {
        if let Ok(mut n) = self.notes.lock() {
            n.push(note);
        }
    }

    /// Notes `note` the first time `once` is passed: a lookup that failed, once a process.
    fn note_once(&self, once: &AtomicBool, note: impl FnOnce() -> String) {
        if !once.swap(true, Ordering::Relaxed) {
            self.note(note());
        }
    }
}

/// Tells a newly loaded world from the one before by the client's simulation tick.
#[derive(Debug, Default, Clone)]
struct Session {
    /// The tick the local player was last seen at, and when.
    last: Option<(u32, Instant)>,
}

/// The simulation's ticks a second (measured: 59.96 to 60.15 over 10 s).
const TICKS_PER_SECOND: f64 = 60.0;
/// Slack on how far the tick can run in a time: a quarter more, and a second's worth.
const TICK_SLACK: f64 = 1.25;
/// The tick going back by no more than this is the same world: two calls of the system that
/// came in the other order, or a joined client put right by its host.
const TICK_BACK: u32 = 30;

impl Session {
    /// The local player was seen at simulation tick `tick`, at `now`: whether that's a new
    /// world. Only what can't be the same world counts: the tick going back by more than
    /// [`TICK_BACK`] (a world loaded in the place of the last starts again near zero), or
    /// moving on further than the simulation can run in the time since it was last seen. A tick that stood still (an
    /// offline pause) or ran on at its rate (a host's or a joined client's menus and loading
    /// screens, where the game doesn't stop) is the same world.
    fn saw(&mut self, tick: u32, now: Instant) -> bool {
        let new = self.last.is_some_and(|(last, at)| {
            let most = now.duration_since(at).as_secs_f64() * TICKS_PER_SECOND * TICK_SLACK + TICKS_PER_SECOND;
            last.saturating_sub(tick) > TICK_BACK || f64::from(tick.saturating_sub(last)) > most
        });
        // The furthest it got, so small steps back don't add up to a large one unnoticed.
        let furthest = self.last.filter(|_| !new).map_or(tick, |(last, _)| last.max(tick));
        self.last = Some((furthest, now));
        new
    }
}

pub struct Enshrouded {
    reads: Arc<Reads>,
    live: bool,
    /// Requests to the server (waypoint, pings, fast travel), when the builder was found.
    requests: Option<Arc<Requests>>,
    /// The map's markers, when its marker list reads.
    markers: Option<Arc<MapMarkers>>,
    /// The server's systems, when they read (they only run here offline and hosting).
    server: Option<Arc<Server>>,
    /// The server's `teleport` system is watched: exact teleports can be placed.
    exact: bool,
    /// The fast travel the player hasn't arrived from yet.
    journey: Option<Journey>,
    steam: Option<Steam>,
    /// When Steam was last looked for, while it's missing.
    steam_looked: Option<Instant>,
    /// The Steam lobby when last looked at, and when that was.
    lobby: Option<(Instant, Option<Lobby>)>,
    player_name: Option<String>,
    /// Worlds loaded as of the last snapshot (`Players::worlds`).
    worlds: u32,
    /// Which of the player's own worlds is loaded (see `saves`).
    own_world: OwnWorld,
    /// The folder of the player's saves, once found: it's the same as long as the game runs.
    save_folder: Option<std::path::PathBuf>,
    /// The discovered places, the markers made in play and the grave, as of the marker pass
    /// numbered first.
    visited: (u64, Arc<[game_maps_protocol::Vec3]>),
    made: (Arc<[Marker]>, Option<game_maps_protocol::Vec3>),
}

/// A fast travel on its way: asked again until the player arrives.
#[derive(Debug, Clone, Copy)]
struct Journey {
    destination: markers::Destination,
    /// The exact spot, when the server places the player there.
    to: Option<[i64; 3]>,
    started: Instant,
    asked: Instant,
}

impl Journey {
    fn arrived(&self, here: [i64; 3]) -> bool {
        markers::ground_distance(here, self.destination.position) < ARRIVED_METRES || self.to.is_some_and(|to| markers::ground_distance(here, to) < ARRIVED_METRES)
    }
}

/// What's known of the loaded world when it's the player's own.
#[derive(Default)]
struct OwnWorld {
    /// When the player was first seen in it.
    entered: Option<std::time::SystemTime>,
    /// Its save, once the game has written it.
    save: Option<saves::Save>,
    /// When the save folder was last looked at.
    looked: Option<Instant>,
    /// Worlds entered so far, for unsaved ids that don't repeat.
    count: u32,
}

impl Enshrouded {
    pub fn detect(engine: &KeenEngine) -> Option<Self> {
        // Enshrouded's own systems and types, which another Keen game wouldn't have.
        engine.keen.system(PLAYERS).ok()?;
        engine.keen.type_info("keen::ecs::PlayerWaypoint").ok()?;
        let reads = Arc::new(Reads {
            players: Mutex::new(Players::with_room()),
            fov_y: AtomicU32::new(0),
            notes: Mutex::new(Vec::new()),
            camera: engine.camera.clone(),
            clock: Mutex::new(None),
        });
        let mut provider = Self {
            reads,
            live: false,
            requests: None,
            markers: None,
            server: None,
            exact: false,
            journey: None,
            steam: None,
            steam_looked: None,
            lobby: None,
            player_name: None,
            worlds: 0,
            own_world: OwnWorld::default(),
            save_folder: None,
            visited: (0, Arc::default()),
            made: (Arc::default(), None),
        };
        if provider.steam().is_none() {
            provider.reads.note("Steam isn't started yet: no multiplayer session until it is".into());
        }
        match provider.watch_players(engine) {
            Ok(()) => provider.live = true,
            Err(e) => provider.reads.note(format!("live location unavailable: {e}")),
        }
        match provider.watch_input(engine) {
            Ok(requests) => provider.requests = Some(requests),
            Err(e) => provider.reads.note(format!("waypoints, pings and fast travel unavailable: {e}")),
        }
        match provider.watch_markers(engine) {
            Ok(m) => provider.markers = Some(m),
            Err(e) => provider.reads.note(format!("the map's markers unavailable (no teleport): {e}")),
        }
        match provider.watch_server(engine) {
            Ok((server, exact)) => {
                provider.server = Some(server);
                provider.exact = exact;
            }
            Err(e) => provider.reads.note(format!("the server's waypoints and pings unavailable: {e}")),
        }
        if let Err(e) = provider.watch_camera(engine) {
            provider.reads.note(format!("the camera is unavailable (no waypoints drawn over the game): {e}"));
        }
        if let Err(e) = provider.watch_clock(engine) {
            provider.reads.note(format!("the time of day is unavailable: {e}"));
        }
        Some(provider)
    }

    /// The time of day, from the client's clock as `client_update_daytime` passes it on.
    fn watch_clock(&self, engine: &KeenEngine) -> Result<(), String> {
        let daytime = engine.keen.daytime().map_err(|e| e.to_string())?;
        let reads = self.reads.clone();
        let callback = move |call: crate::hook::Call| {
            // SAFETY: inside the system, with its own context.
            let Some(time) = (unsafe { daytime.time_of_day(call.first) }) else { return };
            if let Ok(mut clock) = reads.clock.try_lock() {
                *clock = Some((time, Instant::now()));
            }
        };
        crate::hook::install_callback(daytime.entry, Box::new(callback))
    }

    /// The time of day, while the clock runs.
    fn environment(&self) -> Option<Environment> {
        let (nanos, at) = (*self.reads.clock.lock().ok()?)?;
        let minutes = (at.elapsed() <= FRESH).then_some(nanos / 60_000_000_000)?;
        // Under a day: `Daytime::time_of_day` checks.
        Some(Environment { day: None, hour: (minutes / 60) as u8, minute: (minutes % 60) as u8, season: None, weather: None, wind: None })
    }

    fn watch_players(&self, engine: &KeenEngine) -> Result<(), String> {
        let keen = &engine.keen;
        let query = Arc::new(keen.query(PLAYERS).map_err(|e| e.to_string())?);
        if !query.has_local_player() {
            return Err(format!("{PLAYERS}: its local player check wasn't found"));
        }
        let transform = keen.field("keen::ecs::RenderTransform", "transform", Some("keen::WorldTransform")).map_err(|e| e.to_string())?;
        let tick = keen.field("keen::ecs::RenderTransform", "interpolationNewestTick", Some("keen::uint32")).map_err(|e| e.to_string())?;
        let body = PoseFields::of(keen, "keen::WorldTransform", "position", "orientation", transform)?;
        let column = query.index("RenderTransform").ok_or_else(|| format!("{PLAYERS} doesn't read RenderTransform"))?;
        let input = query.index("ClientPlayerInput").zip(fov_field(keen).map_err(|e| self.reads.note(format!("the camera's field of view is unavailable: {e}"))).ok());
        let health = query
            .index("NetworkPlayerAttributes")
            .ok_or_else(|| format!("{PLAYERS} doesn't read NetworkPlayerAttributes"))
            .and_then(|column| Ok((column, keen.field("keen::ecs::NetworkPlayerAttributes", "health", Some("keen::uint16")).map_err(|e| e.to_string())?)))
            .map_err(|e| self.reads.note(format!("dying is unavailable: {e}")))
            .ok();
        let reads = self.reads.clone();
        let (seen_once, unreadable) = (AtomicBool::new(false), AtomicBool::new(false));
        engine.watch(query, move |q, ctx| {
            // SAFETY: inside the system, with its own context.
            let Some(view) = (unsafe { q.view(ctx) }) else {
                reads.note_once(&unreadable, || format!("{PLAYERS}: its query doesn't read as expected; live location off"));
                return;
            };
            reads.note_once(&seen_once, || format!("{PLAYERS}: {}", view.describe()));
            let local = view.local_row();
            if let Ok(mut p) = reads.players.try_lock() {
                // The time is taken with the lock held: the system can be entered on several
                // threads at once, and a time from before another's would go backwards.
                let now = Instant::now();
                for row in 0..view.rows() {
                    let (Some(entity), Some(pose)) = (view.entity(row), body.read_row(&view, row, column)) else { continue };
                    let is_local = Some(row) == local;
                    let local_tick = if is_local { view.read::<u32>(row, column, tick) } else { None };
                    if is_local && local_tick.is_none() {
                        continue;
                    }
                    p.saw(entity, pose, local_tick, now);
                }
                if let Some(h) = health.zip(local).and_then(|((column, at), row)| view.read::<u16>(row, column, at)) {
                    p.dying = h == 0;
                }
            }
            let (Some((column, fov_y)), Some(row)) = (input, local) else { return };
            if let Some(fov) = view.read::<f32>(row, column, fov_y).filter(|v| *v > 0.1 && *v < 3.0) {
                reads.fov_y.store(fov.to_bits(), Ordering::Relaxed);
            }
        })
    }

    fn watch_input(&self, engine: &KeenEngine) -> Result<Arc<Requests>, String> {
        let layout = InputLayout::resolve(&engine.keen)?;
        let builder = engine.keen.input_builder().map_err(|e| e.to_string())?;
        let requests = Arc::new(Requests::new());
        let players = self.reads.clone();
        let in_world = move || players.players.try_lock().ok().and_then(|p| p.local).is_some_and(|(_, _, _, at)| at.elapsed() <= FRESH);
        input::watch(builder, layout, requests.clone(), in_world)?;
        Ok(requests)
    }

    fn watch_markers(&self, engine: &KeenEngine) -> Result<Arc<MapMarkers>, String> {
        let query = Arc::new(engine.keen.query_with(markers::SYSTEM, &[markers::VISIBILITY]).map_err(|e| e.to_string())?);
        let layout = markers::Layout::resolve(&engine.keen, &query)?;
        let found = Arc::new(MapMarkers::default());
        let (list, reads) = (found.clone(), self.reads.clone());
        let unreadable = AtomicBool::new(false);
        engine.watch(query, move |q, ctx| {
            if !list.wanted() {
                return;
            }
            // SAFETY: inside the system, with its own context.
            match unsafe { q.view(ctx) } {
                Some(view) => list.read(&layout, &view),
                None => reads.note_once(&unreadable, || format!("{}: its query doesn't read as expected; no teleport", markers::SYSTEM)),
            }
        })?;
        Ok(found)
    }

    /// The server's waypoint system, and its `teleport` system when it reads: whether exact
    /// teleports can be placed.
    fn watch_server(&self, engine: &KeenEngine) -> Result<(Arc<Server>, bool), String> {
        let query = Arc::new(engine.keen.query(server::WAYPOINTS).map_err(|e| e.to_string())?);
        let layout = server::Layout::resolve(&engine.keen, &query)?;
        let server = Arc::new(Server::default());
        let (seen, reads, requests) = (server.clone(), self.reads.clone(), self.requests.clone());
        let unreadable = AtomicBool::new(false);
        engine.watch(query, move |q, ctx| {
            // SAFETY: inside the system, with its own context.
            match unsafe { q.view(ctx) } {
                Some(view) => seen.read_waypoints(&layout, &view, requests.as_ref().and_then(|r| r.written_travel())),
                None => reads.note_once(&unreadable, || format!("{}: its query doesn't read as expected", server::WAYPOINTS)),
            }
        })?;
        let exact = (|| -> Result<(), String> {
            let requests = self.requests.clone().ok_or("no fast travel to adjust")?;
            let query = Arc::new(engine.keen.query(server::TELEPORT).map_err(|e| e.to_string())?);
            let layout = server::TeleportLayout::resolve(&engine.keen, &query)?;
            let (placer, reads) = (server.clone(), self.reads.clone());
            let unreadable = AtomicBool::new(false);
            engine.watch(query, move |q, ctx| {
                if !placer.armed() {
                    return;
                }
                // SAFETY: inside the system, with its own context.
                match unsafe { q.view(ctx) } {
                    Some(view) => placer.place(&layout, &view, requests.written_travel()),
                    None => reads.note_once(&unreadable, || format!("{}: its query doesn't read as expected; no exact teleport", server::TELEPORT)),
                }
            })
        })();
        if let Err(e) = &exact {
            self.reads.note(format!("exact teleport unavailable: {e}"));
        }
        Ok((server, exact.is_ok()))
    }

    /// The server's waypoints and pings as markers.
    fn server_markers(&self, local: Option<u32>) -> Vec<Marker> {
        let Some(server) = &self.server else { return Vec::new() };
        if !server.here() {
            return Vec::new();
        }
        let (waypoints, pings) = server.marks();
        let mut markers: Vec<Marker> = waypoints
            .into_iter()
            .map(|(player, p)| Marker {
                id: format!("waypoint:{player}"),
                kind: MarkerKind::Locator,
                appearance: None,
                translate_label: true,
                label: Some(if Some(player) == local { "Your waypoint".into() } else { "A player's waypoint".into() }),
                icon: Some(WAYPOINT_ICON.into()),
                position: to_proto(p),
            })
            .collect();
        markers.extend(pings.into_iter().map(|p| Marker {
            id: format!("ping:{}", p.number),
            kind: MarkerKind::Locator,
            appearance: None,
            translate_label: true,
            label: Some(if Some(p.player) == local { "Your ping".into() } else { "Ping".into() }),
            icon: Some(PING_ICON.into()),
            position: to_proto(p.position),
        }));
        markers
    }

    /// The players, if the local one is in a world.
    fn players(&self) -> Option<Players> {
        self.reads.players.lock().ok()?.fresh()
    }

    /// Fails unless the requests can go: the builder was found and the player is in a world.
    fn requests(&self) -> Result<&Requests, String> {
        let requests = self.requests.as_deref().ok_or("this build's input builder wasn't found")?;
        self.players().ok_or("not in a world")?;
        Ok(requests)
    }

    /// A map position as the game's fixed point. A spot picked on the map has no height;
    /// the game's own map sends 0 then too, and the server finds the ground.
    fn fixed(at: game_maps_protocol::Vec3) -> [i64; 3] {
        [at.x as f64, at.y as f64, at.z as f64].map(keen_runtime::metres_to_fixed)
    }

    fn watch_camera(&self, engine: &KeenEngine) -> Result<(), String> {
        let query = Arc::new(engine.keen.query(CAMERA).map_err(|e| e.to_string())?);
        let pose = PoseFields::transform(&engine.keen)?;
        let reads = self.reads.clone();
        let odd = AtomicBool::new(false);
        engine.watch(query, move |q, ctx| {
            // SAFETY: inside the system, with its own context.
            let Some(view) = (unsafe { q.view(ctx) }) else { return };
            let mut found = view.transform_resources();
            match (found.next(), found.next()) {
                (Some(camera), None) => {
                    let fov_y = Some(f32::from_bits(reads.fov_y.load(Ordering::Relaxed))).filter(|f| *f > 0.0);
                    if let (Some(p), Ok(mut c)) = (pose.read(camera), reads.camera.try_lock()) {
                        *c = Some(Camera { position: to_proto(p.position), orientation: p.orientation, fov_y, at: Instant::now() });
                    }
                }
                _ => reads.note_once(&odd, || format!("{CAMERA}: not exactly one transform resource; no camera")),
            }
        })
    }

    /// The game's Steamworks, looked for again every few seconds until the game has started
    /// it (the agent can be injected before it does).
    fn steam(&mut self) -> Option<&Steam> {
        if self.steam.is_none() && self.steam_looked.is_none_or(|at| at.elapsed() >= STEAM_EVERY) {
            self.steam_looked = Some(Instant::now());
            self.steam = Steam::load();
            self.player_name = self.steam.as_ref().and_then(Steam::player_name);
        }
        self.steam.as_ref()
    }

    /// The Steam lobby the player is in now, looked at once a second.
    fn lobby(&mut self) -> Option<Lobby> {
        if self.lobby.as_ref().is_none_or(|(at, _)| at.elapsed() >= SESSION_EVERY) {
            let lobby = self.steam().and_then(Steam::lobby);
            self.lobby = Some((Instant::now(), lobby));
        }
        self.lobby.as_ref().and_then(|(_, l)| l.clone())
    }

    /// Asks the server for `journey`'s fast travel, and for the exact spot if it has one.
    fn travel(&self, journey: &Journey) -> Result<(), String> {
        let number = self.requests()?.travel(journey.destination.entity);
        if let (Some(to), Some(server)) = (journey.to, &self.server) {
            server.place_next(number, journey.destination.entity, journey.destination.position, to);
        }
        Ok(())
    }

    /// Asks again for a fast travel the server ignored, until the player arrives.
    fn follow_journey(&mut self, here: [i64; 3]) {
        let Some(mut journey) = self.journey else { return };
        if journey.arrived(here) {
            self.journey = None;
            return;
        }
        if journey.started.elapsed() >= TRAVEL_GIVE_UP {
            self.journey = None;
            self.reads.note(format!("the game didn't fast travel to the {} in {} s", journey.destination.name, TRAVEL_GIVE_UP.as_secs()));
            return;
        }
        if journey.asked.elapsed() >= TRAVEL_AGAIN {
            journey.asked = Instant::now();
            self.journey = Some(journey);
            if self.travel(&journey).is_ok() {
                self.reads.note(format!("asked the game again to fast travel to the {}", journey.destination.name));
            }
        }
    }

    /// A world was loaded in the place of the one before: forget what was read from it.
    fn new_world(&mut self) {
        self.own_world = OwnWorld { count: self.own_world.count, ..Default::default() };
        if let Some(m) = &self.markers {
            m.reset();
        }
        if let Some(s) = &self.server {
            s.reset();
        }
        if let Some(r) = &self.requests {
            r.clear();
        }
        self.journey = None;
        self.reads.note("a new world was loaded".into());
    }

    /// The player's own world that's loaded: the world whose save was written last since
    /// the player entered it, an unsaved world until the game first writes one.
    fn own_world(&mut self, kind: WorldKind) -> GameWorld {
        if self.own_world.entered.is_none() {
            self.own_world.entered = Some(std::time::SystemTime::now() - Duration::from_secs(1));
            self.own_world.count += 1;
        }
        if self.own_world.looked.is_none_or(|at| at.elapsed() >= SAVE_LOOK_EVERY) {
            self.own_world.looked = Some(Instant::now());
            if self.save_folder.is_none() {
                self.save_folder = self.steam().and_then(Steam::account_id).and_then(saves::folder);
            }
            let w = &mut self.own_world;
            if let Some((dir, since)) = self.save_folder.as_ref().zip(w.entered) {
                w.save = saves::written_since(dir, since, w.save.as_ref());
            }
        }
        match &self.own_world.save {
            Some(save) => GameWorld { id: format!("save:{}", save.guid), name: Some(format!("World in slot {}", save.slot + 1)), kind },
            None => GameWorld { id: format!("unsaved:{}-{}", std::process::id(), self.own_world.count), name: Some("This world (until the game saves it)".into()), kind },
        }
    }
}

impl Provider<KeenEngine> for Enshrouded {
    fn game_id(&self) -> &'static str {
        "enshrouded"
    }

    fn capabilities(&self) -> Capabilities {
        let teleport = self.requests.is_some() && self.markers.is_some();
        Capabilities { move_players: MovePlayers::Nobody, gather_players: false, console: false, live_location: self.live, teleport, other_players: self.live, hotkeys: true, game_map: false, resource_survey: false, game_pings: self.requests.is_some(), game_waypoint: self.requests.is_some() }
    }

    fn take_notes(&mut self) -> Vec<String> {
        let mut notes = self.reads.notes.lock().map(|mut n| std::mem::take(&mut *n)).unwrap_or_default();
        for w in self.requests.as_ref().map(|r| r.take_written()).unwrap_or_default() {
            notes.push(match w {
                Written::Waypoint(r) => format!("sent the game {r:?}"),
                Written::Travel { target, version } => format!("sent the game a fast travel to {target} (version {version:#x})"),
            });
        }
        if let Some(at) = self.server.as_ref().and_then(|s| s.take_placed()) {
            notes.push(format!("exact teleport placed at {:?}", to_proto(at)));
        }
        notes
    }

    unsafe fn snapshot(&mut self, _cx: &KeenCx<'_>, frame: u64) -> Sample {
        let mut snap = Sample::nothing(frame);
        let Some(players) = self.players() else { return snap };
        let Some((local, pose, _, _)) = players.local else { return snap };
        if players.worlds != self.worlds {
            self.worlds = players.worlds;
            self.new_world();
        }
        self.follow_journey(pose.position);
        let live = &mut snap.live;
        live.dying = players.dying;
        live.environment = self.environment();
        live.local = Some(LocalPlayer { position: to_proto(pose.position), forward: Some(rotate(pose.orientation, [0.0, 0.0, 1.0])), layer: WorldLayer::Surface, camera: None, color: None, character: None, scene: None });
        let mut markers = self.server_markers(Some(local));
        if let Some(m) = &self.markers {
            m.refresh();
            let passes = m.passes();
            if self.visited.0 != passes {
                self.visited = (passes, m.discovered().into_iter().map(to_proto).collect());
                let (made, grave) = m.made_in_play();
                let made = made
                    .iter()
                    .map(|x| Marker {
                        id: format!("marker:{}", x.entity),
                        kind: if x.objective { MarkerKind::Objective } else { MarkerKind::Locator },
                        label: Some(x.name.to_owned()),
                        appearance: None,
                        translate_label: true,
                        icon: Some(x.icon.to_owned()),
                        position: to_proto(x.position),
                    })
                    .collect();
                self.made = (made, grave.map(to_proto));
            }
            snap.visited = self.visited.1.clone();
            // The server's are read anew every time; without any, the others are shared.
            snap.markers = if markers.is_empty() {
                self.made.0.clone()
            } else {
                markers.extend(self.made.0.iter().cloned());
                markers.into()
            };
            live.dropped_bag = self.made.1;
        } else {
            snap.markers = markers.into();
        }
        let lobby = self.lobby();
        // Entities don't say whose they are; with one other player in the lobby, it's them.
        let only_other = lobby.as_ref().filter(|l| l.others.len() == 1 && players.others.len() == 1).map(|l| l.others[0].clone());
        live.others = players
            .others
            .iter()
            .map(|(entity, pose, _)| RemotePlayer {
                id: format!("entity:{entity}"),
                name: only_other.clone().unwrap_or_else(|| "Player".to_owned()),
                color: None,
                character: None,
                position: to_proto(pose.position),
                forward: Some(rotate(pose.orientation, [0.0, 0.0, 1.0])),
            })
            .collect();
        live.session = lobby.as_ref().map(|l| MultiplayerSession { id: format!("lobby:{}", l.id), player_name: self.player_name.clone() });
        let kind = match &lobby {
            None => WorldKind::SinglePlayer,
            Some(l) if l.owned => WorldKind::Hosted,
            Some(_) => WorldKind::Joined,
        };
        live.world = Some(match &lobby {
            // Someone else's world: which save it is can't be seen from here; each host's is one.
            Some(l) if !l.owned => GameWorld { id: format!("host:{}", l.owner), name: l.owner_name.as_ref().map(|n| format!("{n}'s world")), kind },
            _ => self.own_world(kind),
        });
        snap
    }

    unsafe fn game_ping(&mut self, _cx: &KeenCx<'_>, position: game_maps_protocol::Vec3) -> Result<(), String> {
        self.requests()?.send(Request::Ping(Self::fixed(position)));
        Ok(())
    }

    unsafe fn set_game_waypoint(&mut self, _cx: &KeenCx<'_>, position: Option<game_maps_protocol::Vec3>) -> Result<(), String> {
        self.requests()?.send(position.map(Self::fixed).map_or(Request::ClearWaypoint, Request::Waypoint));
        Ok(())
    }

    /// Fast travel to the destination nearest the spot, and where the server is here and the
    /// spot has a height (not one to snap to the ground), on to the spot itself: on the
    /// surface and underground (eleven cave, mine, dungeon, vault and tomb targets in a row
    /// all landed on the floor at the spot).
    unsafe fn teleport(&mut self, _cx: &KeenCx<'_>, target: &TeleportTarget) -> Result<Option<TeleportNote>, String> {
        let has_height = !matches!(target, TeleportTarget::Position { snap_to_ground: true, .. });
        let to = match target {
            TeleportTarget::Position { position, .. } => Self::fixed(*position),
            TeleportTarget::Player { id } => {
                let players = self.players().ok_or("not in a world")?;
                let entity = id.strip_prefix("entity:").and_then(|e| e.parse::<u32>().ok());
                players.others.iter().find(|(e, _, _)| Some(*e) == entity).map(|(_, pose, _)| pose.position).ok_or("player not found")?
            }
        };
        let joined = self.lobby().is_some_and(|l| !l.owned);
        let markers = self.markers.as_ref().ok_or("fast travel destinations are unavailable")?;
        let nearest = markers.nearest_destination(to).ok_or("the game's fast travel destinations aren't known yet; try again in a few seconds")?;
        // In someone else's world, only what the game's own map allows: unlocked destinations.
        let d = if joined { markers.nearest_unlocked(to).ok_or("you haven't unlocked a fast travel destination in this world yet")? } else { nearest };
        let unlocked_only = joined && d.entity != nearest.entity;
        let exact = has_height && self.exact && self.server.as_ref().is_some_and(|s| s.here());
        let away = markers::ground_distance(d.position, to);
        let now = Instant::now();
        let journey = Journey { destination: d, to: exact.then_some(to), started: now, asked: now };
        self.travel(&journey)?;
        self.journey = Some(journey);
        let destination = d.name.to_owned();
        Ok(Some(if exact {
            TeleportNote::Via { destination, meters: away }
        } else if unlocked_only {
            TeleportNote::NearestUnlocked { destination, meters: away }
        } else {
            TeleportNote::Nearest { destination, meters: away }
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pose(x: i64) -> Pose {
        Pose { position: [x, 0, 0], orientation: [0.0, 0.0, 0.0, 1.0] }
    }

    #[test]
    fn a_world_loaded_again_starts_its_tick_over() {
        let mut s = Session::default();
        let t0 = Instant::now();
        let at = |ms: u64| t0 + Duration::from_millis(ms);
        assert!(!s.saw(33_039, at(0)), "the first world seen");
        assert!(!s.saw(33_060, at(500)), "played on, seen all along");
        assert!(!s.saw(33_061, at(12_500)), "a pause: on from where it was");
        assert!(s.saw(976, at(60_000)), "quit and loaded again");
        assert!(!s.saw(1_000, at(60_500)));
    }

    /// What was seen in the game: (seconds since the last sighting, the tick then).
    fn run(steps: &[(f64, u32)]) -> Vec<bool> {
        let mut s = Session::default();
        let mut now = Instant::now();
        steps
            .iter()
            .map(|&(after, tick)| {
                now += Duration::from_secs_f64(after);
                s.saw(tick, now)
            })
            .collect()
    }

    #[test]
    fn what_stops_the_systems_offline_keeps_the_world() {
        // Measured: frames 1/60 s apart, then a pause (12 s, the tick on by 1), minimising
        // for 15 s (no gap; a 0.35 s one on restoring, +21), the backpack, crafting and map
        // screens, a fast travel and dying (no gaps at all).
        let steps = [(0.0, 33_000), (1.0 / 60.0, 33_001), (12.0, 33_002), (0.347, 33_023), (1.0 / 60.0, 33_024)];
        assert_eq!(run(&steps), vec![false; 5]);
    }

    #[test]
    fn a_hosts_menu_keeps_the_world_while_the_tick_runs_on() {
        // Made up: away 20 s while the simulation ran on at its rate.
        assert_eq!(run(&[(0.0, 50_000), (20.0, 51_200)]), vec![false, false]);
    }

    #[test]
    fn a_tick_that_goes_back_or_runs_too_far_is_a_new_world() {
        // Measured: quit to the menu and loaded again, 51 s later: 34 938, then 976.
        assert_eq!(run(&[(0.0, 34_938), (51.0, 976)]), vec![false, true]);
        // Further than 2 s can run.
        assert_eq!(run(&[(0.0, 500), (2.0, 5_000)]), vec![false, true]);
    }

    #[test]
    fn a_tick_a_little_behind_is_the_same_world() {
        assert_eq!(run(&[(0.0, 5_000), (0.001, 4_998), (0.016, 5_001), (0.016, 4_971)]), vec![false; 4]);
        // Going back step by step is going back all the same.
        assert_eq!(run(&[(0.0, 5_000), (0.016, 4_980), (0.016, 4_960)]), vec![false, false, true]);
    }

    #[test]
    fn a_world_left_early_for_one_that_loaded_slower_isnt_told() {
        // Left at tick 500, the next first seen at 976 after 40 s: within what 40 s allows,
        // so it reads as the same world; the save folder corrects the id on the next save.
        assert_eq!(run(&[(0.0, 500), (40.0, 976)]), vec![false, false]);
    }

    #[test]
    fn a_new_world_is_counted_as_the_system_sees_it() {
        let mut p = Players::with_room();
        let t0 = Instant::now();
        p.saw(1, pose(1), Some(30_000), t0);
        p.saw(1, pose(1), Some(30_001), t0 + Duration::from_millis(15));
        assert_eq!(p.worlds, 0);
        p.saw(1, pose(1), Some(900), t0 + Duration::from_secs(40));
        assert_eq!(p.worlds, 1);
    }

    #[test]
    fn players_seen_over_several_calls_are_all_kept() {
        let mut p = Players::with_room();
        let now = Instant::now();
        p.saw(1, pose(1), Some(100), now);
        p.saw(2, pose(2), None, now);
        // A later call of the same frame, with the other rows.
        p.saw(3, pose(3), None, now);
        p.saw(2, pose(20), None, now);
        let fresh = p.fresh().expect("the local player was seen");
        assert_eq!(fresh.local.map(|(e, _, t, _)| (e, t)), Some((1, 100)));
        assert_eq!(fresh.others.iter().map(|(e, p, _)| (*e, p.position[0])).collect::<Vec<_>>(), vec![(2, 20), (3, 3)]);
    }

    #[test]
    fn players_who_left_make_room_for_new_ones() {
        let mut p = Players::with_room();
        let start = Instant::now();
        for entity in 0..PLAYER_ROOM as u32 {
            p.saw(100 + entity, pose(1), None, start);
        }
        // Still here: no room for one more.
        p.saw(7, pose(7), None, start + FRESH / 2);
        assert!(!p.others.iter().any(|(e, _, _)| *e == 7));
        // They've all gone since: the newcomer takes a place.
        p.saw(7, pose(7), None, start + FRESH * 2);
        assert_eq!(p.others.iter().map(|(e, _, _)| *e).collect::<Vec<_>>(), vec![7]);
        assert!(p.others.capacity() >= PLAYER_ROOM, "the room is kept");
    }

    #[test]
    fn a_new_world_starts_without_the_last_ones_players() {
        let mut p = Players::with_room();
        let t0 = Instant::now();
        p.saw(1, pose(1), Some(30_000), t0);
        p.saw(2, pose(2), None, t0);
        p.saw(1, pose(1), Some(900), t0 + Duration::from_millis(100));
        assert!(p.others.is_empty());
    }

    #[test]
    fn players_not_seen_lately_are_gone() {
        let mut p = Players::with_room();
        let old = Instant::now().checked_sub(FRESH * 2).unwrap();
        p.saw(1, pose(1), Some(5), Instant::now());
        p.saw(2, pose(2), None, old);
        assert!(p.fresh().unwrap().others.is_empty());
        p.saw(1, pose(1), Some(5), old);
        assert!(p.fresh().is_none(), "no local player: not in a world");
    }
}
