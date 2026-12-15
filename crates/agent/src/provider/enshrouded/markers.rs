//! The game's map markers, from the map's own marker list: `replicate_map_markers_for_ui`
//! goes through every map marker the client has, every frame, with its entity, its
//! `MapMarker`, where it is and (an optional column its reflection record doesn't name) its
//! `MapMarkerVisibilityState`. A marker's type is the GUID of its `MapMarkerType`, whose
//! FNV-1a hash is the id the game data gives the type (`markerId`).
//!
//! The system is entered about 2 000 times a second, with a few dozen of the markers each
//! time, so the list is read in passes: every [`REFRESH`], the calls of [`PASS`] (many
//! frames, so every marker comes by) are collected and then published whole. Between
//! passes the callback returns before building a view. A pass whose calls stop for [`GAP`]
//! (a loading screen, leaving the world) starts over rather than publish a part of one
//! world's list, and leaving a world drops the list ([`MapMarkers::reset`]).
//!
//! A marker's visibility says what the player knows of the place: Hidden, Hint (seen from
//! afar), Visible (reached: the game says "new location charted") and Completed. Visible
//! and Completed places are the discovered ones.
//!
//! Fast travel to a destination is the game's own request (`input`), which the server takes
//! for any destination it has, whether or not the player has unlocked it (seen live).

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use keen_runtime::{fnv1a32, mem, Keen, QueryView, SystemQuery};

pub const SYSTEM: &str = "replicate_map_markers_for_ui";
/// The optional column read: each marker's visibility.
pub const VISIBILITY: &str = "MapMarkerVisibilityState";

/// How often the list is read again.
const REFRESH: Duration = Duration::from_secs(2);
/// How long a pass lasts: several frames, so every marker has come by.
const PASS: Duration = Duration::from_millis(250);
/// Calls further apart than this end a pass unfinished.
const GAP: Duration = Duration::from_millis(200);
/// Room for the markers, kept so a pass doesn't allocate inside the game's system.
const ROOM: usize = 4096;

/// The marker types players can fast travel to (`isFastTravelDestination` in the game
/// data), by id, with what the game calls them. `tools/pins/enshrouded.py` stops when the
/// archive's set is no longer this one.
const TYPES: [(u32, &str); 6] = [
    (2708501182, "Ancient Spire"),
    (278227022, "Fast Travel Point"),
    (2756168611, "Flame Altar"),
    (2167439548, "Flame Altar"),
    (1784071603, "Visitor's spawn altar"),
    (3450519378, "Base"),
];

/// The player's grave (`mapmarker_player_corpse`): where their dropped things are.
pub const GRAVE: u32 = 450427246;

const QUEST: u32 = 3308163813;
const IMPORTANT_QUEST: u32 = 2815089672;

/// Marker types shown in the app as live markers, with the game icon they're drawn with and
/// a name: the ones the pin pack doesn't have, because they're made in play.
const LIVE: [(u32, &str, &str); 17] = [
    (2756168611, "mapmarker_flame_altar", "Flame Altar"),
    (2167439548, "mapmarker_flame_altar", "Flame Altar"),
    (1784071603, "mapmarker_spawn_flame_altar", "Visitor's spawn altar"),
    (3450519378, "marker_home_base", "Base"),
    (QUEST, "mapmarker_quest", "Quest"),
    (IMPORTANT_QUEST, "mapmarker_questImportant", "Quest"),
    (2202030728, "mapmarker_playerPing", "Ping"),
    (1589260420, "icon_goal", "Goal"),
    (980816720, "icon_chest", "Chest"),
    (1896031902, "icon_glider", "Glider"),
    (2714037481, "icon_loot", "Loot"),
    (3652295404, "icon_plants", "Plants"),
    (681966380, "icon_wildlife", "Wildlife"),
    (498680621, "icon_water", "Water"),
    (4264546349, "icon_fish", "Fish"),
    (4004551358, "icon_ore", "Ore"),
    (241522943, "icon_combat", "Combat"),
];

/// The display data for a live marker. Allocate its strings outside the game's lock.
pub struct LiveMarker {
    pub entity: u32,
    pub position: [i64; 3],
    pub icon: &'static str,
    pub name: &'static str,
    pub objective: bool,
}

