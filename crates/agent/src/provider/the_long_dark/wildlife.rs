//! Wildlife around the player: `BaseAiManager.m_BaseAis`, each a `BaseAi` whose class says
//! what it is (`TLD.AI.AiWolf`, `AiPtarmigan`...), or else its `m_AiSubType`. Its
//! `m_CachedTransform`, `m_CurrentMode` (`AiMode.Dead`, `Disabled`) and `m_CurrentHP`.
//!
//! All plain field reads but the position: about one engine call per animal, a few dozen
//! animals in a region.

use game_maps_protocol::{Creature, CreatureKind, Vec3};
use unity_runtime::{Class, Field, ListLayout, ManagedObject, Runtime, Unity};

use crate::provider::{to_proto, MapFrame};

/// More than a region ever has.
const MAX_ANIMALS: usize = 512;

pub struct Wildlife {
    list: Field,
    transform: Field,
    mode: Option<Field>,
    hp: Option<Field>,
    sub_type: Option<Field>,
    /// `AiMode` values that mean the animal isn't there to meet.
    gone_modes: Vec<i32>,
    /// `AiSubType` values by name, for classes not known by their own name.
    sub_types: Vec<(i32, &'static str)>,
    layout: Option<ListLayout>,
    /// What each class of animal is, once looked at.
    species: Vec<(Class, Option<Species>)>,
}

/// What an animal is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Species {
    /// Its key in the map pack's `icons/creatures.json`.
    pub id: &'static str,
    pub name: &'static str,
    pub kind: CreatureKind,
}

const fn species(id: &'static str, name: &'static str, kind: CreatureKind) -> Species {
    Species { id, name, kind }
}

/// By the class's name, most particular first.
const BY_CLASS: &[(&str, Species)] = &[
    ("Ptarmigan", species("ptarmigan", "Ptarmigan", CreatureKind::Animal)),
    ("Rabbit", species("rabbit", "Rabbit", CreatureKind::Animal)),
    ("StagWhite", species("deer", "White stag", CreatureKind::Animal)),
    ("Stag", species("deer", "Stag", CreatureKind::Animal)),
    ("Doe", species("deer", "Doe", CreatureKind::Animal)),
    ("Deer", species("deer", "Deer", CreatureKind::Animal)),
    ("Moose", species("moose", "Moose", CreatureKind::Hostile)),
    ("Bear", species("bear", "Bear", CreatureKind::Hostile)),
    ("Cougar", species("cougar", "Cougar", CreatureKind::Hostile)),
    ("Timberwolf", species("wolf", "Timberwolf", CreatureKind::Hostile)),
    ("WolfStarving", species("wolf", "Starving wolf", CreatureKind::Hostile)),
    ("Wolf", species("wolf", "Wolf", CreatureKind::Hostile)),
];

/// By `AiSubType`, for a class whose name says nothing.
const BY_SUB_TYPE: &[(&str, Species)] = &[
    ("Wolf", species("wolf", "Wolf", CreatureKind::Hostile)),
    ("Bear", species("bear", "Bear", CreatureKind::Hostile)),
    ("Stag", species("deer", "Deer", CreatureKind::Animal)),
    ("Rabbit", species("rabbit", "Rabbit", CreatureKind::Animal)),
    ("Moose", species("moose", "Moose", CreatureKind::Hostile)),
    ("Cougar", species("cougar", "Cougar", CreatureKind::Hostile)),
];

/// What a class called `class_name` is, if its name says.
fn species_of_class(class_name: &str) -> Option<Species> {
    let name = class_name.strip_prefix("Ai").unwrap_or(class_name);
    BY_CLASS.iter().find(|(part, _)| name.contains(part)).map(|&(_, s)| s)
}

fn species_of_sub_type(name: &str) -> Option<Species> {
    BY_SUB_TYPE.iter().find(|(n, _)| *n == name).map(|&(_, s)| s)
}

/// The value of the enum member `name`, from its static field.
unsafe fn enum_value(rt: &Runtime, class: Class, name: &str) -> Option<i32> {
    rt.field(class, name).ok().filter(|f| f.is_static).map(|f| rt.static_value::<i32>(f))
}

