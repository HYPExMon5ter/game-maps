//! The game's fast travel destinations (Ancient Spires, fast travel points and flame
//! altars), from the map's own marker list: `replicate_map_markers_for_ui` goes through
//! every map marker the client has, every frame, with its entity, its `MapMarker` and where
//! it is. A marker's type is the GUID of its `MapMarkerType`, whose FNV-1a hash is the id the
//! game data gives the type (`markerId`).
//!
//! The system runs a couple of thousand times a second, a few dozen markers each time, and
//! destinations rarely change, so the list is read in one short pass every few seconds and
//! the system is left alone in between.
//!
//! Fast travel to a destination is the game's own request (`input`), which the server takes
//! for any destination it has, whether or not the player has unlocked it (seen live).

use std::sync::Mutex;
use std::time::{Duration, Instant};

use keen_runtime::{fnv1a32, mem, Keen, QueryView, SystemQuery};

pub const SYSTEM: &str = "replicate_map_markers_for_ui";

/// How often the destinations are read again.
const REFRESH: Duration = Duration::from_secs(5);
/// How long a pass lasts: several frames, so every marker has come by.
const PASS: Duration = Duration::from_millis(250);
/// Room for the destinations, kept so a pass doesn't allocate inside the game's system.
const ROOM: usize = 512;

/// The marker types players can fast travel to (`isFastTravelDestination` in the game
/// data), by id, with what the game calls them. `tools/pins/enshrouded.py` stops when the
/// archive's set is no longer this one.
const TYPES: [(u32, &str); 6] = [
    (2708501182, "Ancient Spire"),
    (278227022, "Fast Travel Point"),
    (2756168611, "Flame Altar"),
    (2167439548, "Flame Altar"),
    (1784071603, "Visitor's spawn altar"),
    (3450519378, "base"),
];

/// A place the player can fast travel to.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Destination {
    pub entity: u32,
    pub name: &'static str,
    pub position: [i64; 3],
}

/// Where a marker's type and position are in the system's columns.
#[derive(Debug, Clone, Copy)]
pub struct Layout {
    marker: usize,
    marker_type: usize,
    transform: usize,
    position: usize,
}

impl Layout {
    pub fn resolve(keen: &Keen, query: &SystemQuery) -> Result<Self, String> {
        let f = |ty: &str, field: &str, want: &str| keen.field(ty, field, Some(want)).map_err(|e| e.to_string());
        let marker = query.index("MapMarker").ok_or("the marker list has no MapMarker")?;
        let transform = query.index("RenderTransform").ok_or("the marker list has no RenderTransform")?;
        // A `MapMarkerTypeReference` is the type's 16-byte GUID.
        if keen.type_info("keen::MapMarkerTypeReference").map_err(|e| e.to_string())?.size != 16 {
            return Err("MapMarkerTypeReference isn't a GUID".into());
        }
        Ok(Self {
            marker,
            marker_type: f("keen::ecs::MapMarker", "markerType", "keen::MapMarkerTypeReference")?,
            transform,
            position: f("keen::ecs::RenderTransform", "transform", "keen::WorldTransform")? + f("keen::WorldTransform", "position", "keen::WorldPosition")?,
        })
    }
}

/// What the passes found.
pub struct Destinations {
    state: Mutex<State>,
}

struct State {
    /// When the last pass ended, and when the one going on started.
    last: Option<Instant>,
    pass: Option<Instant>,
    found: Vec<Destination>,
    known: Vec<Destination>,
}

impl Default for Destinations {
    fn default() -> Self {
        Self { state: Mutex::new(State { last: None, pass: None, found: Vec::with_capacity(ROOM), known: Vec::with_capacity(ROOM) }) }
    }
}

impl Destinations {
    /// Inside the system: adds this call's destinations to a pass, if one is going on or
    /// due. Never waits.
    pub fn read(&self, layout: &Layout, view: &QueryView) {
        let Ok(mut s) = self.state.try_lock() else { return };
        let now = Instant::now();
        let started = match s.pass {
            Some(started) => started,
            None if s.last.is_none_or(|at| now.duration_since(at) >= REFRESH) => {
                s.found.clear();
                s.pass = Some(now);
                now
            }
            None => return,
        };
        for row in 0..view.rows() {
            let Some(marker) = view.component(row, layout.marker) else { continue };
            let Some(guid) = mem::try_bytes(marker + layout.marker_type, 16) else { continue };
            let Some(name) = name_of(fnv1a32(guid)) else { continue };
            let (Some(entity), Some(position)) = (view.entity(row), view.component(row, layout.transform).and_then(|t| mem::try_read::<[i64; 3]>(t + layout.position))) else { continue };
            if s.found.len() < ROOM && !s.found.iter().any(|d| d.entity == entity) {
                s.found.push(Destination { entity, name, position });
            }
        }
        if now.duration_since(started) >= PASS {
            let s = &mut *s;
            std::mem::swap(&mut s.found, &mut s.known);
            s.pass = None;
            s.last = Some(now);
        }
    }

    /// The destination nearest `to` (fixed point), across the ground.
    pub fn nearest(&self, to: [i64; 3]) -> Option<Destination> {
        let s = self.state.lock().ok()?;
        nearest(&s.known, to)
    }
}

fn name_of(type_id: u32) -> Option<&'static str> {
    TYPES.iter().find(|(id, _)| *id == type_id).map(|(_, name)| *name)
}

/// Distance across the ground between two fixed-point positions, in metres.
pub fn ground_distance(a: [i64; 3], b: [i64; 3]) -> f64 {
    let d = |i: usize| keen_runtime::fixed_to_metres(a[i].saturating_sub(b[i]));
    d(0).hypot(d(2))
}

fn nearest(destinations: &[Destination], to: [i64; 3]) -> Option<Destination> {
    destinations.iter().min_by(|a, b| ground_distance(a.position, to).total_cmp(&ground_distance(b.position, to))).copied()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(x: f64, z: f64) -> [i64; 3] {
        [x, 900.0, z].map(keen_runtime::metres_to_fixed)
    }

    #[test]
    fn the_nearest_destination_is_across_the_ground() {
        let spire = Destination { entity: 1, name: "Ancient Spire", position: at(4910.0, 1627.0) };
        let mut altar = Destination { entity: 2, name: "Flame Altar", position: at(3700.0, 1170.0) };
        altar.position[1] = keen_runtime::metres_to_fixed(2000.0);
        assert_eq!(nearest(&[spire, altar], at(3800.0, 1200.0)), Some(altar));
        assert_eq!(nearest(&[spire, altar], at(4800.0, 1600.0)), Some(spire));
        assert_eq!(nearest(&[], at(0.0, 0.0)), None);
        assert!((ground_distance(at(0.0, 0.0), at(3.0, 4.0)) - 5.0).abs() < 1e-6);
    }

    #[test]
    fn fast_travel_types_are_known_by_their_ids() {
        assert_eq!(name_of(2708501182), Some("Ancient Spire"));
        assert_eq!(name_of(2949516383), None);
    }
}
