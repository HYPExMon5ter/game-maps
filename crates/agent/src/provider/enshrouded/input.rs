//! Requests to the server, made the way the game's own map makes them: written into the
//! input record the client's input builder fills and sends (`ClientPlayerInput.data`), as
//! the waypoint, ping and fast travel requests there. The server acts on a request when
//! its version moves on (seen as the host; a joined client sends the same record).
//!
//! The builder runs once a step (mode 0) and once a frame (mode 1) on the interface's
//! thread, and rewrites a request only when the map raises an event. A request is written
//! right before a step pass, from a callback that reads the mode from the builder's stack
//! and never calls the builder itself, so a builder whose arguments changed in a patch is
//! left alone. The step then sends the request as a change: the server
//! (`player_waypoint_selection` for the waypoint and pings) takes a version that differs
//! from the last it took (enshwick's notes on the builder, client 26430625; seen live). One
//! waypoint or ping and one fast travel at a time (they're separate fields of the record),
//! on the builder's thread, only while the player is in a world, and only into a record
//! that reads as one and can be written ([`InputLayout::plausible`]).
//!
//! The waypoint shows on the game's own map at once. A ping reaches the server, which makes
//! the ping event the other players get; the game doesn't show the sender's own ping, which
//! its map draws from the map's own event instead. Fast travel takes the player to the
//! destination entity named, with the game's own loading screen.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use keen_runtime::{mem, Keen};

use crate::hook::Call;

/// Set in the versions the agent writes.
const AGENT_VERSION: u32 = 1 << 31;
/// A request still waiting this long (no builder pass, the player left the world) is dropped.
pub const STALE: Duration = Duration::from_secs(2);
/// Requests kept for the agent's log until it takes them.
const WRITTEN_ROOM: usize = 8;
/// Waypoint requests (pings, and the waypoint) waiting at most.
const WAYPOINT_ROOM: usize = 4;

/// A waypoint request: the game's waypoint and pings share the record's `waypointAction`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Request {
    Waypoint([i64; 3]),
    ClearWaypoint,
    Ping([i64; 3]),
}

/// A request as written, for the log.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Written {
    Waypoint(Request),
    Travel { target: u32, version: u32 },
}

/// Where the requests are in the input record, from reflection.
#[derive(Debug, Clone, Copy)]
pub struct InputLayout {
    size: usize,
    waypoint_position: usize,
    waypoint_enable: usize,
    waypoint_ping: usize,
    waypoint_version: usize,
    travel_target: usize,
    travel_kind: usize,
    travel_version: usize,
    /// `keen::ecs::TeleporterType::Normal`: how the game's map fast travels to any destination.
    teleporter_normal: u8,
    fov_y: usize,
}

impl InputLayout {
    pub fn resolve(keen: &Keen) -> Result<Self, String> {
        let f = |ty: &str, field: &str, want: &str| keen.field(ty, field, Some(want)).map_err(|e| e.to_string());
        let size_of = |ty: &str| keen.type_info(ty).map(|t| t.size as usize).map_err(|e| e.to_string());
        let size = size_of("keen::ecs::ClientPlayerInput")?;
        let data = f("keen::ecs::ClientPlayerInput", "data", "keen::ecs::ClientPlayerInputData")?;
        let version = |ty: &str| -> Result<usize, String> { Ok(f(ty, "versionData", "keen::VersionedData")? + f("keen::VersionedData", "version", "keen::VersionedDataVersion")?) };
        let waypoint = data + f("keen::ecs::ClientPlayerInputData", "waypointAction", "keen::ecs::WaypointAction")?;
        let camera = data + f("keen::ecs::ClientPlayerInputData", "camera", "keen::ecs::ClientCamera")?;
        let travel = data + f("keen::ecs::ClientPlayerInputData", "teleportAction", "keen::ecs::TeleportAction")?;
        // What's written is written as these sizes: a type that changed size is lost, not
        // written over its neighbours.
        let sizes = [("keen::VersionedDataVersion", 4), ("keen::ecs::TeleporterType", 1), ("keen::bool", 1), ("keen::WorldPosition", 24), ("keen::ecs::EntityId", 4)];
        for (ty, want) in sizes {
            if size_of(ty)? != want {
                return Err(format!("{ty} isn't {want} bytes"));
            }
        }
        let normal = keen.enum_value("keen::ecs::TeleporterType", "Normal").map_err(|e| e.to_string())?;
        let layout = Self {
            size,
            waypoint_position: waypoint + f("keen::ecs::WaypointAction", "position", "keen::WorldPosition")?,
            waypoint_enable: waypoint + f("keen::ecs::WaypointAction", "enable", "keen::bool")?,
            waypoint_ping: waypoint + f("keen::ecs::WaypointAction", "isPing", "keen::bool")?,
            waypoint_version: waypoint + version("keen::ecs::WaypointAction")?,
            travel_target: travel + f("keen::ecs::TeleportAction", "target", "keen::ecs::EntityId")? + f("keen::ecs::EntityId", "id", "keen::uint32")?,
            travel_kind: travel + f("keen::ecs::TeleportAction", "teleporterType", "keen::ecs::TeleporterType")?,
            travel_version: travel + version("keen::ecs::TeleportAction")?,
            teleporter_normal: u8::try_from(normal).map_err(|_| "TeleporterType::Normal doesn't fit a byte")?,
            fov_y: camera + f("keen::ecs::ClientCamera", "fovY", "keen::float32")?,
        };
        let ends = [
            layout.waypoint_position + 24,
            layout.waypoint_enable + 1,
            layout.waypoint_ping + 1,
            layout.waypoint_version + 4,
            layout.travel_target + 4,
            layout.travel_kind + 1,
            layout.travel_version + 4,
            layout.fov_y + 4,
        ];
        if ends.iter().any(|&e| e > size) {
            return Err("ClientPlayerInput's requests don't fit in it".into());
        }
        Ok(layout)
    }

