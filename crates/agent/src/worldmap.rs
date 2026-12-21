//! Saves the map of a world that only exists at runtime (see `Provider::read_world_map`).
//!
//! Reading has to happen on the game's main thread, but drawing the picture and writing
//! it takes longer than a frame, so that runs on a thread of its own, which touches no
//! managed objects.

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread::JoinHandle;

use game_maps_protocol::{WorldMap, WorldPin};

use crate::lock;

/// What a provider read from the game, ready to leave the main thread.
pub struct WorldMapCapture {
    /// Pixels per side of the terrain.
    pub size: u32,
    /// `None` when they couldn't be read (see `WorldMap::pins`).
    pub pins: Option<Vec<WorldPin>>,
    /// Bit per fog cell, in the app's fog layout (see `lib/fog.ts`).
    pub explored: Vec<u8>,
    /// Draws the terrain.
    pub terrain: Option<Box<dyn FnOnce() -> Terrain + Send>>,
}

pub struct Terrain {
    /// 8-bit RGB, row 0 is the map's north edge.
    pub image: Vec<u8>,
    /// A biome id per pixel of the game's own map, row 0 in the south (see `lib/biomes.ts`).
    pub biomes: Vec<u8>,
    /// The ground's height in world units over the map's square, a square grid with row 0
    /// in the north, for the 3D map. Empty without.
    pub heights: Vec<f32>,
}

/// Running saves: their code goes away with the agent, so it waits for them (see `hook::remove`).
static SAVES: Mutex<Vec<JoinHandle<()>>> = Mutex::new(Vec::new());

/// Writes `capture` into `dir` in the background, then calls `done`.
pub fn save(capture: WorldMapCapture, dir: String, done: impl FnOnce(Result<WorldMap, String>) + Send + 'static) {
    let handle = std::thread::spawn(move || done(write(capture, Path::new(&dir))));
    let mut saves = lock(&SAVES);
    // Earlier ones that are done are let go of here, or a long session would hold a thread
    // handle for every map it read. Joined, not dropped: a thread whose work is done may
    // still be on its way out through this module's code, and that takes no time to wait for.
    let (done, running): (Vec<_>, Vec<_>) = std::mem::take(&mut *saves).into_iter().partition(JoinHandle::is_finished);
    for save in done {
        let _ = save.join();
    }
    *saves = running;
    saves.push(handle);
}

/// Writes a file so that it's never seen half written. Two saves of one world can run at
/// once, so each write goes by a name of its own until it's whole.
fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    static WRITES: AtomicU64 = AtomicU64::new(0);
    let tmp = path.with_extension(format!("{}-{}.tmp", std::process::id(), WRITES.fetch_add(1, Ordering::Relaxed)));
    let written = std::fs::write(&tmp, data).and_then(|()| std::fs::rename(&tmp, path));
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written
}

/// `values` as the app reads them, little-endian, where they are.
fn bytes_of(values: &[f32]) -> &[u8] {
    const { assert!(cfg!(target_endian = "little")) };
    // SAFETY: a float is four bytes, any of which can be read.
    unsafe { std::slice::from_raw_parts(values.as_ptr().cast(), std::mem::size_of_val(values)) }
}

fn write(capture: WorldMapCapture, dir: &Path) -> Result<WorldMap, String> {
    let failed = |e: std::io::Error| format!("could not save the map to {}: {e}", dir.display());
    std::fs::create_dir_all(dir).map_err(failed)?;
    if !capture.explored.is_empty() {
        write_atomic(&dir.join("explored.bin"), &capture.explored).map_err(failed)?;
    }
    if let Some(draw) = capture.terrain {
        let terrain = draw();
        write_atomic(&dir.join("biomes.bin"), &terrain.biomes).map_err(failed)?;
        // Written before the picture, which the app takes to mean the rest is there too.
        if !terrain.heights.is_empty() {
            write_atomic(&dir.join("heights.bin"), bytes_of(&terrain.heights)).map_err(failed)?;
        }
        write_atomic(&dir.join("terrain.rgb"), &terrain.image).map_err(failed)?;
    }
    Ok(WorldMap { size: capture.size, pins: capture.pins })
}

/// Whether any save is still running.
pub fn saving() -> bool {
    lock(&SAVES).iter().any(|s| !s.is_finished())
}

/// Waits for the threads of the saves to end. Call once none is [`saving`]: this then
/// only takes as long as a thread needs to leave.
pub fn join_saves() {
    for save in std::mem::take(&mut *lock(&SAVES)) {
        let _ = save.join();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn heights_are_written_little_endian() {
        let heights = [0.0f32, 1.0, -2.5, 1234.567];
        let one_by_one: Vec<u8> = heights.iter().flat_map(|h| h.to_le_bytes()).collect();
        assert_eq!(bytes_of(&heights), one_by_one);
        assert!(bytes_of(&[]).is_empty());
    }

    #[test]
    fn saves_at_once_leave_one_whole_file() {
        let dir = std::env::temp_dir().join(format!("game-maps-worldmap-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("explored.bin");
        std::thread::scope(|s| {
            for byte in 0..8u8 {
                let path = &path;
                // Replacing a file someone else is replacing may be refused; what's there has to be whole.
                s.spawn(move || (0..20).for_each(|_| drop(write_atomic(path, &vec![byte; 100_000]))));
            }
        });
        let data = std::fs::read(&path).unwrap();
        assert!(data.len() == 100_000 && data.iter().all(|&b| b == data[0]));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "nothing left behind");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
