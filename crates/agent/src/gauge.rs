//! Counts the threads that are inside the agent, so it only unloads once none is.
//!
//! Every hooked call goes through one of these twice, from as many threads as the game has
//! (an ECS runs its systems on all cores at once). With a single counter they'd take turns at
//! one cache line, so each thread counts in one of several, told apart by its id. A thread
//! leaves through the counter it came in by, so a counter at zero has nobody inside.

use std::sync::atomic::{AtomicU32, Ordering};

use windows::Win32::System::Threading::GetCurrentThreadId;

const SHARDS: usize = 32;

/// A counter with its cache line (and the one fetched along with it) to itself.
#[repr(align(128))]
struct Shard(AtomicU32);

pub struct Gauge([Shard; SHARDS]);

impl Gauge {
    pub const fn new() -> Self {
        Self([const { Shard(AtomicU32::new(0)) }; SHARDS])
    }

    /// Counts the calling thread as inside until the guard is dropped.
    pub fn enter(&self) -> Inside<'_> {
        // Thread ids are multiples of four.
        let shard = &self.0[(unsafe { GetCurrentThreadId() } / 4) as usize % SHARDS].0;
        shard.fetch_add(1, Ordering::SeqCst);
        Inside(shard)
    }

    /// Whether any thread is inside.
    pub fn any(&self) -> bool {
        self.0.iter().any(|shard| shard.0.load(Ordering::SeqCst) != 0)
    }
}

/// Held for as long as a thread is inside.
pub struct Inside<'a>(&'a AtomicU32);

impl Drop for Inside<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_once_every_thread_has_left() {
        static GAUGE: Gauge = Gauge::new();
        assert!(!GAUGE.any());
        let outer = GAUGE.enter();
        std::thread::scope(|s| {
            for _ in 0..64 {
                s.spawn(|| {
                    for _ in 0..1000 {
                        let _inside = GAUGE.enter();
                        assert!(GAUGE.any());
                    }
                });
            }
        });
        let inner = GAUGE.enter();
        drop(outer);
        assert!(GAUGE.any());
        drop(inner);
        assert!(!GAUGE.any());
    }

    /// What counting costs with every core at it: `cargo test --release -p game-maps-agent
    /// --lib gauge -- --ignored --nocapture`.
    #[test]
    #[ignore = "a benchmark"]
    fn costs_little_with_every_core_at_it() {
        const CALLS: u32 = 2_000_000;
        let threads = std::thread::available_parallelism().map_or(8, usize::from);
        let time = |enter: &(dyn Fn() + Sync)| {
            let started = std::time::Instant::now();
            std::thread::scope(|s| {
                for _ in 0..threads {
                    s.spawn(|| (0..CALLS).for_each(|_| enter()));
                }
            });
            started.elapsed().as_secs_f64() * 1e9 / CALLS as f64
        };
        let one = AtomicU32::new(0);
        let gauge = Gauge::new();
        let single = time(&|| {
            one.fetch_add(1, Ordering::SeqCst);
            one.fetch_sub(1, Ordering::SeqCst);
        });
        let sharded = time(&|| drop(gauge.enter()));
        println!("{threads} threads: one counter {single:.0} ns a call, sharded {sharded:.0} ns");
    }
}
