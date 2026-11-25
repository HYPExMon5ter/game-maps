//! What the server's own ECS world shows, when it runs in this process: offline and while
//! hosting, the game runs its server here, and its systems are reflected by name like the
//! client's. A joined client has none of this (the server is the host's or a dedicated one).
//!
//! - `player_waypoint_selection` takes every player's waypoint and ping requests
//!   (`PlayerInput.fromClient.waypointAction`) and keeps each player's waypoint
//!   (`PlayerWaypoint`). Read at its entry, a request it hasn't taken yet (a version other
//!   than `ServerConsumedPlayerInput.consumedWaypointAction`) with `isPing` set is a new ping.
//!   That it runs at all is the sign the server is here.
//! - `teleport` moves a player that has a `Teleport` component, which the server gives one
//!   that fast travels: the destination's transform, its entity, and `applied`. For an exact
//!   teleport the agent asks to fast travel to the nearest destination, and in this system,
//!   before it applies, puts the exact spot in the place of the destination's: only in the
//!   row whose `Teleport` names the destination asked for, still at that destination's
//!   position and not applied, within seconds of asking. The game then looks for room there
//!   itself (`searchBestSpawnPosition`, which it sets) and, finding none, puts the player at
//!   the destination instead.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use keen_runtime::{mem, Keen, QueryView, SystemQuery};

use super::destinations::ground_distance;

pub const WAYPOINTS: &str = "player_waypoint_selection";
pub const TELEPORT: &str = "teleport";

/// The server is here while its waypoint system ran this recently.
const RUNNING: Duration = Duration::from_secs(2);
/// How long a ping shows.
pub const PING_LIFE: Duration = Duration::from_secs(30);
/// An exact teleport asked for longer ago than this is given up.
const PLACE_WITHIN: Duration = Duration::from_secs(10);
/// How far the `Teleport` target may be from the destination asked for to be ours.
const SAME_DESTINATION_METRES: f64 = 2.0;
/// Room kept for players and pings, so the systems don't allocate.
const ROOM: usize = 32;

/// Where the fields read and written are, from reflection.
#[derive(Debug, Clone, Copy)]
pub struct Layout {
    input: usize,
    waypoint: usize,
    consumed: usize,
    /// In `PlayerInput`.
    action_position: usize,
    action_ping: usize,
    action_version: usize,
    /// In `PlayerWaypoint`.
    enabled: usize,
    waypoint_position: usize,
    /// In `ServerConsumedPlayerInput`.
    consumed_version: usize,
}

impl Layout {
    pub fn resolve(keen: &Keen, query: &SystemQuery) -> Result<Self, String> {
        let f = |ty: &str, field: &str, want: &str| keen.field(ty, field, Some(want)).map_err(|e| e.to_string());
        let column = |name: &str| query.index(name).ok_or_else(|| format!("{WAYPOINTS} has no {name}"));
        let action = f("keen::ecs::PlayerInput", "fromClient", "keen::ecs::ClientPlayerInputData")? + f("keen::ecs::ClientPlayerInputData", "waypointAction", "keen::ecs::WaypointAction")?;
        let version = f("keen::VersionedData", "version", "keen::VersionedDataVersion")?;
        Ok(Self {
            input: column("PlayerInput")?,
            waypoint: column("PlayerWaypoint")?,
            consumed: column("ServerConsumedPlayerInput")?,
            action_position: action + f("keen::ecs::WaypointAction", "position", "keen::WorldPosition")?,
            action_ping: action + f("keen::ecs::WaypointAction", "isPing", "keen::bool")?,
            action_version: action + f("keen::ecs::WaypointAction", "versionData", "keen::VersionedData")? + version,
            enabled: f("keen::ecs::PlayerWaypoint", "enabled", "keen::bool")?,
            waypoint_position: f("keen::ecs::PlayerWaypoint", "waypointPosition", "keen::WorldPosition")?,
            consumed_version: f("keen::ecs::ServerConsumedPlayerInput", "consumedWaypointAction", "keen::VersionedData")? + version,
        })
    }
}

/// Where `Teleport`'s fields are.
#[derive(Debug, Clone, Copy)]
pub struct TeleportLayout {
    column: usize,
    position: usize,
    entity: usize,
    applied: usize,
}

impl TeleportLayout {
    pub fn resolve(keen: &Keen, query: &SystemQuery) -> Result<Self, String> {
        let f = |ty: &str, field: &str, want: &str| keen.field(ty, field, Some(want)).map_err(|e| e.to_string());
        let column = query.index("Teleport").ok_or_else(|| format!("{TELEPORT} has no Teleport"))?;
        if query.components.get(column).is_none_or(|c| !c.written) {
            return Err(format!("{TELEPORT} doesn't write Teleport"));
        }
        Ok(Self {
            column,
            position: f("keen::ecs::Teleport", "targetTransform", "keen::WorldTransform")? + f("keen::WorldTransform", "position", "keen::WorldPosition")?,
            entity: f("keen::ecs::Teleport", "targetEntityId", "keen::ecs::EntityId")? + f("keen::ecs::EntityId", "id", "keen::uint32")?,
            applied: f("keen::ecs::Teleport", "applied", "keen::bool")?,
        })
    }
}

/// A ping a player made.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Ping {
    pub player: u32,
    pub position: [i64; 3],
    pub at: Instant,
    /// Counts pings, for ids that don't repeat.
    pub number: u64,
}

/// An exact teleport waiting for the server to fast travel.
#[derive(Debug, Clone, Copy)]
struct Place {
    destination: u32,
    destination_at: [i64; 3],
    to: [i64; 3],
    asked: Instant,
}