    /// Whether `input` reads as the builder's record: all of it readable and writable, and
    /// the camera it carries with a field of view a camera has.
    fn plausible(&self, input: usize) -> bool {
        mem::readable(input, self.size) && mem::try_read::<f32>(input + self.fov_y).is_some_and(|f| f > 0.1 && f < 3.0) && mem::writable(input, self.size)
    }

    /// # Safety
    /// `input..input + at + v.len()` must be the builder's record, checked plausible.
    unsafe fn put(input: usize, at: usize, v: &[u8]) {
        std::ptr::copy_nonoverlapping(v.as_ptr(), (input + at) as *mut u8, v.len());
    }

    /// The game numbers its requests by step; the high bit keeps the agent's apart from
    /// them (enshwick's scheme), and the server takes one that differs from the last.
    fn bump(input: usize, at: usize) -> u32 {
        mem::try_read::<u32>(input + at).unwrap_or(0).wrapping_add(1) | AGENT_VERSION
    }

    /// Writes `request` into `input` as a new one.
    ///
    /// # Safety
    /// `input` must be the builder's own record, on its thread, right before its step pass,
    /// and [`InputLayout::plausible`].
    unsafe fn write_waypoint(&self, input: usize, request: Request) {
        let (position, enable, ping) = match request {
            Request::Waypoint(p) => (p, 1u8, 0u8),
            Request::Ping(p) => (p, 1, 1),
            Request::ClearWaypoint => ([0; 3], 0, 0),
        };
        for (i, v) in position.iter().enumerate() {
            Self::put(input, self.waypoint_position + i * 8, &v.to_le_bytes());
        }
        Self::put(input, self.waypoint_enable, &[enable]);
        Self::put(input, self.waypoint_ping, &[ping]);
        Self::put(input, self.waypoint_version, &Self::bump(input, self.waypoint_version).to_le_bytes());
    }

    /// Writes a fast travel to `target` into `input`; the version written.
    ///
    /// # Safety
    /// As [`InputLayout::write_waypoint`].
    unsafe fn write_travel(&self, input: usize, target: u32) -> u32 {
        let version = Self::bump(input, self.travel_version);
        Self::put(input, self.travel_target, &target.to_le_bytes());
        Self::put(input, self.travel_kind, &[self.teleporter_normal]);
        Self::put(input, self.travel_version, &version.to_le_bytes());
        version
    }
}

/// A fast travel the builder wrote: its number (`Requests::travel`), the version it went
/// with, and the destination entity.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WrittenTravel {
    pub number: u32,
    pub version: u32,
    pub target: u32,
}

/// A fast travel waiting for the builder.
#[derive(Debug, Clone, Copy)]
struct Travel {
    target: u32,
    number: u32,
    at: Instant,
}

