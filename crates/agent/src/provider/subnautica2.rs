//! Subnautica 2 (Unreal Engine 5).

mod creatures;
mod signals;
mod world;

use std::time::{Duration, Instant};

use game_maps_protocol::{Capabilities, Creature, Environment, GameWorld, LocalPlayer, Marker, MovePlayers, MultiplayerSession, RemotePlayer, TeleportNote, TeleportTarget, Vec3, WorldLayer, WorldSnapshot};
use unreal_runtime::{Args, FRotator, FString, Function, Obj, Property, TArray, Unreal};

use super::Provider;
use crate::unreal::{dir_to_proto, from_proto, set_north, to_proto, North, UeCx, UnrealEngine};
use creatures::{CreatureMembers, Creatures};
use signals::{SignalMembers, Signals};
use world::{World, WorldMembers};

/// The sea's surface, meters: where a teleport to a spot on the map with no depth goes.
const SEA_LEVEL: f32 = 0.0;
/// Teleports to a spot with no depth look for land from this high (meters).
const LAND_SEARCH_TOP: f32 = 600.0;
/// Heights (meters) tried above a teleport's destination when the game finds no room at
/// it: things to find sit on the seabed and against walls.
const ROOM_ABOVE: [f32; 4] = [0.5, 2.0, 5.0, 10.0];
/// How often the other players are read, and whether the player's alive: calls into the game.
const PLAYERS_REFRESH: Duration = Duration::from_millis(100);
/// How often what changes slowly is read again: the world, signals, creatures, the clock.
const SLOW_REFRESH: Duration = Duration::from_millis(500);
/// How many reads of the world are timed before their cost is logged.
const COST_SAMPLE: usize = 1000;

/// Members the provider uses, resolved once.
struct Members {
    game_state: Property,
    /// `SN2GameState`: the game state of a world that's played in, not of the menu's scene.
    world_state: Obj,
    player_array: Property,
    pawn_of_state: Property,
    player_name: Property,
    player_state: Property,
    teleport: std::sync::Arc<Function>,
    /// `UWEGameplayPlayerState.MainPlayerCharacter`: the player's own body, which isn't
    /// their pawn while they pilot a vehicle.
    character: Option<Property>,
    player_color: Option<std::sync::Arc<Function>>,
    /// `SN2PlayerCharacter`, its `HealthSetComponent`, and that component's `IsAlive`.
    health: Option<(Obj, Property)>,
    is_alive: Option<std::sync::Arc<Function>>,
    world: Option<WorldMembers>,
    signals: Option<SignalMembers>,
    creatures: Option<CreatureMembers>,
}

impl Members {
    fn resolve(ue: &Unreal) -> unreal_runtime::Result<Self> {
        let state = ue.find_struct("/Script/Engine.PlayerState")?;
        let own_state = ue.find_struct("UWEGameplayPlayerState").ok();
        Ok(Self {
            game_state: ue.property_of(ue.find_struct("/Script/Engine.World")?, "GameState", "Object<GameStateBase>")?,
            world_state: ue.find_struct("SN2GameState")?,
            player_array: ue.property_of(ue.find_struct("/Script/Engine.GameStateBase")?, "PlayerArray", "Array<Object<PlayerState>>")?,
            pawn_of_state: ue.property_of(state, "PawnPrivate", "Object<Pawn>")?,
            player_name: ue.property_of(state, "PlayerNamePrivate", "Str")?,
            player_state: ue.property_of(ue.find_struct("/Script/Engine.Controller")?, "PlayerState", "Object<PlayerState>")?,
            teleport: ue.function(ue.find_struct("/Script/Engine.Actor")?, "K2_TeleportTo")?,
            character: own_state.and_then(|s| ue.property_of(s, "MainPlayerCharacter", "Object<Character>").ok()),
            player_color: own_state.and_then(|s| ue.function(s, "GetPlayerColor").ok()),
            health: ue.find_struct("SN2PlayerCharacter").ok().and_then(|c| Some((c, ue.property_of(c, "HealthSetComponent", "Object<UWEHealthSetComponent>").ok()?))),
            is_alive: ue.find_struct("UWEHealthSetComponent").ok().and_then(|c| ue.function(c, "IsAlive").ok()),
            world: None,
            signals: None,
            creatures: None,
        })
    }

