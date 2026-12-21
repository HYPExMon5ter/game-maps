//! Creatures around the player. The game keeps every creature it simulates registered
//! with its range trackers (world subsystems that tell things how far the players are), so
//! their list is the list of creatures, with no search through the game's objects.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use game_maps_protocol::{Creature, CreatureKind, Vec3};
use unreal_runtime::{FName, FVector, Function, Obj, Property, TArray, Unreal};

use crate::unreal::{to_proto, UeCx};

/// Creatures farther than this (meters) aren't reported.
const CREATURE_RANGE: f32 = 120.0;
/// The most creatures reported, nearest first: a reef has hundreds of small fish.
const MAX_CREATURES: usize = 48;
/// More than a tracker has registered: a broken count never runs away.
const MAX_PEERS: usize = 16384;
/// Time between searches for the range trackers while the world has none yet: a search goes
/// through the game's objects.
const TRACKER_RETRY: Duration = Duration::from_secs(5);
/// Archetypes that aren't creatures to show: test stand-ins and the player's own drone.
const NOT_CREATURES: &[&str] = &["Dummy", "Dummy02", "Test", "Removeme", "InvisibleCreature", "DroneBuddy", "Mercuna_AIPawnTest", "Mercuna_AIPawnTest_Crawling"];

pub struct CreatureMembers {
    /// `UWERangeTracker`, and where its `Peers.Objects` list is.
    tracker: Obj,
    peers: usize,
    peer_size: usize,
    /// `UWERangeTrackerPeerData.Peer`: a registered actor's component.
    peer: Property,
    pawn: Obj,
    archetype: Property,
    archetype_data: Property,
    loaded_archetype_data: Option<Property>,
    /// `UWEAIArchetypeDataAsset.IdentifierTag`: what kind of creature it is.
    tag: Property,
    /// What a creature's AI has decided to go after. Only known where the world runs.
    target: Option<Arc<Function>>,
    location: Property,
}

impl CreatureMembers {
    pub fn resolve(ue: &Unreal) -> unreal_runtime::Result<Self> {
        let tracker = ue.find_struct("UWERangeTracker")?;
        let peer_data = ue.find_struct("UWERangeTrackerPeerData")?;
        let pawn = ue.find_struct("UWEAIPawn")?;
        let component = ue.find_struct("UWEAIArchetypeComponent")?;
        Ok(Self {
            tracker,
            peers: ue.property_of(tracker, "Peers", "Struct<UWERangeTrackerPeerDataList>")?.offset
                + ue.property_of(ue.find_struct("UWERangeTrackerPeerDataList")?, "Objects", "Array<Struct<UWERangeTrackerPeerData>>")?.offset,
            peer_size: unsafe { ue.struct_size(peer_data) },
            peer: ue.property_of(peer_data, "Peer", "Object<SceneComponent>")?,
            pawn,
            archetype: ue.property_of(pawn, "ArchetypeComponent", "Object<UWEAIArchetypeComponent>")?,
            archetype_data: ue.property_of(component, "ArchetypeData", "Object<UWEAIArchetypeDataAsset>")?,
            loaded_archetype_data: ue.property_of(component, "LoadedArchetypeData", "Object<UWEAIArchetypeDataAsset>").ok(),
            tag: ue.property_of(ue.find_struct("UWEAIArchetypeDataAsset")?, "IdentifierTag", "Struct<GameplayTag>")?,
            target: ue.function(pawn, "GetDecisionTarget").ok(),
            location: ue.property_of(ue.find_struct("/Script/Engine.SceneComponent")?, "RelativeLocation", "Struct<Vector>")?,
        })
    }
}

/// A world's range trackers, as last searched for.
struct Trackers {
    world: Obj,
    found: Vec<Obj>,
    searched: Instant,
}

impl Trackers {
    /// Whether it's time to search again. None found isn't for good: the game may not have
    /// made them yet when the world was first seen.
    fn stale(&self, world: Obj, there: impl Fn(Obj) -> bool) -> bool {
        self.world != world || self.found.iter().any(|&t| !there(t)) || (self.found.is_empty() && self.searched.elapsed() >= TRACKER_RETRY)
    }
}

/// Reads creatures, remembering what doesn't change.
#[derive(Default)]
pub struct Creatures {
    trackers: Option<Trackers>,
    /// Each kind of creature's name, by its archetype (`None`: not one to show).
    names: HashMap<Obj, Option<String>>,
    /// Whether a class is a creature's, so each class is looked up once.
    pawn_classes: HashMap<Obj, bool>,
}

impl Creatures {
    /// Forgets what was read in the last world: its objects are gone.
    pub fn forget(&mut self) {
        self.trackers = None;
        self.names.clear();
    }

    /// The range trackers of `world`, kept once found: it takes a pass over the game's
    /// objects.
    unsafe fn trackers(&mut self, ue: &Unreal, m: &CreatureMembers, world: Obj) -> Vec<Obj> {
        match &self.trackers {
            // Something else can be where one was, once it's gone.
            Some(t) if !t.stale(world, |t| ue.alive(t) && ue.is_a(t, m.tracker)) => t.found.clone(),
            _ => {
                // Every tracker there is, not only the first: another world's (the menu's
                // scene, one not collected yet) can come before this world's in the game's
                // objects.
                let found: Vec<Obj> = ue.instances_of(m.tracker).into_iter().filter(|&t| ue.outer(t) == Some(world)).collect();
                self.trackers = Some(Trackers { world, found: found.clone(), searched: Instant::now() });
                found
            }
        }
    }

