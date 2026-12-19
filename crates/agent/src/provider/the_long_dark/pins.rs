//! The player's pins on the game's own map, for the region they're in: `Panel_Map`, from
//! `InterfaceManager.IsPanelLoaded_Internal(Type)` / `GetPanel_Internal(Type)`; its
//! `AddMapElement(...)`, `RemoveMapElement(...)`, `MapElementExists(...)`,
//! `GetMapNameOfScene(scene)` and `m_MapElementData` (the elements saved per map, each a
//! `MapElementSaveData` with `m_LocationNameLocID`).
//!
//! The game saves its map's elements with the game. Ours are known by their location id,
//! which also says where the pin is, so ones left from another session can be taken off
//! again; nothing else on the map is touched.

use std::ffi::c_void;

use unity_runtime::{read_string, Class, Field, ListLayout, ManagedObject, Method, Runtime, Unity, Vector3};

use super::calls::{kinds, Arg, Call};

/// What starts the location id of every element the app puts on the game's map.
const OURS: &str = "GameMapsPin|";
/// The icon pins get on the game's map.
const SPRITE: &str = "icoMap_Generic";
/// What a pin without a name is called there.
const UNNAMED: &str = "Pin";
/// More than one region's map has.
const MAX_ELEMENTS: usize = 8192;
/// Said when the game's map isn't there yet: asked again later.
pub const NOT_READY: &str = "the game's map isn't ready";

pub struct GameMapPins {
    is_loaded: Method,
    get_panel: Method,
    /// `InterfaceManager.GetInstance()`, when the two above aren't static.
    interface: Option<Method>,
    panel_class: Class,
    add: Call,
    remove: Call,
    exists: Option<Call>,
    map_name: Option<Call>,
    /// `Panel_Map.m_MapElementData` and `MapElementSaveData.m_LocationNameLocID`.
    elements: Option<(Field, Field)>,
    layout: Option<ListLayout>,
    /// What this session put on the map: the map's name and the element's location id.
    added: Vec<(String, String)>,
}

/// A pin as the game's map will have it: where in the region's own coordinates, and named.
#[derive(Debug, Clone, PartialEq)]
pub struct RegionPin {
    pub name: String,
    pub position: Vector3,
}

fn add_args(map: *mut ManagedObject, id: *mut ManagedObject, sprite: *mut ManagedObject, at: Vector3, name: *mut ManagedObject) -> [Arg; 14] {
    [
        Arg::Text(map),
        Arg::Text(id),
        Arg::Text(sprite),
        Arg::Nothing, // bigSprite
        Arg::Flag(true), // nameIsKnown
        Arg::Point(at),
        Arg::Nothing, // isDetail
        Arg::Nothing, // isArea
        Arg::Nothing, // showDirectional
        Arg::Nothing, // directionalAngle
        Arg::Nothing, // areaZoneSize
        Arg::Text(name),
        Arg::Nothing, // worldPosIsMapPos
        Arg::Nothing, // optionalGuid
    ]
}

fn remove_args(map: *mut ManagedObject, id: *mut ManagedObject, at: Vector3) -> [Arg; 4] {
    [Arg::Text(map), Arg::Text(id), Arg::Point(at), Arg::Nothing]
}

fn exists_args(map: *mut ManagedObject, id: *mut ManagedObject, at: Vector3) -> [Arg; 3] {
    [Arg::Text(map), Arg::Text(id), Arg::Point(at)]
}

