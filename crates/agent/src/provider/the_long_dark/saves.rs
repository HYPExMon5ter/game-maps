//! Which save is loaded: `SaveGameSystem.m_CurrentGameId` (the playthrough, the same in
//! every slot it's saved to) and `m_CurrentSaveName` (the slot), with the name the player
//! sees from `SaveGameSlots.GetUserDefinedSlotName(slot)`.

use game_maps_protocol::{GameWorld, WorldKind};
use unity_runtime::{read_string, Field, ManagedObject, Method, Runtime};

pub struct Saves {
    /// The playthrough's id, and whether it's 64 bits wide.
    game_id: Option<(Field, bool)>,
    slot: Option<Field>,
    display_name: Option<Method>,
}

impl Saves {
    pub fn resolve(rt: &Runtime) -> Result<Self, String> {
        let system = rt.class("", "SaveGameSystem").map_err(|e| e.to_string())?;
        let statics = |f: Field| f.is_static.then_some(f);
        let game_id = rt
            .field_of(system, "m_CurrentGameId", "Int32")
            .map(|f| (f, false))
            .or_else(|_| rt.field_of(system, "m_CurrentGameId", "Int64").map(|f| (f, true)))
            .ok()
            .filter(|(f, _)| f.is_static);
        let slot = rt.field_of(system, "m_CurrentSaveName", "String").ok().and_then(statics);
        if game_id.is_none() && slot.is_none() {
            return Err("SaveGameSystem has neither m_CurrentGameId nor m_CurrentSaveName".into());
        }
        let display_name = rt.class("", "SaveGameSlots").ok().and_then(|c| rt.method(c, "GetUserDefinedSlotName", 1).ok()).filter(|m| m.is_static && rt.method_params(m) == ["System.String"]);
        Ok(Self { game_id, slot, display_name })
    }

    /// The loaded save, if the game says which.
    ///
    /// # Safety
    /// Main thread only.
    pub unsafe fn read(&self, rt: &Runtime) -> Option<GameWorld> {
        let game_id = self.game_id.map(|(f, wide)| if wide { rt.static_value::<u64>(f) } else { u64::from(rt.static_value::<u32>(f)) }).filter(|&id| id != 0);
        let slot = self.slot.and_then(|f| read_string(rt.static_value::<*mut ManagedObject>(f))).filter(|s| !s.is_empty());
        let id = world_id(game_id, slot.as_deref())?;
        let name = slot.as_deref().and_then(|s| self.display_name(rt, s)).or(slot);
        Some(GameWorld { id, name, kind: WorldKind::SinglePlayer })
    }

    unsafe fn display_name(&self, rt: &Runtime, slot: &str) -> Option<String> {
        let m = self.display_name.as_ref()?;
        let mut args = [rt.new_string(slot) as *mut std::ffi::c_void];
        read_string(rt.invoke(m, std::ptr::null_mut(), &mut args).ok()?).map(|n| n.trim().to_owned()).filter(|n| !n.is_empty())
    }
}

/// A save's id: its playthrough's, which stays when it's saved to another slot, or else
/// the slot's.
fn world_id(game_id: Option<u64>, slot: Option<&str>) -> Option<String> {
    match (game_id, slot) {
        (Some(id), _) => Some(format!("game-{id}")),
        (None, Some(slot)) => Some(format!("slot-{slot}")),
        (None, None) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_save_is_known_by_its_playthrough_then_its_slot() {
        assert_eq!(world_id(Some(42), Some("sandbox3")).as_deref(), Some("game-42"));
        assert_eq!(world_id(None, Some("sandbox3")).as_deref(), Some("slot-sandbox3"));
        assert_eq!(world_id(None, None), None);
    }
}
