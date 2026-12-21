//! Fills big grids row by row on several threads, without getting in the game's way: it's
//! being played meanwhile.

use std::sync::Mutex;

use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL};

use crate::lock;

/// Rows a thread takes at a time: few enough that the threads finish together even where
/// some rows take much longer than others (the middle of a round world, say).
const BAND: usize = 32;

/// Calls `fill(row, cells)` for every row of `grid`, `width` cells each. The threads are
/// done when this returns, so none is left behind when the agent unloads.
///
/// Only for threads of the agent's own: the one calling helps, and keeps the low priority.
pub fn fill_rows<T: Send>(grid: &mut [T], width: usize, fill: impl Fn(usize, &mut [T]) + Sync) {
    fill_rows_with(grid, width, || (), |(), row, cells| fill(row, cells));
}

/// [`fill_rows`], with something each thread makes for itself and keeps from one of its rows
/// to the next (memory to work in, say). A thread's rows mostly follow each other.
pub fn fill_rows_with<T: Send, S>(grid: &mut [T], width: usize, scratch: impl Fn() -> S + Sync, fill: impl Fn(&mut S, usize, &mut [T]) + Sync) {
    if width == 0 || grid.is_empty() {
        return;
    }
    let bands = grid.len().div_ceil(width * BAND);
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get().div_ceil(2)).min(bands);
    let work = Mutex::new(grid.chunks_mut(width * BAND).enumerate());
    let run = || {
        unsafe {
            let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
        }
        let mut scratch = scratch();
        loop {
            let Some((band, cells)) = lock(&work).next() else { break };
            for (i, row) in cells.chunks_mut(width).enumerate() {
                fill(&mut scratch, band * BAND + i, row);
            }
        }
    };
    std::thread::scope(|s| {
        for _ in 1..threads {
            s.spawn(run);
        }
        run();
    });
}

/// For the benchmarks of what's drawn with this.
#[cfg(test)]
pub fn checksum(terrain: &crate::worldmap::Terrain) -> u64 {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    (&terrain.image, &terrain.biomes).hash(&mut hasher);
    hasher.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_row_is_filled_once() {
        for rows in [0, 1, BAND, BAND * 5 + 3] {
            let mut grid = vec![0usize; rows * 7];
            fill_rows(&mut grid, 7, |row, cells| cells.iter_mut().enumerate().for_each(|(c, cell)| *cell += row * 7 + c + 1));
            assert!(grid.iter().enumerate().all(|(i, &v)| v == i + 1), "{rows} rows");
        }
        fill_rows(&mut [0u8; 0], 0, |_, _| unreachable!());
    }
}
