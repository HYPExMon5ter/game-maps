//! Grounded 2 (Unreal Engine 5).

mod creatures;
mod export;
mod markers;
mod survey;
mod world;

use std::time::{Duration, Instant};

use game_maps_protocol::{Capabilities, PathInfo, CompanionOrderOption, CompanionStatus, Creature, Environment, GameWorld, LocalPlayer, Marker, MarkerKind, MovePlayers, MultiplayerSession, Palette, RemotePlayer, TeleportNote, TeleportTarget, Vec3, WorldExport, WorldLayer, WorldSnapshot};
use unreal_runtime::{Args, FRotator, Function, Obj, Property, TArray, Unreal};

use super::Provider;
use crate::engine::Engine;
use crate::unreal::{dir_to_proto, from_proto, to_proto, UeCx, UnrealEngine};
use creatures::{CreatureMembers, Creatures, BUGGY};
use markers::{MarkerMembers, Markers};
use survey::{Survey, SurveyMembers};
use world::WorldMembers;

/// Snapping to the ground looks down from this high (meters), to this far below: under the
/// deepest caves (265 m down), and above the floor the game has under its whole world (887 m
/// down), which is there before the ground over it has loaded.
const SNAP_TOP: f32 = 1000.0;
const SNAP_BOTTOM: f32 = -500.0;
/// How long a teleport waits for the destination's ground to stream in.
const LANDING_WAIT: Duration = Duration::from_secs(10);
/// `EMovementMode`
const MOVE_WALKING: u8 = 1;
const MOVE_FLYING: u8 = 5;
/// Teleports land this far (meters) above the destination, so the player drops onto it.
const GROUND_CLEARANCE: f32 = 0.5;
/// How far above the ground that was found a player is put: where they are is their middle,
/// a meter over what they stand on. The game refuses a spot that has them in the ground.
const STANDING_HEIGHT: f32 = 1.2;
/// How far above and below an exact spot something to stand on is looked for before another
/// player is put there.
const FOOTING: f32 = 5.0;
/// How often the other players are read, and whether the player's alive: calls into the game.
const PLAYERS_REFRESH: Duration = Duration::from_millis(100);
/// How often what changes slowly is read again: the world, creatures, markers, the clock.
const SLOW_REFRESH: Duration = Duration::from_millis(500);
/// How often everything in the world is looked through for the player's backpack, while
/// there may be one to find.
const BACKPACK_REFRESH: Duration = Duration::from_secs(5);
/// How long it's looked for after the player arrives in a world, dies or comes back: in
/// someone else's world it can take a while to get here.
const BACKPACK_SEARCH: Duration = Duration::from_secs(30);

fn elevation_meters(cm: f32) -> Option<f32> {
    (-40_000.0..=40_000.0).contains(&cm).then_some(cm / 100.0)
}

/// Members the provider uses, resolved once.
struct Members {
    game_state: Property,
    player_array: Property,
    pawn_of_state: Property,
    player_name: Property,
    /// `SurvivalPlayerCharacter`, its color and which character it is.
    character: Option<(Obj, Option<Property>, Option<Property>)>,
    /// The colors the game's map draws the characters in, in order.
    character_colors: Option<(Property, Property)>,
    teleport: std::sync::Arc<Function>,
    character_movement: Property,
    set_movement_mode: std::sync::Arc<Function>,
    player_state: Property,
    /// `SurvivalPlayerCharacter.ServerRequestTeleport`: how a client asks the host.
    request_teleport: Option<std::sync::Arc<Function>>,
    /// `SurvivalPlayerCharacter.ServerTeleportPartyNear`: brings everyone else to whoever
    /// calls it, each to a free spot. Guests can.
    gather_party: Option<std::sync::Arc<Function>>,
    world_settings: Option<std::sync::Arc<Function>>,
    surface_elevation: Option<std::sync::Arc<Function>>,
    is_dead: Option<std::sync::Arc<Function>>,
    world: Option<WorldMembers>,
    creatures: Option<CreatureMembers>,
    markers: Option<MarkerMembers>,
    survey: Option<SurveyMembers>,
}