impl GameMapPins {
    pub fn resolve(rt: &Runtime) -> Result<Self, String> {
        let err = |e: unity_runtime::Error| e.to_string();
        let interface = rt.class("", "InterfaceManager").map_err(err)?;
        let panel_class = rt.class("", "Panel_Map").map_err(err)?;
        let typed = |name: &str| rt.method(interface, name, 1).ok().filter(|m| rt.method_params(m) == ["System.Type"]).ok_or(format!("InterfaceManager.{name}(Type) is missing"));
        let (is_loaded, get_panel) = (typed("IsPanelLoaded_Internal")?, typed("GetPanel_Internal")?);
        let null = std::ptr::null_mut();
        let at = Vector3::default();
        let elements = (|| {
            let saved = rt.class("", "MapElementSaveData").ok()?;
            Some((rt.field_of(panel_class, "m_MapElementData", "Dictionary").ok()?, rt.field_of(saved, "m_LocationNameLocID", "String").ok()?))
        })();
        Ok(Self {
            interface: (!is_loaded.is_static || !get_panel.is_static).then(|| rt.method(interface, "GetInstance", 0).ok().filter(|m| m.is_static)).flatten(),
            is_loaded,
            get_panel,
            panel_class,
            add: Call::checked(rt, panel_class, "AddMapElement", &kinds(&add_args(null, null, null, at, null)))?,
            remove: Call::checked(rt, panel_class, "RemoveMapElement", &kinds(&remove_args(null, null, at)))?,
            exists: Call::checked(rt, panel_class, "MapElementExists", &kinds(&exists_args(null, null, at))).ok(),
            map_name: Call::checked(rt, panel_class, "GetMapNameOfScene", &kinds(&[Arg::Text(null)])).ok(),
            elements,
            layout: None,
            added: Vec::new(),
        })
    }

    pub fn describe(&self) -> String {
        format!("exists check={} map names={} saved elements={}", self.exists.is_some(), self.map_name.is_some(), self.elements.is_some())
    }

    /// Brings the map of `region` (a scene name) in line with `pins`, all in that region.
    ///
    /// # Safety
    /// Main thread only.
    pub unsafe fn apply(&mut self, rt: &Runtime, unity: &Unity, region: &str, pins: &[RegionPin]) -> Result<(), String> {
        let panel = self.panel(rt, unity)?;
        let map = self.map_name(rt, panel, region);
        let wanted: Vec<(String, Vector3, &str)> = pins
            .iter()
            .map(|p| {
                let at = rounded(p.position);
                (location_id(at), at, if p.name.trim().is_empty() { UNNAMED } else { p.name.as_str() })
            })
            .collect();
        let mut present = self.ours_on_map(rt, panel, &map);
        for (m, id) in &self.added {
            if *m == map && !present.contains(id) {
                present.push(id.clone());
            }
        }

        let failed = |what: &str, e: unity_runtime::Error| format!("{what} on the game's map failed: {e}");
        let map_text = rt.new_string(&map);
        for id in present.iter().filter(|id| !wanted.iter().any(|(w, ..)| w == *id)) {
            let Some(at) = position_of(id) else { continue };
            self.remove.call(rt, panel, &remove_args(map_text, rt.new_string(id), at)).map_err(|e| failed("removing a pin", e))?;
        }
        let sprite = rt.new_string(SPRITE);
        for (id, at, name) in wanted.iter().filter(|(id, ..)| !present.contains(id)) {
            let id_text = rt.new_string(id);
            let there = self.exists.as_ref().is_some_and(|c| c.call(rt, panel, &exists_args(map_text, id_text, *at)).and_then(|b| rt.unbox::<bool>(b)).unwrap_or(false));
            if !there {
                self.add.call(rt, panel, &add_args(map_text, id_text, sprite, *at, rt.new_string(name))).map_err(|e| failed("adding a pin", e))?;
            }
        }
        self.added.retain(|(m, _)| *m != map);
        self.added.extend(wanted.into_iter().map(|(id, ..)| (map.clone(), id)));
        Ok(())
    }

    /// The game's map panel, if it's loaded: asking for one that isn't would load it.
    unsafe fn panel(&self, rt: &Runtime, unity: &Unity) -> Result<*mut ManagedObject, String> {
        let manager = match &self.interface {
            Some(get) => rt.invoke(get, std::ptr::null_mut(), &mut []).ok().filter(|m| unity.is_alive(*m)).ok_or(NOT_READY)?,
            None => std::ptr::null_mut(),
        };
        let on = |m: &Method| if m.is_static { std::ptr::null_mut() } else { manager };
        let ty = rt.type_object(self.panel_class);
        let mut args = [ty as *mut c_void];
        let loaded = rt.invoke(&self.is_loaded, on(&self.is_loaded), &mut args).and_then(|b| rt.unbox::<bool>(b)).unwrap_or(false);
        if !loaded {
            return Err(NOT_READY.into());
        }
        let panel = rt.invoke(&self.get_panel, on(&self.get_panel), &mut args).map_err(|e| e.to_string())?;
        let is_map = rt.class_of(panel).is_some_and(|c| rt.is_assignable(self.panel_class, c));
        if !unity.is_alive(panel) || !is_map {
            return Err(NOT_READY.into());
        }
        Ok(panel)
    }

