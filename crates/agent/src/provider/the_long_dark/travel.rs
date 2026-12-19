//! Teleports. Within the scene the player is in, the game's own
//! `PlayerManager.TeleportPlayer(position, rotation)` (`GameManager.GetPlayerManagerComponent()`).
//! Into another scene, through one of the doors or region exits of the scene the player is
//! in (`LoadScene`: `m_SceneToLoad`, `m_Active`, `Activate()`), the way the player would
//! go through it: the game saves and loads as it always does, and the player is moved
//! once the scene has loaded.
//!
//! Loading a scene without a door (`GameManager.LoadSceneWithLoadingScreen(scene)`) skips
//! what the game sets up for a door: where the player comes out and what's saved of the
//! scene left. It's behind [`DIRECT_SCENE_LOADS`], off.

use std::ffi::c_void;
use std::time::{Duration, Instant};

use unity_runtime::{read_string, Class, Field, ManagedObject, Method, Quaternion, Runtime, Unity, Vector3};

use super::atlas::same_scene;
use super::calls::{kinds, Arg, Call};

/// Load scenes with no door leading there. Off: see the module's description.
pub const DIRECT_SCENE_LOADS: bool = false;

/// How long a door may take to start loading the scene behind it.
const DOOR_TIMEOUT: Duration = Duration::from_secs(20);
/// How long loading the scene may take, all told.
const ARRIVAL_TIMEOUT: Duration = Duration::from_secs(120);
/// Time a scene gets after loading before the player is moved in it: the game places the
/// player and restores what's saved of the scene meanwhile.
const SETTLE: Duration = Duration::from_secs(2);
/// How long the ground at the destination may take to be there once the scene has loaded.
const FLOOR_WAIT: Duration = Duration::from_secs(10);
/// Rays for the ground start this high and reach this far down.
const SKY: f32 = 3000.0;
const DEPTH: f32 = 6000.0;
/// A destination with a height looks this far above and below it for a floor.
const FLOOR_ABOVE: f32 = 1.5;
const FLOOR_BELOW: f32 = 8.0;
/// Arrive this far above the ground.
const CLEARANCE: f32 = 0.3;
/// What's solid in The Long Dark: terrain, buildings, rocks, the train.
pub const SOLID_LAYERS: &[&str] = &["Default", "Ground", "TerrainObject", "Buildings", "GroundNoNavmesh", "Train"];

struct Doors {
    class: Class,
    scene: Field,
    active: Option<Field>,
    activate: Method,
}

/// A teleport into a scene that's loading.
struct Arrival {
    /// The scene's index in the atlas, its name as the game has it and on the map.
    scene: usize,
    key: String,
    name: String,
    /// Where in the scene's own coordinates.
    destination: Vector3,
    snap: bool,
    origin: Option<usize>,
    started: Instant,
    left: bool,
    loaded: Option<Instant>,
}

pub struct Travel {
    manager: Method,
    teleport: Method,
    teleport_pending: Option<Method>,
    dead: Option<Method>,
    climbing: Option<Method>,
    restoring: Vec<Method>,
    doors: Option<Doors>,
    direct: Option<Call>,
    mask: Option<i32>,
    arrival: Option<Arrival>,
}

/// How a teleport into a loading scene went, once it's over.
#[derive(Debug, PartialEq)]
pub enum Landing {
    Arrived(String),
    Failed(String),
}

