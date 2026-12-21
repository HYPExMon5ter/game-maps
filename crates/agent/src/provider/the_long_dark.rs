//! The Long Dark (Hinterland, Unity IL2CPP). The game loads one scene at a time: a region,
//! a transition zone between regions, or a building, cave or mine. Each has coordinates of
//! its own; the map pack's atlas (built in, see [`atlas`]) says where each is on the one
//! map the app shows, and every position is reported there.
//!
//! Members used (all looked up by name):
//! - `GameManager`: `m_ActiveScene` (static), `GetPlayerTransform()`, `IsMainMenuActive()`
//!   (the player outlives a game quit to the menu), `GetMainCamera()`
//!   (`Camera.main` is none: the game's camera isn't tagged as it),
//!   `GetPlayerManagerComponent()`, `GetTimeOfDayComponent()`, `GetWeatherComponent()`,
//!   `GetWindComponent()`, `LoadSceneWithLoadingScreen(scene)` (only with
//!   `travel::DIRECT_SCENE_LOADS`), `Update` (hooked for every frame).
//! - `PlayerManager` and `LoadScene` (doors and region exits): see [`travel`].
//! - `BaseAiManager.m_BaseAis` and `BaseAi`: see [`wildlife`].
//! - `SaveGameSystem` and `SaveGameSlots`: see [`saves`].
//! - `MapDetailManager.s_MapDetails`: see [`discovery`].
//! - `InterfaceManager` and `Panel_Map`: see [`pins`]; `InterfaceManager.s_IsOverlayActive`
//!   (static) while a panel covers the world.
//! - `InputManager.GetOpenMapPressed(context)`: hooked to say no while the app's map hotkey
//!   is held (see `focus::install_map_key_guard`).
//! - `TimeOfDay`, `Weather`, `Wind`: see [`environment`].

mod arrival;
mod atlas;
mod calls;
mod console;
mod discovery;
mod environment;
mod pins;
mod saves;
mod travel;
mod wildlife;

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use game_maps_protocol::{CameraView, Capabilities, ConsoleAction, ConsoleStatus, Creature, Environment, GamePin, GameWorld, LocalPlayer, MovePlayers, TeleportNote, TeleportTarget, Vec3, WorldLayer, WorldSnapshot};
use unity_runtime::{read_string, string_is, Field, ManagedObject, Method, Runtime};

use super::{to_proto, to_unity, Cx, MapFrame, Provider};
use crate::hook::{target, HookTarget, Shape};
use crate::sample::Sample;
use arrival::Arrival;
use atlas::{Atlas, Kind};
use console::Console;
use discovery::Discovery;
use environment::EnvironmentMembers;
use pins::{GameMapPins, RegionPin, NOT_READY};
use saves::Saves;
use travel::{Landing, Travel};
use wildlife::Wildlife;

const GAME_ID: &str = "the-long-dark";

/// `GameManager` ticks every frame, in menus too. The game renders with Unity's built-in
/// pipeline and NGUI, which the engine-level hooks may miss.
const FRAME_HOOKS: &[HookTarget] = &[target("", "GameManager", "Update", Shape::Instance0)];

const STATUS_REFRESH: Duration = Duration::from_secs(1);
const CREATURE_REFRESH: Duration = Duration::from_millis(250);
const WORLD_REFRESH: Duration = Duration::from_secs(2);
const DISCOVERY_REFRESH: Duration = Duration::from_secs(2);
/// How often pins are tried on the game's map while it isn't ready, and after it failed.
const PIN_RETRY: Duration = Duration::from_secs(2);
const PIN_FAILED_RETRY: Duration = Duration::from_secs(30);
/// Animals further than this aren't reported: the game keeps a region's animals loaded.
const CREATURE_RADIUS: f32 = 300.0;

pub struct TheLongDark {
    atlas: Option<&'static Atlas>,
    active_scene: Field,
    player_transform: Method,
    /// `GameManager.IsMainMenuActive()`: once a game is quit to the menu, the player's
    /// transform is still there.
    main_menu: Option<Method>,
    main_camera: Option<Method>,
    /// `InterfaceManager.s_IsOverlayActive`: a panel (map, inventory, journal...) covers the
    /// world, so nothing is drawn over it.
    overlay_active: Option<Field>,
    map_key_check: Option<usize>,
    environment_members: EnvironmentMembers,
    wildlife: Option<Wildlife>,
    saves: Option<Saves>,
    discovery: Option<Discovery>,
    travel: Option<Travel>,
    pins: Option<GameMapPins>,
    console: Option<Console>,
    notes: Vec<String>,

