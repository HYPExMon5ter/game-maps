//! What the server's own ECS world shows, when it runs in this process: offline and while
//! hosting, the game runs its server here, and its systems are reflected by name like the
//! client's. A joined client has none of this (the server is the host's or a dedicated one).
//!
//! - `player_waypoint_selection` takes every player's waypoint, ping and fast travel requests
//!   (`PlayerInput.fromClient`) and keeps each player's waypoint (`PlayerWaypoint`). Read at
//!   its entry, a waypoint request it hasn't taken yet (a version other than
//!   `ServerConsumedPlayerInput.consumedWaypointAction`) with `isPing` set is a new ping, and
//!   the row whose fast travel request carries the version the agent wrote is the local
//!   player's on the server. That it runs at all is the sign the server is here.
//! - `teleport` moves a player that has a `Teleport` component, which the server gives one
//!   that fast travels: the destination's transform, its entity, and `applied`. For an exact
//!   teleport the agent asks to fast travel to the nearest destination, and in this system,
//!   before it applies, puts the exact spot in the place of the destination's: only in the
//!   local player's row (found as above, never another player's), whose `Teleport` still
//!   names the destination asked for, at its position and not applied, within seconds of
//!   asking. The game then looks for room there itself (`searchBestSpawnPosition`, which it
//!   sets) and, finding none, puts the player at the destination instead.
//!
//! A system may be entered several times a frame with part of its rows each time, so what's
//! read is kept per player, each with when it was last seen.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use keen_runtime::{mem, Keen, QueryView, SystemQuery};

use super::markers::ground_distance;
use super::input::{WrittenTravel, STALE};

pub const WAYPOINTS: &str = "player_waypoint_selection";
pub const TELEPORT: &str = "teleport";

