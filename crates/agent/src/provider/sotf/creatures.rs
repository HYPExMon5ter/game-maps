//! Creatures around the player: the AI actors the game has active
//! (`Sons.Ai.Vail.VailActorManager._instance._activeActors`), which is everything within
//! its own simulation distance. Each actor's type (`VailActorTypeId`: "Fingers",
//! "Deer", …) and class (`VailActorClassId`: Cannibal, Creepy, Animal, Other) tell what
//! it is to the player.

use std::collections::HashMap;

use game_maps_protocol::{Creature, CreatureKind};
use unity_runtime::{Field, ListLayout, ManagedObject, Method, Runtime, Unity, Vector3, WeakRef};

use crate::provider::to_proto;

/// Upper bound on actors read per refresh (the game keeps well under this active).
const MAX_ACTORS: usize = 512;
/// Types left out: they aren't creatures.
const SKIPPED_TYPES: &[&str] = &["PlayerRobby", "Helicopter", "None"];

/// What an actor's type makes it.
enum ActorType {
    /// Already on the map through his GPS tracker.
    Kelvin,
    /// On the player's side, whatever her class.
    Virginia,
    Skipped,
    /// A creature by this name, if its class is one.
    Shown(String),
}

impl ActorType {
    fn named(name: Option<String>) -> Self {
        match name {
            Some(name) if name == "Robby" => Self::Kelvin,
            Some(name) if name == "Virginia" => Self::Virginia,
            Some(name) if !SKIPPED_TYPES.contains(&name.as_str()) => Self::Shown(name),
            _ => Self::Skipped,
        }
    }
}

fn class_kind(name: Option<String>) -> Option<CreatureKind> {
    match name.as_deref() {
        Some("Cannibal" | "Creepy") => Some(CreatureKind::Hostile),
        Some("Animal") => Some(CreatureKind::Animal),
        _ => None,
    }
}

pub struct Creatures {
    instance: Field,
    active: Field,
    type_id: Method,
    class_id: Method,
    is_dead: Method,
    list_layout: Option<ListLayout>,
    /// Companions' actors from the last read, while they're active. Weak references: the
    /// game can drop an actor at any time, and a raw pointer kept across frames would then
    /// point at whatever took its place.
    kelvin: Option<WeakRef>,
    virginia: Option<WeakRef>,
    /// By enum value: what one is called never changes, and reading it allocates.
    types: HashMap<i32, ActorType>,
    kinds: HashMap<i32, Option<CreatureKind>>,
}

// Only used on the main thread.
unsafe impl Send for Creatures {}

/// What a weak reference points at now: null when there's none, or the object is gone.
unsafe fn target(actor: &Option<WeakRef>) -> *mut ManagedObject {
    actor.as_ref().map_or(std::ptr::null_mut(), |a| a.get())
}

/// Points `slot` at `actor` (null for none). It mostly points there already, and a new weak
/// reference takes a handle from the garbage collector.
unsafe fn point_at(rt: &Runtime, slot: &mut Option<WeakRef>, actor: *mut ManagedObject) {
    if actor.is_null() {
        *slot = None;
    } else if target(slot) != actor {
        *slot = rt.weak_ref(actor);
    }
}

impl Creatures {
    pub fn resolve(rt: &Runtime) -> Option<Self> {
        let manager = rt.class("Sons.Ai.Vail", "VailActorManager").ok()?;
        let actor = rt.class("Sons.Ai.Vail", "VailActor").ok()?;
        Some(Self {
            instance: rt.field(manager, "_instance").ok().filter(|f| f.is_static)?,
            active: rt.field(manager, "_activeActors").ok()?,
            type_id: rt.method(actor, "get_TypeId", 0).ok()?,
            class_id: rt.method(actor, "get_ClassId", 0).ok()?,
            is_dead: rt.method(actor, "IsDead", 0).ok()?,
            list_layout: None,
            kelvin: None,
            virginia: None,
            types: HashMap::new(),
            kinds: HashMap::new(),
        })
    }

    /// Drops the companions' actors: they don't outlive the world they're in.
    pub fn forget_companions(&mut self) {
        self.kelvin = None;
        self.virginia = None;
    }

