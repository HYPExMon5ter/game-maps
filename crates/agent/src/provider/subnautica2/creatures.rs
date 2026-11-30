//! Creatures around the player. The game keeps every creature it simulates registered
//! with its range trackers (world subsystems that tell things how far the players are), so
//! their list is the list of creatures, with no search through the game's objects.

use std::collections::HashMap;
use std::sync::Arc;

use game_maps_protocol::{Creature, CreatureKind, Vec3};
use unreal_runtime::{FName, FVector, Function, Obj, Property, TArray, Unreal};

use crate::unreal::{to_proto, UeCx};

/// Creatures farther than this (meters) aren't reported.
const CREATURE_RANGE: f32 = 120.0;
/// The most creatures reported, nearest first: a reef has hundreds of small fish.
const MAX_CREATURES: usize = 48;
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

/// Reads creatures, remembering what doesn't change.
#[derive(Default)]
pub struct Creatures {
    /// The world's range trackers, and the world they were found in.
    trackers: Option<(Obj, Vec<Obj>)>,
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

    /// The range trackers of `world`, found once per world: it takes a pass over the
    /// game's objects.
    unsafe fn trackers(&mut self, ue: &Unreal, m: &CreatureMembers, world: Obj) -> &[Obj] {
        if self.trackers.as_ref().is_none_or(|(w, found)| *w != world || found.iter().any(|&t| !ue.alive(t))) {
            let mut found = Vec::new();
            let mut from = 0;
            loop {
                let (tracker, next) = ue.find_instance_from(m.tracker, from, usize::MAX);
                match tracker {
                    Some(t) if ue.outer(t) == Some(world) => found.push(t),
                    Some(_) => {}
                    None => break,
                }
                if next == 0 {
                    break;
                }
                from = next;
            }
            self.trackers = Some((world, found));
        }
        &self.trackers.as_ref().unwrap().1
    }

    /// Living creatures within range of `around`, nearest first. One that's going after
    /// one of `players` (their bodies and vehicles) is hostile; the rest are wildlife.
    ///
    /// # Safety
    /// Game thread only; `world` must be the loaded world.
    pub unsafe fn nearby(&mut self, cx: &UeCx, m: &CreatureMembers, world: Obj, players: &[Obj], around: Vec3) -> Vec<Creature> {
        let ue = &cx.ue;
        let mut near: Vec<(f32, Obj, Vec3, String)> = Vec::new();
        for tracker in self.trackers(ue, m, world).to_vec() {
            let peers = std::ptr::read_unaligned((tracker + m.peers) as *const TArray<u8>);
            if peers.data.is_null() || peers.num <= 0 || peers.num > peers.max {
                continue;
            }
            for i in 0..peers.num as usize {
                let Some(component) = ue.get_obj(peers.data as usize + i * m.peer_size, &m.peer) else { continue };
                let Some(actor) = ue.outer(component).filter(|&a| !players.contains(&a)) else { continue };
                let class = ue.class_of(actor);
                if !*self.pawn_classes.entry(class).or_insert_with(|| class != 0 && ue.derives(class, m.pawn)) {
                    continue;
                }
                let position = to_proto(ue.get::<FVector>(component, &m.location));
                let distance = position.distance_sq(around);
                if distance > CREATURE_RANGE * CREATURE_RANGE || near.iter().any(|(_, a, ..)| *a == actor) {
                    continue;
                }
                let Some(archetype) = ue.get_obj(actor, &m.archetype) else { continue };
                let data = m.loaded_archetype_data.as_ref().and_then(|p| ue.get_obj(archetype, p)).or_else(|| ue.get_obj(archetype, &m.archetype_data));
                let Some(data) = data else { continue };
                let name = self.names.entry(data).or_insert_with(|| creature_name(&ue.fname(ue.get::<FName>(data, &m.tag))));
                if let Some(name) = name {
                    near.push((distance, actor, position, name.clone()));
                }
            }
        }
        near.sort_by(|a, b| a.0.total_cmp(&b.0));
        near.truncate(MAX_CREATURES);
        near.into_iter()
            .map(|(_, actor, position, name)| {
                let target = m.target.as_ref().and_then(|f| cx.call_get::<Obj>(actor, f));
                let kind = if target.is_some_and(|t| players.contains(&t)) { CreatureKind::Hostile } else { CreatureKind::Animal };
                Creature { id: format!("{actor:x}"), kind, name, position }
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
    fn leaves_out_what_is_not_a_creature() {
        assert_eq!(creature_name("AI.Archetype.Dummy.Navmesh"), None);
        assert_eq!(creature_name("AI.Archetype.Mercuna_AIPawnTest"), None);
        assert_eq!(creature_name("AI.Archetype.DroneBuddy"), None);
        assert_eq!(creature_name("AI.Archetype"), None);
        assert_eq!(creature_name("Ping.Player"), None);
    }
}