/// The requests waiting for the builder: a waypoint or ping, and a fast travel.
#[derive(Default)]
pub struct Requests {
    /// Something is waiting: checked before anything else, on every pass.
    waiting: AtomicBool,
    /// Waypoint requests in order: they share one field, so one goes each step.
    waypoint: Mutex<VecDeque<(Request, Instant)>>,
    travel: Mutex<Option<Travel>>,
    /// Counts fast travels sent.
    travels: AtomicU32,
    /// The last fast travel written. Behind a lock, as the server's systems must see it whole:
    /// a version with another travel's target would be someone else's request. It's held
    /// only to copy it, so they can wait for it.
    written_travel: Mutex<Option<WrittenTravel>>,
    /// There is one: until the first fast travel, the server's systems don't take the lock,
    /// which every call of theirs would.
    travelled: AtomicBool,
    /// The requests written since the log last took them (room kept: never grows on the
    /// builder's thread).
    written: Mutex<Vec<Written>>,
}

impl Requests {
    pub fn new() -> Self {
        Self { written: Mutex::new(Vec::with_capacity(WRITTEN_ROOM)), waypoint: Mutex::new(VecDeque::with_capacity(WAYPOINT_ROOM)), ..Default::default() }
    }

    /// Queues a waypoint or ping for the builder's next step passes, one a step. A waypoint
    /// (or clearing it) replaces one still waiting; with no room, the oldest goes.
    pub fn send(&self, request: Request) {
        if let Ok(mut w) = self.waypoint.lock() {
            let sets = |r: &Request| !matches!(r, Request::Ping(_));
            if sets(&request) {
                w.retain(|(r, _)| !sets(r));
            }
            if w.len() == WAYPOINT_ROOM {
                w.pop_front();
            }
            w.push_back((request, Instant::now()));
            self.waiting.store(true, Ordering::Release);
        }
    }

    /// Queues a fast travel to `target`, replacing one still waiting; its number.
    pub fn travel(&self, target: u32) -> u32 {
        let number = self.travels.fetch_add(1, Ordering::Relaxed) + 1;
        if let Ok(mut t) = self.travel.lock() {
            *t = Some(Travel { target, number, at: Instant::now() });
            self.waiting.store(true, Ordering::Release);
        }
        number
    }

    /// The last fast travel the builder wrote.
    pub fn written_travel(&self) -> Option<WrittenTravel> {
        self.travelled.load(Ordering::Acquire).then(|| *crate::lock(&self.written_travel)).flatten()
    }

    /// Drops whatever is waiting: the player left the world.
    pub fn clear(&self) {
        if let (Ok(mut w), Ok(mut t)) = (self.waypoint.lock(), self.travel.lock()) {
            w.clear();
            *t = None;
            self.waiting.store(false, Ordering::Release);
        }
    }

    /// What was written since this was last asked, for the log.
    pub fn take_written(&self) -> Vec<Written> {
        self.written.lock().map(|mut w| std::mem::replace(&mut *w, Vec::with_capacity(WRITTEN_ROOM))).unwrap_or_default()
    }

    /// In the builder's callback: writes what's waiting into `input`, if the player is in
    /// a world and the record reads as one. Never waits or allocates; returns at once with
    /// nothing waiting.
    fn apply(&self, layout: &InputLayout, input: usize, in_world: impl Fn() -> bool) {
        if !self.waiting.load(Ordering::Acquire) {
            return;
        }
        let (Ok(mut waypoint), Ok(mut travel)) = (self.waypoint.try_lock(), self.travel.try_lock()) else { return };
        waypoint.retain(|(_, at)| at.elapsed() <= STALE);
        if travel.is_some_and(|t| t.at.elapsed() > STALE) {
            *travel = None;
        }
        if waypoint.is_empty() && travel.is_none() {
            self.waiting.store(false, Ordering::Release);
            return;
        }
        if !in_world() || !layout.plausible(input) {
            return;
        }
        let mut log = self.written.try_lock().ok();
        let mut note = |w: Written| {
            if let Some(log) = log.as_mut().filter(|l| l.len() < l.capacity()) {
                log.push(w);
            }
        };
        if let Some((request, _)) = waypoint.pop_front() {
            // SAFETY: the builder's own record, checked plausible, on its thread before its
            // step pass.
            unsafe { layout.write_waypoint(input, request) };
            note(Written::Waypoint(request));
        }
        if let Some(t) = travel.take() {
            // SAFETY: as above.
            let version = unsafe { layout.write_travel(input, t.target) };
            *crate::lock(&self.written_travel) = Some(WrittenTravel { number: t.number, version, target: t.target });
            self.travelled.store(true, Ordering::Release);
            note(Written::Travel { target: t.target, version });
        }
        self.waiting.store(!waypoint.is_empty(), Ordering::Release);
    }
}