impl Members {
    fn resolve(ue: &Unreal) -> unreal_runtime::Result<Self> {
        let world = ue.find_struct("/Script/Engine.World")?;
        let state = ue.find_struct("/Script/Engine.PlayerState")?;
        let character = ue.find_struct("/Script/Maine.SurvivalPlayerCharacter").ok();
        Ok(Self {
            game_state: ue.property_of(world, "GameState", "Object<GameStateBase>")?,
            player_array: ue.property_of(ue.find_struct("/Script/Engine.GameStateBase")?, "PlayerArray", "Array<Object<PlayerState>>")?,
            pawn_of_state: ue.property_of(state, "PawnPrivate", "Object<Pawn>")?,
            player_name: ue.property_of(state, "PlayerNamePrivate", "Str")?,
            character: character.map(|c| (c, ue.property_of(c, "PlayerColor", "Struct<Color>").ok(), ue.property_of(c, "CharacterIdentity", "Enum<EPlayerCharacterIdentity>").ok())),
            character_colors: ue.property_of(world, "OwningGameInstance", "Object<GameInstance>").ok().zip(
                ue.find_struct("/Script/Maine.SurvivalGameInstance").ok().and_then(|c| ue.property_of(c, "PlayerColors", "Array<Struct<Color>>").ok()),
            ),
            teleport: ue.function(ue.find_struct("/Script/Engine.Actor")?, "K2_TeleportTo")?,
            character_movement: ue.property_of(ue.find_struct("/Script/Engine.Character")?, "CharacterMovement", "Object<CharacterMovementComponent>")?,
            set_movement_mode: ue.function(ue.find_struct("/Script/Engine.CharacterMovementComponent")?, "SetMovementMode")?,
            player_state: ue.property_of(ue.find_struct("/Script/Engine.Controller")?, "PlayerState", "Object<PlayerState>")?,
            request_teleport: character.and_then(|c| ue.function(c, "ServerRequestTeleport").ok()),
            gather_party: character.and_then(|c| ue.function(c, "ServerTeleportPartyNear").ok()),
            world_settings: ue.find_struct("/Script/Maine.SurvivalGameplayStatics").ok().and_then(|c| ue.function(c, "GetSurvivalWorldSettingsFrom").ok()),
            surface_elevation: ue.find_struct("/Script/Maine.SurvivalWorldSettings").ok().and_then(|c| ue.function(c, "GetSurfaceElevation").ok()),
            is_dead: ue.find_struct("/Script/Maine.SurvivalCharacter").ok().and_then(|c| ue.function(c, "IsDead").ok()),
            world: None,
            creatures: None,
            markers: None,
            survey: None,
        })
    }

    /// Resolves each feature's members on its own, so a game update costs only the
    /// features whose members moved.
    fn resolve_features(&mut self, ue: &Unreal, notes: &mut Vec<String>) {
        let mut feature = |name: &str, r: unreal_runtime::Result<()>| {
            if let Err(e) = r {
                notes.push(format!("Grounded 2 {name} unavailable: {e}"));
            }
        };
        feature("world detection", WorldMembers::resolve(ue).map(|w| self.world = Some(w)));
        feature("creatures", CreatureMembers::resolve(ue).map(|c| self.creatures = Some(c)));
        feature("markers", MarkerMembers::resolve(ue).map(|m| self.markers = Some(m)));
        feature("resource survey", SurveyMembers::resolve(ue).map(|s| self.survey = Some(s)));
    }
}

/// `EPlayerCharacterIdentity`, as the map pack names their portraits.
const CHARACTERS: [&str; 4] = ["Max", "Hoops", "Pete", "Willow"];

/// How the game's map shows a player.
#[derive(Clone, Default)]
struct PlayerLook {
    color: Option<[u8; 3]>,
    character: Option<String>,
}

/// What's read every `SLOW_REFRESH` rather than every tick.
#[derive(Default)]
struct Slow {
    at: Option<Instant>,
    /// Whether the markers are still to be read since then (see `snapshot`).
    markers_due: bool,
    look: PlayerLook,
    creatures: Vec<Creature>,
    markers: Vec<Marker>,
    backpack: Option<Vec3>,
    bag: BagSearch,
    buggy: Option<CompanionStatus>,
    environment: Option<Environment>,
    world: Option<GameWorld>,
    session: Option<MultiplayerSession>,
    palette: Option<Palette>,
    /// Whether no one else can be in this world, so there's no chat to type in.
    standalone: bool,
}

/// The search for the player's backpack among everything in the world, which is too much to
/// go through all the time: it's only done for a while after one may have been dropped.
#[derive(Default)]
struct BagSearch {
    found: Option<Obj>,
    /// When the search started and was last made. `None`: not yet.
    started: Option<Instant>,
    scanned: Option<Instant>,
}

impl BagSearch {
    /// Whether to look now, which is taken as done.
    fn due(&mut self, now: Instant) -> bool {
        let started = *self.started.get_or_insert(now);
        let due = self.found.is_none() && now - started <= BACKPACK_SEARCH && self.scanned.is_none_or(|t| now - t >= BACKPACK_REFRESH);
        if due {
            self.scanned = Some(now);
        }
        due
    }
}