impl Travel {
    pub fn resolve(rt: &Runtime, game_manager: Class) -> Result<(Self, String), String> {
        let err = |e: unity_runtime::Error| e.to_string();
        let manager = rt.method(game_manager, "GetPlayerManagerComponent", 0).map_err(err)?;
        if !manager.is_static {
            return Err("GameManager.GetPlayerManagerComponent isn't static".into());
        }
        let player = rt.class("", "PlayerManager").map_err(err)?;
        let teleport = rt.method_with_params(player, "TeleportPlayer", &["UnityEngine.Vector3", "UnityEngine.Quaternion"]).map_err(err)?;
        let question = |class: Class, name: &str| rt.method(class, name, 0).ok();
        let restoring = rt
            .class("", "SaveGameSystem")
            .map(|c| ["IsRestoreInProgress", "IsSceneRestoreInProgress"].iter().filter_map(|n| question(c, n)).filter(|m| m.is_static).collect())
            .unwrap_or_default();
        let doors = (|| {
            let class = rt.class("", "LoadScene").ok()?;
            Some(Doors {
                class,
                scene: rt.field_of(class, "m_SceneToLoad", "String").ok()?,
                active: rt.field_of(class, "m_Active", "Boolean").ok(),
                activate: rt.method(class, "Activate", 0).ok()?,
            })
        })();
        let direct = Call::checked(rt, game_manager, "LoadSceneWithLoadingScreen", &kinds(&[Arg::Text(std::ptr::null_mut())])).ok().filter(|c| c.method.is_static);
        let travel = Self {
            manager,
            teleport,
            teleport_pending: question(player, "IsTeleportPending"),
            dead: question(player, "PlayerIsDead"),
            climbing: question(player, "PlayerIsClimbing"),
            restoring,
            doors,
            direct,
            mask: None,
            arrival: None,
        };
        let note = format!(
            "Teleport: doors={} direct loads={} (switched {}) dead check={} climbing check={} restore checks={}",
            travel.doors.as_ref().map_or("none".into(), |d| format!("active flag={}", d.active.is_some())),
            travel.direct.is_some(),
            if DIRECT_SCENE_LOADS { "on" } else { "off" },
            travel.dead.is_some(),
            travel.climbing.is_some(),
            travel.restoring.len()
        );
        Ok((travel, note))
    }

    /// Whether a teleport into another scene is under way.
    pub fn travelling(&self) -> bool {
        self.arrival.is_some()
    }

    unsafe fn player_manager(&self, rt: &Runtime, unity: &Unity) -> Option<*mut ManagedObject> {
        rt.invoke(&self.manager, std::ptr::null_mut(), &mut []).ok().filter(|m| unity.is_alive(*m))
    }

    unsafe fn asks(&self, rt: &Runtime, method: Option<&Method>, on: *mut ManagedObject) -> bool {
        method.is_some_and(|m| rt.invoke(m, if m.is_static { std::ptr::null_mut() } else { on }, &mut []).and_then(|b| rt.unbox::<bool>(b)).unwrap_or(false))
    }

    /// Whether the game is restoring a save or a scene.
    unsafe fn restoring(&self, rt: &Runtime) -> bool {
        self.restoring.iter().any(|m| rt.invoke(m, std::ptr::null_mut(), &mut []).and_then(|b| rt.unbox::<bool>(b)).unwrap_or(false))
    }

