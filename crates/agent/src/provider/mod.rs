//! Game providers: per-game knowledge of where the player, other players, and the
//! teleport routine live. Everything game-specific in the agent goes here.

mod enshrouded;
mod grounded2;
mod sotf;
mod stranded_deep;
mod subnautica2;
mod sunkenland;
mod valheim;

use game_maps_protocol::{Capabilities, CompanionOrderOption, GamePin, PathInfo, PlaceInfo, ZonePins, TeleportNote, TeleportTarget, Vec3, WorldExport, WorldSnapshot};
use unity_runtime::{Physics, Runtime, Vector3};

pub use crate::engine::Cx;
use crate::engine::{Engine, UnityEngine};
use crate::hook::HookTarget;
use crate::keen::KeenEngine;
use crate::unreal::UnrealEngine;
use crate::worldmap::WorldMapCapture;

/// How far (world units) route ends may be from Unity's NavMesh.
pub(crate) const NAVMESH_SNAP: f32 = 25.0;

/// A game's integration. `E` is its engine; Unity games leave it out.
pub trait Provider<E: Engine = UnityEngine>: Send {
    fn game_id(&self) -> &'static str;
    fn capabilities(&self) -> Capabilities;

    /// Game methods that run every frame, hooked in addition to the engine-level ones.
    fn frame_hooks(&self) -> &'static [HookTarget] {
        &[]
    }

    /// Drains pending human-readable diagnostics (which members resolved, first-scan
    /// results, …). Forwarded to the app's log.
    fn take_notes(&mut self) -> Vec<String>;

    /// The app connected. Snapshots stop while it's away, so objects held from before may
    /// be gone: the world can change meanwhile.
    fn reconnected(&mut self) {}

    /// The full map opened: searches too slow to repeat while playing can run now.
    fn map_opened(&mut self) {}

    /// Reads current world state. Main thread only; must be cheap.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn snapshot(&mut self, cx: &E::Cx<'_>, frame: u64) -> WorldSnapshot;

    /// Teleports the player. A game without an exact teleport may do the nearest thing it
    /// has instead, and says what it did in the note it returns.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn teleport(&mut self, cx: &E::Cx<'_>, target: &TeleportTarget) -> Result<Option<TeleportNote>, String>;

    /// Moves another player to `to`, or next to this one (see `AppMessage::MovePlayer`).
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn move_other(&mut self, _cx: &E::Cx<'_>, _player: &str, _to: Option<&TeleportTarget>) -> Result<(), String> {
        Err("moving other players is not supported for this game".into())
    }

    /// Brings everyone else in the world to this player (see `AppMessage::GatherPlayers`).
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn gather_others(&mut self, _cx: &E::Cx<'_>) -> Result<(), String> {
        Err("moving other players is not supported for this game".into())
    }

    /// Starts exporting the loaded world (items, points of interest, cave layouts) for
    /// dev tooling. The export may span many frames; see [`Provider::poll_export`].
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn begin_export(&mut self, _cx: &E::Cx<'_>) -> Result<(), String> {
        Err("world export is not supported for this game".into())
    }

    /// Work that carries on over frames after a command (a teleport waiting for the
    /// ground to load). Called every frame.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn every_frame(&mut self, _cx: &E::Cx<'_>) {}

    /// Whether [`Provider::every_frame`] has work under way. While it hasn't and no app is
    /// connected, ticks leave the game alone.
    fn carrying_on(&self) -> bool {
        false
    }

    /// Advances a running export; `Some` once it has finished. Called every frame.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn poll_export(&mut self, _cx: &E::Cx<'_>) -> Option<Result<WorldExport, String>> {
        None
    }

    /// A walking route from `from` to `to`. The default uses the engine's navigation
    /// (Unity's NavMesh); games with their own pathfinding override it.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn find_path(&mut self, cx: &E::Cx<'_>, from: Vec3, to: Vec3) -> Result<PathInfo, String> {
        E::find_path(cx, from, to)
    }

    /// What's solid ground and walls for route checks and ground probes, on the surface
    /// or underground.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn solid(&mut self, cx: &E::Cx<'_>, _underground: bool) -> Result<E::Solid, String> {
        E::default_solid(cx)
    }

    /// What `companion` can be told to do right now.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn companion_orders(&mut self, _cx: &E::Cx<'_>, _companion: &str) -> Result<Vec<CompanionOrderOption>, String> {
        Err("this game has no companion orders".into())
    }

    /// What the game says about the place at `at`, for a pin the player opened.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn place_info(&mut self, _cx: &E::Cx<'_>, _at: Vec3) -> Result<PlaceInfo, String> {
        Err("this game has nothing to say about places".into())
    }

    /// Tells `companion` to do `order` (an id from [`Provider::companion_orders`]).
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn companion_order(&mut self, _cx: &E::Cx<'_>, _companion: &str, _order: &str) -> Result<(), String> {
        Err("this game has no companion orders".into())
    }

    /// Reads the map of `world` (a `GameWorld::id`), for games whose worlds are generated,
    /// so no map pack can have them. With `terrain` it includes the picture of the land.
    /// `WORLD_MAP_NOT_READY` while the game hasn't finished building the map (the app asks
    /// again), `WORLD_MAP_OTHER_WORLD` once another world is loaded: checked against the
    /// game as it is now, since the app may have asked for a world the player has left.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn read_world_map(&mut self, _cx: &E::Cx<'_>, _world: &str, _terrain: bool) -> Result<WorldMapCapture, String> {
        Err("this game has no world maps".into())
    }

    /// Brings the game's own map in line with the player's pins (see
    /// `Capabilities::game_map`). It may have to wait for the map to be ready.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn set_game_pins(&mut self, _cx: &E::Cx<'_>, _pins: Vec<GamePin>) {}

    /// Pings `position` the way the game does, for everyone in the world.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn game_ping(&mut self, _cx: &E::Cx<'_>, _position: Vec3) -> Result<(), String> {
        Err("this game has no pings".into())
    }

    /// Follows the tracked resource on the native map while still in `world`.
    /// Pending means that the game is replicating a change. On the next call
    /// inspect the result of that request without issuing the same change again.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn survey_resource(&mut self, _cx: &E::Cx<'_>, _world: &str, _row: Option<&str>) -> Result<std::task::Poll<()>, String> {
        Err("resource tracking is unavailable".into())
    }

    /// Sets the game's own waypoint, or clears it with `None` (see
    /// `Capabilities::game_waypoint`).
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn set_game_waypoint(&mut self, _cx: &E::Cx<'_>, _position: Option<Vec3>) -> Result<(), String> {
        Err("this game has no waypoint".into())
    }

    /// The app went away: undo what only makes sense while it's there.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn app_left(&mut self, _cx: &E::Cx<'_>) {}

    /// The player's options for this game (see `AppMessage::SetGameOptions`).
    fn set_options(&mut self, _options: &std::collections::BTreeMap<String, bool>) {}

    /// Called with each snapshot, for games that remember what's around the player: what
    /// changed in the next area, if anything. Must stay cheap however much is around.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn next_zone_pins(&mut self, _cx: &E::Cx<'_>) -> Option<ZonePins> {
        None
    }

    /// Whether the game is capturing text input (chat), so hotkeys must not fire.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    unsafe fn input_blocked(&mut self, _cx: &E::Cx<'_>) -> bool {
        false
    }
}