pub struct Grounded2 {
    m: Members,
    /// Other players as last read, for teleporting to them.
    others: Vec<RemotePlayer>,
    /// Their characters.
    other_pawns: Vec<Obj>,
    /// The world everything below was read in.
    world: Option<Obj>,
    /// The player as last seen, for while they're dead.
    last_local: Option<LocalPlayer>,
    /// When the players were last read, and whether the player was dead then.
    players_at: Option<Instant>,
    dying: bool,
    notes: Vec<String>,
    version_logged: bool,
    /// A teleport waiting for its destination's ground to stream in.
    landing: Option<Landing>,
    /// A finished world export, handed over on the next poll.
    export: Option<Result<WorldExport, String>>,
    slow: Slow,
    creature_reader: Creatures,
    marker_reader: Markers,
    survey: Survey,
}

/// The player held in the air over a teleport destination until the ground is there.
struct Landing {
    /// The character that's held, and the world it's in: it flies until it's let go. Only
    /// good for as long as the player is that character in that world (see `Grounded2::held`).
    pawn: Obj,
    world: Obj,
    at: Vec3,
    /// Where the player was, to go back to if the ground never loads.
    from: Vec3,
    until: Instant,
}

impl Grounded2 {
    pub fn detect(engine: &UnrealEngine) -> Option<Self> {
        let exe = std::env::current_exe().ok()?;
        let name = exe.file_name()?.to_string_lossy().to_ascii_lowercase();
        if !name.starts_with("grounded2") {
            return None;
        }
        let mut notes: Vec<String> = std::mem::take(&mut *crate::lock(&engine.notes));
        match Members::resolve(&engine.ue) {
            Ok(mut m) => {
                m.resolve_features(&engine.ue, &mut notes);
                Some(Self {
                    m,
                    others: Vec::new(),
                    other_pawns: Vec::new(),
                    world: None,
                    last_local: None,
                    players_at: None,
                    dying: false,
                    notes,
                    version_logged: false,
                    landing: None,
                    export: None,
                    slow: Slow::default(),
                    creature_reader: Creatures::default(),
                    marker_reader: Markers::default(),
                    survey: Survey::default(),
                })
            }
            Err(e) => {
                notes.push(format!("Grounded 2: {e}"));
                crate::filelog::write(&format!("Grounded 2 provider unavailable: {e}"));
                None
            }
        }
    }

    /// The highest solid surface at `at`'s spot, if that part of the world is loaded.
    unsafe fn ground(cx: &UeCx, at: Vec3) -> Option<f32> {
        let top = Vec3::new(at.x, (SNAP_TOP + SNAP_BOTTOM) / 2.0, at.z);
        cx.ground_below(top, (SNAP_TOP - SNAP_BOTTOM) / 2.0)
    }

    /// The game's baked height grid also covers unloaded cells. It uses centimeters,
    /// including the bounds of its vertical range. Empty samples can be -FLT_MAX.
    unsafe fn survey_elevation(&self, cx: &UeCx, pawn: Obj, at: Vec3) -> Option<f32> {
        let mut query = Args::new(self.m.world_settings.as_ref()?);
        query.set("WorldContextObject", pawn).ok()?;
        cx.ue.call(0, &mut query).ok()?;
        let settings = query.get::<Obj>("ReturnValue").ok()?;
        if settings == 0 || !cx.ue.alive(settings) {
            return None;
        }
        let mut height = Args::new(self.m.surface_elevation.as_ref()?);
        height.set("Location", from_proto(at)).ok()?;
        cx.ue.call(settings, &mut height).ok()?;
        elevation_meters(height.get::<f32>("ReturnValue").ok()?)
    }

    unsafe fn set_movement_mode(&self, cx: &UeCx, pawn: Obj, mode: u8) -> Result<(), String> {
        let movement = cx.ue.get_obj(pawn, &self.m.character_movement).ok_or("the player has no movement component")?;
        let mut args = Args::new(&self.m.set_movement_mode);
        args.set("NewMovementMode", mode).map_err(|e| e.to_string())?;
        cx.ue.call(movement, &mut args).map_err(|e| e.to_string())
    }

    unsafe fn move_pawn(&self, cx: &UeCx, pawn: Obj, position: Vec3) -> Result<(), String> {
        if !(position.x.is_finite() && position.y.is_finite() && position.z.is_finite()) {
            return Err("invalid destination".into());
        }
        let rotation = cx.rotation(pawn).unwrap_or_default();
        // A client can't move itself: the host would put it back. It asks the host the
        // way the game's own teleporters do.
        if !cx.is_server(pawn).ok_or("the game could not determine the session role")? {
            let f = self.m.request_teleport.as_ref().ok_or("teleporting in someone else's world isn't possible in this game version")?;
            let mut args = Args::new(f);
            args.set("DestLocation", from_proto(position)).map_err(|e| e.to_string())?;
            args.set("DestRotation", rotation).map_err(|e| e.to_string())?;
            return cx.ue.call(pawn, &mut args).map_err(|e| e.to_string());
        }
        let mut args = Args::new(&self.m.teleport);
        args.set("DestLocation", from_proto(position)).map_err(|e| e.to_string())?;
        args.set("DestRotation", rotation).map_err(|e| e.to_string())?;
        cx.ue.call(pawn, &mut args).map_err(|e| e.to_string())?;
        if args.get_bool("ReturnValue").unwrap_or(false) {
            Ok(())
        } else {
            Err("the game refused the teleport".into())
        }
    }

