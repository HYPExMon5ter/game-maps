//! Wire protocol between the overlay app and the agent injected into a game.
//!
//! Transport: a byte stream (named pipe) carrying newline-delimited JSON. Each line
//! is one [`AgentMessage`] (agent → app) or [`AppMessage`] (app → agent). JSON
//! keeps it debuggable; at ≤30 small messages per second the encoding cost is
//! negligible next to the frame budget.
//!
//! Coordinates are always the game's raw world coordinates. Mapping onto the map
//! happens in the app, so the agent stays free of per-map knowledge.

pub mod helper;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// Bumped on any incompatible change. Both sides refuse to talk across versions.
pub const PROTOCOL_VERSION: u32 = 9;

/// Error of `ReadWorldMap` while the game is still building the map: worth asking again.
pub const WORLD_MAP_NOT_READY: &str = "the game hasn't built its map yet";
/// Error of `ReadWorldMap` when the game is in another world than the one asked for: that
/// world's map can't be read any more.
pub const WORLD_MAP_OTHER_WORLD: &str = "the game has loaded another world";

/// Name of the pipe an agent serves for a given game process id.
pub fn pipe_name(pid: u32) -> String {
    format!(r"\\.\pipe\game-maps-agent-{pid}")
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Vec3 {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

impl Vec3 {
    pub const ZERO: Vec3 = Vec3 { x: 0.0, y: 0.0, z: 0.0 };

    pub fn new(x: f32, y: f32, z: f32) -> Self {
        Self { x, y, z }
    }

    pub fn distance_sq(self, other: Vec3) -> f32 {
        let (dx, dy, dz) = (self.x - other.x, self.y - other.y, self.z - other.z);
        dx * dx + dy * dy + dz * dz
    }

    pub fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite() && self.z.is_finite()
    }
}

/// Which world layer the player is in. Games without layers always report `Surface`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorldLayer {
    #[default]
    Surface,
    Caves,
    /// Areas that aren't on any map (menus, cutscenes, end-game locations).
    Other,
}

/// Feature flags an agent reports for the attached game.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Capabilities {
    pub live_location: bool,
    pub teleport: bool,
    pub other_players: bool,
    pub hotkeys: bool,
    /// Pins can go on the game's own map, so players without the app see them.
    #[serde(default)]
    pub game_map: bool,
    /// The game has a ping of its own, which reaches players without the app.
    #[serde(default)]
    pub game_pings: bool,
    /// The game can track a selected resource through its own survey system.
    #[serde(default)]
    pub resource_survey: bool,
    /// The game has a waypoint of its own the app can set and clear
    /// (`AppMessage::SetGameWaypoint`).
    #[serde(default)]
    pub game_waypoint: bool,
    /// Who can move another player (`AppMessage::MovePlayer`).
    #[serde(default)]
    pub move_players: MovePlayers,
    /// A guest can bring everyone in the world to them (`AppMessage::GatherPlayers`).
    #[serde(default)]
    pub gather_players: bool,
    /// Things can be done in the game the way its own developer console does them
    /// (`AppMessage::Console`).
    #[serde(default)]
    pub console: bool,
}

/// Whose game can move another player, who needn't have the app.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MovePlayers {
    /// Each player's own game decides where they are.
    #[default]
    Nobody,
    /// The world's host.
    Host,
    Anyone,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LocalPlayer {
    pub position: Vec3,
    /// Camera facing direction (unit-ish vector), if the game exposes it.
    pub forward: Option<Vec3>,
    pub layer: WorldLayer,
    /// The game's main camera, for drawing waypoints over the game.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camera: Option<CameraView>,
    /// sRGB color the game assigns the player, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<[u8; 3]>,
    /// Which of the game's characters they are, where players pick one (a key of the map
    /// pack's `playerIcons`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub character: Option<String>,
    /// The part of the world they're in, for a game whose parts' areas overlap on the map
    /// (The Long Dark's regions): as `TeleportTarget::Position`'s, to bring them back there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scene: Option<String>,
}

/// Where the game's camera is and what it sees.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CameraView {
    pub position: Vec3,
    pub forward: Vec3,
    pub up: Vec3,
    /// Vertical field of view, degrees.
    pub fov_y: f32,
    /// Width / height of the camera's image.
    pub aspect: f32,
}