    /// The scene loaded, as the game names it and in the atlas.
    scene_name: Option<String>,
    scene: Option<usize>,
    /// Scenes said not to be on the map already.
    unknown_scenes: Vec<String>,
    arrival: Arrival,

    last_status: Option<Instant>,
    last_creatures: Option<Instant>,
    last_world: Option<Instant>,
    last_discovery: Option<Instant>,
    creatures: Arc<[Creature]>,
    environment: Option<Environment>,
    game_indoors: bool,
    dying: bool,
    world: Option<GameWorld>,
    /// Discovered places by scene, this session, on the map.
    visited: BTreeMap<usize, Vec<Vec3>>,
    /// All of them together, as the app gets them.
    all_visited: Arc<[Vec3]>,
    creature_time: Duration,
    creature_reads: u32,

    /// The player's pins for the game's map, and those last put on it in which region.
    wanted_pins: Option<Vec<GamePin>>,
    applied_pins: Option<(usize, Vec<GamePin>)>,
    last_pin_try: Option<Instant>,
    pin_error: Option<String>,
}

impl TheLongDark {
    pub fn detect(rt: &Runtime) -> Option<Self> {
        let game_manager = rt.class("", "GameManager").ok()?;
        // `Panel_Map` and the region specifications together are specific to this game.
        rt.class("", "Panel_Map").ok()?;
        rt.class("TLD.Scenes", "RegionSpecification").ok()?;
        let active_scene = rt.field_of(game_manager, "m_ActiveScene", "String").ok().filter(|f| f.is_static)?;
        let player_transform = rt.method(game_manager, "GetPlayerTransform", 0).ok().filter(|m| m.is_static)?;
        let main_menu = rt.method(game_manager, "IsMainMenuActive", 0).ok().filter(|m| m.is_static);
        let main_camera = rt.method(game_manager, "GetMainCamera", 0).ok().filter(|m| m.is_static);
        let interface_manager = rt.class("", "InterfaceManager").ok();
        let overlay_active = interface_manager.and_then(|c| rt.field_of(c, "s_IsOverlayActive", "Boolean").ok()).filter(|f| f.is_static);
        // Rewired reads the keys, not `UnityEngine.Input`: the agent's input guard can't keep
        // the map hotkey from the game, so the game's own check for its map key is guarded.
        let map_key_check = rt.class("", "InputManager").and_then(|c| rt.method(c, "GetOpenMapPressed", 1)).ok().map(|m| rt.method_pointer(&m) as usize).filter(|&p| p != 0);

        let mut notes = Vec::new();
        let mut optional = |what: &str, found: Result<String, String>| {
            notes.push(match found {
                Ok(details) => format!("{what}: found {details}"),
                Err(e) => format!("{what}: unavailable ({e})"),
            })
        };
        let atlas = match atlas::embedded() {
            Ok(a) => {
                optional("Atlas", Ok(format!("{} scenes, areas {}", a.len(), if a.has_bounds() { "known" } else { "not known: no teleports into other scenes" })));
                Some(a)
            }
            Err(e) => {
                optional("Atlas", Err(e.clone()));
                None
            }
        };
        let (environment_members, environment_note) = EnvironmentMembers::resolve(rt, game_manager);
        optional("Environment", Ok(environment_note));
        let wildlife = Wildlife::resolve(rt);
        optional("Wildlife", wildlife.as_ref().map(Wildlife::describe).map_err(Clone::clone));
        let saves = Saves::resolve(rt);
        optional("Saves", saves.as_ref().map(|_| String::new()).map_err(Clone::clone));
        let discovery = Discovery::resolve(rt);
        optional("Discovered places", discovery.as_ref().map(|_| String::new()).map_err(Clone::clone));
        let travel = Travel::resolve(rt, game_manager);
        optional("Teleport", travel.as_ref().map(|(_, n)| n.clone()).map_err(Clone::clone));
        let pins = GameMapPins::resolve(rt);
        optional("Game map pins", pins.as_ref().map(GameMapPins::describe).map_err(Clone::clone));
        let console = Console::resolve(rt, game_manager);
        optional("Console", console.as_ref().map(Console::describe).map_err(Clone::clone));

        Some(Self {
            atlas,
            active_scene,
            player_transform,
            main_menu,
            main_camera,
            overlay_active,
            map_key_check,
            environment_members,
            wildlife: wildlife.ok(),
            saves: saves.ok(),
            discovery: discovery.ok(),
            travel: travel.ok().map(|(t, _)| t),
            pins: pins.ok(),
            console: console.ok(),
            notes,
            scene_name: None,
            scene: None,
            unknown_scenes: Vec::new(),
            arrival: Arrival::default(),
            last_status: None,
            last_creatures: None,
            last_world: None,
            last_discovery: None,
            creatures: Arc::default(),
            environment: None,
            game_indoors: false,
            dying: false,
            world: None,
            visited: BTreeMap::new(),
            all_visited: Arc::default(),
            creature_time: Duration::ZERO,
            creature_reads: 0,
            wanted_pins: None,
            applied_pins: None,
            last_pin_try: None,
            pin_error: None,
        })
    }

