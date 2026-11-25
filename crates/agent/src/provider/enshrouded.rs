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
//! - `replicate_map_markers_for_ui`: the map's markers, for the fast travel destinations
//!   (`destinations`).
//! - Offline and hosting, the server's own systems too (`server`): every player's waypoint
//!   and pings, and the fast travel to adjust for an exact teleport.
//!
//! Waypoints, pings and fast travel are requests to the server, made the way the game's map
//! makes them (`input`). A teleport is fast travel to the destination nearest the spot, and
//! where the server is here and the spot has a height, to the spot itself.

mod destinations;
mod input;
mod saves;
mod server;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use game_maps_protocol::{Capabilities, GameWorld, LocalPlayer, Marker, MarkerKind, MultiplayerSession, RemotePlayer, TeleportTarget, WorldKind, WorldLayer, WorldSnapshot};
use keen_runtime::{mem, Keen, QueryView};

use super::Provider;
use crate::keen::{rotate, to_proto, Camera, KeenCx, KeenEngine, FRESH};
use crate::steam::{Lobby, Steam};
use destinations::Destinations;
use server::Server;
use input::{InputLayout, Request, Requests};

const PLAYERS: &str = "player_ui";
/// Icons of the server's waypoints and pings: the app's, as for Valheim's pings, so the app
/// knows its own pings when they come back.
const WAYPOINT_ICON: &str = "builtin:flag";
const PING_ICON: &str = "builtin:radio";
const CAMERA: &str = "player_camera_transform";
/// How often the Steam session is looked at.
const SESSION_EVERY: std::time::Duration = std::time::Duration::from_secs(1);

/// A position and a rotation, as the game keeps them.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Pose {
    position: [i64; 3],
    orientation: [f32; 4],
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
        let position = mem::try_read::<[i64; 3]>(at + self.position)?;
        let orientation = mem::try_read::<[f32; 4]>(at + self.orientation)?;
        let norm: f32 = orientation.iter().map(|v| v * v).sum();
        ((norm - 1.0).abs() < 0.05).then_some(Pose { position, orientation })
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

/// What `player_ui` saw last.
#[derive(Debug, Default, Clone)]
struct Players {
    at: Option<Instant>,
    local: Option<(u32, Pose)>,
    others: Vec<(u32, Pose)>,
}

/// What the systems read, for the tick to pick up.
struct Reads {
    players: Mutex<Players>,
    /// The camera's vertical field of view, radians, as the client sends it.
    fov_y: Mutex<Option<f32>>,
    notes: Mutex<Vec<String>>,
    camera: Arc<Mutex<Option<Camera>>>,
}

impl Reads {
    fn note(&self, note: String) {
        if let Ok(mut n) = self.notes.lock() {
            n.push(note);
        }
    }

    /// Notes `note` the first time `once` is passed.
    fn note_once(&self, once: &AtomicBool, note: impl FnOnce() -> String) {
        if !once.swap(true, Ordering::Relaxed) {
            self.note(note());
        }
    }
}