    /// Why nothing should be done to the player now, if anything: they're dead, or the game
    /// is loading or moving them.
    ///
    /// # Safety
    /// Main thread only.
    pub unsafe fn busy(&self, rt: &Runtime, unity: &Unity) -> Option<&'static str> {
        if self.travelling() || self.restoring(rt) {
            return Some("the game is loading");
        }
        let manager = self.player_manager(rt, unity)?;
        if self.asks(rt, self.dead.as_ref(), manager) {
            return Some("you're dead");
        }
        self.asks(rt, self.teleport_pending.as_ref(), manager).then_some("the game is moving you")
    }

    /// Whether the game says the player is dead.
    ///
    /// # Safety
    /// Main thread only.
    pub unsafe fn is_dead(&self, rt: &Runtime, unity: &Unity) -> bool {
        self.player_manager(rt, unity).is_some_and(|m| self.asks(rt, self.dead.as_ref(), m))
    }

    /// Why the player can't be moved now, if they can't.
    unsafe fn hindrance(&self, rt: &Runtime, unity: &Unity) -> Result<*mut ManagedObject, String> {
        let manager = self.player_manager(rt, unity).ok_or("not in a game")?;
        if self.asks(rt, self.dead.as_ref(), manager) {
            return Err("you're dead".into());
        }
        if self.asks(rt, self.climbing.as_ref(), manager) {
            return Err("you're climbing a rope: get off it first".into());
        }
        if self.asks(rt, self.teleport_pending.as_ref(), manager) {
            return Err("the game is moving you already".into());
        }
        Ok(manager)
    }

    unsafe fn mask(&mut self, rt: &Runtime, unity: &Unity) -> Result<i32, String> {
        let physics = unity.physics().ok_or("the game's physics isn't available")?;
        if let Some(mask) = self.mask {
            return Ok(mask);
        }
        let mask = physics.mask_of(rt, SOLID_LAYERS);
        if mask == 0 {
            return Err("none of the game's ground layers were found".into());
        }
        Ok(*self.mask.insert(mask))
    }

    /// Where to arrive for `destination`: on the ground below it from the sky with `snap`,
    /// else on the floor near its height, else on the ground.
    unsafe fn landing(&mut self, rt: &Runtime, unity: &Unity, destination: Vector3, snap: bool) -> Result<Option<Vector3>, String> {
        let mask = self.mask(rt, unity)?;
        let physics = unity.physics().ok_or("the game's physics isn't available")?;
        let down = Vector3 { x: 0.0, y: -1.0, z: 0.0 };
        let near = (!snap).then(|| physics.raycast(rt, Vector3 { y: destination.y + FLOOR_ABOVE, ..destination }, down, FLOOR_ABOVE + FLOOR_BELOW, mask)).flatten();
        let hit = near.or_else(|| physics.raycast(rt, Vector3 { y: SKY, ..destination }, down, DEPTH, mask));
        Ok(hit.map(|h| Vector3 { y: h.point.y + CLEARANCE, ..destination }))
    }

    unsafe fn move_player(&self, rt: &Runtime, unity: &Unity, manager: *mut ManagedObject, player: *mut ManagedObject, to: Vector3) -> Result<(), String> {
        let mut at = to;
        let mut facing = unity.rotation(rt, player).unwrap_or(Quaternion { x: 0.0, y: 0.0, z: 0.0, w: 1.0 });
        let mut args = [&mut at as *mut Vector3 as *mut c_void, &mut facing as *mut Quaternion as *mut c_void];
        rt.invoke(&self.teleport, manager, &mut args).map(|_| ()).map_err(|e| format!("the game didn't move you: {e}"))
    }

    /// Moves the player (`player`, their transform) to `destination` in the scene they're in.
    ///
    /// # Safety
    /// Main thread only.
    pub unsafe fn within(&mut self, rt: &Runtime, unity: &Unity, player: *mut ManagedObject, destination: Vector3, snap: bool) -> Result<(), String> {
        if self.arrival.is_some() {
            return Err("you're on your way somewhere already".into());
        }
        let manager = self.hindrance(rt, unity)?;
        let to = self.landing(rt, unity, destination, snap)?.ok_or("there's no ground there")?;
        self.move_player(rt, unity, manager, player, to)
    }

    /// Starts a teleport to `destination` in scene `scene` (`key` as the game names it,
    /// `name` as the map does), through a door of the scene the player is in (`origin`).
    ///
    /// # Safety
    /// Main thread only.
    #[allow(clippy::too_many_arguments)]
    pub unsafe fn elsewhere(&mut self, rt: &Runtime, unity: &Unity, player: *mut ManagedObject, origin: Option<usize>, scene: usize, key: &str, name: &str, destination: Vector3, snap: bool) -> Result<(), String> {
        if self.arrival.is_some() {
            return Err("you're on your way somewhere already".into());
        }
        self.hindrance(rt, unity)?;
        let door = self.door_to(rt, unity, player, key);
        match (door, &self.doors) {
            (Some(door), Some(doors)) => {
                rt.invoke(&doors.activate, door, &mut []).map_err(|e| format!("the way to {name} didn't open: {e}"))?;
            }
            _ if DIRECT_SCENE_LOADS && self.direct.is_some() => {
                let load = self.direct.as_ref().expect("checked above");
                load.call(rt, std::ptr::null_mut(), &[Arg::Text(rt.new_string(key))]).map_err(|e| format!("{name} didn't load: {e}"))?;
            }
            _ => return Err(format!("{name} isn't next to where you are: get to a place that leads there first")),
        }
        self.arrival = Some(Arrival { scene, key: key.to_owned(), name: name.to_owned(), destination, snap, origin, started: Instant::now(), left: false, loaded: None });
        Ok(())
    }

    /// The nearest door or exit of the loaded scenes leading to the scene called `key`.
    unsafe fn door_to(&self, rt: &Runtime, unity: &Unity, player: *mut ManagedObject, key: &str) -> Option<*mut ManagedObject> {
        let doors = self.doors.as_ref()?;
        let here = unity.position(rt, player).ok()?;
        let distance = |p: Vector3| (p.x - here.x).powi(2) + (p.y - here.y).powi(2) + (p.z - here.z).powi(2);
        unity
            .find_objects(rt, doors.class, false)
            .ok()?
            .into_iter()
            .filter(|&d| unity.is_alive(d))
            .filter(|&d| doors.active.is_none_or(|f| f.get::<bool>(d)))
            .filter(|&d| read_string(doors.scene.get(d)).is_some_and(|s| same_scene(&s, key)))
            // Prefabs keep switched-off ones the game never uses (one goes to Mystery Lake
            // from the Pleasant Valley farmhouse's basement hatch).
            .filter(|&d| unity.enabled(rt, d) != Some(false))
            .filter_map(|d| Some((d, distance(unity.position(rt, unity.component_transform(rt, d).ok()?).ok()?))))
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(d, _)| d)
    }

    /// Carries a teleport into another scene on: `scene` is the one loaded now, `player`
    /// the player's transform (null while there's none). Says how it went once it's over.
    ///
    /// # Safety
    /// Main thread only.
    pub unsafe fn every_frame(&mut self, rt: &Runtime, unity: &Unity, scene: Option<usize>, player: *mut ManagedObject) -> Option<Landing> {
        let now = Instant::now();
        let arrival = self.arrival.as_mut()?;
        if scene != arrival.origin {
            arrival.left = true;
        }
        let waited = now - arrival.started;
        if scene != Some(arrival.scene) {
            arrival.loaded = None;
            let failed = if !arrival.left && waited > DOOR_TIMEOUT {
                Some(format!("The way to {} didn't open", arrival.name))
            } else if waited > ARRIVAL_TIMEOUT {
                Some(format!("{} didn't load in time ({})", arrival.name, arrival.key))
            } else {
                None
            };
            if failed.is_some() {
                self.arrival = None;
            }
            return failed.map(Landing::Failed);
        }
        let loaded = *arrival.loaded.get_or_insert(now);
        if now - loaded < SETTLE || player.is_null() || !unity.is_alive(player) {
            return None;
        }
        let (destination, snap, name) = (arrival.destination, arrival.snap, arrival.name.clone());
        let restoring = self.restoring(rt);
        let manager = self.player_manager(rt, unity);
        let pending = manager.is_some_and(|m| self.asks(rt, self.teleport_pending.as_ref(), m));
        if restoring || pending || manager.is_none() {
            if waited <= ARRIVAL_TIMEOUT {
                return None;
            }
            self.arrival = None;
            return Some(Landing::Failed(format!("{name} loaded, but the game didn't let go of you in time")));
        }
        let to = match self.landing(rt, unity, destination, snap) {
            Ok(Some(to)) => to,
            Ok(None) if now - loaded < SETTLE + FLOOR_WAIT => return None,
            Ok(None) => {
                self.arrival = None;
                return Some(Landing::Failed(format!("In {name}, there's no ground where you were going: you're where the game put you")));
            }
            Err(e) => {
                self.arrival = None;
                return Some(Landing::Failed(e));
            }
        };
        self.arrival = None;
        let manager = manager.expect("checked above");
        Some(match self.move_player(rt, unity, manager, player, to) {
            Ok(()) => Landing::Arrived(name),
            Err(e) => Landing::Failed(format!("In {name}, {e}")),
        })
    }
}