impl Wildlife {
    pub fn resolve(rt: &Runtime) -> Result<Self, String> {
        let manager = rt.class("", "BaseAiManager").map_err(|e| e.to_string())?;
        let ai = rt.class("", "BaseAi").map_err(|e| e.to_string())?;
        let list = rt.field(manager, "m_BaseAis").map_err(|e| e.to_string())?;
        if !list.is_static {
            return Err("BaseAiManager.m_BaseAis isn't static".into());
        }
        let ai_mode = rt.class("", "AiMode").ok();
        let sub_type = rt.class("", "AiSubType").ok();
        Ok(Self {
            list,
            transform: rt.field_of(ai, "m_CachedTransform", "Transform").map_err(|e| e.to_string())?,
            mode: rt.field_of(ai, "m_CurrentMode", "AiMode").ok(),
            hp: rt.field_of(ai, "m_CurrentHP", "Single").ok(),
            sub_type: rt.field_of(ai, "m_AiSubType", "AiSubType").ok(),
            gone_modes: ai_mode.map(|c| ["Dead", "Disabled"].iter().filter_map(|n| unsafe { enum_value(rt, c, n) }).collect()).unwrap_or_default(),
            sub_types: sub_type.map(|c| BY_SUB_TYPE.iter().filter_map(|(n, _)| Some((unsafe { enum_value(rt, c, n)? }, *n))).collect()).unwrap_or_default(),
            layout: None,
            species: Vec::new(),
        })
    }

    pub fn describe(&self) -> String {
        format!("modes={} hp={} sub types={}", self.gone_modes.len(), self.hp.is_some(), self.sub_types.len())
    }

    /// Living animals within `radius` of `around`, all in the scene's own coordinates,
    /// reported on the map through `frame`.
    ///
    /// # Safety
    /// Main thread only.
    pub unsafe fn read(&mut self, rt: &Runtime, unity: &Unity, around: Vec3, radius: f32, frame: MapFrame) -> Result<Vec<Creature>, String> {
        let list: *mut ManagedObject = rt.static_value(self.list);
        if list.is_null() {
            return Ok(Vec::new());
        }
        let layout = match self.layout {
            Some(l) => l,
            None => *self.layout.insert(ListLayout::of(rt, list).map_err(|e| e.to_string())?),
        };
        let mut found = Vec::new();
        for ai in layout.elements(list, MAX_ANIMALS) {
            if !unity.is_alive(ai) {
                continue;
            }
            if self.mode.is_some_and(|f| self.gone_modes.contains(&f.get::<i32>(ai))) || self.hp.is_some_and(|f| f.get::<f32>(ai) <= 0.0) {
                continue;
            }
            let Some(species) = self.species(rt, ai) else { continue };
            let Ok(position) = unity.position(rt, self.transform.get(ai)) else { continue };
            let position = to_proto(position);
            if !position.is_finite() || position.distance_sq(around) > radius * radius {
                continue;
            }
            found.push(Creature {
                id: format!("{:x}", ai as usize),
                kind: species.kind,
                name: species.name.to_owned(),
                species: Some(species.id.to_owned()),
                position: frame.to_map(position),
            });
        }
        Ok(found)
    }

    unsafe fn species(&mut self, rt: &Runtime, ai: *mut ManagedObject) -> Option<Species> {
        let class = rt.class_of(ai)?;
        if let Some((_, known)) = self.species.iter().find(|(c, _)| *c == class) {
            return *known;
        }
        let by_sub_type = || {
            let value = self.sub_type?.get::<i32>(ai);
            let name = self.sub_types.iter().find(|(v, _)| *v == value)?.1;
            species_of_sub_type(name)
        };
        let found = species_of_class(&rt.class_name(class)).or_else(by_sub_type);
        self.species.push((class, found));
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn animals_are_known_by_their_class() {
        let of = |n: &str| species_of_class(n).map(|s| (s.id, s.name, s.kind));
        assert_eq!(of("AiTimberwolf"), Some(("wolf", "Timberwolf", CreatureKind::Hostile)));
        assert_eq!(of("AiWolfStarving"), Some(("wolf", "Starving wolf", CreatureKind::Hostile)));
        assert_eq!(of("AiWolf"), Some(("wolf", "Wolf", CreatureKind::Hostile)));
        assert_eq!(of("AiStagWhite"), Some(("deer", "White stag", CreatureKind::Animal)));
        assert_eq!(of("AiDoe"), Some(("deer", "Doe", CreatureKind::Animal)));
        assert_eq!(of("AiPtarmigan"), Some(("ptarmigan", "Ptarmigan", CreatureKind::Animal)));
        assert_eq!(of("AiBearChallengeHunted"), Some(("bear", "Bear", CreatureKind::Hostile)));
        assert_eq!(of("AiMoose").map(|s| s.2), Some(CreatureKind::Hostile));
        assert_eq!(of("BaseAi"), None);
    }

    #[test]
    fn or_else_by_their_sub_type() {
        assert_eq!(species_of_sub_type("Stag").map(|s| s.id), Some("deer"));
        assert_eq!(species_of_sub_type("Cougar").map(|s| s.kind), Some(CreatureKind::Hostile));
        assert_eq!(species_of_sub_type("None"), None);
    }
}