    /// Sets a held player down once the ground under them has loaded and the game takes them
    /// there, or puts them back where they were: let go in the air, or in the ground, they'd
    /// fall.
    unsafe fn land(&mut self, cx: &UeCx, pawn: Obj) {
        // Another character or world (the player died, or left): nothing to set down any more.
        if self.held(cx) != Some(pawn) {
            return self.let_go(cx);
        }
        let Some(landing) = &self.landing else { return };
        let (at, from, until) = (landing.at, landing.from, landing.until);
        let landed = Self::ground(cx, at)
            .ok_or_else(|| "the destination never loaded".to_owned())
            .and_then(|y| self.move_pawn(cx, pawn, Vec3::new(at.x, y + STANDING_HEIGHT, at.z)));
        if let Err(e) = landed {
            if Instant::now() < until {
                return;
            }
            self.notes.push(format!("teleport: {e}; going back"));
            if let Err(e) = self.move_pawn(cx, pawn, from) {
                self.notes.push(format!("teleport: going back failed: {e}"));
            }
        }
        self.let_go(cx);
    }

    /// Starts over for `world` (`None`: no world): nothing read in the one before carries
    /// into it. A landing is left to `every_frame`, which lets go of it properly.
    fn forget_world(&mut self, world: Option<Obj>) {
        self.world = world;
        self.last_local = None;
        self.players_at = None;
        self.dying = false;
        self.slow = Slow::default();
        self.others.clear();
        self.other_pawns.clear();
        self.creature_reader.forget();
        self.marker_reader.forget();
        self.survey = Survey::default();
    }

    /// The world as it was last read.
    fn as_read(&self, frame: u64, dying: bool) -> WorldSnapshot {
        WorldSnapshot {
            frame,
            local: self.last_local.clone(),
            others: self.others.clone(),
            markers: self.slow.markers.clone(),
            creatures: self.slow.creatures.clone(),
            session: self.slow.session.clone(),
            world: self.slow.world.clone(),
            companions: self.slow.buggy.clone().into_iter().collect(),
            environment: self.slow.environment.clone(),
            dropped_bag: self.slow.backpack,
            dying,
            palette: self.slow.palette.clone(),
            ..Default::default()
        }
    }

    /// Notes whether the player's dead. Dying and coming back both start the search for a
    /// backpack over.
    fn set_dying(&mut self, dying: bool) {
        if dying != self.dying {
            self.dying = dying;
            self.slow.bag = BagSearch::default();
        }
    }

    /// Ends a landing, wherever the player is: the character that was held walks again, if
    /// it's still there. Everything that gives a landing up goes through here, or the player
    /// would be left flying.
    unsafe fn let_go(&mut self, cx: &UeCx) {
        let held = self.held(cx);
        self.landing = None;
        // Gone with its world or its life: nothing is left flying, and its address may be
        // something else's by now.
        let Some(pawn) = held else { return };
        if let Err(e) = self.set_movement_mode(cx, pawn, MOVE_WALKING) {
            self.notes.push(format!("teleport: could not restore walking: {e}"));
        }
    }

    /// The character a landing holds in the air, while the player still is that character,
    /// in the world the landing was started in.
    unsafe fn held(&self, cx: &UeCx) -> Option<Obj> {
        let landing = self.landing.as_ref()?;
        let local = cx.local()?;
        (local.world == landing.world && local.pawn == Some(landing.pawn)).then_some(landing.pawn)
    }


    /// Everyone in the world, the local player included, as the game keeps them: whether
    /// or not they have a character right now.
    unsafe fn player_states(&self, cx: &UeCx, world: Obj) -> Vec<Obj> {
        let ue = &cx.ue;
        let Some(state) = ue.get_obj(world, &self.m.game_state) else { return Vec::new() };
        let states: TArray<Obj> = ue.get(state, &self.m.player_array);
        states.as_slice().iter().copied().filter(|&s| s != 0 && ue.alive(s)).collect()
    }