pub struct Enshrouded {
    reads: Arc<Reads>,
    live: bool,
    /// Requests to the server (waypoint, pings, fast travel), when the builder was found.
    requests: Option<Arc<Requests>>,
    /// The fast travel destinations, when the map's marker list reads.
    destinations: Option<Arc<Destinations>>,
    /// The server's systems, when they read (they only run here offline and hosting).
    server: Option<Arc<Server>>,
    /// The server's `teleport` system is watched: exact teleports can be placed.
    exact: bool,
    /// The game waypoint the app last set, which isn't shown back to it.
    app_waypoint: Option<[i64; 3]>,
    steam: Option<Steam>,
    /// The Steam lobby when last looked at, and when that was.
    lobby: Option<(Instant, Option<Lobby>)>,
    player_name: Option<String>,
    /// Which of the player's own worlds is loaded (see `saves`).
    own_world: OwnWorld,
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

/// How often the save folder is looked at until the loaded world's save is found.
const SAVE_LOOK_EVERY: std::time::Duration = std::time::Duration::from_secs(5);

impl Enshrouded {
    pub fn detect(engine: &KeenEngine) -> Option<Self> {
        // Enshrouded's own systems and types, which another Keen game wouldn't have.
        engine.keen.system(PLAYERS).ok()?;
        engine.keen.type_info("keen::ecs::PlayerWaypoint").ok()?;
        let reads = Arc::new(Reads {
            players: Mutex::new(Players::default()),
            fov_y: Mutex::new(None),
            notes: Mutex::new(Vec::new()),
            camera: engine.camera.clone(),
        });
        let steam = Steam::load();
        if steam.is_none() {
            reads.note("Steam isn't available: no multiplayer session".into());
        }
        let player_name = steam.as_ref().and_then(Steam::player_name);
        let mut provider = Self { reads, live: false, requests: None, destinations: None, server: None, exact: false, app_waypoint: None, steam, lobby: None, player_name, own_world: OwnWorld::default() };
        match provider.watch_players(engine) {
            Ok(()) => provider.live = true,
            Err(e) => provider.reads.note(format!("live location unavailable: {e}")),
        }
        match provider.watch_input(engine) {
            Ok(requests) => provider.requests = Some(requests),
            Err(e) => provider.reads.note(format!("waypoints, pings and fast travel unavailable: {e}")),
        }
        match provider.watch_destinations(engine) {
            Ok(d) => provider.destinations = Some(d),
            Err(e) => provider.reads.note(format!("fast travel destinations unavailable (no teleport): {e}")),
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
        Some(provider)
    }

    fn watch_players(&self, engine: &KeenEngine) -> Result<(), String> {
        let keen = &engine.keen;
        let query = Arc::new(keen.query(PLAYERS).map_err(|e| e.to_string())?);
        if !query.has_local_player() {
            return Err(format!("{PLAYERS}: its local player check wasn't found"));
        }
        let transform = keen.field("keen::ecs::RenderTransform", "transform", Some("keen::WorldTransform")).map_err(|e| e.to_string())?;
        let body = PoseFields::of(keen, "keen::WorldTransform", "position", "orientation", transform)?;
        let column = query.index("RenderTransform").ok_or_else(|| format!("{PLAYERS} doesn't read RenderTransform"))?;
        let input = query.index("ClientPlayerInput").zip(fov_field(keen).map_err(|e| self.reads.note(format!("the camera's field of view is unavailable: {e}"))).ok());
        let reads = self.reads.clone();
        let (seen_once, unreadable) = (AtomicBool::new(false), AtomicBool::new(false));
        engine.watch(query, move |q, ctx| {
            // SAFETY: inside the system, with its own context.
            let Some(view) = (unsafe { q.view(ctx) }) else {
                reads.note_once(&unreadable, || format!("{PLAYERS}: its query doesn't read as expected; live location off"));
                return;
            };
            reads.note_once(&seen_once, || format!("{PLAYERS}: {}", view.describe()));
            if let Ok(mut p) = reads.players.try_lock() {
                read_players(&view, column, &body, &mut p);
            }
            let (Some((column, fov_y)), Some(row)) = (input, view.local_row()) else { return };
            let fov = view.component(row, column).and_then(|at| mem::try_read::<f32>(at + fov_y));
            if let Ok(mut f) = reads.fov_y.try_lock() {
                *f = fov.filter(|v| *v > 0.1 && *v < 3.0);
            }
        })
    }

    fn watch_input(&self, engine: &KeenEngine) -> Result<Arc<Requests>, String> {
        let layout = InputLayout::resolve(&engine.keen)?;
        let builder = engine.keen.input_builder().map_err(|e| e.to_string())?;
        let requests = Arc::new(Requests::default());
        let (players, notes) = (self.reads.clone(), self.reads.clone());
        let in_world = move || players.players.try_lock().ok().and_then(|p| p.at).is_some_and(|at| at.elapsed() <= FRESH);
        input::watch(builder, layout, requests.clone(), in_world, move |r| notes.note(format!("sent the game {r:?}")))?;
        Ok(requests)
    }

    fn watch_destinations(&self, engine: &KeenEngine) -> Result<Arc<Destinations>, String> {
        let query = Arc::new(engine.keen.query(destinations::SYSTEM).map_err(|e| e.to_string())?);
        let layout = destinations::Layout::resolve(&engine.keen, &query)?;
        let destinations = Arc::new(Destinations::default());
        let (found, reads) = (destinations.clone(), self.reads.clone());
        let unreadable = AtomicBool::new(false);
        engine.watch(query, move |q, ctx| {
            // SAFETY: inside the system, with its own context.
            match unsafe { q.view(ctx) } {
                Some(view) => found.read(&layout, &view),
                None => reads.note_once(&unreadable, || format!("{}: its query doesn't read as expected; no teleport", destinations::SYSTEM)),
            }
        })?;
        Ok(destinations)
    }

    /// The server's waypoint system, and its `teleport` system when it reads: whether exact
    /// teleports can be placed.
    fn watch_server(&self, engine: &KeenEngine) -> Result<(Arc<Server>, bool), String> {
        let query = Arc::new(engine.keen.query(server::WAYPOINTS).map_err(|e| e.to_string())?);
        let layout = server::Layout::resolve(&engine.keen, &query)?;
        let server = Arc::new(Server::default());
        let (seen, reads) = (server.clone(), self.reads.clone());
        let unreadable = AtomicBool::new(false);
        engine.watch(query, move |q, ctx| {
            // SAFETY: inside the system, with its own context.
            match unsafe { q.view(ctx) } {
                Some(view) => seen.read_waypoints(&layout, &view),
                None => reads.note_once(&unreadable, || format!("{}: its query doesn't read as expected", server::WAYPOINTS)),
            }
        })?;
        let exact = (|| -> Result<(), String> {
            let query = Arc::new(engine.keen.query(server::TELEPORT).map_err(|e| e.to_string())?);
            let layout = server::TeleportLayout::resolve(&engine.keen, &query)?;
            let (placer, reads) = (server.clone(), self.reads.clone());
            let unreadable = AtomicBool::new(false);
            engine.watch(query, move |q, ctx| {
                // SAFETY: inside the system, with its own context.
                match unsafe { q.view(ctx) } {
                    Some(view) => placer.place(&layout, &view),
                    None => reads.note_once(&unreadable, || format!("{}: its query doesn't read as expected; no exact teleport", server::TELEPORT)),
                }
            })
        })();
        if let Err(e) = &exact {
            self.reads.note(format!("exact teleport unavailable: {e}"));
        }
        Ok((server, exact.is_ok()))
    }

    /// The server's waypoints and pings as markers: other players' waypoints, the player's
    /// own unless the app set it, and pings.
    fn server_markers(&self, local: Option<u32>) -> Vec<Marker> {
        let Some(server) = &self.server else { return Vec::new() };
        if !server.here() {
            return Vec::new();
        }
        let near = |a: [i64; 3], b: [i64; 3]| destinations::ground_distance(a, b) < 1.0;
        let mut markers: Vec<Marker> = server
            .waypoints()
            .into_iter()
            .filter(|&(player, p)| Some(player) != local || !self.app_waypoint.is_some_and(|a| near(a, p)))
            .map(|(player, p)| Marker {
                id: format!("waypoint:{player}"),
                kind: MarkerKind::Locator,
                label: Some(if Some(player) == local { "Your waypoint".into() } else { "A player's waypoint".into() }),
                icon: Some(WAYPOINT_ICON.into()),
                position: to_proto(p),
            })
            .collect();
        markers.extend(server.pings().into_iter().map(|p| Marker {
            id: format!("ping:{}", p.number),
            kind: MarkerKind::Locator,
            label: Some(if Some(p.player) == local { "Your ping".into() } else { "Ping".into() }),
            icon: Some(PING_ICON.into()),
            position: to_proto(p.position),
        }));
        markers
    }

    /// Asks the server for `request` with the next input.
    fn request(&self, request: Request) -> Result<(), String> {
        let requests = self.requests.as_ref().ok_or("this build's input builder wasn't found")?;
        self.players().and_then(|p| p.local).ok_or("not in a world")?;
        requests.send(request);
        Ok(())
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
                    let fov_y = reads.fov_y.try_lock().ok().and_then(|f| *f);
                    if let (Some(p), Ok(mut c)) = (pose.read(camera), reads.camera.try_lock()) {
                        *c = Some(Camera { position: to_proto(p.position), orientation: p.orientation, fov_y, at: Instant::now() });
                    }
                }
                _ => reads.note_once(&odd, || format!("{CAMERA}: not exactly one transform resource; no camera")),
            }
        })
    }

    /// The Steam lobby the player is in now, looked at once a second.
    fn lobby(&mut self) -> Option<Lobby> {
        let steam = self.steam.as_ref()?;
        if self.lobby.as_ref().is_none_or(|(at, _)| at.elapsed() >= SESSION_EVERY) {
            self.lobby = Some((Instant::now(), steam.lobby()));
        }
        self.lobby.as_ref().and_then(|(_, l)| l.clone())
    }

    /// The player's own world that's loaded: its save once the game has written it, an
    /// unsaved world until then.
    fn own_world(&mut self, kind: WorldKind) -> GameWorld {
        let w = &mut self.own_world;
        if w.entered.is_none() {
            w.entered = Some(std::time::SystemTime::now() - std::time::Duration::from_secs(1));
            w.save = None;
            w.looked = None;
            w.count += 1;
        }
        if w.save.is_none() && w.looked.is_none_or(|at| at.elapsed() >= SAVE_LOOK_EVERY) {
            w.looked = Some(Instant::now());
            let folder = self.steam.as_ref().and_then(Steam::account_id).and_then(saves::folder);
            w.save = folder.zip(w.entered).and_then(|(dir, since)| saves::written_since(&dir, since));
        }
        match &w.save {
            Some(save) => GameWorld { id: format!("save:{}", save.guid), name: Some(format!("World in slot {}", save.slot + 1)), kind },
            None => GameWorld { id: format!("unsaved:{}-{}", std::process::id(), w.count), name: Some("This world (until the game saves it)".into()), kind },
        }
    }

    fn players(&self) -> Option<Players> {
        let p = self.reads.players.lock().ok()?.clone();
        p.at.filter(|at| at.elapsed() <= FRESH)?;
        Some(p)
    }
}

