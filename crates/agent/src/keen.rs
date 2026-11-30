//! Keen engine games (Enshrouded): the engine-level parts on top of `keen-runtime`.
//!
//! The engine runs its ECS systems on worker threads. Nothing reads the game from the
//! agent's tick: a provider hooks the entry of reflected systems whose queries hold what
//! it needs ([`KeenEngine::watch`]), copies the values out while the system runs (the
//! engine keeps a query's rows still for that long, and readers of a component never run
//! alongside its writers), and the tick, on the game window's thread, only looks at those
//! copies. No pointer into the game outlives the hook call it was read in.
//!
//! Positions come in 32.32 fixed-point metres with Y up, east = +X and north = +Z, which is
//! the agent's convention already once converted to metres ([`to_proto`]).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use game_maps_protocol::{CameraView, PathInfo, Vec3};
use keen_runtime::{fixed_to_metres, Keen, SystemQuery};
use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM, RECT};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetClientRect, GetWindowThreadProcessId, IsWindowVisible};

use crate::engine::Engine;
use crate::walk::World;

/// How long a value read in a system counts as now: past it, the system hasn't run (a
/// menu, a loading screen).
pub const FRESH: Duration = Duration::from_millis(750);
/// Calls a watched system's cost is measured over, once.
const COST_SAMPLE: usize = 2000;
/// Vertical field of view assumed when the game doesn't say, degrees.
const DEFAULT_FOV_Y: f32 = 60.0;

/// A `keen::WorldPosition` (three 32.32 fixed-point metres) as the agent's position.
pub fn to_proto(fixed: [i64; 3]) -> Vec3 {
    Vec3::new(fixed_to_metres(fixed[0]) as f32, fixed_to_metres(fixed[1]) as f32, fixed_to_metres(fixed[2]) as f32)
}

/// A unit quaternion `(x, y, z, w)` rotating `v`.
pub fn rotate(q: [f32; 4], v: [f32; 3]) -> Vec3 {
    let [x, y, z, w] = q;
    let u = [x, y, z];
    let cross = |a: [f32; 3], b: [f32; 3]| [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    let t = cross(u, v).map(|c| 2.0 * c);
    let c = cross(u, t);
    Vec3::new(v[0] + w * t[0] + c[0], v[1] + w * t[1] + c[1], v[2] + w * t[2] + c[2])
}

/// The camera as a system last saw it, in the agent's convention.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Camera {
    pub position: Vec3,
    pub orientation: [f32; 4],
    /// Vertical field of view, radians, when known.
    pub fov_y: Option<f32>,
    pub at: Instant,
}

/// The game's window size, for the camera's aspect ratio (found once a second at most).
struct Aspect {
    measured: Option<(Instant, f32)>,
}

pub struct KeenEngine {
    pub keen: Keen,
    /// Set by a provider from what its systems read.
    pub camera: Arc<Mutex<Option<Camera>>>,
    aspect: Mutex<Aspect>,
}

/// What Keen providers work with.
pub struct KeenCx<'a> {
    pub engine: &'a KeenEngine,
}

impl std::ops::Deref for KeenCx<'_> {
    type Target = KeenEngine;
    fn deref(&self) -> &KeenEngine {
        self.engine
    }
}

impl KeenEngine {
    pub fn new(keen: Keen) -> Self {
        Self { keen, camera: Arc::new(Mutex::new(None)), aspect: Mutex::new(Aspect { measured: None }) }
    }

    /// Runs `read` with the context of `query`'s system each time the game runs it, on the
    /// thread it runs on, before the system itself. `read` must be quick and must not keep
    /// anything it reads from the game.
    ///
    /// After `COST_SAMPLE` calls the log gets one line with what `read` costs per call.
    pub fn watch(&self, query: Arc<SystemQuery>, read: impl Fn(&SystemQuery, usize) + Send + Sync + 'static) -> Result<(), String> {
        let q = query.clone();
        let cost = Mutex::new(Vec::with_capacity(COST_SAMPLE));
        // Timed until the sample is taken; after that a call costs only the read.
        let sampling = AtomicBool::new(true);
        let callback = move |call: crate::hook::Call| {
            let ctx = call.first;
            if !sampling.load(Ordering::Relaxed) {
                read(&q, ctx);
                return;
            }
            let started = Instant::now();
            read(&q, ctx);
            let took = started.elapsed();
            let Ok(mut c) = cost.try_lock() else { return };
            if c.len() < COST_SAMPLE {
                c.push(took);
                if c.len() == COST_SAMPLE {
                    sampling.store(false, Ordering::Relaxed);
                    c.sort_unstable();
                    let us = |d: Duration| d.as_secs_f64() * 1e6;
                    // The worst calls are mostly the worker thread being preempted mid-read.
                    let line = format!("{}: reading takes {:.1} µs a frame (median), {:.1} µs at the 99th percentile, {:.0} µs at most", q.system, us(c[COST_SAMPLE / 2]), us(c[COST_SAMPLE * 99 / 100]), us(c[COST_SAMPLE - 1]));
                    if let Some(s) = crate::SHARED.get() {
                        s.log(game_maps_protocol::LogLevel::Info, line);
                    }
                }
            }
        };
        crate::hook::install_callback(query.entry, Box::new(callback)).map_err(|e| format!("{}: {e}", query.system))
    }