    /// What the game calls the map of `scene`.
    unsafe fn map_name(&self, rt: &Runtime, panel: *mut ManagedObject, scene: &str) -> String {
        let named = self.map_name.as_ref().and_then(|c| {
            let on = if c.method.is_static { std::ptr::null_mut() } else { panel };
            read_string(c.call(rt, on, &[Arg::Text(rt.new_string(scene))]).ok()?)
        });
        named.filter(|n| !n.is_empty()).unwrap_or_else(|| scene.to_owned())
    }

    /// The location ids of the elements of ours the game has saved for `map`.
    unsafe fn ours_on_map(&mut self, rt: &Runtime, panel: *mut ManagedObject, map: &str) -> Vec<String> {
        let Some((data, id_field)) = self.elements else { return Vec::new() };
        let dict: *mut ManagedObject = if data.is_static { rt.static_value(data) } else { data.get(panel) };
        let Some(try_get) = rt.class_of(dict).and_then(|c| rt.method(c, "TryGetValue", 2).ok()) else { return Vec::new() };
        let mut list: *mut ManagedObject = std::ptr::null_mut();
        let mut args = [rt.new_string(map) as *mut c_void, &mut list as *mut *mut ManagedObject as *mut c_void];
        let found = rt.invoke(&try_get, dict, &mut args).and_then(|b| rt.unbox::<bool>(b)).unwrap_or(false);
        if !found || list.is_null() {
            return Vec::new();
        }
        let layout = match self.layout {
            Some(l) => l,
            None => match ListLayout::of(rt, list) {
                Ok(l) => *self.layout.insert(l),
                Err(_) => return Vec::new(),
            },
        };
        layout
            .elements(list, MAX_ELEMENTS)
            .into_iter()
            .filter(|e| !e.is_null())
            .filter_map(|e| read_string(id_field.get(e)))
            .filter(|id| id.starts_with(OURS))
            .collect()
    }
}

/// Where a pin goes, to a tenth of a meter: what's written in its id is where it is.
fn rounded(p: Vector3) -> Vector3 {
    let r = |v: f32| (v * 10.0).round() / 10.0;
    Vector3 { x: r(p.x), y: r(p.y), z: r(p.z) }
}

fn location_id(at: Vector3) -> String {
    format!("{OURS}{:.1}|{:.1}|{:.1}", at.x, at.y, at.z)
}

/// Where the pin with this location id is, if it's one of ours.
fn position_of(id: &str) -> Option<Vector3> {
    let mut parts = id.strip_prefix(OURS)?.split('|').map(str::parse::<f32>);
    let (x, y, z) = (parts.next()?.ok()?, parts.next()?.ok()?, parts.next()?.ok()?);
    parts.next().is_none().then_some(Vector3 { x, y, z })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pins_id_says_where_it_is() {
        let at = rounded(Vector3 { x: 12.345, y: -0.04, z: 1000.06 });
        let id = location_id(at);
        assert_eq!(id, "GameMapsPin|12.3|-0.0|1000.1");
        assert_eq!(position_of(&id), Some(at));
    }

    #[test]
    fn only_ids_of_ours_are_read_back() {
        assert_eq!(position_of("GAMEPLAY_CampOffice"), None);
        assert_eq!(position_of("GameMapsPin|1|2"), None);
        assert_eq!(position_of("GameMapsPin|1|2|3|4"), None);
        assert_eq!(position_of("GameMapsPin|a|2|3"), None);
    }
}