impl CameraView {
    pub fn is_finite(&self) -> bool {
        self.position.is_finite() && self.forward.is_finite() && self.up.is_finite() && self.fov_y.is_finite() && self.aspect.is_finite()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RemotePlayer {
    /// Stable id for the session (network entity id or similar).
    pub id: String,
    pub name: String,
    /// sRGB color the game assigns the player, if any.
    pub color: Option<[u8; 3]>,
    /// As `LocalPlayer::character`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub character: Option<String>,
    pub position: Vec3,
    pub forward: Option<Vec3>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MarkerKind {
    /// An AI companion the game tracks (e.g. Kelvin in Sons of the Forest).
    Companion,
    /// A current objective on the game's own map.
    Objective,
    /// Any other marker the game's own map/GPS shows (placed locators, vehicles, …).
    Locator,
}

/// Indices follow the game's actual brush table, including empty slots. The
/// overlay keeps using the ordinary icon if its installed pack predates it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MarkerAppearance {
    pub group: String,
    pub variant: i8,
    pub color_variant: i8,
    pub color: Option<[u8; 3]>,
}

/// A live marker from the game's own map or GPS, so the overlay shows everything the
/// in-game map does, including things that move or are placed during play.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Marker {
    /// Stable for the marker's lifetime.
    pub id: String,
    pub kind: MarkerKind,
    /// Display name, when the game provides or implies one.
    pub label: Option<String>,
    /// The provider supplied a stock label. Player-entered names and text
    /// already localized by the game must pass through unchanged.
    #[serde(default)]
    pub translate_label: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub appearance: Option<MarkerAppearance>,
    /// Game icon name (matches `games/<id>/icons/game/<icon>.png`).
    pub icon: Option<String>,
    pub position: Vec3,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct WorldSnapshot {
    /// Game frame number the snapshot was taken on.
    pub frame: u64,
    /// `None` while not in a world (main menu, loading).
    pub local: Option<LocalPlayer>,
    pub others: Vec<RemotePlayer>,
    #[serde(default)]
    pub markers: Vec<Marker>,
    /// Creatures the game has active around the player (its own loading distance).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub creatures: Vec<Creature>,
    /// The multiplayer session the player is in; `None` in single player or when the
    /// game doesn't expose one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<MultiplayerSession>,
    /// The world or save that's loaded; `None` in menus or when the game doesn't expose it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub world: Option<GameWorld>,
    /// AI companions the game reports details for.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub companions: Vec<CompanionStatus>,
    /// Time, season and weather, for games that expose them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<Environment>,
    /// Where the player's things are after dying, while they're on the ground, in games
    /// that drop them somewhere of their own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dropped_bag: Option<Vec3>,
    /// The player is dying or dead right now.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dying: bool,
    /// The player is inside a dungeon, in games where that's not its own map layer.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub indoors: bool,
    /// Milestones reached in this world, as `game.json`'s checklist names them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub progress: Vec<String>,
    /// Places the game counts as discovered.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub visited: Vec<Vec3>,
    /// The colors of the game's own interface right now, for games that expose them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub palette: Option<Palette>,
}

impl WorldSnapshot {
    /// Drops what has a position that isn't a number. Games hand those out now and then (an
    /// object being torn down, a player still spawning), and JSON has no way to write one:
    /// the app would refuse the whole message.
    pub fn sanitize(&mut self) {
        if let Some(local) = &mut self.local {
            if !local.position.is_finite() {
                self.local = None;
            } else {
                local.forward = local.forward.filter(|f| f.is_finite());
                local.camera = local.camera.filter(CameraView::is_finite);
            }
        }
        self.others.retain(|p| p.position.is_finite());
        for other in &mut self.others {
            other.forward = other.forward.filter(|f| f.is_finite());
        }
        self.markers.retain(|m| m.position.is_finite());
        self.creatures.retain(|c| c.position.is_finite());
        for companion in &mut self.companions {
            companion.position = companion.position.filter(|p| p.is_finite());
            companion.stats.retain(|s| s.value.is_finite() && s.max.is_finite());
        }
        self.dropped_bag = self.dropped_bag.filter(|p| p.is_finite());
        self.visited.retain(|p| p.is_finite());
    }
}

/// What changed since the last [`WorldSnapshot`]. Sent in its place: looking around would
/// otherwise send every marker 30 times a second. The lists that can be long (`Option`s)
/// only come when they changed; the rest is small.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SnapshotUpdate {
    pub frame: u64,
    pub local: Option<LocalPlayer>,
    pub others: Vec<RemotePlayer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub markers: Option<Vec<Marker>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub creatures: Option<Vec<Creature>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub companions: Vec<CompanionStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<Environment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dropped_bag: Option<Vec3>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dying: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub indoors: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<Vec<String>>,
    /// A late-game Enshrouded world has hundreds of these.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visited: Option<Vec<Vec3>>,
    /// Creatures near the player that moved since they were last sent, in between two of the
    /// `creatures` lists: those only come once something has moved far enough to matter on
    /// the map, which is too coarse for markers over the game.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub moves: Vec<CreatureMove>,
}

impl SnapshotUpdate {
    /// Applies this to `snapshot`, leaving lists that didn't change as they were.
    pub fn apply(self, snapshot: &mut WorldSnapshot) {
        snapshot.frame = self.frame;
        snapshot.local = self.local;
        snapshot.others = self.others;
        snapshot.companions = self.companions;
        snapshot.environment = self.environment;
        snapshot.dropped_bag = self.dropped_bag;
        snapshot.dying = self.dying;
        snapshot.indoors = self.indoors;
        if let Some(progress) = self.progress {
            snapshot.progress = progress;
        }
        if let Some(visited) = self.visited {
            snapshot.visited = visited;
        }
        if let Some(markers) = self.markers {
            snapshot.markers = markers;
        }
        if let Some(creatures) = self.creatures {
            snapshot.creatures = creatures;
        }
        // The moves come in the list's order: each is looked for from where the last was, and
        // round to the start for the ones that don't.
        let mut from = 0;
        for CreatureMove { id, position } in self.moves {
            let creatures = &mut snapshot.creatures;
            if let Some(i) = (from..creatures.len()).chain(0..from).find(|&i| creatures[i].id == id) {
                creatures[i].position = position;
                from = i + 1;
            }
        }
    }
}

/// Where a creature is now (see [`SnapshotUpdate::moves`]).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CreatureMove {
    /// `Creature::id`
    pub id: String,
    pub position: Vec3,
}

/// Colors of a game's interface, each as "#rrggbb", so the app can match it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Palette {
    /// What the game highlights with.
    pub accent: String,
    /// What its panels are filled with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface: Option<String>,
    /// Text on them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink: Option<String>,
}

/// One of a companion's stats, as the game names it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CompanionStat {
    pub name: String,
    pub value: f32,
    pub max: f32,
}

/// What's known about an AI companion right now.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct CompanionStatus {
    /// Stable id for the companion in this game.
    pub id: String,
    pub name: String,
    pub position: Option<Vec3>,
    pub alive: bool,
    pub injured: bool,
    /// What they're doing, when the game says.
    pub activity: Option<String>,
    pub stats: Vec<CompanionStat>,
}

/// Something to find at a place. `taken` is only known for one-off finds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlaceItem {
    pub name: String,
    pub taken: bool,
}

/// A kind of thing to find at a place.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlaceLoot {
    pub title: String,
    pub items: Vec<PlaceItem>,
}

/// What the game's own map says about a place.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlaceInfo {
    pub name: String,
    pub level: i32,
    /// How much of it has been scavenged, in percent. `None` if there's nothing to scavenge.
    pub scavenged: Option<u8>,
    pub loot: Vec<PlaceLoot>,
}