/// One map marker, as the list had it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MapMarker {
    pub entity: u32,
    /// Its type's id (`markerId` in the game data).
    pub kind: u32,
    pub position: [i64; 3],
    /// `keen::ecs::MapMarkerVisibilityType`, when its column reads.
    pub visibility: Option<u8>,
}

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
    visibility: Option<(usize, usize)>,
    /// The lowest `MapMarkerVisibilityType` of a discovered place (`Visible`).
    discovered: u8,
    hint: u8,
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
        let visibility = query.index(VISIBILITY).map(|column| f("keen::ecs::MapMarkerVisibilityState", "visibility", "keen::ecs::MapMarkerVisibilityType").map(|at| (column, at))).transpose()?;
        let level = |m: &str| keen.enum_value("keen::ecs::MapMarkerVisibilityType", m).map_err(|e| e.to_string()).and_then(|v| u8::try_from(v).map_err(|_| format!("MapMarkerVisibilityType::{m} isn't a byte")));
        let discovered = level("Visible")?;
        let hint = level("Hint")?;
        if level("Completed")? <= discovered || hint >= discovered {
            return Err("MapMarkerVisibilityType's order changed".into());
        }
        Ok(Self {
            marker,
            marker_type: f("keen::ecs::MapMarker", "markerType", "keen::MapMarkerTypeReference")?,
            transform,
            position: f("keen::ecs::RenderTransform", "transform", "keen::WorldTransform")? + f("keen::WorldTransform", "position", "keen::WorldPosition")?,
            visibility,
            discovered,
            hint,
        })
    }

    /// The marker `entity`, which is the one in `row`.
    fn read(&self, view: &QueryView, row: usize, entity: u32) -> Option<MapMarker> {
        let marker = view.component(row, self.marker)?;
        let kind = fnv1a32(mem::try_bytes(marker + self.marker_type, 16)?);
        let position = mem::try_read::<[i64; 3]>(view.component(row, self.transform)? + self.position)?;
        let visibility = self.visibility.and_then(|(column, at)| mem::try_read::<u8>(view.component(row, column)? + at));
        Some(MapMarker { entity, kind, position, visibility })
    }
}

/// When to collect, as times in ms since the markers were made.
#[derive(Debug, Default)]
struct Pass {
    /// The next pass starts at this time.
    due: u64,
    /// When the pass going on started, and when its last call was.
    started: Option<(u64, u64)>,
}

impl Pass {
    /// At a call at `now`: whether to collect it, and whether what was collected so far must
    /// go (a new pass).
    fn call(&mut self, now: u64) -> Option<bool> {
        let restart = match self.started {
            Some((_, last)) if now.saturating_sub(last) > GAP.as_millis() as u64 => true,
            Some(_) => false,
            None if now >= self.due => true,
            None => return None,
        };
        let start = if restart { now } else { self.started.map_or(now, |(s, _)| s) };
        self.started = Some((start, now));
        Some(restart)
    }

    /// After a collected call at `now`: whether the pass is complete.
    fn done(&mut self, now: u64) -> bool {
        let done = self.started.is_some_and(|(start, _)| now.saturating_sub(start) >= PASS.as_millis() as u64);
        if done {
            self.started = None;
            self.due = now + REFRESH.as_millis() as u64;
        }
        done
    }
}

struct State {
    /// `Layout::discovered`, once a pass has read with a layout.
    discovered: Option<u8>,
    hint: Option<u8>,
    pass: Pass,
    found: Vec<MapMarker>,
    /// The entities in `found`, for a repeat to be skipped in constant time (its room is
    /// reserved, so inserting never allocates).
    seen: HashSet<u32>,
    known: Vec<MapMarker>,
}

/// The map's markers, as the last complete pass found them.
pub struct MapMarkers {
    epoch: Instant,
    /// A pass is going on or due: the fast check before a view is built.
    wanted: AtomicBool,
    /// When the next pass is due.
    due_ms: AtomicU64,
    /// Complete passes published (and resets), so readers know when `known` changed without
    /// taking the lock the system needs.
    passes: AtomicU64,
    state: Mutex<State>,
}

impl Default for MapMarkers {
    fn default() -> Self {
        Self {
            epoch: Instant::now(),
            wanted: AtomicBool::new(true),
            due_ms: AtomicU64::new(0),
            passes: AtomicU64::new(0),
            state: Mutex::new(State {
                discovered: None,
                hint: None,
                pass: Pass::default(),
                found: Vec::with_capacity(ROOM),
                seen: HashSet::with_capacity(ROOM),
                known: Vec::with_capacity(ROOM),
            }),
        }
    }
}

impl MapMarkers {
    fn now(&self) -> u64 {
        self.epoch.elapsed().as_millis() as u64
    }

    /// Whether this call of the system is wanted: a pass is going on or due. Cheap: checked
    /// before the call's view is built, and without asking the time, 2 000 times a second.
    pub fn wanted(&self) -> bool {
        self.wanted.load(Ordering::Relaxed)
    }