    /// Kelvin's actor as last read: null when he isn't active, or has gone since. Still to
    /// be checked with `is_alive`, and only good for this frame.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    pub unsafe fn kelvin(&self) -> *mut ManagedObject {
        target(&self.kelvin)
    }

    /// Virginia's actor (see [`Creatures::kelvin`]).
    ///
    /// # Safety
    /// Must run on the game's main thread.
    pub unsafe fn virginia(&self) -> *mut ManagedObject {
        target(&self.virginia)
    }

    /// Living creatures within `radius` of `around`.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    pub unsafe fn read(&mut self, rt: &Runtime, unity: &Unity, around: Vector3, radius: f32) -> Result<Vec<Creature>, String> {
        let manager: *mut ManagedObject = rt.static_value(self.instance);
        let list: *mut ManagedObject = if unity.is_alive(manager) { self.active.get(manager) } else { std::ptr::null_mut() };
        if list.is_null() {
            self.forget_companions();
            return Ok(Vec::new());
        }
        let layout = match self.list_layout {
            Some(l) => l,
            None => *self.list_layout.insert(ListLayout::of(rt, list).map_err(|e| format!("active actors are stored in an unsupported list: {e}"))?),
        };
        let (mut kelvin, mut virginia) = (std::ptr::null_mut(), std::ptr::null_mut());
        let mut creatures = Vec::new();
        for actor in layout.elements(list, MAX_ACTORS) {
            if !unity.is_alive(actor) {
                continue;
            }
            // Before the distance check: companions matter wherever they are.
            let name = match by_enum(rt, actor, &self.type_id, &mut self.types, ActorType::named) {
                Some(ActorType::Kelvin) => {
                    kelvin = actor;
                    continue;
                }
                Some(ActorType::Virginia) => {
                    virginia = actor;
                    None
                }
                Some(ActorType::Shown(name)) => Some(name),
                Some(ActorType::Skipped) | None => continue,
            };
            let Ok(position) = unity.component_transform(rt, actor).and_then(|t| unity.position(rt, t)) else { continue };
            let (dx, dz) = (position.x - around.x, position.z - around.z);
            if dx * dx + dz * dz > radius * radius {
                continue;
            }
            if rt.invoke(&self.is_dead, actor, &mut []).and_then(|b| rt.unbox::<bool>(b)).unwrap_or(true) {
                continue;
            }
            let (kind, name) = match name {
                None => (CreatureKind::Friendly, "Virginia"),
                Some(name) => {
                    let Some(&mut Some(kind)) = by_enum(rt, actor, &self.class_id, &mut self.kinds, class_kind) else { continue };
                    (kind, name.as_str())
                }
            };
            creatures.push(Creature { id: format!("actor:{:x}", actor as usize), kind, name: name.to_owned(), species: None, position: to_proto(position) });
        }
        point_at(rt, &mut self.kelvin, kelvin);
        point_at(rt, &mut self.virginia, virginia);
        Ok(creatures)
    }
}

/// What `meaning` makes of the name of the enum value `getter` returns for `actor`, worked
/// out once for each value.
unsafe fn by_enum<'a, T>(rt: &Runtime, actor: *mut ManagedObject, getter: &Method, known: &'a mut HashMap<i32, T>, meaning: impl FnOnce(Option<String>) -> T) -> Option<&'a mut T> {
    let boxed = rt.invoke(getter, actor, &mut []).ok()?;
    let value: i32 = rt.unbox(boxed).ok()?;
    Some(known.entry(value).or_insert_with(|| meaning(rt.enum_name(boxed))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn types_and_classes_say_what_an_actor_is() {
        let named = |name: &str| ActorType::named(Some(name.to_owned()));
        assert!(matches!(named("Robby"), ActorType::Kelvin));
        assert!(matches!(named("Virginia"), ActorType::Virginia));
        assert!(matches!(named("PlayerRobby"), ActorType::Skipped));
        assert!(matches!(ActorType::named(None), ActorType::Skipped));
        assert!(matches!(named("Deer"), ActorType::Shown(name) if name == "Deer"));
        assert_eq!(class_kind(Some("Creepy".into())), Some(CreatureKind::Hostile));
        assert_eq!(class_kind(Some("Animal".into())), Some(CreatureKind::Animal));
        assert_eq!(class_kind(Some("Other".into())), None);
    }
}
