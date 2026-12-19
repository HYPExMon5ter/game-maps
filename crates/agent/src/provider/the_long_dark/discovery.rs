//! Places the player has found, as the game's own map counts them: the `MapDetail`s in
//! `MapDetailManager.s_MapDetails` (the scene's map icons and labels) with `m_IsDiscovered`.
//!
//! A flag per detail, a few hundred in a region; positions only when what's discovered
//! changes.

use game_maps_protocol::Vec3;
use unity_runtime::{Field, ListLayout, ManagedObject, Runtime, Unity};

use crate::provider::{to_proto, MapFrame};

/// More than a region has.
const MAX_DETAILS: usize = 4096;

pub struct Discovery {
    details: Field,
    discovered: Field,
    layout: Option<ListLayout>,
    /// What the last read found: the details there were, the discovered ones by index,
    /// and the scene they were in.
    last: Option<(usize, Vec<usize>, usize)>,
}

impl Discovery {
    pub fn resolve(rt: &Runtime) -> Result<Self, String> {
        let manager = rt.class("", "MapDetailManager").map_err(|e| e.to_string())?;
        let detail = rt.class("", "MapDetail").map_err(|e| e.to_string())?;
        let details = rt.field(manager, "s_MapDetails").map_err(|e| e.to_string())?;
        if !details.is_static {
            return Err("MapDetailManager.s_MapDetails isn't static".into());
        }
        Ok(Self { details, discovered: rt.field_of(detail, "m_IsDiscovered", "Boolean").map_err(|e| e.to_string())?, layout: None, last: None })
    }

    /// Forget what was found, so the next read reports it again.
    pub fn forget(&mut self) {
        self.last = None;
    }

    /// The discovered places in scene `scene` on the map, if they changed since the last
    /// read; `frame` is where the scene is on the map.
    ///
    /// # Safety
    /// Main thread only.
    pub unsafe fn read(&mut self, rt: &Runtime, unity: &Unity, scene: usize, frame: MapFrame) -> Result<Option<Vec<Vec3>>, String> {
        let list: *mut ManagedObject = rt.static_value(self.details);
        if list.is_null() {
            return Ok(None);
        }
        let layout = match self.layout {
            Some(l) => l,
            None => *self.layout.insert(ListLayout::of(rt, list).map_err(|e| e.to_string())?),
        };
        let details = layout.elements(list, MAX_DETAILS);
        let discovered: Vec<usize> = details.iter().enumerate().filter(|(_, &d)| unity.is_alive(d) && self.discovered.get::<bool>(d)).map(|(i, _)| i).collect();
        if self.last.as_ref().is_some_and(|(count, found, of)| *count == details.len() && *found == discovered && *of == scene) {
            return Ok(None);
        }
        let places = discovered
            .iter()
            .filter_map(|&i| unity.component_transform(rt, details[i]).ok())
            .filter_map(|t| unity.position(rt, t).ok())
            .map(|p| frame.to_map(to_proto(p)))
            .filter(|p| p.is_finite())
            .collect();
        self.last = Some((details.len(), discovered, scene));
        Ok(Some(places))
    }
}