/// Every player's pose in `player_ui`'s rows, the local one apart, into `players` (whose
/// list keeps its room: no allocating inside the game's systems once it's grown).
fn read_players(view: &QueryView, column: usize, body: &PoseFields, players: &mut Players) {
    let local = view.local_player();
    players.at = Some(Instant::now());
    players.local = None;
    players.others.clear();
    for row in 0..view.rows() {
        let (Some(entity), Some(pose)) = (view.entity(row), view.component(row, column).and_then(|at| body.read(at))) else { continue };
        if Some(entity) == local {
            players.local = Some((entity, pose));
        } else {
            players.others.push((entity, pose));
        }
    }
}

impl Provider<KeenEngine> for Enshrouded {
    fn game_id(&self) -> &'static str {
        "enshrouded"
    }

    fn capabilities(&self) -> Capabilities {
        let teleport = self.requests.is_some() && self.destinations.is_some();
        Capabilities { live_location: self.live, teleport, other_players: self.live, hotkeys: true, game_map: false, game_pings: self.requests.is_some(), game_waypoint: self.requests.is_some() }
    }

    fn take_notes(&mut self) -> Vec<String> {
        self.reads.notes.lock().map(|mut n| std::mem::take(&mut *n)).unwrap_or_default()
    }

    unsafe fn snapshot(&mut self, _cx: &KeenCx<'_>, frame: u64) -> WorldSnapshot {
        let mut snap = WorldSnapshot { frame, ..Default::default() };
        let Some(players) = self.players() else { return snap };
        if let Some((_, pose)) = players.local {
            let forward = rotate(pose.orientation, [0.0, 0.0, 1.0]);
            snap.local = Some(LocalPlayer { position: to_proto(pose.position), forward: Some(forward), layer: WorldLayer::Surface, camera: None });
        }
        snap.markers = self.server_markers(players.local.map(|(entity, _)| entity));
        if let Some(at) = self.server.as_ref().and_then(|s| s.take_placed()) {
            self.reads.note(format!("exact teleport placed at {:?}", to_proto(at)));
        }
        let lobby = self.lobby();
        // Entities don't say whose they are; with one other player in the lobby, it's them.
        let only_other = lobby.as_ref().filter(|l| l.others.len() == 1 && players.others.len() == 1).map(|l| l.others[0].clone());
        snap.others = players
            .others
            .iter()
            .map(|(entity, pose)| RemotePlayer {
                id: format!("entity:{entity}"),
                name: only_other.clone().unwrap_or_else(|| "Player".to_owned()),
                color: None,
                position: to_proto(pose.position),
                forward: Some(rotate(pose.orientation, [0.0, 0.0, 1.0])),
            })
            .collect();
        snap.session = lobby.as_ref().map(|l| MultiplayerSession { id: format!("lobby:{}", l.id), player_name: self.player_name.clone() });
        let kind = match &lobby {
            None => WorldKind::SinglePlayer,
            Some(l) if l.owned => WorldKind::Hosted,
            Some(_) => WorldKind::Joined,
        };
        snap.world = match (&lobby, snap.local.is_some()) {
            (_, false) => {
                self.own_world.entered = None;
                None
            }
            // Someone else's world: which save it is can't be seen from here; each host's is one.
            (Some(l), true) if !l.owned => Some(GameWorld { id: format!("host:{}", l.owner), name: l.owner_name.as_ref().map(|n| format!("{n}'s world")), kind }),
            (_, true) => Some(self.own_world(kind)),
        };
        snap
    }

    unsafe fn game_ping(&mut self, _cx: &KeenCx<'_>, position: game_maps_protocol::Vec3) -> Result<(), String> {
        self.request(Request::Ping(Self::fixed(position)))
    }

    unsafe fn set_game_waypoint(&mut self, _cx: &KeenCx<'_>, position: Option<game_maps_protocol::Vec3>) -> Result<(), String> {
        let at = position.map(Self::fixed);
        self.request(at.map_or(Request::ClearWaypoint, Request::Waypoint))?;
        self.app_waypoint = at;
        Ok(())
    }

    /// Fast travel to the destination nearest the spot, and where the server is here and the
    /// spot is on the surface with a height (not one to snap to the ground), on to the spot
    /// itself. Underground spots stay fast travel: the one exact teleport into a cave tried
    /// in the game killed the player within seconds, so it isn't known to be safe.
    unsafe fn teleport(&mut self, _cx: &KeenCx<'_>, target: &TeleportTarget) -> Result<Option<String>, String> {
        let has_height = !matches!(target, TeleportTarget::Position { snap_to_ground: true, .. } | TeleportTarget::Position { layer: WorldLayer::Caves, .. });
        let to = match target {
            TeleportTarget::Position { position, .. } => Self::fixed(*position),
            TeleportTarget::Player { id } => {
                let players = self.players().ok_or("not in a world")?;
                let entity = id.strip_prefix("entity:").and_then(|e| e.parse::<u32>().ok());
                players.others.iter().find(|(e, _)| Some(*e) == entity).map(|(_, pose)| pose.position).ok_or("player not found")?
            }
        };
        let destinations = self.destinations.as_ref().ok_or("fast travel destinations are unavailable")?;
        let d = destinations.nearest(to).ok_or("the game's fast travel destinations aren't known yet; try again in a few seconds")?;
        let exact = self.server.as_ref().filter(|s| has_height && self.exact && s.here());
        // Before the request: the server may take it at the next step.
        if let Some(server) = exact {
            server.place_next(d.entity, d.position, to);
        }
        self.request(Request::Travel { target: d.entity })?;
        let away = destinations::ground_distance(d.position, to);
        if exact.is_some() {
            return Ok(Some(format!("Teleporting by way of the {} {away:.0} m away; with no room at the spot, you stay there", d.name)));
        }
        Ok(Some(format!("Fast travelling to the nearest {}, {away:.0} m from there", d.name)))
    }
}