/// Picks the provider for the running game, if one exists. Metadata lookups only;
/// safe from any attached thread.
pub fn detect(rt: &Runtime) -> Option<Box<dyn Provider<UnityEngine>>> {
    sotf::SonsOfTheForest::detect(rt)
        .map(|p| Box::new(p) as Box<dyn Provider>)
        .or_else(|| sunkenland::Sunkenland::detect(rt).map(|p| Box::new(p) as Box<dyn Provider>))
        .or_else(|| valheim::Valheim::detect(rt).map(|p| Box::new(p) as Box<dyn Provider>))
        .or_else(|| stranded_deep::StrandedDeep::detect(rt).map(|p| Box::new(p) as Box<dyn Provider>))
}

/// Picks the provider for the running Unreal game, if one exists.
pub fn detect_unreal(engine: &UnrealEngine) -> Option<Box<dyn Provider<UnrealEngine>>> {
    grounded2::Grounded2::detect(engine)
        .map(|p| Box::new(p) as Box<dyn Provider<UnrealEngine>>)
        .or_else(|| subnautica2::Subnautica2::detect(engine).map(|p| Box::new(p) as Box<dyn Provider<UnrealEngine>>))
}

/// Picks the provider for the running Keen engine game, if one exists.
pub fn detect_keen(engine: &KeenEngine) -> Option<Box<dyn Provider<KeenEngine>>> {
    enshrouded::Enshrouded::detect(engine).map(|p| Box::new(p) as Box<dyn Provider<KeenEngine>>)
}

/// Layers games commonly use for things that aren't the world's solid geometry.
const NON_SOLID_LAYERS: &[&str] = &[
    "Water", "UI", "TransparentFX", "Player", "LocalPlayer", "Character", "Characters", "Ragdoll", "Held", "Inventory", "PickUp", "Pickup", "Camera", "HUD",
];

/// Everything but layers commonly used for players, characters, items, water and UI.
///
/// # Safety
/// Must run on an attached thread.
pub(crate) unsafe fn default_solid_mask(cx: &Cx, physics: &Physics) -> i32 {
    physics.mask_without(cx.rt, NON_SOLID_LAYERS)
}

pub(crate) fn to_proto(v: Vector3) -> Vec3 {
    Vec3::new(v.x, v.y, v.z)
}

pub(crate) fn to_unity(v: Vec3) -> Vector3 {
    Vector3 { x: v.x, y: v.y, z: v.z }
}
