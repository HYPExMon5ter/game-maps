//! Creatures around the player:
//!
//! - `WorldScene.code.AllCharactersList`, every live `Character` (players and companions are
//!   other classes). `Character.EnemyType` only names the bosses; everyone else is `None`,
//!   often with no `Faction` either, so anything alive that isn't in a friendly faction counts
//!   as hostile, and its object's name says who it's with.
//! - `FishAIManager.Fish`: sharks, sea snakes and the bigger fish.
//! - `Boar` and `Animal` (rats), which no list of the game's has (see `networked`).
//! - `WorldScene.code.EnemyBoatComponents`: enemy ships.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use game_maps_protocol::{Creature, CreatureKind};
use unity_runtime::{Class, Field, ListLayout, ManagedObject, Method, Runtime, Unity, Vector3};

use super::networked::Networked;
use crate::provider::to_proto;

/// `EnemyType` names we show, and what they are to the player.
const TYPES: &[(&str, CreatureKind)] = &[
    ("Animal", CreatureKind::Animal),
    ("MalinFish", CreatureKind::Animal),
    ("Shark", CreatureKind::Hostile),
    ("Human", CreatureKind::Hostile),
    ("Mutant", CreatureKind::Hostile),
    ("PirateKing", CreatureKind::Hostile),
    ("PirateOnBoatQuest", CreatureKind::Hostile),
    ("PirateBridgeQuest", CreatureKind::Hostile),
    ("SlaveOwner", CreatureKind::Hostile),
    ("Warlord", CreatureKind::Hostile),
];
/// What an object's name starts with, and what to call it. The first that fits: prefabs are
/// named after the group and what it's armed with ("Marauder Iron Sword_3_1(Clone)").
const CHARACTERS: &[(&str, &str)] = &[
    ("Marauder", "Marauder"),
    ("Pirate", "Pirate"),
    ("Slaver", "Slaver"),
    ("Hunter", "Hunter"),
    ("Warheads", "Warhead"),
    ("Atomic Clan", "Atomic Clan"),
    ("Salvation", "Salvation Clan"),
    ("New Atlantis", "New Atlantis"),
    ("Oceanic", "Oceanic"),
    ("Settler", "Settler"),
    ("Zion", "Zion"),
    ("Strong Mutant", "Strong mutant"),
    ("Mutant", "Mutant"),
    ("Halloween", "Halloween monster"),
];
/// The small fish are left out.
const FISH: &[(&str, &str)] = &[("Shark Hammerhead", "Hammerhead shark"), ("Shark", "Shark"), ("Seasnake", "Sea snake"), ("Marlin", "Marlin"), ("Turtle", "Turtle")];
/// Classes of the animals on land, what to call them and what they are to the player.
const LAND_ANIMALS: &[(&str, &str, CreatureKind)] = &[("Boar", "Boar", CreatureKind::Hostile), ("Animal", "Giant rat", CreatureKind::Animal)];
/// How long an object's name is kept: a new object can get the address of one that's gone.
const NAME_REFRESH: Duration = Duration::from_secs(5);
const MAX_CHARACTERS: usize = 4096;
/// Most creatures reported at once; the map only needs what's close.
const MAX_CREATURES: usize = 64;

/// What a class of animal is read by.
struct AnimalMembers {
    class: Class,
    transform: Field,
    is_dead: Method,
}

impl AnimalMembers {
    fn resolve(rt: &Runtime, class: &str, transform: &str) -> Option<Self> {
        let class = rt.class("", class).ok()?;
        Some(Self { class, transform: rt.field(class, transform).ok()?, is_dead: rt.method(class, "get_IsDead", 0).ok()? })
    }
}