    /// Living creatures within range of `around`, nearest first. One that's going after
    /// one of `players` (their bodies and vehicles) is hostile; the rest are wildlife.
    ///
    /// # Safety
    /// Game thread only; `world` must be the loaded world.
    pub unsafe fn nearby(&mut self, cx: &UeCx, m: &CreatureMembers, world: Obj, players: &[Obj], around: Vec3) -> Vec<Creature> {
        let ue = &cx.ue;
        let mut near: Vec<(f32, Obj, Vec3, Obj)> = Vec::new();
        // Each tracker has its own list, with mostly the same creatures.
        let mut seen: HashSet<Obj> = HashSet::new();
        for tracker in self.trackers(ue, m, world) {
            let peers = std::ptr::read_unaligned((tracker + m.peers) as *const TArray<u8>);
            if peers.data.is_null() || peers.num <= 0 || peers.num > peers.max {
                continue;
            }
            for i in 0..(peers.num as usize).min(MAX_PEERS) {
                let Some(component) = ue.get_obj(peers.data as usize + i * m.peer_size, &m.peer) else { continue };
                // How far it is first: that's in the component itself, and most of what's
                // registered is out of range.
                let position = to_proto(ue.get::<FVector>(component, &m.location));
                let distance = position.distance_sq(around);
                if distance > CREATURE_RANGE * CREATURE_RANGE {
                    continue;
                }
                let Some(actor) = ue.outer(component).filter(|&a| !players.contains(&a)) else { continue };
                let class = ue.class_of(actor);
                if !*self.pawn_classes.entry(class).or_insert_with(|| class != 0 && ue.derives(class, m.pawn)) || !seen.insert(actor) {
                    continue;
                }
                let Some(archetype) = ue.get_obj(actor, &m.archetype) else { continue };
                let data = m.loaded_archetype_data.as_ref().and_then(|p| ue.get_obj(archetype, p)).or_else(|| ue.get_obj(archetype, &m.archetype_data));
                let Some(data) = data else { continue };
                let name = self.names.entry(data).or_insert_with(|| creature_name(&ue.fname(ue.get::<FName>(data, &m.tag))));
                if name.is_some() {
                    near.push((distance, actor, position, data));
                }
            }
        }
        if near.len() > MAX_CREATURES {
            near.select_nth_unstable_by(MAX_CREATURES, |a, b| a.0.total_cmp(&b.0));
            near.truncate(MAX_CREATURES);
        }
        near.sort_by(|a, b| a.0.total_cmp(&b.0));
        near.into_iter()
            .filter_map(|(_, actor, position, data)| {
                let name = self.names.get(&data)?.clone()?;
                let target = m.target.as_ref().and_then(|f| cx.call_get::<Obj>(actor, f));
                let kind = if target.is_some_and(|t| players.contains(&t)) { CreatureKind::Hostile } else { CreatureKind::Animal };
                Some(Creature { id: format!("{actor:x}"), kind, name, species: None, position })
            })
            .collect()
    }
}

/// A creature's name from its archetype's tag: `AI.Archetype.CollectorLeviathan` is
/// "Collector Leviathan", and a variant (`AI.Archetype.Halfmoon.HeatVariant`) goes by its
/// kind. `None` for what isn't a creature to show.
fn creature_name(tag: &str) -> Option<String> {
    let kind = tag.strip_prefix("AI.Archetype.")?.split('.').next()?;
    let kind = kind.split('_').next().unwrap_or(kind);
    if kind.is_empty() || NOT_CREATURES.iter().any(|n| tag.contains(n)) {
        return None;
    }
    let mut name = String::new();
    let chars: Vec<char> = kind.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        if i > 0 && c.is_uppercase() && (chars[i - 1].is_lowercase() || chars.get(i + 1).is_some_and(|n| n.is_lowercase())) {
            name.push(' ');
        }
        name.push(c);
    }
    Some(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_creatures_after_their_archetype() {
        assert_eq!(creature_name("AI.Archetype.Bullethead").as_deref(), Some("Bullethead"));
        assert_eq!(creature_name("AI.Archetype.CollectorLeviathan").as_deref(), Some("Collector Leviathan"));
        assert_eq!(creature_name("AI.Archetype.Halfmoon.HeatVariant").as_deref(), Some("Halfmoon"));
        assert_eq!(creature_name("AI.Archetype.JetoCarisJuvenile").as_deref(), Some("Jeto Caris Juvenile"));
        assert_eq!(creature_name("AI.Archetype.Geordie_HidingExample").as_deref(), Some("Geordie"));
    }

    #[test]
    fn a_world_without_trackers_yet_is_searched_again() {
        let trackers = |found: Vec<Obj>, ago: Duration| Trackers { world: 1, found, searched: Instant::now().checked_sub(ago).unwrap() };
        let there = |t: Obj| t != 13;
        assert!(!trackers(vec![], Duration::ZERO).stale(1, there), "not at every read");
        assert!(trackers(vec![], TRACKER_RETRY).stale(1, there));
        assert!(!trackers(vec![7], TRACKER_RETRY).stale(1, there), "found ones are kept");
        assert!(trackers(vec![7, 13], Duration::ZERO).stale(1, there), "one is gone");
        assert!(trackers(vec![7], Duration::ZERO).stale(2, there), "another world");
    }

    #[test]
    fn leaves_out_what_is_not_a_creature() {
        assert_eq!(creature_name("AI.Archetype.Dummy.Navmesh"), None);
        assert_eq!(creature_name("AI.Archetype.Mercuna_AIPawnTest"), None);
        assert_eq!(creature_name("AI.Archetype.DroneBuddy"), None);
        assert_eq!(creature_name("AI.Archetype"), None);
        assert_eq!(creature_name("Ping.Player"), None);
    }
}