    /// How the game's map shows a player. A player state's pawn may be a spectator or a
    /// mount during transitions, which it doesn't show.
    unsafe fn player_look(&self, cx: &UeCx, world: Obj, pawn: Obj) -> PlayerLook {
        let ue = &cx.ue;
        let Some((_, own_color, identity)) = self.m.character.as_ref().filter(|(class, ..)| ue.is_a(pawn, *class)) else { return PlayerLook::default() };
        let identity = identity.as_ref().map(|p| usize::from(ue.get::<u8>(pawn, p)));
        let assigned = self.m.character_colors.as_ref().zip(identity).and_then(|((instance, colors), i)| {
            let colors: TArray<[u8; 4]> = ue.get(ue.get_obj(world, instance)?, colors);
            markers::marker_rgb(*colors.as_slice().get(i)?)
        });
        PlayerLook {
            color: assigned.or_else(|| markers::marker_rgb(ue.get(pawn, own_color.as_ref()?))),
            character: identity.and_then(|i| CHARACTERS.get(i)).map(|&name| name.to_owned()),
        }
    }

    /// Other players, with their characters.
    unsafe fn read_others(&self, cx: &UeCx, world: Obj, states: &[Obj], local_pawn: Option<Obj>) -> Vec<(RemotePlayer, Obj)> {
        let ue = &cx.ue;
        states
            .iter()
            .filter_map(|&s| {
                let pawn = ue.get_obj(s, &self.m.pawn_of_state).filter(|&p| Some(p) != local_pawn)?;
                let position = cx.location(pawn)?;
                let forward = cx.rotation(pawn).map(|r| dir_to_proto(FRotator { pitch: 0.0, ..r }.forward()));
                let name = ue.get::<unreal_runtime::FString>(s, &self.m.player_name).to_string_lossy();
                let PlayerLook { color, character } = self.player_look(cx, world, pawn);
                Some((RemotePlayer { id: player_id(s), name, color, character, position: to_proto(position), forward }, pawn))
            })
            .collect()
    }

    unsafe fn player_name(&self, cx: &UeCx, player_state: Option<Obj>) -> Option<String> {
        player_state.map(|s| cx.ue.get::<unreal_runtime::FString>(s, &self.m.player_name).to_string_lossy())
    }

    /// Reads the first half of what changes slowly: the world, its clock, the creatures around.
    #[allow(clippy::too_many_arguments)]
    unsafe fn read_surroundings(&mut self, cx: &UeCx, world: Obj, state: Obj, player_state: Option<Obj>, pawn: Obj, here: Vec3, in_world: usize) {
        self.slow.look = self.player_look(cx, world, pawn);
        if let (Some(player), Some(m)) = (player_state, &self.m.survey) {
            self.survey.observe(cx, m, player);
        }
        self.slow.standalone = cx.is_standalone(pawn).unwrap_or(false);
        if let Some(w) = &self.m.world {
            // Everyone in the world, not only those with a character: a friend who is dead or
            // still loading hasn't left, and the world hasn't stopped being hosted.
            (self.slow.world, self.slow.session) = w.read(cx, state, pawn, in_world.max(1), self.player_name(cx, player_state));
            self.slow.environment = w.environment(cx, state);
        }
        if let Some(c) = &self.m.creatures {
            let players: Vec<Obj> = std::iter::once(pawn).chain(self.other_pawns.iter().copied()).collect();
            let buggy = self.creature_reader.buggy(cx, c, pawn);
            // The buggy is listed as a companion, not among the bugs.
            let pet = buggy.as_ref().map(|(_, pet)| *pet);
            self.slow.creatures = self.creature_reader.nearby(cx, c, state, pawn, &players, here, pet);
            self.slow.buggy = buggy.map(|(status, _)| status);
        }
    }

    /// Reads the other half: the game's markers, and the player's backpack.
    unsafe fn read_markers(&mut self, cx: &UeCx, state: Obj, player_state: Option<Obj>) {
        self.slow.markers_due = false;
        let player_name = self.player_name(cx, player_state);
        if let Some(m) = &self.m.markers {
            let read = self.marker_reader.read(cx, m, state, player_state, player_name.as_deref(), self.slow.look.color);
            self.slow.markers = read.markers;
            self.slow.palette = self.marker_reader.palette(cx, m, state);
            self.slow.backpack = read.backpack;
            let guid = player_state.zip(m.player_guid.as_ref()).map(|(s, p)| cx.ue.get::<[u32; 4]>(s, p));
            if let (None, Some(c), Some(g)) = (read.backpack, &self.m.creatures, guid) {
                if self.slow.bag.due(Instant::now()) {
                    self.slow.bag.found = Creatures::find_backpack(cx, c, state, g);
                }
                if let Some(bag) = self.slow.bag.found {
                    self.slow.backpack = Creatures::backpack_at(cx, c, bag, g);
                    // Emptied, or it's another object now: looked for once more.
                    if self.slow.backpack.is_none() {
                        self.slow.bag = BagSearch::default();
                    }
                }
            }
        } else {
            self.slow.markers.clear();
        }
        // The app selects companions by their marker, and finds their card by its name.
        self.slow.markers.extend(self.slow.buggy.as_ref().and_then(|b| {
            Some(Marker { id: BUGGY.into(), kind: MarkerKind::Companion, label: Some(b.name.clone()), appearance: None, translate_label: false, icon: None, position: b.position? })
        }));
    }
}