/// Something to do in the game the way its own developer console does it (see
/// `Capabilities::console`). Items, skills, afflictions, weathers and animals are named
/// as the game names them; what the game has is in `ConsoleStatus::offers`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum ConsoleAction {
    /// Changes nothing: how the player is, and what the game offers.
    Status,
    /// Puts `count` of an item in the player's inventory, at `condition` percent (the
    /// game's own condition for it with `None`).
    AddItem { item: String, count: u32, condition: Option<u8> },
    /// Sets a skill to `level` (from 1).
    SetSkill { skill: String, level: u8 },
    /// Fills one of the player's bars to `percent`.
    SetStat { stat: ConsoleStat, percent: f32 },
    /// Cures `affliction`, or every affliction with `None`.
    Cure { affliction: Option<String> },
    /// Sets the time of day (hour 0 to 23).
    SetTime { hour: u8 },
    SetWeather { weather: String },
    /// Brings an animal in, a little way from the player.
    Spawn { animal: String },
    /// Reveals the map of the region the player is in.
    RevealMap,
}

/// One of the player's bars, as the game shows them: full is good.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConsoleStat {
    Condition,
    /// Calories.
    Hunger,
    Thirst,
    /// Rest.
    Fatigue,
    /// Warmth.
    Cold,
}

/// How full a bar is.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ConsoleStatValue {
    pub stat: ConsoleStat,
    pub percent: f32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConsoleSkill {
    pub skill: String,
    pub level: u8,
    pub max: u8,
}

/// What the console can do in the game as it is now: the names each action takes.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ConsoleOffers {
    pub items: bool,
    pub skills: Vec<String>,
    pub stats: Vec<ConsoleStat>,
    pub cures: Vec<String>,
    pub cure_all: bool,
    pub time: bool,
    pub weathers: Vec<String>,
    pub animals: Vec<String>,
    pub reveal_map: bool,
}

/// The player after a console action.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct ConsoleStatus {
    pub stats: Vec<ConsoleStatValue>,
    pub skills: Vec<ConsoleSkill>,
    pub offers: ConsoleOffers,
}

/// Something a companion can be told to do.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompanionOrderOption {
    /// Sent back with `AppMessage::CompanionOrder`; only the agent interprets it.
    pub id: String,
    /// Heading it's listed under.
    pub group: String,
    pub label: String,
}

/// Time, season and weather in the world.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Environment {
    /// Days survived, when the game counts them.
    pub day: Option<u32>,
    pub hour: u8,
    pub minute: u8,
    pub season: Option<String>,
    pub weather: Option<String>,
    /// For games with wind that matters, like sailing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wind: Option<Wind>,
}

/// Which way the wind blows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Wind {
    /// Where it blows to, clockwise from north.
    pub degrees: u16,
    /// How strong it is, 0 to 100.
    pub strength: u8,
}

/// A world or save, so the app can keep found items, pins and explored areas apart
/// for each one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GameWorld {
    /// Stable for this world across sessions (e.g. the save's id), different for other
    /// worlds of the same game. Unique within the game, not across games.
    pub id: String,
    /// The world's name as the game shows it, if it has one.
    pub name: Option<String>,
    pub kind: WorldKind,
}

/// How the player is in the world.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorldKind {
    /// Their own world, alone.
    SinglePlayer,
    /// Their own world, with others joining.
    Hosted,
    /// Someone else's world.
    Joined,
}

/// A multiplayer session, as every player in it sees it: lets copies of the app in the
/// same game find each other.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MultiplayerSession {
    /// The same for everyone in the session (e.g. the Steam lobby), different elsewhere.
    pub id: String,
    /// This player's name as the others see it.
    pub player_name: Option<String>,
}

/// What a creature is to the player.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CreatureKind {
    /// Attacks players (cannibals, mutants).
    Hostile,
    /// Wildlife.
    Animal,
    /// On the player's side (companions).
    Friendly,
}

/// A creature near the player.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Creature {
    /// Stable while the creature is around.
    pub id: String,
    pub kind: CreatureKind,
    /// What it is, as the game names it (e.g. "Fingers", "Deer").
    pub name: String,
    /// What it is in any language, for games that name it in the player's. This, or else the
    /// name, is its key in the map pack's `icons/creatures.json`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub species: Option<String>,
    pub position: Vec3,
}

/// What a hotkey does. Kept as an enum so new actions stay type-checked on both ends.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HotkeyAction {
    ToggleMap,
    /// Zoom the mini-map in or out (the full map handles its own keys while focused).
    ZoomIn,
    ZoomOut,
    /// Return to where the player was before their last teleport.
    TeleportBack,
    /// Drop a pin where the player stands.
    QuickMark,
    /// Track the closest thing not found yet.
    NearestUnfound,
    /// Accept the latest request from another player: to track something, or be teleported.
    AcceptRequest,
    /// Turn the latest request from another player down.
    DismissRequest,
    /// Teleport everyone else in the world to the player.
    BringEveryone,
}

/// What's pressed on a controller while the map has it (see [`AppMessage::Controller`]).
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct ControllerState {
    /// The buttons held down, as XInput's `XINPUT_GAMEPAD_*` bits.
    pub buttons: u16,
    /// How far each stick is pushed right and up, -1..1. Rest is exactly 0.
    pub left: [f32; 2],
    pub right: [f32; 2],
    /// How far each trigger is pulled, 0..1: left, right.
    pub triggers: [f32; 2],
}

/// A key binding using Windows virtual-key codes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hotkey {
    pub action: HotkeyAction,
    pub vk: u16,
    #[serde(default)]
    pub ctrl: bool,
    #[serde(default)]
    pub shift: bool,
    #[serde(default)]
    pub alt: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LogLevel {
    Debug,
    Info,
    Warn,
    Error,
}

/// Details for a localized landing notice. A pending landing is not an arrival.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TeleportNote {
    AwaitingGround,
    SeaSurface,
    Via { destination: String, meters: f64 },
    Nearest { destination: String, meters: f64 },
    NearestUnlocked { destination: String, meters: f64 },
    /// The target is in another part of the world that the game loads first (a region or
    /// a building in The Long Dark), named as the map names it. The player lands once it
    /// has loaded.
    LoadingArea { destination: String },
}