    /// Asks for the next pass once it's due. Called as the world is read for the app, so with
    /// no one looking the list isn't read either.
    pub fn refresh(&self) {
        if self.now() >= self.due_ms.load(Ordering::Relaxed) {
            self.wanted.store(true, Ordering::Relaxed);
        }
    }

    /// Inside the system: adds this call's markers to the pass. Never waits or allocates.
    pub fn read(&self, layout: &Layout, view: &QueryView) {
        let Ok(mut s) = self.state.try_lock() else { return };
        let now = self.now();
        let Some(restart) = s.pass.call(now) else {
            // Asked for too early, as the last pass ended.
            self.wanted.store(false, Ordering::Relaxed);
            return;
        };
        if restart {
            s.found.clear();
            s.seen.clear();
        }
        s.discovered = Some(layout.discovered);
        s.hint = Some(layout.hint);
        for row in 0..view.rows() {
            if s.found.len() == ROOM {
                break;
            }
            // A pass is many frames long, so most of what comes by has been read already.
            let Some(entity) = view.entity(row).filter(|e| !s.seen.contains(e)) else { continue };
            if let Some(m) = layout.read(view, row, entity) {
                s.seen.insert(entity);
                s.found.push(m);
            }
        }
        if s.pass.done(now) {
            let s = &mut *s;
            std::mem::swap(&mut s.found, &mut s.known);
            self.passes.fetch_add(1, Ordering::Release);
            self.due_ms.store(s.pass.due, Ordering::Relaxed);
            self.wanted.store(false, Ordering::Relaxed);
        }
    }

    /// Forgets the list: the player left the world. The next call starts a pass.
    pub fn reset(&self) {
        if let Ok(mut s) = self.state.lock() {
            s.pass = Pass::default();
            s.found.clear();
            s.seen.clear();
            s.known.clear();
            self.passes.fetch_add(1, Ordering::Release);
            self.due_ms.store(0, Ordering::Relaxed);
            self.wanted.store(true, Ordering::Relaxed);
        }
    }

    /// Runs `f` on the markers of the last complete pass.
    pub fn with<T>(&self, f: impl FnOnce(&[MapMarker]) -> T) -> T {
        match self.state.lock() {
            Ok(s) => f(&s.known),
            Err(_) => f(&[]),
        }
    }

    /// The markers made in play (see [`LIVE`]) and the grave, from the last pass.
    pub fn made_in_play(&self) -> (Vec<LiveMarker>, Option<[i64; 3]>) {
        let Ok(s) = self.state.lock() else { return (Vec::new(), None) };
        // The game keeps a grave for each death that dropped something; the newest has the
        // highest entity id (seen: two graves, the later one's id higher).
        let grave = s.known.iter().filter(|m| m.kind == GRAVE).max_by_key(|m| m.entity).map(|m| m.position);
        let made = s.known.iter().filter_map(|m| {
            let &(_, icon, name) = LIVE.iter().find(|(id, _, _)| *id == m.kind)?;
            let quest = matches!(m.kind, QUEST | IMPORTANT_QUEST);
            if quest && matches!((m.visibility, s.hint), (Some(v), Some(hint)) if v < hint) {
                return None;
            }
            // A hint, a completed quest or a missing visibility column doesn't confirm
            // a current objective. Keep its icon without giving it priority.
            let objective = quest && m.visibility.is_some() && m.visibility == s.discovered;
            Some(LiveMarker { entity: m.entity, position: m.position, icon, name, objective })
        }).collect();
        (made, grave)
    }

    /// How many passes have been published: `known` changes only when this does.
    pub fn passes(&self) -> u64 {
        self.passes.load(Ordering::Acquire)
    }

    /// Where the places the player has discovered are (fixed point), sorted, so the same
    /// places compare equal from one pass to the next.
    pub fn discovered(&self) -> Vec<[i64; 3]> {
        let Ok(s) = self.state.lock() else { return Vec::new() };
        let Some(level) = s.discovered else { return Vec::new() };
        let mut places: Vec<[i64; 3]> = s.known.iter().filter(|m| m.visibility.is_some_and(|v| v >= level)).map(|m| m.position).collect();
        places.sort_unstable();
        places
    }

    /// The fast travel destination nearest `to` (fixed point), across the ground.
    pub fn nearest_destination(&self, to: [i64; 3]) -> Option<Destination> {
        self.with(|known| nearest(&destinations(known), to))
    }