/// The builder's mode for its pass once a game step: the one whose input is sent.
const STEP: u32 = 0;
/// The builder's mode is its eighth argument, on the stack (enshwick's notes on the builder,
/// client 26430625: `(input, consumer, consumer, _, mapping, settings, camera, mode, ...)`).
const MODE_ARGUMENT: usize = 7;

/// Watches the builder at `builder`: `in_world` says whether the player is in a world now.
/// The callback runs before each pass with the builder's own arguments untouched, and acts
/// only on a step pass with something waiting.
pub fn watch(builder: usize, layout: InputLayout, requests: Arc<Requests>, in_world: impl Fn() -> bool + Send + Sync + 'static) -> Result<(), String> {
    let callback = move |call: Call| {
        if !requests.waiting.load(Ordering::Acquire) || call.first == 0 {
            return;
        }
        if call.stack_argument(MODE_ARGUMENT).and_then(mem::try_read::<u32>) != Some(STEP) {
            return;
        }
        requests.apply(&layout, call.first, &in_world);
    };
    crate::hook::install_callback(builder, Box::new(callback)).map_err(|e| format!("input builder: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout() -> InputLayout {
        InputLayout { size: 128, waypoint_position: 0, waypoint_enable: 24, waypoint_ping: 25, waypoint_version: 28, travel_target: 32, travel_kind: 36, travel_version: 40, teleporter_normal: 1, fov_y: 44 }
    }

    fn record() -> Box<[u8; 128]> {
        let mut r = Box::new([0u8; 128]);
        r[44..48].copy_from_slice(&1.1f32.to_le_bytes());
        r
    }

    fn u32_at(r: &[u8], at: usize) -> u32 {
        u32::from_le_bytes(r[at..at + 4].try_into().unwrap())
    }

    #[test]
    fn a_waypoint_sent_after_a_fast_travel_keeps_it() {
        let (requests, layout, mut r) = (Requests::new(), layout(), record());
        let n = requests.travel(77);
        requests.send(Request::Waypoint([1, 2, 3]));
        requests.apply(&layout, r.as_mut_ptr() as usize, || true);
        assert_eq!(u32_at(&r[..], 32), 77);
        assert_eq!(r[36], 1);
        assert_eq!(r[24], 1, "the waypoint went too");
        let version = u32_at(&r[..], 40);
        assert_eq!(requests.written_travel(), Some(WrittenTravel { number: n, version, target: 77 }));
        assert_ne!(version & AGENT_VERSION, 0);
        assert_eq!(requests.take_written().len(), 2);
    }

    #[test]
    fn nothing_is_written_outside_a_world_and_stale_requests_go() {
        let (requests, layout, mut r) = (Requests::new(), layout(), record());
        requests.travel(5);
        requests.apply(&layout, r.as_mut_ptr() as usize, || false);
        assert_eq!(u32_at(&r[..], 32), 0);
        assert!(requests.waiting.load(Ordering::Acquire), "still waiting for the world");
        let stale = Instant::now().checked_sub(STALE * 2).unwrap();
        requests.travel.lock().unwrap().as_mut().unwrap().at = stale;
        requests.apply(&layout, r.as_mut_ptr() as usize, || true);
        assert_eq!(u32_at(&r[..], 32), 0);
        assert_eq!(requests.written_travel(), None);
        assert!(!requests.waiting.load(Ordering::Acquire));
    }

    #[test]
    fn a_ping_and_a_waypoint_go_one_step_after_the_other() {
        let (requests, layout, mut r) = (Requests::new(), layout(), record());
        requests.send(Request::Waypoint([1, 0, 0]));
        requests.send(Request::Ping([2, 0, 0]));
        requests.send(Request::Waypoint([3, 0, 0]));
        let input = r.as_mut_ptr() as usize;
        requests.apply(&layout, input, || true);
        assert_eq!((r[0], r[25]), (2, 1), "the ping first: the later waypoint replaced the first");
        requests.apply(&layout, input, || true);
        assert_eq!((r[0], r[25]), (3, 0));
        assert!(!requests.waiting.load(Ordering::Acquire));
    }

    #[test]
    fn a_record_without_a_camera_is_left_alone() {
        let (requests, layout) = (Requests::new(), layout());
        let mut r = Box::new([0u8; 128]);
        requests.send(Request::Ping([1, 1, 1]));
        requests.apply(&layout, r.as_mut_ptr() as usize, || true);
        assert_eq!(r[24], 0);
    }
}