    /// Resolves each feature's members on its own, so a game update costs only the
    /// features whose members moved.
    fn resolve_features(&mut self, ue: &Unreal, notes: &mut Vec<String>) {
        let mut feature = |name: &str, r: unreal_runtime::Result<()>| {
            if let Err(e) = r {
                notes.push(format!("Subnautica 2 {name} unavailable: {e}"));
            }
        };
        feature("world detection", WorldMembers::resolve(ue).map(|w| self.world = Some(w)));
        feature("signals", SignalMembers::resolve(ue).map(|s| self.signals = Some(s)));
        feature("creatures", CreatureMembers::resolve(ue).map(|c| self.creatures = Some(c)));
    }
}

/// What's read every `SLOW_REFRESH` rather than every tick.
#[derive(Default)]
struct Slow {
    at: Option<Instant>,
    markers: Vec<Marker>,
    creatures: Vec<Creature>,
    black_box: Option<Vec3>,
    environment: Option<Environment>,
    world: Option<GameWorld>,
    session: Option<MultiplayerSession>,
}

pub struct Subnautica2 {
    m: Members,
    /// Other players as last read, for teleporting to them.
    others: Vec<RemotePlayer>,
    /// Their bodies, or the vehicles they pilot.
    other_pawns: Vec<Obj>,
    /// The world everything below was read in.
    world: Option<Obj>,
    /// The player as last seen, for while they're dead.
    last_local: Option<LocalPlayer>,
    /// When the players were last read, and whether the player's body was dead then.
    players_at: Option<Instant>,
    dying: bool,
    notes: Vec<String>,
    version_logged: bool,
    slow: Slow,
    world_reader: World,
    signal_reader: Signals,
    creature_reader: Creatures,
    /// What the first reads of the world cost, microseconds (see `measure`).
    costs: Vec<u32>,
}

