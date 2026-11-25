//! Enshrouded (Keen Games' Holistic engine).
//!
//! Everything is read on the client side, so it works the same in single player, hosting
//! and joined to someone else's server: the client's own ECS world has the players and
//! the camera in every mode. Reads happen at the entry of reflected client systems (see
//! `crate::keen`); see `docs/games/enshrouded.md`.
//!
//! - `player_ui`: its query has every player's `RenderTransform`, and its own local player
//!   check says which row is the local player.
//! - `player_camera_transform`: the camera's world transform is the resource it copies
//!   whole.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use game_maps_protocol::{Capabilities, LocalPlayer, TeleportTarget, WorldLayer, WorldSnapshot};
use keen_runtime::{mem, Keen, QueryView};

use super::Provider;
use crate::keen::{rotate, to_proto, Camera, KeenCx, KeenEngine, FRESH};

const PLAYERS: &str = "player_ui";
const CAMERA: &str = "player_camera_transform";

/// A position and a rotation, as the game keeps them.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Pose {
    position: [i64; 3],
    orientation: [f32; 4],
}

/// Where a `keen::WorldPosition` and the `keen::Quaternion` with it sit in a struct.
#[derive(Debug, Clone, Copy)]
struct PoseFields {
    position: usize,
    orientation: usize,
}

impl PoseFields {
    /// The fields `position` and `orientation` of `ty`, `base` bytes into what's read.
    fn of(keen: &Keen, ty: &str, position: &str, orientation: &str, base: usize) -> Result<Self, String> {
        let p = keen.field(ty, position, Some("keen::WorldPosition")).map_err(|e| e.to_string())?;
        let o = keen.field(ty, orientation, Some("keen::Quaternion")).map_err(|e| e.to_string())?;
        // Read as [i64; 3] and [f32; 4]: x, y, z and x, y, z, w in that order.
        let xyz: Result<Vec<usize>, String> = ["x", "y", "z"].iter().map(|f| keen.field("keen::WorldPosition", f, Some("keen::sint64")).map_err(|e| e.to_string())).collect();
        let xyzw: Result<Vec<usize>, String> = ["x", "y", "z", "w"].iter().map(|f| keen.field("keen::Quaternion", f, Some("keen::float32")).map_err(|e| e.to_string())).collect();
        if xyz? != [0, 8, 16] || xyzw? != [0, 4, 8, 12] {
            return Err("WorldPosition or Quaternion changed layout".into());
        }
        Ok(Self { position: base + p, orientation: base + o })
    }

    /// The `keen::WorldTransform` fields of a struct that starts with one.
    fn transform(keen: &Keen) -> Result<Self, String> {
        Self::of(keen, "keen::WorldTransform", "position", "orientation", 0)
    }

    /// Reads the pose at `at`.
    fn read(&self, at: usize) -> Option<Pose> {
        let position = mem::try_read::<[i64; 3]>(at + self.position)?;
        let orientation = mem::try_read::<[f32; 4]>(at + self.orientation)?;
        let norm: f32 = orientation.iter().map(|v| v * v).sum();
        ((norm - 1.0).abs() < 0.05).then_some(Pose { position, orientation })
    }
}

/// What `player_ui` saw last.
#[derive(Debug, Default, Clone)]
struct Players {
    at: Option<Instant>,
    local: Option<(u32, Pose)>,
    others: Vec<(u32, Pose)>,
}

/// What the systems read, for the tick to pick up.
struct Reads {
    players: Mutex<Players>,
    notes: Mutex<Vec<String>>,
    camera: Arc<Mutex<Option<Camera>>>,
}

impl Reads {
    fn note(&self, note: String) {
        if let Ok(mut n) = self.notes.lock() {
            n.push(note);
        }
    }

    /// Notes `note` the first time `once` is passed.
    fn note_once(&self, once: &AtomicBool, note: impl FnOnce() -> String) {
        if !once.swap(true, Ordering::Relaxed) {
            self.note(note());
        }
    }
}

pub struct Enshrouded {
    reads: Arc<Reads>,
    live: bool,
}

impl Enshrouded {
    pub fn detect(engine: &KeenEngine) -> Option<Self> {
        // Enshrouded's own systems and types, which another Keen game wouldn't have.
        engine.keen.system(PLAYERS).ok()?;
        engine.keen.type_info("keen::ecs::PlayerWaypoint").ok()?;
        let reads = Arc::new(Reads { players: Mutex::new(Players::default()), notes: Mutex::new(Vec::new()), camera: engine.camera.clone() });
        let mut provider = Self { reads, live: false };
        match provider.watch_players(engine) {
            Ok(()) => provider.live = true,
            Err(e) => provider.reads.note(format!("live location unavailable: {e}")),
        }
        if let Err(e) = provider.watch_camera(engine) {
            provider.reads.note(format!("the camera is unavailable (no waypoints drawn over the game): {e}"));
        }
        Some(provider)
    }