    /// The player's transform; null in menus and while loading.
    unsafe fn player(&self, cx: &Cx) -> *mut ManagedObject {
        let at_menu = self.main_menu.as_ref().is_some_and(|m| cx.rt.invoke(m, std::ptr::null_mut(), &mut []).and_then(|b| cx.rt.unbox::<bool>(b)).unwrap_or(false));
        if at_menu {
            return std::ptr::null_mut();
        }
        cx.rt.invoke(&self.player_transform, std::ptr::null_mut(), &mut []).ok().filter(|t| cx.unity.is_alive(*t)).unwrap_or(std::ptr::null_mut())
    }

    /// Reads which scene is loaded. `player`: whether there's a player in it, which makes
    /// a scene that isn't on the map worth a note.
    unsafe fn read_scene(&mut self, cx: &Cx, player: bool) {
        let active = cx.rt.static_value::<*mut ManagedObject>(self.active_scene);
        // By its text, not its address: another scene's name can be put where this one's was.
        if !self.scene_name.as_deref().is_some_and(|known| string_is(active, known)) {
            let name = read_string(active).filter(|n| !n.is_empty());
            self.scene = name.as_deref().and_then(|n| self.atlas?.find(n));
            self.scene_name = name;
        }
        if let (Some(name), None, true) = (&self.scene_name, self.scene, player) {
            if !self.unknown_scenes.contains(name) {
                self.notes.push(format!("Scene {name} isn't on the map: no live location there"));
                self.unknown_scenes.push(name.clone());
            }
        }
    }

    fn frame(&self) -> Option<MapFrame> {
        Some(self.atlas?.get(self.scene?).frame)
    }

    fn due(last: &mut Option<Instant>, every: Duration, now: Instant) -> bool {
        let due = last.is_none_or(|t| now - t >= every);
        if due {
            *last = Some(now);
        }
        due
    }

    /// Puts the player's pins on the map of the region they're in, if they aren't there.
    unsafe fn sync_game_pins(&mut self, cx: &Cx) {
        let (Some(wanted), Some(atlas), Some(scene)) = (&self.wanted_pins, self.atlas, self.scene) else { return };
        if self.pins.is_none() || self.travel.as_ref().is_some_and(Travel::travelling) {
            return;
        }
        let Some(region) = atlas.region_of(scene) else { return };
        if self.applied_pins.as_ref().is_some_and(|(r, p)| *r == region && p == wanted) {
            return;
        }
        let wait = if self.pin_error.is_some() { PIN_FAILED_RETRY } else { PIN_RETRY };
        if !Self::due(&mut self.last_pin_try, wait, Instant::now()) {
            return;
        }
        let map = atlas.get(region);
        // Pins in buildings are on floor plans of their own, which the game's map hasn't.
        let in_region: Vec<RegionPin> = wanted
            .iter()
            .filter(|p| atlas.containing(p.position, Some(region)) == Some(region))
            .map(|p| RegionPin { name: p.name.clone(), position: to_unity(map.frame.to_world(p.position)) })
            .collect();
        let wanted = wanted.clone();
        let Some(pins) = self.pins.as_mut() else { return };
        match pins.apply(cx.rt, cx.unity, &map.key, &in_region) {
            Ok(()) => {
                self.applied_pins = Some((region, wanted));
                self.pin_error = None;
            }
            Err(e) if e == NOT_READY => {}
            Err(e) => {
                if self.pin_error.as_ref() != Some(&e) {
                    self.notes.push(format!("Pins on the game's map of {}: {e}", map.name));
                }
                self.pin_error = Some(e);
            }
        }
    }
}

