//! Requests to the server, made the way the game's own map makes them: written into the
//! input record the client's input builder fills and sends (`ClientPlayerInput.data`), as
//! the waypoint, ping and fast travel requests there. The server acts on a request when
//! its version moves on (seen as the host; a joined client sends the same record).
//!
//! The builder runs once a step (mode 0) and once a frame (mode 1) on the interface's
//! thread, and rewrites a request only when the map raises an event. A request is written
//! right after its step pass, so the next step sends it as a change, and it stays as
//! written: the server (`player_waypoint_selection` for the waypoint and pings) takes a
//! version that differs from the last it took (enshwick's notes on the builder, client
//! 26430625; seen live). One request at a time, on the builder's thread, only while the
//! player is in a world, and only into a record that reads as one
//! ([`InputLayout::plausible`]).
//!
//! The waypoint shows on the game's own map at once. A ping reaches the server, which makes
//! the ping event the other players get; the game doesn't show the sender's own ping, which
//! its map draws from the map's own event instead. Fast travel takes the player to the
//! destination entity named, with the game's own loading screen.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use keen_runtime::{mem, Keen};

/// Set in the versions the agent writes.
const AGENT_VERSION: u32 = 1 << 31;
/// `keen::ecs::TeleporterType::Normal`: how the game's map fast travels to any destination.
const TELEPORTER_NORMAL: u8 = 1;
/// A request still waiting this long (no builder pass, the player left the world) is dropped.
const STALE: Duration = Duration::from_secs(2);

/// What to ask the server for.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Request {
    Waypoint([i64; 3]),
    ClearWaypoint,
    Ping([i64; 3]),
    /// Fast travel to the destination entity `target` (an Ancient Spire, fast travel point
    /// or flame altar).
    Travel { target: u32 },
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
    fov_y: usize,
}

impl InputLayout {
    pub fn resolve(keen: &Keen) -> Result<Self, String> {
        let f = |ty: &str, field: &str, want: &str| keen.field(ty, field, Some(want)).map_err(|e| e.to_string());
        let size = keen.type_info("keen::ecs::ClientPlayerInput").map_err(|e| e.to_string())?.size as usize;
        let data = f("keen::ecs::ClientPlayerInput", "data", "keen::ecs::ClientPlayerInputData")?;
        let version = |ty: &str| -> Result<usize, String> { Ok(f(ty, "versionData", "keen::VersionedData")? + f("keen::VersionedData", "version", "keen::VersionedDataVersion")?) };
        let waypoint = data + f("keen::ecs::ClientPlayerInputData", "waypointAction", "keen::ecs::WaypointAction")?;
        let camera = data + f("keen::ecs::ClientPlayerInputData", "camera", "keen::ecs::ClientCamera")?;
        let travel = data + f("keen::ecs::ClientPlayerInputData", "teleportAction", "keen::ecs::TeleportAction")?;
        let layout = Self {
            size,
            waypoint_position: waypoint + f("keen::ecs::WaypointAction", "position", "keen::WorldPosition")?,
            waypoint_enable: waypoint + f("keen::ecs::WaypointAction", "enable", "keen::bool")?,
            waypoint_ping: waypoint + f("keen::ecs::WaypointAction", "isPing", "keen::bool")?,
            waypoint_version: waypoint + version("keen::ecs::WaypointAction")?,
            travel_target: travel + f("keen::ecs::TeleportAction", "target", "keen::ecs::EntityId")? + f("keen::ecs::EntityId", "id", "keen::uint32")?,
            travel_kind: travel + f("keen::ecs::TeleportAction", "teleporterType", "keen::ecs::TeleporterType")?,
            travel_version: travel + version("keen::ecs::TeleportAction")?,
            fov_y: camera + f("keen::ecs::ClientCamera", "fovY", "keen::float32")?,
        };
        let ends = [layout.waypoint_position + 24, layout.waypoint_version + 4, layout.travel_target + 4, layout.travel_kind + 1, layout.travel_version + 4, layout.fov_y + 4];
        if ends.iter().any(|&e| e > size) {
            return Err("ClientPlayerInput's requests don't fit in it".into());
        }
        Ok(layout)
    }

    /// Whether `input` reads as the builder's record: all of it readable, and the camera it
    /// carries with a field of view a camera has.
    fn plausible(&self, input: usize) -> bool {
        mem::readable(input, self.size) && mem::try_read::<f32>(input + self.fov_y).is_some_and(|f| f > 0.1 && f < 3.0)
    }