impl Provider<UnrealEngine> for Grounded2 {
    fn game_id(&self) -> &'static str {
        "grounded-2"
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities { move_players: MovePlayers::Host, gather_players: self.m.gather_party.is_some(), game_waypoint: false, live_location: true, teleport: true, other_players: true, hotkeys: true, game_map: false, game_pings: self.m.markers.as_ref().is_some_and(MarkerMembers::can_ping), resource_survey: self.m.survey.is_some() }
    }

    fn take_notes(&mut self) -> Vec<String> {
        std::mem::take(&mut self.notes)
    }

    unsafe fn snapshot(&mut self, cx: &UeCx, frame: u64) -> WorldSnapshot {
        if !self.version_logged {
            self.version_logged = true;
            self.notes.push(format!("Unreal Engine {}", cx.version().unwrap_or_default()));
        }
        let Some(local) = cx.local() else {
            self.forget_world(None);
            return WorldSnapshot { frame, ..Default::default() };
        };
        // Another world (a save loaded, the menu): what was read in the last one isn't in
        // this one, the place the player died least of all.
        if self.world != Some(local.world) {
            self.forget_world(Some(local.world));
        }
        // A dead player has no character until they respawn: they're still in the world,
        // where they last were.
        let Some((pawn, position)) = local.pawn.and_then(|p| Some((p, cx.location(p)?))) else {
            if self.last_local.is_none() {
                return WorldSnapshot { frame, ..Default::default() };
            }
            self.set_dying(true);
            return self.as_read(frame, true);
        };
        let forward = cx.heading(local.controller, pawn);
        let here = to_proto(position);
        if self.players_at.is_none_or(|t| t.elapsed() >= PLAYERS_REFRESH) {
            self.players_at = Some(Instant::now());
            let states = self.player_states(cx, local.world);
            (self.others, self.other_pawns) = self.read_others(cx, local.world, &states, Some(pawn)).into_iter().unzip();
            let dying = self.m.is_dead.as_ref().and_then(|f| cx.call_bool(pawn, f)).unwrap_or(false);
            self.set_dying(dying);
            if let Some(state) = cx.ue.get_obj(local.world, &self.m.game_state) {
                let player_state = cx.ue.get_obj(local.controller, &self.m.player_state);
                // Both halves ask the game a lot, so the markers wait for the next time the
                // players are read. Not on arriving in a world: that's one long frame anyway,
                // and a backpack that's there already isn't news.
                let arriving = self.slow.at.is_none();
                if self.slow.at.is_none_or(|t| t.elapsed() >= SLOW_REFRESH) {
                    self.slow.at = Some(Instant::now());
                    self.read_surroundings(cx, local.world, state, player_state, pawn, here, states.len());
                    self.slow.markers_due = true;
                    if arriving {
                        self.read_markers(cx, state, player_state);
                    }
                } else if self.slow.markers_due {
                    self.read_markers(cx, state, player_state);
                }
            }
        }
        // Where they are can be read from memory, so not only every half second.
        if let Some(m) = &self.m.creatures {
            self.creature_reader.follow(cx, m, &mut self.slow.creatures);
        }
        let PlayerLook { color, character } = self.slow.look.clone();
        self.last_local = Some(LocalPlayer { position: here, forward, layer: WorldLayer::Surface, camera: None, color, character });
        self.as_read(frame, self.dying)
    }

    fn reconnected(&mut self) {
        // The player may have died while the app was away.
        self.slow.bag = BagSearch::default();
    }

    /// A landing is seen through whether or not the app is still there: the player it holds
    /// in the air can't be left there.
    unsafe fn every_frame(&mut self, cx: &UeCx) {
        if self.landing.is_none() {
            return;
        }
        match cx.local().and_then(|l| l.pawn).filter(|&p| cx.location(p).is_some()) {
            Some(pawn) => self.land(cx, pawn),
            // Left the world, or died: there's no one to set down.
            None => self.let_go(cx),
        }
    }

    fn carrying_on(&self) -> bool {
        self.landing.is_some()
    }

    unsafe fn find_path(&mut self, cx: &UeCx, from: Vec3, to: Vec3) -> Result<PathInfo, String> {
        // Pins and map clicks can be a little above or below the ground, off the navigation
        // mesh: try again from the ground there.
        UnrealEngine::find_path(cx, from, to).or_else(|e| {
            let ground = Self::ground(cx, to).ok_or(e)?;
            UnrealEngine::find_path(cx, from, Vec3::new(to.x, ground, to.z))
        })
    }

    unsafe fn companion_orders(&mut self, _cx: &UeCx, companion: &str) -> Result<Vec<CompanionOrderOption>, String> {
        let m = self.m.creatures.as_ref().filter(|_| companion == BUGGY).ok_or("unknown companion")?;
        Ok(Creatures::orders(m))
    }

    unsafe fn companion_order(&mut self, cx: &UeCx, companion: &str, order: &str) -> Result<(), String> {
        let m = self.m.creatures.as_ref().filter(|_| companion == BUGGY).ok_or("unknown companion")?;
        let pawn = cx.local().and_then(|l| l.pawn).ok_or("not in a world")?;
        Creatures::order(cx, m, pawn, order)
    }

    unsafe fn survey_resource(&mut self, cx: &UeCx, world: &str, row: Option<&str>) -> Result<std::task::Poll<()>, String> {
        let m = self.m.survey.as_ref().ok_or("resource tracking is unavailable")?;
        let local = cx.local().ok_or("not in a world")?;
        if self.world != Some(local.world) || self.slow.world.as_ref().is_none_or(|w| w.id != world) {
            return Err("the map changed to another world".into());
        }
        let player = cx.ue.get_obj(local.controller, &self.m.player_state).ok_or("not in a world")?;
        let pawn = local.pawn.ok_or("not in a world")?;
        self.survey.follow(cx, m, player, pawn, row)
    }

    unsafe fn app_left(&mut self, cx: &UeCx) {
        let (Some(m), Some(local)) = (&self.m.survey, cx.local()) else { return };
        if self.world != Some(local.world) {
            return;
        }
        if let Some(player) = cx.ue.get_obj(local.controller, &self.m.player_state) {
            self.survey.leave(cx, m, player);
        }
    }

    unsafe fn game_ping(&mut self, cx: &UeCx, position: Vec3) -> Result<(), String> {
        let m = self.m.markers.as_ref().ok_or("this game version has no waypoints")?;
        let controller = cx.local().map(|l| l.controller).ok_or("not in a world")?;
        Markers::ping(cx, m, controller, position)
    }

    unsafe fn input_blocked(&mut self, cx: &UeCx) -> bool {
        match &self.m.markers {
            Some(m) => self.marker_reader.chat_open(cx, m, self.slow.standalone),
            None => false,
        }
    }

    unsafe fn begin_export(&mut self, cx: &UeCx) -> Result<(), String> {
        cx.local().and_then(|l| l.pawn).ok_or("load into a world first")?;
        self.export = Some(export::export(cx));
        Ok(())
    }

    unsafe fn poll_export(&mut self, _cx: &UeCx) -> Option<Result<WorldExport, String>> {
        self.export.take()
    }

    unsafe fn teleport(&mut self, cx: &UeCx, target: &TeleportTarget) -> Result<Option<TeleportNote>, String> {
        let local = cx.local().ok_or("not in a world")?;
        let pawn = local.pawn.ok_or("not in a world")?;
        match target {
            TeleportTarget::Position { position, snap_to_ground: true, .. } => {
                if !position.is_finite() {
                    return Err("invalid destination".into());
                }
                let server = cx.is_server(pawn).ok_or("the game could not determine the session role")?;
                let height = Self::ground(cx, *position).or_else(|| {
                    if server { None } else { self.survey_elevation(cx, pawn, *position) }
                });
                if let Some(y) = height {
                    self.let_go(cx);
                    return self.move_pawn(cx, pawn, Vec3::new(position.x, y + STANDING_HEIGHT, position.z)).map(|()| None);
                }
                // A client must make one request with a resolved height. It cannot
                // hold the character in flight or move it again to finish a landing.
                if !server {
                    return Err("No ground height here. Choose a nearby pin with a known height.".into());
                }
                // That part of the world isn't loaded: wait there, held in the air, until it is.
                let here = cx.location(pawn).map(to_proto).ok_or("the player has no position")?;
                // Already held over somewhere else: where they came from is still the ground
                // they left, not that spot in the air.
                let from = self.landing.as_ref().filter(|_| self.held(cx) == Some(pawn)).map_or(here, |l| l.from);
                self.let_go(cx);
                self.set_movement_mode(cx, pawn, MOVE_FLYING)?;
                if let Err(e) = self.move_pawn(cx, pawn, Vec3::new(position.x, here.y, position.z)) {
                    let _ = self.set_movement_mode(cx, pawn, MOVE_WALKING);
                    return Err(e);
                }
                self.landing = Some(Landing { pawn, world: local.world, at: *position, from, until: Instant::now() + LANDING_WAIT });
                Ok(Some(TeleportNote::AwaitingGround))
            }
            TeleportTarget::Position { position, .. } => {
                self.let_go(cx);
                self.move_pawn(cx, pawn, Vec3::new(position.x, position.y + GROUND_CLEARANCE, position.z)).map(|()| None)
            }
            TeleportTarget::Player { id } => {
                let p = self.others.iter().find(|o| &o.id == id).map(|o| o.position).ok_or("player not found")?;
                self.let_go(cx);
                self.move_pawn(cx, pawn, beside(p)).map(|()| None)
            }
        }
    }

    /// The server moves a character the way it corrects one, so the game on the other
    /// player's side needs nothing of ours. The ground has to be loaded here: the server
    /// would let them fall through anything else, and they can't be held in the air as the
    /// local player is (their own game moves them).
    unsafe fn move_other(&mut self, cx: &UeCx, player: &str, to: Option<&TeleportTarget>) -> Result<(), String> {
        let local = cx.local().ok_or("not in a world")?;
        let own = local.pawn.ok_or("not in a world")?;
        if !cx.is_server(own).ok_or("the game could not determine the session role")? {
            return Err("Only the host can move another player in this game".into());
        }
        let states = self.player_states(cx, local.world);
        let pawn_of = |id: &str| {
            let state = states.iter().copied().find(|s| player_id(*s) == id)?;
            cx.ue.get_obj(state, &self.m.pawn_of_state).filter(|&p| cx.ue.alive(p))
        };
        let pawn = pawn_of(player).filter(|&p| p != own).ok_or("player not found")?;
        if self.m.is_dead.as_ref().and_then(|f| cx.call_bool(pawn, f)).unwrap_or(false) {
            return Err("They can't be moved until they're back on their feet".into());
        }
        let next_to = |pawn: Obj| cx.location(pawn).map(|p| beside(to_proto(p)));
        let destination = match to {
            None => next_to(own).ok_or("the player has no position")?,
            Some(TeleportTarget::Player { id }) => pawn_of(id).and_then(next_to).ok_or("player not found")?,
            Some(TeleportTarget::Position { position, .. }) if !position.is_finite() => return Err("invalid destination".into()),
            Some(TeleportTarget::Position { position, snap_to_ground, .. }) => {
                let ground = if *snap_to_ground { Self::ground(cx, *position) } else { cx.ground_below(*position, FOOTING) };
                let ground = ground.ok_or("That place isn't loaded in your game. Go there first, then bring them to you.")?;
                Vec3::new(position.x, if *snap_to_ground { ground + STANDING_HEIGHT } else { position.y + GROUND_CLEARANCE }, position.z)
            }
        };
        self.move_pawn(cx, pawn, destination)
    }

    unsafe fn gather_others(&mut self, cx: &UeCx) -> Result<(), String> {
        let pawn = cx.local().and_then(|l| l.pawn).ok_or("not in a world")?;
        let gather = self.m.gather_party.as_ref().ok_or("moving other players is not supported for this game")?;
        cx.ue.call(pawn, &mut Args::new(gather)).map_err(|e| e.to_string())
    }
}