#[derive(Default)]
struct State {
    seen: Option<Instant>,
    /// Each player's waypoint, by server entity.
    waypoints: Vec<(u32, [i64; 3])>,
    pings: Vec<Ping>,
    pings_made: u64,
    /// The request version each player's last ping came with: the system sees a request on
    /// several calls before it takes it.
    ping_versions: Vec<(u32, u32)>,
}

/// What the server's systems showed, and the exact teleport waiting.
pub struct Server {
    state: Mutex<State>,
    place: Mutex<Option<Place>>,
    placed: Mutex<Option<[i64; 3]>>,
}

impl Default for Server {
    fn default() -> Self {
        Self {
            state: Mutex::new(State { waypoints: Vec::with_capacity(ROOM), pings: Vec::with_capacity(ROOM), ping_versions: Vec::with_capacity(ROOM), ..Default::default() }),
            place: Mutex::new(None),
            placed: Mutex::new(None),
        }
    }
}

impl Server {
    /// Inside `player_waypoint_selection`: every player's waypoint, and the pings it's about
    /// to take. Never waits.
    pub fn read_waypoints(&self, layout: &Layout, view: &QueryView) {
        let Ok(mut s) = self.state.try_lock() else { return };
        let now = Instant::now();
        s.seen = Some(now);
        s.waypoints.clear();
        for row in 0..view.rows() {
            let Some(player) = view.entity(row) else { continue };
            if let Some(w) = view.component(row, layout.waypoint) {
                if mem::try_read::<u8>(w + layout.enabled) == Some(1) {
                    if let Some(p) = mem::try_read::<[i64; 3]>(w + layout.waypoint_position) {
                        if s.waypoints.len() < ROOM {
                            s.waypoints.push((player, p));
                        }
                    }
                }
            }
            let (Some(input), Some(consumed)) = (view.component(row, layout.input), view.component(row, layout.consumed)) else { continue };
            let Some(version) = mem::try_read::<u32>(input + layout.action_version) else { continue };
            let untaken = mem::try_read::<u32>(consumed + layout.consumed_version).is_some_and(|c| c != version);
            let seen = s.ping_versions.iter().any(|&(p, v)| p == player && v == version);
            if untaken && !seen && mem::try_read::<u8>(input + layout.action_ping) == Some(1) {
                if let Some(position) = mem::try_read::<[i64; 3]>(input + layout.action_position) {
                    match s.ping_versions.iter().position(|&(p, _)| p == player) {
                        Some(i) => s.ping_versions[i].1 = version,
                        None if s.ping_versions.len() < ROOM => s.ping_versions.push((player, version)),
                        None => {}
                    }
                    if s.pings.len() == ROOM {
                        s.pings.remove(0);
                    }
                    s.pings_made += 1;
                    let number = s.pings_made;
                    s.pings.push(Ping { player, position, at: now, number });
                }
            }
        }
    }

    /// Inside `teleport`: puts the exact spot into our `Teleport`, if it's there (see the
    /// module docs). Never waits.
    pub fn place(&self, layout: &TeleportLayout, view: &QueryView) {
        let Ok(mut place) = self.place.try_lock() else { return };
        let Some(p) = *place else { return };
        if p.asked.elapsed() > PLACE_WITHIN {
            *place = None;
            return;
        }
        for row in 0..view.rows() {
            let Some(at) = view.written_component(row, layout.column) else { continue };
            let ours = mem::try_read::<u32>(at + layout.entity) == Some(p.destination)
                && mem::try_read::<u8>(at + layout.applied) == Some(0)
                && mem::try_read::<[i64; 3]>(at + layout.position).is_some_and(|t| distance(t, p.destination_at) < SAME_DESTINATION_METRES);
            if ours {
                // SAFETY: a column this system writes, in a row of its own query, while it runs.
                unsafe { std::ptr::write_unaligned((at + layout.position) as *mut [i64; 3], p.to) };
                *place = None;
                if let Ok(mut placed) = self.placed.lock() {
                    *placed = Some(p.to);
                }
                return;
            }
        }
    }

    /// Whether the server's systems run in this process.
    pub fn here(&self) -> bool {
        self.state.lock().ok().and_then(|s| s.seen).is_some_and(|at| at.elapsed() <= RUNNING)
    }

    /// Asks for the player's next fast travel to `destination` (at `destination_at`) to
    /// land at `to` instead.
    pub fn place_next(&self, destination: u32, destination_at: [i64; 3], to: [i64; 3]) {
        if let Ok(mut place) = self.place.lock() {
            *place = Some(Place { destination, destination_at, to, asked: Instant::now() });
        }
    }

    /// Where an exact teleport was put since this was last asked, if one was.
    pub fn take_placed(&self) -> Option<[i64; 3]> {
        self.placed.lock().ok()?.take()
    }

    /// Each player's waypoint, by server entity.
    pub fn waypoints(&self) -> Vec<(u32, [i64; 3])> {
        self.state.lock().map(|s| s.waypoints.clone()).unwrap_or_default()
    }

    /// The pings made in the last [`PING_LIFE`].
    pub fn pings(&self) -> Vec<Ping> {
        let Ok(mut s) = self.state.lock() else { return Vec::new() };
        s.pings.retain(|p| p.at.elapsed() <= PING_LIFE);
        s.pings.clone()
    }
}

fn distance(a: [i64; 3], b: [i64; 3]) -> f64 {
    let dy = keen_runtime::fixed_to_metres(a[1].saturating_sub(b[1]));
    ground_distance(a, b).hypot(dy)
}