impl Subnautica2 {
    pub fn detect(engine: &UnrealEngine) -> Option<Self> {
        let exe = std::env::current_exe().ok()?;
        let name = exe.file_name()?.to_string_lossy().to_ascii_lowercase();
        if !name.starts_with("subnautica2") {
            return None;
        }
        // The game's compass has north at -Y.
        set_north(North::MinusY);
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
                    slow: Slow::default(),
                    world_reader: World::default(),
                    signal_reader: Signals::default(),
                    creature_reader: Creatures::default(),
                    costs: Vec::with_capacity(COST_SAMPLE),
                })
            }
            Err(e) => {
                notes.push(format!("Subnautica 2: {e}"));
                crate::filelog::write(&format!("Subnautica 2 provider unavailable: {e}"));
                None
            }
        }
    }

    /// Counts what a read of the world cost, and says once what a thousand of them did: it
    /// runs on the game's thread, every frame the app wants one.
    fn measure(&mut self, cost: Duration) {
        if self.costs.len() >= COST_SAMPLE {
            return;
        }
        self.costs.push(cost.as_micros() as u32);
        if self.costs.len() == COST_SAMPLE {
            let mut sorted = self.costs.clone();
            sorted.sort_unstable();
            let at = |share: usize| sorted[(COST_SAMPLE * share / 100).min(COST_SAMPLE - 1)];
            self.notes.push(format!("Subnautica 2: a read takes {} µs (median), {} µs at the 95th percentile, {} µs at the 99th, {} µs at most", at(50), at(95), at(99), sorted[COST_SAMPLE - 1]));
        }
    }

    /// Starts over for `world` (`None`: no world): nothing read in the one before carries
    /// into it.
    fn forget_world(&mut self, world: Option<Obj>) {
        self.world = world;
        self.last_local = None;
        self.players_at = None;
        self.dying = false;
        self.slow = Slow::default();
        self.others.clear();
        self.other_pawns.clear();
        self.signal_reader.forget();
        self.creature_reader.forget();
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
            environment: self.slow.environment.clone(),
            dropped_bag: self.slow.black_box,
            dying,
            ..Default::default()
        }
    }

    /// Everyone in the world, the local player included, whether or not they have a
    /// character right now.
    unsafe fn player_states(&self, cx: &UeCx, world: Obj) -> Vec<Obj> {
        let ue = &cx.ue;
        let Some(state) = ue.get_obj(world, &self.m.game_state) else { return Vec::new() };
        let states: TArray<Obj> = ue.get(state, &self.m.player_array);
        states.as_slice().iter().copied().filter(|&s| s != 0 && ue.alive(s)).collect()
    }

    /// Other players, where their pawn is: their body, or the vehicle they pilot.
    unsafe fn read_others(&self, cx: &UeCx, states: &[Obj], local_pawn: Obj) -> Vec<(RemotePlayer, Obj)> {
        let ue = &cx.ue;
        states
            .iter()
            .filter_map(|&s| {
                let pawn = ue.get_obj(s, &self.m.pawn_of_state).filter(|&p| p != local_pawn)?;
                let position = cx.location(pawn)?;
                let forward = cx.rotation(pawn).map(|r| dir_to_proto(FRotator { pitch: 0.0, ..r }.forward()));
                let name = ue.get::<FString>(s, &self.m.player_name).to_string_lossy();
                // `FColor`: blue, green, red, alpha.
                let color = self.m.player_color.as_ref().and_then(|f| cx.call_get::<[u8; 4]>(s, f)).map(|[b, g, r, _]| [r, g, b]);
                Some((RemotePlayer { id: format!("{s:x}"), name, color, character: None, position: to_proto(position), forward }, pawn))
            })
            .collect()
    }

    /// Whether the player's body is alive: it's there, dead, until they respawn. `character`
    /// is their pawn when their body isn't known, which can be a vehicle: only a player
    /// character has the health component where it's read.
    unsafe fn dead(&self, cx: &UeCx, character: Obj) -> bool {
        let (Some((class, health)), Some(is_alive)) = (&self.m.health, &self.m.is_alive) else { return false };
        if !cx.ue.is_a(character, *class) {
            return false;
        }
        cx.ue.get_obj(character, health).and_then(|h| cx.call_bool(h, is_alive)) == Some(false)
    }

    /// Where a teleport to `target` goes, and what the player should know about it.
    unsafe fn destination(&self, cx: &UeCx, target: &TeleportTarget) -> Result<(Vec3, Option<TeleportNote>), String> {
        Ok(match target {
            // A spot on the map with no depth: land that stands out of the sea there, or
            // the surface, where there's air, rather than somewhere down a water column
            // that could be a kilometer deep.
            TeleportTarget::Position { position, snap_to_ground: true, .. } => {
                let top = Vec3::new(position.x, (LAND_SEARCH_TOP + SEA_LEVEL) / 2.0, position.z);
                let land = cx.ground_below(top, (LAND_SEARCH_TOP - SEA_LEVEL) / 2.0);
                (Vec3::new(position.x, land.unwrap_or(SEA_LEVEL), position.z), land.is_none().then_some(TeleportNote::SeaSurface))
            }
            TeleportTarget::Position { position, .. } => (*position, None),
            TeleportTarget::Player { id } => (beside(self.others.iter().find(|o| &o.id == id).map(|o| o.position).ok_or("player not found")?), None),
        })
    }

    unsafe fn move_pawn(&self, cx: &UeCx, pawn: Obj, position: Vec3) -> Result<(), String> {
        if !position.is_finite() {
            return Err("invalid destination".into());
        }
        let rotation = cx.rotation(pawn).unwrap_or_default();
        // The game moves the player to the nearest free spot, and refuses when there's none:
        // right on the seabed or against a wall there often isn't.
        for above in ROOM_ABOVE {
            let mut args = Args::new(&self.m.teleport);
            args.set("DestLocation", from_proto(Vec3::new(position.x, position.y + above, position.z))).map_err(|e| e.to_string())?;
            args.set("DestRotation", rotation).map_err(|e| e.to_string())?;
            cx.ue.call(pawn, &mut args).map_err(|e| e.to_string())?;
            if args.get_bool("ReturnValue").unwrap_or(false) {
                return Ok(());
            }
        }
        Err("there's no room for the player there".into())
    }
}