/// How a player is told apart for as long as they're in the world (`RemotePlayer::id`).
fn player_id(state: Obj) -> String {
    format!("{state:x}")
}

/// Where someone joining a player at `at` is put: not inside them.
fn beside(at: Vec3) -> Vec3 {
    Vec3::new(at.x + 1.0, at.y + GROUND_CLEARANCE, at.z)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn elevation_ignores_missing_or_out_of_bounds_samples() {
        assert_eq!(elevation_meters(-1575.0), Some(-15.75));
        assert_eq!(elevation_meters(1250.0), Some(12.5));
        for empty in [f32::MIN, f32::NAN, f32::INFINITY, 40_001.0] {
            assert_eq!(elevation_meters(empty), None);
        }
    }

    #[test]
    fn a_backpack_is_looked_for_only_for_a_while() {
        let start = Instant::now();
        let mut search = BagSearch::default();
        let scans = (0..240).filter(|i| search.due(start + SLOW_REFRESH * *i)).count();
        assert_eq!(scans, 7, "every 5 s for 30 s, not all of the two minutes");

        // Found: nothing more to look for.
        let mut search = BagSearch::default();
        assert!(search.due(start));
        search.found = Some(1);
        assert!(!search.due(start + BACKPACK_REFRESH));
    }
}