    /// Writes `request` into `input` as a new one.
    ///
    /// # Safety
    /// `input` must be the builder's own record, on its thread, right after its step pass.
    unsafe fn write(&self, input: usize, request: Request) {
        let put = |at: usize, v: &[u8]| std::ptr::copy_nonoverlapping(v.as_ptr(), (input + at) as *mut u8, v.len());
        // The game numbers its requests by step; the high bit keeps the agent's apart from
        // them (enshwick's scheme), and the server takes one that differs from the last.
        let bump = |at: usize| (mem::read::<u32>(input + at)).wrapping_add(1) | AGENT_VERSION;
        let (position, enable, ping) = match request {
            Request::Waypoint(p) => (p, 1u8, 0u8),
            Request::Ping(p) => (p, 1, 1),
            Request::ClearWaypoint => ([0; 3], 0, 0),
            Request::Travel { target } => {
                put(self.travel_target, &target.to_le_bytes());
                put(self.travel_kind, &[TELEPORTER_NORMAL]);
                put(self.travel_version, &bump(self.travel_version).to_le_bytes());
                return;
            }
        };
        for (i, v) in position.iter().enumerate() {
            put(self.waypoint_position + i * 8, &v.to_le_bytes());
        }
        put(self.waypoint_enable, &[enable]);
        put(self.waypoint_ping, &[ping]);
        put(self.waypoint_version, &bump(self.waypoint_version).to_le_bytes());
    }
}

/// The one request waiting for the builder, and when it was made.
#[derive(Default)]
pub struct Requests {
    pending: Mutex<Option<(Request, Instant)>>,
}

impl Requests {
    /// Queues `request` for the builder's next pass, replacing one still waiting.
    pub fn send(&self, request: Request) {
        if let Ok(mut p) = self.pending.lock() {
            *p = Some((request, Instant::now()));
        }
    }

    /// In the builder's detour: writes what's waiting into `input`, if the player is in a
    /// world and the record reads as one. Never waits.
    pub fn apply(&self, layout: &InputLayout, input: usize, in_world: bool) -> Option<Request> {
        let mut pending = self.pending.try_lock().ok()?;
        let (request, at) = (*pending)?;
        if at.elapsed() > STALE {
            *pending = None;
            return None;
        }
        if !in_world || !layout.plausible(input) {
            return None;
        }
        // SAFETY: the builder's own record, checked readable and plausible, on its thread
        // before its pass.
        unsafe { layout.write(input, request) };
        *pending = None;
        Some(request)
    }
}

/// The builder's mode for its pass once a game step: the one whose input is sent.
const STEP: u32 = 0;

type Builder = extern "system" fn(usize, usize, usize, usize, usize, usize, usize, u32, usize, usize, u32, usize);

struct Watch {
    next: Builder,
    layout: InputLayout,
    requests: Arc<Requests>,
    in_world: Box<dyn Fn() -> bool + Send + Sync>,
    written: Box<dyn Fn(Request) + Send + Sync>,
}

static WATCH: std::sync::OnceLock<Watch> = std::sync::OnceLock::new();

/// The builder's detour: `(input, consumer, consumer, _, mapping, settings, camera, mode,
/// _, _, _, _)`, twelve arguments and no result (enshwick's notes, client 26430625). The
/// game's pass runs first; a request is written after its step pass, so the next step sends
/// it as a change.
extern "system" fn builder_detour(input: usize, a2: usize, a3: usize, a4: usize, a5: usize, a6: usize, a7: usize, mode: u32, a9: usize, a10: usize, a11: u32, a12: usize) {
    let _inside = crate::hook::Inside::enter();
    let Some(w) = WATCH.get() else { return };
    (w.next)(input, a2, a3, a4, a5, a6, a7, mode, a9, a10, a11, a12);
    if mode != STEP || input == 0 {
        return;
    }
    let written = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| w.requests.apply(&w.layout, input, (w.in_world)())));
    if let Ok(Some(r)) = written {
        (w.written)(r);
    }
}

/// Watches the builder at `builder`: `in_world` says whether the player is in a world now;
/// `written` hears of each request written.
pub fn watch(builder: usize, layout: InputLayout, requests: Arc<Requests>, in_world: impl Fn() -> bool + Send + Sync + 'static, written: impl Fn(Request) + Send + Sync + 'static) -> Result<(), String> {
    if WATCH.get().is_some() {
        return Err("the input builder is watched already".into());
    }
    let next = crate::hook::install_detour(builder, builder_detour as *mut std::ffi::c_void).map_err(|e| format!("input builder: {e}"))?;
    // SAFETY: the trampoline MinHook made for a function of this signature.
    let next: Builder = unsafe { std::mem::transmute::<usize, Builder>(next) };
    let _ = WATCH.set(Watch { next, layout, requests, in_world: Box::new(in_world), written: Box::new(written) });
    crate::hook::enable_detour(builder).map_err(|e| format!("input builder: {e}"))
}