/// Where to teleport.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TeleportTarget {
    /// World position. When `snap_to_ground` is set, the agent resolves the height
    /// itself (terrain/raycast), so the map can teleport to pins without a known Y.
    /// `layer` is what's at that position: a surface spot can be within a cave's bounds,
    /// and only the app knows which it is. Snapping always means the surface.
    /// `scene` is the part of the world a pin there belongs to, as the pin's id names it,
    /// for a game whose parts' areas overlap on the map (The Long Dark's regions): the
    /// spot is that part's, whichever area the map shows there.
    Position {
        position: Vec3,
        snap_to_ground: bool,
        #[serde(default)]
        layer: WorldLayer,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        scene: Option<String>,
    },
    /// Another player's or a companion marker's current position.
    Player { id: String },
}

/// One object found by a world export.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExportEntry {
    /// Provider-defined kind, e.g. `pickup` or `gps_locator`.
    pub kind: String,
    pub name: String,
    pub position: Vec3,
    /// Whether the object was active in the scene when exported.
    pub active: bool,
    /// Provider-defined details (item id, item type, terrain height, …).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub props: BTreeMap<String, String>,
}

/// Floor heights of one cave, sampled on a regular grid seen from above (dev tooling
/// renders them into the underground map layer).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct CaveScan {
    /// Game-defined id of the cave (an area bit in Sons of the Forest).
    pub area: i32,
    /// World position of the grid's first cell corner (east, north axes).
    pub origin_x: f32,
    pub origin_z: f32,
    /// Cell edge length in world units.
    pub cell: f32,
    pub width: u32,
    pub height: u32,
    /// Floors found per cell, highest first, as `layers` planes of `width * height`
    /// little-endian i16 decimeters (`i16::MIN` = none), base64-encoded.
    pub layers: u32,
    pub floors: String,
    /// Free height above each floor in decimeters (same layout), capped by the scan.
    pub clearance: String,
}

/// Snapshot of the world's static content (items, points of interest), used by dev
/// tooling to build a game's pin data.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct WorldExport {
    pub game: String,
    pub entries: Vec<ExportEntry>,
    /// Diagnostics: counts per scanned type, members that failed to resolve, …
    pub notes: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub caves: Vec<CaveScan>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentMessage {
    Hello {
        protocol_version: u32,
        agent_version: String,
        /// Game id (matches `games/<id>/game.json`), if a provider recognized the game.
        game: Option<String>,
        capabilities: Capabilities,
        /// File name the agent was loaded from; lets the app detect and replace an
        /// outdated agent that is still loaded in a running game.
        #[serde(default)]
        module: Option<String>,
        /// The agent understands [`AppMessage::Controller`].
        #[serde(default)]
        controller: bool,
    },
    Snapshot(Box<WorldSnapshot>),
    /// Changes to the last [`AgentMessage::Snapshot`].
    SnapshotUpdate(Box<SnapshotUpdate>),
    HotkeyPressed { action: HotkeyAction },
    /// What's pressed on the controller now, whenever that changes while the map has it.
    Controller { state: ControllerState },
    TeleportResult {
        request_id: u32,
        ok: bool,
        error: Option<String>,
        /// What the game did instead of an exact teleport, for the player to read (e.g. the
        /// nearest fast travel destination it went to).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<TeleportNote>,
    },
    Log { level: LogLevel, message: String },
    ExportResult { request_id: u32, export: Option<WorldExport>, error: Option<String> },
    PathResult { request_id: u32, path: Option<PathInfo>, error: Option<String> },
    RouteCheckResult { request_id: u32, check: Option<RouteCheck>, error: Option<String> },
    GroundProbeResult { request_id: u32, points: Option<Vec<GroundPoint>>, error: Option<String> },
    CompanionOrdersResult { request_id: u32, orders: Option<Vec<CompanionOrderOption>>, error: Option<String> },
    CompanionOrderResult { request_id: u32, ok: bool, error: Option<String> },
    /// Whether the game accepted a map action for processing. This does not
    /// guarantee delivery on other players' machines.
    MapActionResult { request_id: u32, error: Option<String> },
    PlaceInfoResult { request_id: u32, place: Option<PlaceInfo>, error: Option<String> },
    ConsoleResult { request_id: u32, status: Option<ConsoleStatus>, error: Option<String> },
    WorldMapResult { request_id: u32, map: Option<WorldMap>, error: Option<String> },
    /// What's in an area of the world now, replacing what it had.
    ZonePins(ZonePins),
}

impl AgentMessage {
    /// Drops what has a position that isn't a number, for the reason
    /// [`WorldSnapshot::sanitize`] gives. (A [`GroundPoint`] without a height is one
    /// without a floor, which is what its `null` reads as.)
    pub fn sanitize(&mut self) {
        match self {
            Self::Snapshot(snapshot) => snapshot.sanitize(),
            Self::ZonePins(zone) => zone.pins.retain(|p| p.position.is_finite()),
            Self::WorldMapResult { map: Some(WorldMap { pins: Some(pins), .. }), .. } => pins.retain(|p| p.position.is_finite()),
            Self::PathResult { path: Some(path), .. } => path.corners.retain(|c| c.is_finite()),
            Self::ExportResult { export: Some(export), .. } => {
                export.entries.retain(|e| e.position.is_finite());
                export.caves.retain(|c| c.origin_x.is_finite() && c.origin_z.is_finite() && c.cell.is_finite());
            }
            _ => {}
        }
    }
}

/// Everything remembered in one area (see `Provider::next_zone_pins`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ZonePins {
    pub x: i32,
    pub y: i32,
    pub pins: Vec<WorldPin>,
}