    /// The destination nearest `to` the player has unlocked (discovered, as the game's map
    /// shows it): what the game's own map lets a player fast travel to.
    pub fn nearest_unlocked(&self, to: [i64; 3]) -> Option<Destination> {
        let Ok(s) = self.state.lock() else { return None };
        let level = s.discovered?;
        let unlocked: Vec<MapMarker> = s.known.iter().filter(|m| m.visibility.is_some_and(|v| v >= level)).copied().collect();
        nearest(&destinations(&unlocked), to)
    }
}

fn name_of(type_id: u32) -> Option<&'static str> {
    TYPES.iter().find(|(id, _)| *id == type_id).map(|(_, name)| *name)
}

/// The fast travel destinations among `markers`.
fn destinations(markers: &[MapMarker]) -> Vec<Destination> {
    markers.iter().filter_map(|m| Some(Destination { entity: m.entity, name: name_of(m.kind)?, position: m.position })).collect()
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
    fn destinations_are_the_fast_travel_types() {
        let marker = |entity, kind| MapMarker { entity, kind, position: at(0.0, 0.0), visibility: Some(2) };
        let found = destinations(&[marker(1, 2708501182), marker(2, 2949516383)]);
        assert_eq!(found.iter().map(|d| (d.entity, d.name)).collect::<Vec<_>>(), vec![(1, "Ancient Spire")]);
    }

    #[test]
    fn a_pass_collects_its_calls_and_waits_for_the_next() {
        let mut p = Pass::default();
        assert_eq!(p.call(0), Some(true), "the first pass is due at once");
        assert!(!p.done(0));
        assert_eq!(p.call(100), Some(false));
        assert!(p.done(260), "complete after PASS");
        assert_eq!(p.call(300), None, "nothing until the next is due");
        assert_eq!(p.call(260 + REFRESH.as_millis() as u64), Some(true));
    }

    #[test]
    fn a_pass_whose_calls_stop_starts_over() {
        let mut p = Pass::default();
        assert_eq!(p.call(0), Some(true));
        assert!(!p.done(100));
        // A loading screen: the next call comes much later, maybe in another world.
        assert_eq!(p.call(5_000), Some(true), "what was found before goes");
        assert!(!p.done(5_000), "and the pass is timed from here");
        assert!(p.done(5_250));
    }

    #[test]
    fn only_visible_quest_markers_get_priority() {
        let markers = MapMarkers::default();
        {
            let mut s = markers.state.lock().unwrap();
            s.hint = Some(1);
            s.discovered = Some(2);
            for (entity, kind, visibility) in [
                (1, QUEST, Some(0)), (2, QUEST, Some(1)), (3, QUEST, Some(2)),
                (4, IMPORTANT_QUEST, Some(2)), (5, IMPORTANT_QUEST, Some(3)),
                (6, QUEST, None), (7, 980816720, Some(2)),
            ] {
                s.known.push(MapMarker { entity, kind, position: [0; 3], visibility });
            }
        }
        let (live, _) = markers.made_in_play();
        assert_eq!(live.iter().map(|m| (m.entity, m.objective)).collect::<Vec<_>>(),
            [(2, false), (3, true), (4, true), (5, false), (6, false), (7, false)]);
        assert_eq!(live.last().unwrap().name, "Chest");
    }

    #[test]
    fn discovered_places_are_the_visible_and_completed_ones() {
        let markers = MapMarkers::default();
        {
            let mut s = markers.state.lock().unwrap();
            s.discovered = Some(2);
            for (entity, visibility) in [(1, Some(0)), (2, Some(1)), (3, Some(2)), (4, Some(3)), (5, None)] {
                s.known.push(MapMarker { entity, kind: 1, position: [entity as i64, 0, 0], visibility });
            }
        }
        assert_eq!(markers.discovered(), vec![[3, 0, 0], [4, 0, 0]]);
    }

    #[test]
    fn leaving_the_world_drops_the_list() {
        let markers = MapMarkers::default();
        markers.state.lock().unwrap().known.push(MapMarker { entity: 9, kind: 2708501182, position: at(1.0, 1.0), visibility: None });
        assert!(markers.nearest_destination(at(0.0, 0.0)).is_some());
        markers.reset();
        assert!(markers.nearest_destination(at(0.0, 0.0)).is_none());
        assert!(markers.wanted());
    }

    #[test]
    fn a_pass_is_asked_for_once_its_due() {
        let markers = MapMarkers::default();
        assert!(markers.wanted(), "the first at once");
        markers.wanted.store(false, Ordering::Relaxed);
        markers.due_ms.store(u64::MAX, Ordering::Relaxed);
        markers.refresh();
        assert!(!markers.wanted(), "not due yet");
        markers.due_ms.store(0, Ordering::Relaxed);
        markers.refresh();
        assert!(markers.wanted());
    }
}