pub struct Creatures {
    characters: Field,
    enemy_type: Field,
    transform: Field,
    boats: Option<Field>,
    boat_position: Option<Field>,
    boat_destroyed: Option<Field>,
    faction: Field,
    is_friendly: Field,
    is_dead: Method,
    /// `EnemyType` value, name and kind of each of `TYPES`.
    types: Vec<(i32, &'static str, CreatureKind)>,
    layout: Option<ListLayout>,
    /// `FishAIManager.Fish`, and where a fish is and whether it attacks.
    fish: Option<(Field, AnimalMembers, Field)>,
    /// With what each of `LAND_ANIMALS` is called and is to the player.
    land: Vec<(&'static str, CreatureKind, AnimalMembers)>,
    /// What's shown for an object, by its address: reading a name allocates.
    names: HashMap<usize, Option<&'static str>>,
    names_at: Option<Instant>,
}

// Only used on the main thread.
unsafe impl Send for Creatures {}

/// What `table` calls an object with this name.
fn called(table: &[(&str, &'static str)], name: &str) -> Option<&'static str> {
    table.iter().find(|(start, _)| name.starts_with(start)).map(|(_, called)| *called)
}

impl Creatures {
    /// `world_scene`: the `WorldScene` class.
    pub fn resolve(rt: &Runtime, world_scene: Class) -> Option<Self> {
        let character = rt.class("", "Character").ok()?;
        let faction = rt.class("", "Faction").ok()?;
        let enemy_type = rt.class("", "EnemyType").ok()?;
        let types: Vec<_> = TYPES
            .iter()
            .filter_map(|&(name, kind)| {
                let field = rt.field(enemy_type, name).ok().filter(|f| f.is_static)?;
                Some((unsafe { rt.static_value::<i32>(field) }, name, kind))
            })
            .collect();
        (!types.is_empty()).then_some(())?;
        let boat = rt.class("", "Boat").ok();
        Some(Self {
            characters: rt.field(world_scene, "AllCharactersList").ok()?,
            enemy_type: rt.field(character, "EnemyType").ok()?,
            transform: rt.field(character, "myTransform").ok()?,
            boats: rt.field(world_scene, "EnemyBoatComponents").ok(),
            boat_position: boat.and_then(|c| rt.field(c, "TransformPosition").ok()),
            boat_destroyed: boat.and_then(|c| rt.field(c, "Destroied").ok()),
            faction: rt.field(character, "Faction").ok()?,
            is_friendly: rt.field(faction, "IsFriendly").ok()?,
            is_dead: rt.method(character, "get_IsDead", 0).ok()?,
            types,
            layout: None,
            fish: rt.class("", "FishAIManager").ok().and_then(|manager| {
                let fish = AnimalMembers::resolve(rt, "FishAI", "thisTransform")?;
                let attacks = rt.field(fish.class, "OriginAggressive").ok()?;
                Some((rt.field(manager, "Fish").ok().filter(|f| f.is_static)?, fish, attacks))
            }),
            land: LAND_ANIMALS.iter().filter_map(|&(class, name, kind)| Some((name, kind, AnimalMembers::resolve(rt, class, "myTransform")?))).collect(),
            names: HashMap::new(),
            names_at: None,
        })
    }

    /// How many `EnemyType`s were found, for the log.
    pub fn type_count(&self) -> usize {
        self.types.len()
    }

    /// Whether fish and each of `LAND_ANIMALS` were found, for the log.
    pub fn has_animals(&self) -> bool {
        self.fish.is_some() && self.land.len() == LAND_ANIMALS.len()
    }

    /// Forgets the names read so far: another world's objects can be where these were.
    pub fn forget(&mut self) {
        self.names.clear();
    }

    /// Hostiles and animals within `radius` of `around`, nearest first.
    ///
    /// # Safety
    /// Must run on the game's main thread; `scene` must be the live `WorldScene`.
    /// `networked` comes with a player, whose world is read.
    pub unsafe fn read(&mut self, rt: &Runtime, unity: &Unity, scene: *mut ManagedObject, networked: Option<(&Networked, *mut ManagedObject)>, around: Vector3, radius: f32) -> Result<Vec<Creature>, String> {
        let list: *mut ManagedObject = self.characters.get(scene);
        if list.is_null() {
            return Ok(Vec::new());
        }
        let layout = match self.layout {
            Some(l) => l,
            None => *self.layout.insert(ListLayout::of(rt, list).map_err(|e| e.to_string())?),
        };
        // Squared, as only the order and the radius matter.
        let near = |p: Vector3| {
            let (dx, dy, dz) = (p.x - around.x, p.y - around.y, p.z - around.z);
            let d = dx * dx + dy * dy + dz * dz;
            (d <= radius * radius).then_some(d)
        };
        if self.names_at.is_none_or(|t| t.elapsed() >= NAME_REFRESH) {
            self.names_at = Some(Instant::now());
            self.names.clear();
        }
        let names = &mut self.names;
        let mut named = |object: *mut ManagedObject, table| *names.entry(object as usize).or_insert_with(|| unity.object_name(rt, object).and_then(|name| called(table, &name)));
        let dead = |is_dead: &Method, object: *mut ManagedObject| rt.invoke(is_dead, object, &mut []).and_then(|b| rt.unbox::<bool>(b)).unwrap_or(false);
        let mut found: Vec<Found> = Vec::new();
        for character in layout.elements(list, MAX_CHARACTERS) {
            if character.is_null() || !unity.is_alive(character) {
                continue;
            }
            // Cheapest first: a field, then where it is, then a call into the game.
            let faction: *mut ManagedObject = self.faction.get(character);
            if !faction.is_null() && self.is_friendly.get::<bool>(faction) {
                continue;
            }
            let transform: *mut ManagedObject = self.transform.get(character);
            let Ok(position) = unity.position(rt, transform) else { continue };
            let Some(distance_sq) = near(position) else { continue };
            if dead(&self.is_dead, character) {
                continue;
            }
            let value: i32 = self.enemy_type.get(character);
            let (name, kind) = match self.types.iter().find(|t| t.0 == value) {
                Some(&(_, name, kind)) => (name, kind),
                None => (named(character, CHARACTERS).unwrap_or("Enemy"), CreatureKind::Hostile),
            };
            found.push(Found { distance_sq, id: ("actor", character as usize), kind, name, position });
        }
        if let Some((all, members, attacks)) = &self.fish {
            let list: *mut ManagedObject = rt.static_value(*all);
            let fish = if list.is_null() { Vec::new() } else { layout.elements(list, MAX_CHARACTERS) };
            for fish in fish.into_iter().filter(|f| unity.is_alive(*f)) {
                let Ok(position) = unity.position(rt, members.transform.get(fish)) else { continue };
                let Some(distance_sq) = near(position) else { continue };
                let Some(name) = named(fish, FISH) else { continue };
                if !dead(&members.is_dead, fish) {
                    let kind = if attacks.get::<bool>(fish) { CreatureKind::Hostile } else { CreatureKind::Animal };
                    found.push(Found { distance_sq, id: ("actor", fish as usize), kind, name, position });
                }
            }
        }
        if let Some((networked, player)) = networked {
            for (name, kind, members) in &self.land {
                for animal in networked.all(rt, unity, player, members.class) {
                    let Ok(position) = unity.position(rt, members.transform.get(animal)) else { continue };
                    let Some(distance_sq) = near(position) else { continue };
                    if !dead(&members.is_dead, animal) {
                        found.push(Found { distance_sq, id: ("actor", animal as usize), kind: *kind, name, position });
                    }
                }
            }
        }
        if let (Some(boats), Some(position)) = (self.boats, self.boat_position) {
            let list: *mut ManagedObject = boats.get(scene);
            if !list.is_null() {
                for boat in layout.elements(list, MAX_CHARACTERS) {
                    if boat.is_null() || !unity.is_alive(boat) || self.boat_destroyed.is_some_and(|f| f.get::<bool>(boat)) {
                        continue;
                    }
                    let position: Vector3 = position.get(boat);
                    if let Some(distance_sq) = near(position) {
                        found.push(Found { distance_sq, id: ("ship", boat as usize), kind: CreatureKind::Hostile, name: "Enemy ship", position });
                    }
                }
            }
        }
        Ok(nearest(found))
    }
}

/// One found around the player, before it's known to be among those reported.
struct Found {
    distance_sq: f32,
    /// What its id starts with, and its address.
    id: (&'static str, usize),
    kind: CreatureKind,
    name: &'static str,
    position: Vector3,
}

/// The nearest [`MAX_CREATURES`] of `found`, nearest first.
fn nearest(mut found: Vec<Found>) -> Vec<Creature> {
    if found.len() > MAX_CREATURES {
        found.select_nth_unstable_by(MAX_CREATURES, |a, b| a.distance_sq.total_cmp(&b.distance_sq));
        found.truncate(MAX_CREATURES);
    }
    found.sort_by(|a, b| a.distance_sq.total_cmp(&b.distance_sq));
    found.into_iter().map(|f| Creature { id: format!("{}:{:x}", f.id.0, f.id.1), kind: f.kind, name: f.name.into(), species: None, position: to_proto(f.position) }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_objects_name_says_who_it_is_with() {
        let enemy = |name| called(CHARACTERS, name);
        assert_eq!(enemy("Marauder Iron Sword_3_1(Clone)"), Some("Marauder"));
        assert_eq!(enemy("Salvation_Clan5 PM_4_1.1(Clone)"), Some("Salvation Clan"));
        assert_eq!(enemy("Strong Mutant Crossbow(Clone)"), Some("Strong mutant"));
        assert_eq!(enemy("Mutant Female(Clone)"), Some("Mutant"));
        assert_eq!(enemy("NPC Male Base(Clone)"), None);
        assert_eq!(called(FISH, "Shark Hammerhead(Clone)"), Some("Hammerhead shark"));
        assert_eq!(called(FISH, "Shark(Clone)"), Some("Shark"));
        assert_eq!(called(FISH, "YellowTang(Clone)"), None);
    }

    #[test]
    fn the_nearest_are_reported_in_order() {
        // 200 of them, in a jumbled order.
        let found = (0..200usize)
            .map(|i| (i * 73) % 200)
            .map(|d| Found { distance_sq: (d * d) as f32, id: ("actor", d), kind: CreatureKind::Hostile, name: "Enemy", position: Vector3 { x: d as f32, y: 0.0, z: 0.0 } })
            .collect();
        let ids: Vec<String> = nearest(found).into_iter().map(|c| c.id).collect();
        assert_eq!(ids, (0..MAX_CREATURES).map(|d| format!("actor:{d:x}")).collect::<Vec<_>>());
    }
}
