//! The player's position across a change of scene. For a moment after the game names the
//! new scene, the player's transform still has where they were in the last one, which in the
//! new scene's coordinates is somewhere else on the map: out of a building it lands in the
//! middle of the region, and the map would follow the player there. That position is held
//! back until the player has moved.

use std::time::{Duration, Instant};

use game_maps_protocol::Vec3;

/// After this long the position is taken as it is, in case the game never moves the player.
const LIMIT: Duration = Duration::from_secs(10);
/// Closer than this to where the player was in the last scene is still there (metres).
const SAME: f32 = 0.01;

#[derive(Default)]
pub struct Arrival {
    scene: Option<usize>,
    /// Where the player last was, in whichever scene.
    last: Option<Vec3>,
    /// Where the player was in the last scene, and when the scene changed.
    held: Option<(Vec3, Instant)>,
}

impl Arrival {
    /// The player's `position` in `scene`, or none while it's still the last scene's.
    pub fn settle(&mut self, position: Option<Vec3>, scene: Option<usize>, now: Instant) -> Option<Vec3> {
        if scene != self.scene {
            self.held = self.scene.and(self.last).map(|p| (p, now));
            self.scene = scene;
        }
        if position.is_some() {
            self.last = position;
        }
        let Some((old, since)) = self.held else { return position };
        let p = position?;
        if p.distance_sq(old) < SAME * SAME && now - since < LIMIT {
            return None;
        }
        self.held = None;
        Some(p)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn at(x: f32, z: f32) -> Vec3 {
        Vec3 { x, y: 0.0, z }
    }

    #[test]
    fn holds_the_last_scenes_position_until_the_player_moves() {
        let t = Instant::now();
        let mut a = Arrival::default();
        assert_eq!(a.settle(Some(at(5.0, 5.0)), Some(1), t), Some(at(5.0, 5.0)));
        assert_eq!(a.settle(Some(at(6.0, 5.0)), Some(1), t), Some(at(6.0, 5.0)));
        // The scene changes before the player is moved into it.
        assert_eq!(a.settle(Some(at(6.0, 5.0)), Some(2), t), None);
        assert_eq!(a.settle(None, Some(2), t), None);
        assert_eq!(a.settle(Some(at(6.0, 5.0)), Some(2), t + Duration::from_secs(1)), None);
        assert_eq!(a.settle(Some(at(-40.0, 3.0)), Some(2), t + Duration::from_secs(2)), Some(at(-40.0, 3.0)));
        assert_eq!(a.settle(Some(at(6.0, 5.0)), Some(2), t + Duration::from_secs(3)), Some(at(6.0, 5.0)));
    }

    #[test]
    fn lets_it_through_on_the_first_scene_and_after_the_limit() {
        let t = Instant::now();
        let mut a = Arrival::default();
        assert_eq!(a.settle(Some(at(1.0, 1.0)), Some(1), t), Some(at(1.0, 1.0)));
        assert_eq!(a.settle(Some(at(1.0, 1.0)), Some(2), t), None);
        assert_eq!(a.settle(Some(at(1.0, 1.0)), Some(2), t + LIMIT), Some(at(1.0, 1.0)));
    }

    #[test]
    fn a_scene_off_the_map_holds_nothing() {
        let t = Instant::now();
        let mut a = Arrival::default();
        assert_eq!(a.settle(Some(at(1.0, 1.0)), None, t), Some(at(1.0, 1.0)));
        assert_eq!(a.settle(Some(at(1.0, 1.0)), Some(3), t), Some(at(1.0, 1.0)));
    }
}