impl Provider<UnrealEngine> for Subnautica2 {
    fn game_id(&self) -> &'static str {
        "subnautica-2"
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            live_location: true,
            teleport: true,
            other_players: true,
            hotkeys: true,
            game_map: false,
            move_players: MovePlayers::Host, gather_players: false, resource_survey: false, game_pings: self.m.signals.as_ref().is_some_and(SignalMembers::can_ping),
            game_waypoint: false,
        }
    }

    fn take_notes(&mut self) -> Vec<String> {
        std::mem::take(&mut self.notes)
    }

    unsafe fn snapshot(&mut self, cx: &UeCx, frame: u64) -> WorldSnapshot {
        let started = Instant::now();
        if !self.version_logged {
            self.version_logged = true;
            self.notes.push(format!("Unreal Engine {}", cx.version().unwrap_or_default()));
        }
        let Some(local) = cx.local() else {
            self.forget_world(None);
            return WorldSnapshot { frame, ..Default::default() };
        };
        // Another world (a save loaded, the menu): what was read in the last one isn't in
        // this one.
        if self.world != Some(local.world) {
            self.forget_world(Some(local.world));
        }
        let Some((pawn, position)) = local.pawn.and_then(|p| Some((p, cx.location(p)?))) else {
            // Dead, or not there yet.
            return if self.last_local.is_some() { self.as_read(frame, true) } else { WorldSnapshot { frame, ..Default::default() } };
        };
        // The main menu is a scene of its own, with a camera to be the player and fish
        // swimming by: only a world with the game's own state is one to report.
        let game_state = cx.ue.get_obj(local.world, &self.m.game_state);
        if !game_state.is_some_and(|s| cx.ue.is_a(s, self.m.world_state)) {
            self.forget_world(None);
            return WorldSnapshot { frame, ..Default::default() };
        }
        let forward = cx.heading(local.controller, pawn);
        let here = to_proto(position);
        if self.players_at.is_none_or(|t| t.elapsed() >= PLAYERS_REFRESH) {
            self.players_at = Some(Instant::now());
            let states = self.player_states(cx, local.world);
            (self.others, self.other_pawns) = self.read_others(cx, &states, pawn).into_iter().unzip();
            let player_state = cx.ue.get_obj(local.controller, &self.m.player_state);
            let character = player_state.zip(self.m.character.as_ref()).and_then(|(s, p)| cx.ue.get_obj(s, p)).unwrap_or(pawn);
            self.dying = self.dead(cx, character);
            if let Some(state) = game_state.filter(|_| self.slow.at.is_none_or(|t| t.elapsed() >= SLOW_REFRESH)) {
                self.slow.at = Some(Instant::now());
                if let Some(w) = &self.m.world {
                    let player_name = player_state.map(|s| cx.ue.get::<FString>(s, &self.m.player_name).to_string_lossy());
                    // Everyone in the world, not only those with a character: a friend who is
                    // dead or still loading hasn't left, and the world hasn't stopped being
                    // hosted.
                    (self.slow.world, self.slow.session) = self.world_reader.read(cx, w, state, pawn, states.len().max(1), player_name);
                }
                if let Some(m) = &self.m.signals {
                    let mine: Vec<Obj> = [Some(pawn), Some(character), player_state, Some(local.controller)].into_iter().flatten().collect();
                    let read = self.signal_reader.read(cx, m, state, player_state, &mine);
                    self.slow.markers = read.markers;
                    self.slow.black_box = read.black_box;
                }
                if let Some(m) = &self.m.creatures {
                    let players: Vec<Obj> = [pawn, character].into_iter().chain(self.other_pawns.iter().copied()).collect();
                    self.slow.creatures = self.creature_reader.nearby(cx, m, local.world, &players, here);
                }
                self.slow.environment = self.m.world.as_ref().and_then(|w| World::environment(cx, w, state));
            }
        }
        self.last_local = Some(LocalPlayer { position: here, forward, layer: WorldLayer::Surface, camera: None, color: None, character: None });
        let snapshot = self.as_read(frame, self.dying);
        self.measure(started.elapsed());
        snapshot
    }

    unsafe fn game_ping(&mut self, cx: &UeCx, position: Vec3) -> Result<(), String> {
        let m = self.m.signals.as_ref().ok_or("this game version has no pings")?;
        let controller = cx.local().map(|l| l.controller).ok_or("not in a world")?;
        self.signal_reader.ping(cx, m, controller, position)
    }

    unsafe fn teleport(&mut self, cx: &UeCx, target: &TeleportTarget) -> Result<Option<TeleportNote>, String> {
        let local = cx.local().ok_or("not in a world")?;
        let pawn = local.pawn.ok_or("not in a world")?;
        let (destination, note) = self.destination(cx, target)?;
        self.move_pawn(cx, pawn, destination).map(|()| note)
    }

    /// The game has no call that moves someone else, so this is the server placing their
    /// body (or the vehicle they pilot) itself. The app checks that it lasts.
    unsafe fn move_other(&mut self, cx: &UeCx, player: &str, to: Option<&TeleportTarget>) -> Result<(), String> {
        let own = cx.local().and_then(|l| l.pawn).ok_or("not in a world")?;
        if !cx.is_server(own).ok_or("the game could not determine the session role")? {
            return Err("Only the host can move another player in this game".into());
        }
        let pawn = self.others.iter().zip(&self.other_pawns).find(|(o, _)| o.id == player).map(|(_, &p)| p).filter(|&p| cx.ue.alive(p)).ok_or("player not found")?;
        let destination = match to {
            Some(target) => self.destination(cx, target)?.0,
            None => beside(cx.location(own).map(to_proto).ok_or("the player has no position")?),
        };
        self.move_pawn(cx, pawn, destination)
    }
}

/// Where someone joining a player at `at` is put: not inside them.
fn beside(at: Vec3) -> Vec3 {
    Vec3::new(at.x + 1.5, at.y, at.z)
}