    fn watch_players(&self, engine: &KeenEngine) -> Result<(), String> {
        let keen = &engine.keen;
        let query = Arc::new(keen.query(PLAYERS).map_err(|e| e.to_string())?);
        if !query.has_local_player() {
            return Err(format!("{PLAYERS}: its local player check wasn't found"));
        }
        let transform = keen.field("keen::ecs::RenderTransform", "transform", Some("keen::WorldTransform")).map_err(|e| e.to_string())?;
        let body = PoseFields::of(keen, "keen::WorldTransform", "position", "orientation", transform)?;
        let column = query.index("RenderTransform").ok_or_else(|| format!("{PLAYERS} doesn't read RenderTransform"))?;
        let reads = self.reads.clone();
        let (seen_once, unreadable) = (AtomicBool::new(false), AtomicBool::new(false));
        engine.watch(query, move |q, ctx| {
            // SAFETY: inside the system, with its own context.
            let Some(view) = (unsafe { q.view(ctx) }) else {
                reads.note_once(&unreadable, || format!("{PLAYERS}: its query doesn't read as expected; live location off"));
                return;
            };
            let players = read_players(&view, column, &body);
            reads.note_once(&seen_once, || format!("{PLAYERS}: {}", view.describe()));
            if let Ok(mut p) = reads.players.try_lock() {
                *p = players;
            }
        })
    }

    fn watch_camera(&self, engine: &KeenEngine) -> Result<(), String> {
        let query = Arc::new(engine.keen.query(CAMERA).map_err(|e| e.to_string())?);
        let pose = PoseFields::transform(&engine.keen)?;
        let reads = self.reads.clone();
        let odd = AtomicBool::new(false);
        engine.watch(query, move |q, ctx| {
            // SAFETY: inside the system, with its own context.
            let Some(view) = (unsafe { q.view(ctx) }) else { return };
            match view.transform_resources()[..] {
                [camera] => {
                    if let (Some(p), Ok(mut c)) = (pose.read(camera), reads.camera.try_lock()) {
                        *c = Some(Camera { position: to_proto(p.position), orientation: p.orientation, at: Instant::now() });
                    }
                }
                ref other => reads.note_once(&odd, || format!("{CAMERA}: {} transform resources, not one; no camera", other.len())),
            }
        })
    }

    fn players(&self) -> Option<Players> {
        let p = self.reads.players.lock().ok()?.clone();
        p.at.filter(|at| at.elapsed() <= FRESH)?;
        Some(p)
    }
}

/// Every player's pose in `player_ui`'s rows, the local one apart.
fn read_players(view: &QueryView, column: usize, body: &PoseFields) -> Players {
    let local = view.local_player();
    let mut players = Players { at: Some(Instant::now()), ..Default::default() };
    for row in 0..view.rows() {
        let (Some(entity), Some(pose)) = (view.entity(row), view.component(row, column).and_then(|at| body.read(at))) else { continue };
        if Some(entity) == local {
            players.local = Some((entity, pose));
        } else {
            players.others.push((entity, pose));
        }
    }
    players
}

impl Provider<KeenEngine> for Enshrouded {
    fn game_id(&self) -> &'static str {
        "enshrouded"
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities { live_location: self.live, teleport: false, other_players: false, hotkeys: true, game_map: false, game_pings: false }
    }

    fn take_notes(&mut self) -> Vec<String> {
        self.reads.notes.lock().map(|mut n| std::mem::take(&mut *n)).unwrap_or_default()
    }

    unsafe fn snapshot(&mut self, _cx: &KeenCx<'_>, frame: u64) -> WorldSnapshot {
        let mut snap = WorldSnapshot { frame, ..Default::default() };
        let Some(players) = self.players() else { return snap };
        if let Some((_, pose)) = players.local {
            let forward = rotate(pose.orientation, [0.0, 0.0, 1.0]);
            snap.local = Some(LocalPlayer { position: to_proto(pose.position), forward: Some(forward), layer: WorldLayer::Surface, camera: None });
        }
        snap
    }

    unsafe fn teleport(&mut self, _cx: &KeenCx<'_>, _target: &TeleportTarget) -> Result<(), String> {
        Err("teleport is not supported yet".into())
    }
}
