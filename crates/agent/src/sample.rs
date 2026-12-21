//! What the game's thread hands the pipe's: the world as it is now.

use std::sync::Arc;

use game_maps_protocol::{Creature, Marker, Vec3, WorldSnapshot};

/// The world as a provider has just read it, up to 30 times a second or more.
///
/// The lists that can be long are read far less often than that. They're shared with the
/// provider rather than copied for every sample, on the game's thread: as long as it hands
/// over the same one, nothing in it changed, and [`crate::diff::Stream`] doesn't look.
#[derive(Debug, Clone, Default)]
pub struct Sample {
    /// Everything else. Its own lists of these stay empty.
    pub live: WorldSnapshot,
    pub markers: Arc<[Marker]>,
    pub creatures: Arc<[Creature]>,
    pub progress: Arc<[String]>,
    pub visited: Arc<[Vec3]>,
}

impl Sample {
    /// Nothing to tell of frame `frame`: there's no world.
    pub fn nothing(frame: u64) -> Self {
        Self { live: WorldSnapshot { frame, ..Default::default() }, ..Default::default() }
    }
}

#[cfg(test)]
impl From<WorldSnapshot> for Sample {
    fn from(mut live: WorldSnapshot) -> Self {
        use std::mem::take;
        Self {
            markers: take(&mut live.markers).into(),
            creatures: take(&mut live.creatures).into(),
            progress: take(&mut live.progress).into(),
            visited: take(&mut live.visited).into(),
            live,
        }
    }
}