impl Provider for TheLongDark {
    fn game_id(&self) -> &'static str {
        GAME_ID
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            live_location: self.atlas.is_some(),
            teleport: self.atlas.is_some() && self.travel.is_some(),
            other_players: false,
            hotkeys: true,
            game_map: self.atlas.is_some_and(Atlas::has_bounds) && self.pins.is_some(),
            // Single player only: nobody else to see a ping.
            game_pings: false,
            resource_survey: false,
            game_waypoint: false,
            move_players: MovePlayers::Nobody,
            gather_players: false,
            console: self.console.is_some(),
        }
    }

    fn frame_hooks(&self) -> &'static [HookTarget] {
        FRAME_HOOKS
    }

    fn take_notes(&mut self) -> Vec<String> {
        std::mem::take(&mut self.notes)
    }

    fn map_key_check(&self) -> Option<usize> {
        self.map_key_check
    }

    unsafe fn camera(&mut self, cx: &Cx) -> Option<CameraView> {
        // Without a camera, the app draws nothing over the game: a panel covers the world.
        if self.overlay_active.is_some_and(|f| cx.rt.static_value::<bool>(f)) {
            return None;
        }
        let camera = cx.rt.invoke(self.main_camera.as_ref()?, std::ptr::null_mut(), &mut []).ok()?;
        cx.unity.camera_pose(cx.rt, camera).map(crate::engine::camera_view)
    }

    fn reconnected(&mut self) {
        // Pins are put on the game's map again if the app asks: it may have changed them.
        self.applied_pins = None;
    }

    unsafe fn snapshot(&mut self, cx: &Cx, frame: u64) -> Sample {
        let now = Instant::now();
        let player = self.player(cx);
        self.read_scene(cx, !player.is_null());
        let map_frame = self.frame();
        let world_position = (!player.is_null()).then(|| cx.unity.position(cx.rt, player).ok()).flatten().map(to_proto).filter(|p| p.is_finite() && *p != Vec3::ZERO);
        let world_position = self.arrival.settle(world_position, self.scene, now);
        let scene = self.atlas.zip(self.scene).map(|(a, s)| a.get(s).key.clone());
        let local = world_position.zip(map_frame).map(|(p, f)| {
            let forward = cx.unity.rotation(cx.rt, player).ok().map(|q| f.direction_to_map(to_proto(q.forward())));
            LocalPlayer { position: f.to_map(p), forward, layer: WorldLayer::Surface, camera: None, color: None, character: None, scene }
        });

        if Self::due(&mut self.last_world, WORLD_REFRESH, now) {
            let world = if player.is_null() { None } else { self.saves.as_ref().and_then(|s| s.read(cx.rt)) };
            if world != self.world {
                self.notes.push(match &world {
                    Some(w) => format!("Save: {} ({})", w.id, w.name.as_deref().unwrap_or("unnamed")),
                    None => "Save: none".into(),
                });
                if world.is_some() {
                    // Another save: what's discovered is its own.
                    self.visited.clear();
                    self.all_visited = Arc::default();
                    if let Some(d) = self.discovery.as_mut() {
                        d.forget();
                    }
                }
                self.world = world;
            }
        }

        match (world_position, map_frame) {
            (Some(p), Some(f)) => {
                if Self::due(&mut self.last_status, STATUS_REFRESH, now) {
                    let reading = self.environment_members.read(cx.rt, cx.unity, f);
                    self.environment = reading.environment;
                    self.game_indoors = reading.indoors;
                    self.dying = self.travel.as_ref().is_some_and(|t| t.is_dead(cx.rt, cx.unity));
                }
                if Self::due(&mut self.last_creatures, CREATURE_REFRESH, now) {
                    if let Some(wildlife) = self.wildlife.as_mut() {
                        let started = Instant::now();
                        match wildlife.read(cx.rt, cx.unity, p, CREATURE_RADIUS, f) {
                            Ok(found) => self.creatures = found.into(),
                            Err(e) => {
                                self.notes.push(format!("Wildlife can't be read: {e}"));
                                self.wildlife = None;
                                self.creatures = Arc::default();
                            }
                        }
                        self.creature_time += started.elapsed();
                        self.creature_reads += 1;
                        if self.creature_reads == 100 {
                            self.notes.push(format!("Wildlife read in {:?} on average ({} animals last time)", self.creature_time / 100, self.creatures.len()));
                        }
                    }
                }
                if let (Some(scene), true) = (self.scene, Self::due(&mut self.last_discovery, DISCOVERY_REFRESH, now)) {
                    if let Some(discovery) = self.discovery.as_mut() {
                        match discovery.read(cx.rt, cx.unity, scene, f) {
                            Ok(Some(places)) => {
                                self.visited.insert(scene, places);
                                self.all_visited = self.visited.values().flatten().copied().collect();
                            }
                            Ok(None) => {}
                            Err(e) => {
                                self.notes.push(format!("Discovered places can't be read: {e}"));
                                self.discovery = None;
                            }
                        }
                    }
                }
            }
            _ => {
                self.creatures = Arc::default();
                self.environment = None;
                self.game_indoors = false;
                self.dying = false;
            }
        }

        let in_interior = self.atlas.zip(self.scene).is_some_and(|(a, s)| a.get(s).kind == Kind::Interior);
        let live = WorldSnapshot {
            frame,
            indoors: local.is_some() && (in_interior || self.game_indoors),
            dying: local.is_some() && self.dying,
            local,
            world: self.world.clone(),
            environment: self.environment.clone(),
            ..Default::default()
        };
        Sample { live, creatures: self.creatures.clone(), visited: self.all_visited.clone(), ..Default::default() }
    }

    unsafe fn teleport(&mut self, cx: &Cx, target: &TeleportTarget) -> Result<Option<TeleportNote>, String> {
        let atlas = self.atlas.ok_or("the map's areas aren't known")?;
        let TeleportTarget::Position { position, snap_to_ground, scene: pin_scene, .. } = target else {
            return Err("there are no other players in The Long Dark".into());
        };
        let player = self.player(cx);
        if player.is_null() {
            return Err("not in a game".into());
        }
        self.read_scene(cx, true);
        let current = self.scene.ok_or("you're somewhere that isn't on the map")?;
        let travel = self.travel.as_mut().ok_or("teleporting isn't available")?;
        // A pin's own scene: where two regions' ground overlaps, a spot of one can be in the
        // other's part of the map.
        let scene = match pin_scene.as_deref().and_then(|s| atlas.find(s)).or_else(|| atlas.containing(*position, Some(current))) {
            Some(i) => i,
            None if atlas.get(current).bounds.is_some() => return Err("that spot isn't in any of the game's areas".into()),
            // Without the areas, a spot can only be taken to be in the scene the player's in.
            None => current,
        };
        let to = atlas.get(scene);
        let destination = to_unity(to.frame.to_world(*position));
        // From above, a building's roof is what's below: in one, it's the floor nearest
        // the height asked for.
        let snap = *snap_to_ground && to.kind == Kind::Region;
        if scene == current {
            travel.within(cx.rt, cx.unity, player, destination, snap)?;
            return Ok(None);
        }
        travel.elsewhere(cx.rt, cx.unity, player, Some(current), scene, &to.key, &to.name, destination, snap)?;
        self.notes.push(format!("Teleport to {} ({}) started through a door", to.name, to.key));
        Ok(Some(TeleportNote::LoadingArea { destination: to.name.clone() }))
    }

    unsafe fn every_frame(&mut self, cx: &Cx) {
        if self.travel.as_ref().is_some_and(Travel::travelling) {
            let player = self.player(cx);
            self.read_scene(cx, false);
            let scene = self.scene;
            if let Some(landing) = self.travel.as_mut().and_then(|t| t.every_frame(cx.rt, cx.unity, scene, player)) {
                self.notes.push(match landing {
                    Landing::Arrived(name) => format!("Teleport to {name} done"),
                    Landing::Failed(why) => format!("Teleport failed: {why}"),
                });
            }
        }
        self.sync_game_pins(cx);
    }

    fn carrying_on(&self) -> bool {
        self.travel.as_ref().is_some_and(Travel::travelling)
    }

    unsafe fn solid(&mut self, cx: &Cx, _underground: bool) -> Result<i32, String> {
        let physics = cx.unity.physics().ok_or("the game's physics isn't available")?;
        match physics.mask_of(cx.rt, travel::SOLID_LAYERS) {
            0 => Err("none of the game's ground layers were found".into()),
            mask => Ok(mask),
        }
    }

    unsafe fn set_game_pins(&mut self, _cx: &Cx, pins: Vec<GamePin>) {
        // Put on the map from `every_frame`, once it's ready and for the region the player is in.
        self.wanted_pins = Some(pins);
        self.last_pin_try = None;
    }

    unsafe fn console(&mut self, cx: &Cx, action: &ConsoleAction) -> Result<ConsoleStatus, String> {
        if self.console.is_none() {
            return Err("the game's console isn't available".into());
        }
        // What the game offers can be read anywhere; the player only in a game.
        let in_game = !self.player(cx).is_null();
        let busy = self.travel.as_ref().and_then(|t| t.busy(cx.rt, cx.unity));
        if *action != ConsoleAction::Status {
            if !in_game {
                return Err("not in a game".into());
            }
            if let Some(why) = busy {
                return Err(why.into());
            }
        }
        let console = self.console.as_mut().ok_or("the game's console isn't available")?;
        console.act(cx.rt, action, in_game && busy.is_none())
    }

    fn map_frame(&self) -> Option<MapFrame> {
        self.frame()
    }
}