/// The server is here while its waypoint system ran this recently.
const RUNNING: Duration = Duration::from_secs(2);
/// A player's waypoint not seen for this long is gone.
const SEEN: Duration = Duration::from_secs(1);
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
    travel_version: usize,
    travel_target: usize,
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
        let from_client = f("keen::ecs::PlayerInput", "fromClient", "keen::ecs::ClientPlayerInputData")?;
        let action = from_client + f("keen::ecs::ClientPlayerInputData", "waypointAction", "keen::ecs::WaypointAction")?;
        let travel = from_client + f("keen::ecs::ClientPlayerInputData", "teleportAction", "keen::ecs::TeleportAction")?;
        let version = f("keen::VersionedData", "version", "keen::VersionedDataVersion")?;
        Ok(Self {
            input: column("PlayerInput")?,
            waypoint: column("PlayerWaypoint")?,
            consumed: column("ServerConsumedPlayerInput")?,
            action_position: action + f("keen::ecs::WaypointAction", "position", "keen::WorldPosition")?,
            action_ping: action + f("keen::ecs::WaypointAction", "isPing", "keen::bool")?,
            action_version: action + f("keen::ecs::WaypointAction", "versionData", "keen::VersionedData")? + version,
            travel_version: travel + f("keen::ecs::TeleportAction", "versionData", "keen::VersionedData")? + version,
            travel_target: travel + f("keen::ecs::TeleportAction", "target", "keen::ecs::EntityId")? + f("keen::ecs::EntityId", "id", "keen::uint32")?,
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
    /// The fast travel's number (`input::Requests::travel`).
    travel: u32,
    destination: u32,
    destination_at: [i64; 3],
    to: [i64; 3],
    asked: Instant,
}

impl Place {
    /// Whether to stop waiting: too long ago, or its fast travel never went out (dropped
    /// unsent, or replaced by another), so a fast travel of the player's own from the game's
    /// map isn't redirected. `written` is the last fast travel the builder wrote.
    fn given_up(&self, written: Option<WrittenTravel>) -> bool {
        let waited = self.asked.elapsed();
        waited > PLACE_WITHIN || (waited > STALE && written.is_none_or(|w| w.number != self.travel))
    }

    /// Whether a `Teleport` (target entity, applied, target position) in the local player's
    /// row is the fast travel asked for, not applied yet.
    fn is_ours(&self, (target, applied, at): (Option<u32>, Option<u8>, Option<[i64; 3]>)) -> bool {
        target == Some(self.destination) && applied == Some(0) && at.is_some_and(|t| distance(t, self.destination_at) < SAME_DESTINATION_METRES)
    }
}

/// What's read, kept per player.
#[derive(Default)]
struct State {
    /// Each player's waypoint, by server entity, and when it was seen.
    waypoints: Vec<(u32, [i64; 3], Instant)>,
    pings: Vec<Ping>,
    pings_made: u64,
    /// The waypoint request version each player's last ping came with, and when: the
    /// system sees a request on several calls before it takes it.
    ping_versions: Vec<(u32, u32, Instant)>,
    /// The server entity whose fast travel request carries our fast travel's version, with
    /// that fast travel's number.
    traveller: Option<(u32, u32)>,
    /// The fast travel (by number) that more than one player's request matches: none of
    /// them is known to be ours.
    contested: Option<u32>,
}

/// What the server's systems showed, and the exact teleport waiting.
pub struct Server {
    /// When `player_waypoint_selection` last ran (ms since `epoch`).
    seen_ms: AtomicU64,
    epoch: Instant,
    state: Mutex<State>,
    /// An exact teleport is waiting: checked before anything else in `teleport`.
    armed: AtomicBool,
    place: Mutex<Option<Place>>,
    placed: Mutex<Option<[i64; 3]>>,
}

impl Default for Server {
    fn default() -> Self {
        Self {
            seen_ms: AtomicU64::new(0),
            epoch: Instant::now(),
            state: Mutex::new(State { waypoints: Vec::with_capacity(ROOM), pings: Vec::with_capacity(ROOM), ping_versions: Vec::with_capacity(ROOM), ..Default::default() }),
            armed: AtomicBool::new(false),
            place: Mutex::new(None),
            placed: Mutex::new(None),
        }
    }
}

impl Server {
    /// Inside `player_waypoint_selection`: every player's waypoint, the pings it's about to
    /// take, and which row sent our last fast travel (`written`: its number and version).
    /// Never waits or allocates.
    pub fn read_waypoints(&self, layout: &Layout, view: &QueryView, written: Option<WrittenTravel>) {
        let now = Instant::now();
        self.seen_ms.store((now.saturating_duration_since(self.epoch).as_millis() as u64).max(1), Ordering::Relaxed);
        let Ok(mut s) = self.state.try_lock() else { return };
        for row in 0..view.rows() {
            let Some(player) = view.entity(row) else { continue };
            let waypoint = view.component(row, layout.waypoint).filter(|&w| mem::try_read::<u8>(w + layout.enabled) == Some(1)).and_then(|w| mem::try_read::<[i64; 3]>(w + layout.waypoint_position));
            let known = s.waypoints.iter().position(|&(p, _, _)| p == player);
            match (waypoint, known) {
                (Some(p), Some(i)) => s.waypoints[i] = (player, p, now),
                (Some(p), None) => s.remember_waypoint(player, p, now),
                (None, Some(i)) => {
                    s.waypoints.swap_remove(i);
                }
                (None, None) => {}
            }
            let Some(input) = view.component(row, layout.input) else { continue };
            if let Some(w) = written {
                let request = (mem::try_read::<u32>(input + layout.travel_version), mem::try_read::<u32>(input + layout.travel_target));
                if is_our_travel(w, request) {
                    s.saw_traveller(w.number, player);
                }
            }
            let Some(consumed) = view.component(row, layout.consumed) else { continue };
            let Some(version) = mem::try_read::<u32>(input + layout.action_version) else { continue };
            let untaken = mem::try_read::<u32>(consumed + layout.consumed_version).is_some_and(|c| c != version);
            if !untaken || mem::try_read::<u8>(input + layout.action_ping) != Some(1) || s.ping_versions.iter().any(|&(p, v, _)| p == player && v == version) {
                continue;
            }
            let Some(position) = mem::try_read::<[i64; 3]>(input + layout.action_position) else { continue };
            s.remember_ping_version(player, version, now);
            if s.pings.len() == ROOM {
                s.pings.remove(0);
            }
            s.pings_made += 1;
            let number = s.pings_made;
            s.pings.push(Ping { player, position, at: now, number });
        }
    }

    /// Whether an exact teleport is waiting: the `teleport` callback looks at its rows only then.
    pub fn armed(&self) -> bool {
        self.armed.load(Ordering::Acquire)
    }

    /// Inside `teleport`: puts the exact spot into the local player's `Teleport`, if it's
    /// there (see the module docs). `written` is the last fast travel the builder wrote.
    /// Never waits.
    pub fn place(&self, layout: &TeleportLayout, view: &QueryView, written: Option<WrittenTravel>) {
        let Ok(mut place) = self.place.try_lock() else { return };
        let Some(p) = *place else { return };
        if p.given_up(written) {
            *place = None;
            self.armed.store(false, Ordering::Release);
            return;
        }
        let Some(player) = self.state.try_lock().ok().and_then(|s| s.traveller).filter(|&(n, _)| n == p.travel).map(|(_, e)| e) else { return };
        for row in 0..view.rows() {
            if view.entity(row) != Some(player) {
                continue;
            }
            let Some(at) = view.written_component(row, layout.column) else { continue };
            let teleport = (mem::try_read::<u32>(at + layout.entity), mem::try_read::<u8>(at + layout.applied), mem::try_read::<[i64; 3]>(at + layout.position));
            if p.is_ours(teleport) {
                let target = at + layout.position;
                // Memory that can't be written isn't a `Teleport`: the fast travel goes to its
                // destination, as it would have.
                let writable = mem::writable(target, std::mem::size_of::<[i64; 3]>());
                if writable {
                    // SAFETY: a column this system writes, in a row of its own query, while it
                    // runs.
                    unsafe { std::ptr::write_unaligned(target as *mut [i64; 3], p.to) };
                }
                *place = None;
                self.armed.store(false, Ordering::Release);
                if let Some(mut placed) = self.placed.try_lock().ok().filter(|_| writable) {
                    *placed = Some(p.to);
                }
                return;
            }
        }
    }

    /// Whether the server's systems run in this process.
    pub fn here(&self) -> bool {
        let seen = self.seen_ms.load(Ordering::Relaxed);
        seen != 0 && (self.epoch.elapsed().as_millis() as u64).saturating_sub(seen) <= RUNNING.as_millis() as u64
    }

    /// Asks for the player's fast travel number `travel`, to `destination` (at
    /// `destination_at`), to land at `to` instead.
    pub fn place_next(&self, travel: u32, destination: u32, destination_at: [i64; 3], to: [i64; 3]) {
        if let Ok(mut place) = self.place.lock() {
            *place = Some(Place { travel, destination, destination_at, to, asked: Instant::now() });
            self.armed.store(true, Ordering::Release);
        }
    }

    /// Where an exact teleport was put since this was last asked, if one was.
    pub fn take_placed(&self) -> Option<[i64; 3]> {
        self.placed.lock().ok()?.take()
    }

    /// Each player's waypoint, by server entity, and the pings made in the last
    /// [`PING_LIFE`]: together, as the systems can't note anything while they're read.
    pub fn marks(&self) -> (Vec<(u32, [i64; 3])>, Vec<Ping>) {
        let mut s = crate::lock(&self.state);
        let now = Instant::now();
        s.pings.retain(|p| now.saturating_duration_since(p.at) <= PING_LIFE);
        let waypoints = s.waypoints.iter().filter(|(_, _, at)| now.saturating_duration_since(*at) <= SEEN).map(|&(p, w, _)| (p, w)).collect();
        (waypoints, s.pings.clone())
    }

    /// Forgets everything read and waiting: the player left the world.
    pub fn reset(&self) {
        if let Ok(mut s) = self.state.lock() {
            s.waypoints.clear();
            s.pings.clear();
            s.ping_versions.clear();
            s.traveller = None;
            s.contested = None;
        }
        if let Ok(mut p) = self.place.lock() {
            *p = None;
            self.armed.store(false, Ordering::Release);
        }
    }
}

impl State {
    /// Remembers a waypoint of a player not known yet. With the room full, players who left
    /// with their waypoint set give up their place first.
    fn remember_waypoint(&mut self, player: u32, position: [i64; 3], now: Instant) {
        if self.waypoints.len() == ROOM {
            self.waypoints.retain(|&(_, _, at)| now.saturating_duration_since(at) <= SEEN);
        }
        if self.waypoints.len() < ROOM {
            self.waypoints.push((player, position, now));
        }
    }

    /// `player`'s fast travel request is the one written as fast travel `number`. It's ours
    /// only while it's the only one: two players with the app can write the same version to
    /// the same destination, and the system may see them in different calls, so a second
    /// player matching at any time leaves neither known to be ours, and the teleport stays
    /// a fast travel.
    fn saw_traveller(&mut self, number: u32, player: u32) {
        if self.contested == Some(number) {
            return;
        }
        match self.traveller {
            Some((n, p)) if n == number && p != player => {
                self.traveller = None;
                self.contested = Some(number);
            }
            _ => self.traveller = Some((number, player)),
        }
    }

    /// Remembers `player`'s ping request `version`, in the place of their last one, or of
    /// the one seen longest ago when the room is full.
    fn remember_ping_version(&mut self, player: u32, version: u32, now: Instant) {
        let slot = self.ping_versions.iter().position(|&(p, _, _)| p == player);
        match slot {
            Some(i) => self.ping_versions[i] = (player, version, now),
            None if self.ping_versions.len() < ROOM => self.ping_versions.push((player, version, now)),
            None => {
                if let Some(oldest) = self.ping_versions.iter_mut().min_by_key(|(_, _, at)| *at) {
                    *oldest = (player, version, now);
                }
            }
        }
    }
}

/// Whether a player's fast travel request (version, target) is the one written. Whether the
/// server has taken it yet can't be part of it: it sometimes takes it before this system
/// sees it.
fn is_our_travel(w: WrittenTravel, (version, target): (Option<u32>, Option<u32>)) -> bool {
    version == Some(w.version) && target == Some(w.target)
}

fn distance(a: [i64; 3], b: [i64; 3]) -> f64 {
    let dy = keen_runtime::fixed_to_metres(a[1].saturating_sub(b[1]));
    ground_distance(a, b).hypot(dy)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_ping_version_goes_in_the_place_of_the_oldest_when_full() {
        let mut s = State::default();
        let start = Instant::now();
        for p in 0..ROOM as u32 {
            s.remember_ping_version(p, 1, start + Duration::from_millis(p as u64 + 1));
        }
        s.remember_ping_version(100, 7, start + Duration::from_secs(1));
        assert_eq!(s.ping_versions.len(), ROOM);
        assert!(s.ping_versions.iter().any(|&(p, v, _)| p == 100 && v == 7));
        assert!(!s.ping_versions.iter().any(|&(p, _, _)| p == 0), "the oldest went");
        s.remember_ping_version(5, 9, start + Duration::from_secs(2));
        assert_eq!(s.ping_versions.iter().filter(|&&(p, _, _)| p == 5).count(), 1);
    }

    #[test]
    fn a_fast_travel_two_players_match_is_nobodys() {
        let mut s = State::default();
        s.saw_traveller(1, 40);
        s.saw_traveller(1, 40);
        assert_eq!(s.traveller, Some((1, 40)), "seen again on every call");
        // Another player's request matches too, in a later call of the system.
        s.saw_traveller(1, 41);
        assert_eq!(s.traveller, None);
        s.saw_traveller(1, 40);
        assert_eq!(s.traveller, None, "and stays nobody's");
        // The next fast travel is looked at afresh.
        s.saw_traveller(2, 40);
        assert_eq!(s.traveller, Some((2, 40)));
    }

    #[test]
    fn waypoints_of_players_who_left_make_room() {
        let mut s = State::default();
        let start = Instant::now();
        for p in 0..ROOM as u32 {
            s.remember_waypoint(p, [0; 3], start);
        }
        s.remember_waypoint(100, [1; 3], start + SEEN / 2);
        assert!(!s.waypoints.iter().any(|&(p, _, _)| p == 100), "everyone is still here");
        s.remember_waypoint(100, [1; 3], start + SEEN * 2);
        assert_eq!(s.waypoints.iter().map(|&(p, _, _)| p).collect::<Vec<_>>(), vec![100]);
    }

    fn place(travel: u32, asked: Duration) -> Place {
        Place { travel, destination: 10, destination_at: [100 << 32, 50 << 32, 0], to: [1; 3], asked: Instant::now().checked_sub(asked).unwrap() }
    }

    #[test]
    fn a_waiting_teleport_is_given_up_when_its_fast_travel_never_went_out() {
        let fresh = place(3, Duration::ZERO);
        assert!(!fresh.given_up(None), "the builder hasn't had a step yet");
        let late = place(3, STALE * 2);
        assert!(late.given_up(None), "never written");
        let written = |number| Some(WrittenTravel { number, version: 0x8000_0002, target: 10 });
        assert!(late.given_up(written(2)), "another fast travel was written instead");
        assert!(!late.given_up(written(3)), "written: waiting for the server");
        assert!(place(3, PLACE_WITHIN * 2).given_up(written(3)));
    }

    #[test]
    fn our_travel_is_the_request_written_to_our_destination() {
        let w = WrittenTravel { number: 1, version: 0x8000_0001, target: 10 };
        assert!(is_our_travel(w, (Some(0x8000_0001), Some(10))));
        assert!(!is_our_travel(w, (Some(0x8000_0001), Some(11))), "another player's, same version");
        assert!(!is_our_travel(w, (Some(0x8000_0002), Some(10))));
    }

    #[test]
    fn only_the_fast_travel_asked_for_is_redirected() {
        let p = place(1, Duration::ZERO);
        let there = Some([100 << 32, 50 << 32, 0]);
        assert!(p.is_ours((Some(10), Some(0), there)));
        assert!(!p.is_ours((Some(11), Some(0), there)), "another destination");
        assert!(!p.is_ours((Some(10), Some(1), there)), "already applied");
        assert!(!p.is_ours((Some(10), Some(0), Some([0; 3]))), "somewhere else: already redirected");
    }

    #[test]
    fn a_teleport_is_disarmed_on_leaving_the_world() {
        let server = Server::default();
        server.place_next(3, 10, [0; 3], [1; 3]);
        assert!(server.armed());
        server.reset();
        assert!(!server.armed());
    }
}