/// What the agent read from a world whose map only exists at runtime (see
/// `AppMessage::ReadWorldMap`). The pictures are too big for the pipe: they're in the
/// folder the app gave, as `terrain.rgb` and `explored.bin`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorldMap {
    /// Pixels per side of `terrain.rgb` (8-bit RGB, row 0 is the map's north edge).
    pub size: u32,
    /// The world's places; `None` when they couldn't be read this time (the ones read
    /// before still stand).
    pub pins: Option<Vec<WorldPin>>,
}

/// A pin the player placed in the app, to show on the game's own map.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GamePin {
    pub name: String,
    pub position: Vec3,
}

/// A place in a world, in the same form as a map pack's pins.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WorldPin {
    /// Stable for this place in this world.
    pub id: String,
    /// Category id from the game's `game.json`.
    pub category: String,
    pub name: String,
    pub position: Vec3,
    /// Only shown once the player chooses to, or finds it the way the game intends.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
    /// Seconds until it can be gathered again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub respawn_seconds: Option<u32>,
    /// When it can be gathered again (ms since the epoch), set by the app on arrival.
    #[serde(default, rename = "respawnAt", skip_serializing_if = "Option::is_none")]
    pub respawn_at: Option<u64>,
}

/// Which legs of a route can't be walked right now (see `AppMessage::CheckRoute`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RouteCheck {
    /// Indices `i` of blocked legs, from `points[i]` to `points[i + 1]`.
    pub blocked: Vec<u32>,
    /// Legs checked, from the start: long routes are checked within a time budget.
    pub checked: u32,
}

/// The ground under a probed point (see `AppMessage::ProbeGround`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct GroundPoint {
    /// Height of the floor nearest the point, if there's one close by.
    pub y: Option<f32>,
    /// Whether the camera can see that floor point (nothing solid in between).
    pub visible: bool,
}

/// A walking route (see `AppMessage::FindPath`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PathInfo {
    /// Corner points from the player to the destination.
    pub corners: Vec<Vec3>,
    /// False when the destination can't be reached; the route ends as close as it gets.
    pub complete: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AppMessage {
    Hello { protocol_version: u32 },
    SetHotkeys { hotkeys: Vec<Hotkey> },
    /// Upper bound on snapshot rate. The agent only sends when something changed.
    SetStreamRate { max_hz: u32 },
    /// The full map opened: a moment when a slow refresh won't be felt in the game.
    MapOpened,
    /// The open map took the keyboard from the game, or gave it back. Only said where the
    /// agent can't see it: in Wine, the app's windows don't exist.
    MapInFront { in_front: bool },
    /// Who the player's controller is for. Only for agents that say they understand it
    /// (`AgentMessage::Hello`).
    Controller {
        /// The map: the game sees a controller nobody touches, and the app is told what's
        /// pressed. Otherwise the game has it as if the agent weren't there.
        to_map: bool,
        /// Holding both sticks down opens the map.
        opens_map: bool,
    },
    Teleport { request_id: u32, target: TeleportTarget },
    /// Moves another player (their `RemotePlayer::id`), whether or not they have the app:
    /// to `to`, or next to the player without it. See `Capabilities::move_players`. Answered
    /// with `AgentMessage::TeleportResult`.
    MovePlayer { request_id: u32, player: String, to: Option<TeleportTarget> },
    /// Moves everyone else in the world next to the player. Answered with
    /// `AgentMessage::TeleportResult`.
    GatherPlayers { request_id: u32 },
    /// Scan the loaded world for items and points of interest (slow; dev tooling).
    ExportWorld { request_id: u32 },
    /// A walking route from the player to `to` on the game's navigation mesh.
    FindPath { request_id: u32, to: Vec3 },
    /// Checks, against the world as it is now, that a player can walk from each point
    /// to the next (points on the floor, about a meter apart).
    CheckRoute { request_id: u32, points: Vec<Vec3> },
    /// Snaps points near the player to the floor and tells which the camera can see.
    ProbeGround { request_id: u32, points: Vec<Vec3> },
    /// What `companion` can be told to do right now.
    CompanionOrders { request_id: u32, companion: String },
    /// What the game says about the place at `position`.
    PlaceInfo { request_id: u32, position: Vec3 },
    /// Tells `companion` to do `order` (an id from `CompanionOrders`).
    CompanionOrder { request_id: u32, companion: String, order: String },
    /// Does something in the game the way its developer console does (see
    /// `Capabilities::console`). Answered with `AgentMessage::ConsoleResult`.
    Console { request_id: u32, action: ConsoleAction },
    /// Reads the map of `world` (its `GameWorld::id`, as the agent reported it) into `dir`,
    /// if that's still the loaded world: where it's explored, always, and the terrain if
    /// `terrain` is set (it's the same every time, so it's read once).
    ReadWorldMap { request_id: u32, dir: String, world: String, terrain: bool },
    /// The player's pins in this world, all of them: the game's map is brought in line.
    SetGamePins { pins: Vec<GamePin> },
    /// Pings `position` the way the game does, for everyone in the world.
    GamePing { request_id: u32, position: Vec3 },
    /// Mirror one tracked resource. Only the app's own choice can be cleared.
    SurveyResource { request_id: u32, world: String, row: Option<String> },
    /// Sets the game's own waypoint to `position`, or clears it with `None`, the way the
    /// game's map does: players without the app see it as the waypoint.
    SetGameWaypoint { position: Option<Vec3> },
    /// The player's options for this game that the agent acts on, by name.
    SetGameOptions { options: BTreeMap<String, bool> },
    /// Unhook and unload the agent from the game process.
    Detach,
}

/// Encodes one message as a single JSON line (with trailing `\n`).
pub fn encode_line<T: Serialize>(msg: &T) -> Vec<u8> {
    let mut buf = Vec::new();
    encode_line_into(msg, &mut buf);
    buf
}

/// Encodes one message into an existing buffer as a single JSON line (with trailing `\n`),
/// in place of what it held.
pub fn encode_line_into<T: Serialize>(msg: &T, buf: &mut Vec<u8>) {
    buf.clear();
    append_line(msg, buf);
}