    fn aspect(&self) -> f32 {
        let mut a = self.aspect.lock().unwrap_or_else(|e| e.into_inner());
        match a.measured {
            Some((at, v)) if at.elapsed() < Duration::from_secs(1) => v,
            _ => {
                let v = window_aspect().unwrap_or(16.0 / 9.0);
                a.measured = Some((Instant::now(), v));
                v
            }
        }
    }
}

/// The aspect ratio of this process's largest visible window: the game's.
fn window_aspect() -> Option<f32> {
    unsafe extern "system" fn visit(hwnd: HWND, data: LPARAM) -> BOOL {
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let mut rect = RECT::default();
        if pid == GetCurrentProcessId() && IsWindowVisible(hwnd).as_bool() && GetClientRect(hwnd, &mut rect).is_ok() {
            let best = &mut *(data.0 as *mut (i32, i32));
            let (w, h) = (rect.right - rect.left, rect.bottom - rect.top);
            if w * h > best.0 * best.1 {
                *best = (w, h);
            }
        }
        BOOL(1)
    }
    let mut best = (0i32, 0i32);
    unsafe {
        let _ = EnumWindows(Some(visit), LPARAM(&mut best as *mut (i32, i32) as isize));
    }
    (best.0 > 0 && best.1 > 0).then(|| best.0 as f32 / best.1 as f32)
}

impl Engine for KeenEngine {
    type Cx<'a> = KeenCx<'a>;
    type Solid = ();

    fn cx(&self) -> KeenCx<'_> {
        KeenCx { engine: self }
    }

    fn frame_count(&self) -> Option<i64> {
        // Ticks come from the message pump, at most once per pump interval.
        None
    }

    unsafe fn camera(&self) -> Option<CameraView> {
        let camera = (*self.camera.lock().ok()?)?;
        if camera.at.elapsed() > FRESH {
            return None;
        }
        Some(CameraView {
            position: camera.position,
            forward: rotate(camera.orientation, [0.0, 0.0, 1.0]),
            up: rotate(camera.orientation, [0.0, 1.0, 0.0]),
            fov_y: camera.fov_y.map_or(DEFAULT_FOV_Y, f32::to_degrees),
            aspect: self.aspect(),
        })
    }

    unsafe fn find_path(_cx: &KeenCx, _from: Vec3, _to: Vec3) -> Result<PathInfo, String> {
        Err("this game has no navigation the agent can use".into())
    }

    unsafe fn default_solid(_cx: &KeenCx) -> Result<(), String> {
        Err("this game has no physics queries the agent can use".into())
    }

    unsafe fn with_world<T>(&self, _solid: (), _f: &mut dyn FnMut(&dyn World) -> T) -> Result<T, String> {
        Err("this game has no physics queries the agent can use".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_point_positions_are_metres() {
        let p = to_proto([5 << 32, (3 << 32) / 2, -(1 << 31)]);
        assert_eq!((p.x, p.y, p.z), (5.0, 1.5, -0.5));
    }

    #[test]
    fn rotates_by_a_quaternion() {
        // A quarter turn about +Y takes +Z to +X.
        let s = std::f32::consts::FRAC_1_SQRT_2;
        let v = rotate([0.0, s, 0.0, s], [0.0, 0.0, 1.0]);
        assert!((v.x - 1.0).abs() < 1e-5 && v.y.abs() < 1e-5 && v.z.abs() < 1e-5);
        let same = rotate([0.0, 0.0, 0.0, 1.0], [1.0, 2.0, 3.0]);
        assert_eq!((same.x, same.y, same.z), (1.0, 2.0, 3.0));
    }
}