/// Adds one message to an existing buffer as a single JSON line (with trailing `\n`).
pub fn append_line<T: Serialize>(msg: &T, buf: &mut Vec<u8>) {
    serde_json::to_writer(&mut *buf, msg).expect("protocol messages always serialize");
    buf.push(b'\n');
}

/// Decodes one JSON line (trailing whitespace allowed).
pub fn decode_line<'a, T: Deserialize<'a>>(line: &'a [u8]) -> Result<T, serde_json::Error> {
    serde_json::from_slice(line.trim_ascii_end())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_messages_round_trip() {
        let msgs = vec![
            AgentMessage::Hello {
                protocol_version: PROTOCOL_VERSION,
                agent_version: "0.1.0".into(),
                game: Some("sons-of-the-forest".into()),
                capabilities: Capabilities { live_location: true, teleport: true, other_players: true, hotkeys: true, game_map: false, game_pings: false, resource_survey: false, game_waypoint: false, move_players: MovePlayers::Anyone, gather_players: false, console: false },
                module: Some("game_maps_agent-0123.dll".into()),
                controller: true,
            },
            AgentMessage::Controller { state: ControllerState { buttons: 0x1000, left: [0.5, -1.0], right: [0.0, 0.25], triggers: [0.0, 1.0] } },
            AgentMessage::Snapshot(Box::new(WorldSnapshot {
                frame: 42,
                local: Some(LocalPlayer {
                    position: Vec3::new(1.0, 2.0, 3.0),
                    forward: Some(Vec3::new(0.0, 0.0, 1.0)),
                    layer: WorldLayer::Caves,
                    camera: None,
                    color: Some([90, 170, 24]),
                    character: Some("Max".into()),
                    scene: Some("LakeRegion".into()),
                }),
                others: vec![RemotePlayer {
                    id: "7".into(),
                    name: "Kelvin".into(),
                    color: Some([255, 0, 128]),
                    character: None,
                    position: Vec3::new(-5.0, 0.5, 10.0),
                    forward: None,
                }],
                markers: vec![Marker {
                    id: "m1".into(),
                    kind: MarkerKind::Companion,
                    label: Some("Kelvin".into()),
                    appearance: None,
                    translate_label: false,
                    icon: Some("RobbyLogo".into()),
                    position: Vec3::new(3.0, 4.0, 5.0),
                }],
                creatures: vec![Creature { id: "actor:1".into(), kind: CreatureKind::Hostile, name: "Fingers".into(), species: Some("7".into()), position: Vec3::new(6.0, 7.0, 8.0) }],
                session: Some(MultiplayerSession { id: "lobby:1".into(), player_name: Some("A".into()) }),
                world: Some(GameWorld { id: "sp:42".into(), name: Some("Island".into()), kind: WorldKind::SinglePlayer }),
                companions: vec![CompanionStatus {
                    id: "kelvin".into(),
                    name: "Kelvin".into(),
                    position: Some(Vec3::new(1.0, 2.0, 3.0)),
                    alive: true,
                    injured: false,
                    activity: Some("Logs".into()),
                    stats: vec![CompanionStat { name: "Health".into(), value: 90.0, max: 100.0 }],
                }],
                environment: Some(Environment { day: Some(3), hour: 14, minute: 5, season: Some("Summer".into()), weather: None, wind: None }),
                dropped_bag: Some(Vec3::new(7.0, 8.0, 9.0)),
                dying: true,
                indoors: false,
                progress: vec![],
                visited: Default::default(),
                palette: Some(Palette { accent: "#ffe88d".into(), surface: Some("#172e38".into()), ink: None }),
            })),
            AgentMessage::HotkeyPressed { action: HotkeyAction::ToggleMap },
            AgentMessage::HotkeyPressed { action: HotkeyAction::QuickMark },
            AgentMessage::CompanionOrdersResult {
                request_id: 8,
                orders: Some(vec![CompanionOrderOption { id: "follow".into(), group: "Basics".into(), label: "Follow me".into() }]),
                error: None,
            },
            AgentMessage::MapActionResult { request_id: 12, error: Some("unavailable".into()) },
            AgentMessage::CompanionOrderResult { request_id: 9, ok: false, error: Some("Kelvin isn't around".into()) },
            AgentMessage::ConsoleResult {
                request_id: 10,
                status: Some(ConsoleStatus {
                    stats: vec![ConsoleStatValue { stat: ConsoleStat::Thirst, percent: 80.5 }],
                    skills: vec![ConsoleSkill { skill: "Archery".into(), level: 3, max: 5 }],
                    offers: ConsoleOffers { items: true, skills: vec!["Archery".into()], stats: vec![ConsoleStat::Cold], cure_all: true, ..Default::default() },
                }),
                error: None,
            },
            AgentMessage::ConsoleResult { request_id: 11, status: None, error: Some("not in a game".into()) },
            AgentMessage::HotkeyPressed { action: HotkeyAction::ZoomOut },
            AgentMessage::TeleportResult { request_id: 3, ok: false, error: Some("not in world".into()), note: None },
            AgentMessage::TeleportResult { request_id: 4, ok: true, error: None, note: Some(TeleportNote::NearestUnlocked { destination: "Ancient Spire".into(), meters: 123.5 }) },
            AgentMessage::Log { level: LogLevel::Warn, message: "x".into() },
            AgentMessage::RouteCheckResult { request_id: 6, check: Some(RouteCheck { blocked: vec![2, 3], checked: 9 }), error: None },
            AgentMessage::GroundProbeResult {
                request_id: 7,
                points: Some(vec![GroundPoint { y: Some(1.5), visible: true }, GroundPoint { y: None, visible: false }]),
                error: None,
            },
            AgentMessage::ExportResult {
                request_id: 4,
                export: Some(WorldExport {
                    game: "g".into(),
                    entries: vec![ExportEntry {
                        kind: "pickup".into(),
                        name: "Rope".into(),
                        position: Vec3::new(1.0, 2.0, 3.0),
                        active: true,
                        props: BTreeMap::from([("item_id".into(), "403".into())]),
                    }],
                    notes: vec![],
                    caves: vec![],
                }),
                error: None,
            },
        ];
        for msg in msgs {
            let line = encode_line(&msg);
            assert_eq!(line.last(), Some(&b'\n'));
            assert!(!line[..line.len() - 1].contains(&b'\n'));
            let back: AgentMessage = decode_line(&line).unwrap();
            assert_eq!(back, msg);
        }
    }

    #[test]
    fn an_agent_from_before_controllers_says_hello_without_them() {
        let line = br#"{"type":"hello","protocol_version":9,"agent_version":"0.11.0","game":null,"capabilities":{"live_location":true,"teleport":true,"other_players":true,"hotkeys":true}}"#;
        let AgentMessage::Hello { controller, .. } = decode_line(line).unwrap() else { panic!("a hello") };
        assert!(!controller);
    }

    #[test]
    fn positions_that_are_not_numbers_never_reach_the_wire() {
        let nan = Vec3::new(f32::NAN, 0.0, 0.0);
        let at = Vec3::new(1.0, 2.0, 3.0);
        let mut snapshot = WorldSnapshot {
            local: Some(LocalPlayer { position: at, forward: Some(nan), layer: WorldLayer::Surface, camera: None, color: None, character: None, scene: None }),
            others: vec![
                RemotePlayer { id: "1".into(), name: "A".into(), color: None, character: None, position: nan, forward: None },
                RemotePlayer { id: "2".into(), name: "B".into(), color: None, character: None, position: at, forward: Some(Vec3::new(f32::INFINITY, 0.0, 0.0)) },
            ],
            markers: vec![Marker { id: "m".into(), kind: MarkerKind::Locator, label: None, appearance: None, translate_label: false, icon: None, position: nan }],
            creatures: vec![Creature { id: "c".into(), kind: CreatureKind::Animal, name: "Deer".into(), species: None, position: nan }],
            companions: vec![CompanionStatus {
                id: "k".into(),
                name: "Kelvin".into(),
                position: Some(nan),
                alive: true,
                stats: vec![CompanionStat { name: "Health".into(), value: f32::NAN, max: 100.0 }],
                ..Default::default()
            }],
            dropped_bag: Some(nan),
            visited: vec![nan, at],
            ..Default::default()
        };
        snapshot.sanitize();
        let message = AgentMessage::Snapshot(Box::new(snapshot));
        let back: AgentMessage = decode_line(&encode_line(&message)).expect("what was sent can be read");
        let AgentMessage::Snapshot(back) = back else { panic!("a snapshot") };
        assert_eq!(back.local.as_ref().and_then(|l| l.forward), None);
        assert_eq!(back.others.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["2"]);
        assert_eq!(back.others[0].forward, None);
        assert!(back.markers.is_empty() && back.creatures.is_empty());
        assert_eq!((back.companions[0].position, back.companions[0].stats.len()), (None, 0));
        assert_eq!((back.dropped_bag, back.visited.as_slice()), (None, [at].as_slice()));

        let mut lost = WorldSnapshot { local: Some(LocalPlayer { position: nan, forward: None, layer: WorldLayer::Surface, camera: None, color: None, character: None, scene: None }), ..Default::default() };
        lost.sanitize();
        assert_eq!(lost.local, None);
    }

    #[test]
    fn answers_with_positions_that_are_not_numbers_can_still_be_read() {
        let nan = Vec3::new(0.0, f32::NAN, 0.0);
        let at = Vec3::new(1.0, 2.0, 3.0);
        let pin = |id: &str, position| WorldPin { id: id.into(), category: "ore".into(), name: "Ore".into(), position, hidden: false, respawn_seconds: None, respawn_at: None };
        let entry = |name: &str, position| ExportEntry { kind: "pickup".into(), name: name.into(), position, active: true, props: BTreeMap::new() };
        let cave = |cell| CaveScan { cell, ..Default::default() };
        let read = |mut message: AgentMessage| {
            message.sanitize();
            decode_line::<AgentMessage>(&encode_line(&message)).expect("what was sent can be read")
        };

        let AgentMessage::ZonePins(zone) = read(AgentMessage::ZonePins(ZonePins { x: 1, y: 2, pins: vec![pin("a", nan), pin("b", at)] })) else { panic!() };
        assert_eq!(zone.pins, [pin("b", at)]);
        let map = WorldMap { size: 16, pins: Some(vec![pin("a", at), pin("b", nan)]) };
        let AgentMessage::WorldMapResult { map: Some(map), .. } = read(AgentMessage::WorldMapResult { request_id: 1, map: Some(map), error: None }) else { panic!() };
        assert_eq!(map.pins, Some(vec![pin("a", at)]));
        let path = PathInfo { corners: vec![at, nan, at], complete: true };
        let AgentMessage::PathResult { path: Some(path), .. } = read(AgentMessage::PathResult { request_id: 2, path: Some(path), error: None }) else { panic!() };
        assert_eq!(path.corners, [at, at]);
        let export = WorldExport { entries: vec![entry("a", nan), entry("b", at)], caves: vec![cave(f32::INFINITY), cave(2.0)], ..Default::default() };
        let AgentMessage::ExportResult { export: Some(export), .. } = read(AgentMessage::ExportResult { request_id: 3, export: Some(export), error: None }) else { panic!() };
        assert_eq!((export.entries, export.caves), (vec![entry("b", at)], vec![cave(2.0)]));
        let points = vec![GroundPoint { y: Some(f32::NAN), visible: true }];
        let AgentMessage::GroundProbeResult { points: Some(points), .. } = read(AgentMessage::GroundProbeResult { request_id: 4, points: Some(points), error: None }) else { panic!() };
        assert_eq!(points, [GroundPoint { y: None, visible: true }]);
    }

    #[test]
    fn an_update_leaves_the_lists_it_does_not_carry() {
        let mut snapshot = WorldSnapshot { progress: vec!["boss".into()], visited: vec![Vec3::ZERO], indoors: true, ..Default::default() };
        let update = SnapshotUpdate {
            frame: 9,
            local: None,
            others: vec![],
            markers: None,
            creatures: None,
            companions: vec![],
            environment: None,
            dropped_bag: None,
            dying: false,
            indoors: false,
            progress: None,
            visited: Some(vec![]),
            moves: vec![CreatureMove { id: "b".into(), position: Vec3::new(1.0, 0.0, 0.0) }, CreatureMove { id: "gone".into(), position: Vec3::ZERO }],
        };
        let creature = |id: &str| Creature { id: id.into(), kind: CreatureKind::Hostile, name: "Ant".into(), species: None, position: Vec3::ZERO };
        snapshot.creatures = vec![creature("a"), creature("b")];
        update.apply(&mut snapshot);
        assert_eq!((snapshot.frame, snapshot.indoors), (9, false));
        assert_eq!(snapshot.creatures.iter().map(|c| c.position.x).collect::<Vec<_>>(), [0.0, 1.0]);
        assert_eq!(snapshot.progress, ["boss"]);
        assert!(snapshot.visited.is_empty());
    }

    #[test]
    fn app_messages_round_trip() {
        let msgs = vec![
            AppMessage::Hello { protocol_version: PROTOCOL_VERSION },
            AppMessage::SetHotkeys {
                hotkeys: vec![
                    Hotkey { action: HotkeyAction::ToggleMap, vk: 0x4D, ctrl: false, shift: false, alt: false },
                    Hotkey { action: HotkeyAction::ZoomIn, vk: 0x6B, ctrl: false, shift: false, alt: false },
                ],
            },
            AppMessage::SetStreamRate { max_hz: 30 },
            AppMessage::MapOpened,
            AppMessage::Controller { to_map: true, opens_map: false },
            AppMessage::Teleport {
                request_id: 1,
                target: TeleportTarget::Position { position: Vec3::new(1.0, 0.0, 2.0), snap_to_ground: true, layer: WorldLayer::Caves, scene: Some("LakeRegion".into()) },
            },
            AppMessage::GamePing { request_id: 3, position: Vec3::ZERO },
            AppMessage::SurveyResource { request_id: 4, world: "park".into(), row: Some("PIneconePiece".into()) },
            AppMessage::SurveyResource { request_id: 5, world: "park".into(), row: None },
            AppMessage::Teleport { request_id: 2, target: TeleportTarget::Player { id: "7".into() } },
            AppMessage::ExportWorld { request_id: 5 },
            AppMessage::CheckRoute { request_id: 6, points: vec![Vec3::new(1.0, 2.0, 3.0), Vec3::new(2.0, 2.0, 3.0)] },
            AppMessage::ProbeGround { request_id: 7, points: vec![Vec3::new(1.0, 2.0, 3.0)] },
            AppMessage::Console { request_id: 8, action: ConsoleAction::AddItem { item: "GEAR_Hatchet".into(), count: 2, condition: Some(50) } },
            AppMessage::Console { request_id: 9, action: ConsoleAction::SetStat { stat: ConsoleStat::Fatigue, percent: 100.0 } },
            AppMessage::Console { request_id: 10, action: ConsoleAction::Cure { affliction: None } },
            AppMessage::Console { request_id: 11, action: ConsoleAction::RevealMap },
            AppMessage::Detach,
        ];
        for msg in msgs {
            let back: AppMessage = decode_line(&encode_line(&msg)).unwrap();
            assert_eq!(back, msg);
        }
    }

    /// An update that says nothing has changed.
    fn empty_update(frame: u64) -> SnapshotUpdate {
        SnapshotUpdate {
            frame,
            local: None,
            others: vec![],
            markers: None,
            creatures: None,
            companions: vec![],
            environment: None,
            dropped_bag: None,
            dying: false,
            indoors: false,
            progress: None,
            visited: None,
            moves: vec![],
        }
    }

    #[test]
    fn moves_reach_their_creatures_in_any_order() {
        let creature = |id: &str| Creature { id: id.into(), kind: CreatureKind::Hostile, name: "Ant".into(), species: None, position: Vec3::ZERO };
        let moved = |order: &[&str]| {
            let mut snap = WorldSnapshot { creatures: ["a", "b", "c", "d"].map(creature).to_vec(), ..Default::default() };
            let moves = order.iter().enumerate().map(|(i, id)| CreatureMove { id: (*id).into(), position: Vec3::new(i as f32 + 1.0, 0.0, 0.0) }).collect();
            SnapshotUpdate { moves, ..empty_update(2) }.apply(&mut snap);
            snap.creatures.iter().map(|c| c.position.x).collect::<Vec<_>>()
        };
        assert_eq!(moved(&["a", "c", "d"]), [1.0, 0.0, 2.0, 3.0]);
        assert_eq!(moved(&["d", "a", "gone", "c", "b"]), [2.0, 5.0, 4.0, 1.0]);
        // The last one of a creature counts.
        assert_eq!(moved(&["b", "b"]), [0.0, 2.0, 0.0, 0.0]);
        assert_eq!(moved(&["gone"]), [0.0; 4]);
    }

    #[test]
    fn an_update_without_places_keeps_them() {
        let mut snap = WorldSnapshot { visited: vec![Vec3::new(1.0, 2.0, 3.0)], ..Default::default() };
        let update = empty_update(2);
        let line = encode_line(&AgentMessage::SnapshotUpdate(Box::new(update.clone())));
        assert!(!String::from_utf8_lossy(&line).contains("visited") && !String::from_utf8_lossy(&line).contains("moves"));
        update.apply(&mut snap);
        assert_eq!(snap.visited.len(), 1);
    }

    #[test]
    fn wire_format_is_tagged_snake_case() {
        let line = encode_line(&AppMessage::SetStreamRate { max_hz: 20 });
        assert_eq!(std::str::from_utf8(&line).unwrap(), "{\"type\":\"set_stream_rate\",\"max_hz\":20}\n");
    }

    #[test]
    fn pipe_name_is_per_process() {
        assert_eq!(pipe_name(1234), r"\\.\pipe\game-maps-agent-1234");
    }
}
