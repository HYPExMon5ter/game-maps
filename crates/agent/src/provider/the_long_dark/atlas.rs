//! The map pack's atlas (`games/the-long-dark/atlas.json`, built in): where each of the
//! game's scenes is on the one map the app shows. Each region, transition zone and
//! interior has coordinates of its own; the atlas turns and moves each onto a spot of its
//! own (see `MapFrame`). The regions make one island: where each one's ground ends is its
//! outline. Interiors lie off the island, each in its rectangle.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use game_maps_protocol::Vec3;
use serde::Deserialize;

use crate::provider::MapFrame;

const ATLAS_JSON: &str = include_str!("../../../../../games/the-long-dark/atlas.json");

/// Parts the game loads on top of a scene, and names for them some builds use as the
/// active scene: they're on the map as the scene they belong to.
const PART_SUFFIXES: &[&str] =
    &["_SANDBOX", "_WILDLIFE", "_VFX", "_DLC01", "_DLC02", "_TrainTracks", "_Light", "_DARKWALKER", "_DEADMANWALKING"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// A region or transition zone: a map of its own in the game.
    Region,
    /// A building, cave or mine: a floor plan.
    Interior,
}

#[derive(Deserialize)]
struct AtlasFile {
    scenes: BTreeMap<String, SceneEntry>,
}

#[derive(Deserialize)]
struct SceneEntry {
    name: String,
    kind: Kind,
    #[serde(default)]
    region: Option<String>,
    offset: [f32; 2],
    #[serde(default)]
    rotation: f32,
    /// Metres a region is raised on the map, so that its ground meets its neighbours'.
    #[serde(default)]
    lift: f32,
    /// `[min east, min north, max east, max north]` on the map: the scene's area.
    #[serde(default)]
    bounds: Option<[f32; 4]>,
    /// `[east, north]` corners of a region's part of the island, within `bounds`.
    #[serde(default)]
    outline: Option<Vec<[f32; 2]>>,
}

/// A scene on the map.
#[derive(Debug, Clone)]
pub struct Scene {
    /// The scene's name as the game has it (`LakeRegion`).
    pub key: String,
    /// What the map calls it (`Mystery Lake`).
    pub name: String,
    pub kind: Kind,
    /// For an interior, the scene its door is in.
    pub region: Option<String>,
    pub frame: MapFrame,
    pub bounds: Option<[f32; 4]>,
    /// Where the scene's area ends inside `bounds`, if not at them.
    pub outline: Option<Vec<[f32; 2]>>,
}

impl Scene {
    fn contains(&self, p: Vec3) -> bool {
        let in_bounds = self.bounds.is_some_and(|[min_e, min_n, max_e, max_n]| (min_e..=max_e).contains(&p.x) && (min_n..=max_n).contains(&p.z));
        in_bounds && self.outline.as_deref().is_none_or(|outline| inside(outline, p.x, p.z))
    }
}

/// Whether (east, north) is inside a polygon, by the even-odd rule.
fn inside(polygon: &[[f32; 2]], east: f32, north: f32) -> bool {
    let mut hit = false;
    let mut j = polygon.len().wrapping_sub(1);
    for (i, &[x0, y0]) in polygon.iter().enumerate() {
        let [x1, y1] = polygon[j];
        if (y0 > north) != (y1 > north) && east < x0 + (north - y0) * (x1 - x0) / (y1 - y0) {
            hit = !hit;
        }
        j = i;
    }
    hit
}

#[derive(Debug)]
pub struct Atlas {
    scenes: Vec<Scene>,
}

/// The atlas built into the agent, read once.
pub fn embedded() -> &'static Result<Atlas, String> {
    static ATLAS: OnceLock<Result<Atlas, String>> = OnceLock::new();
    ATLAS.get_or_init(|| Atlas::parse(ATLAS_JSON))
}

impl Atlas {
    pub fn parse(json: &str) -> Result<Self, String> {
        let file: AtlasFile = serde_json::from_str(json).map_err(|e| format!("the atlas can't be read: {e}"))?;
        let scenes = file
            .scenes
            .into_iter()
            .map(|(key, e)| Scene {
                key,
                name: e.name,
                kind: e.kind,
                region: e.region,
                frame: MapFrame::new(e.rotation, e.offset).lifted(e.lift),
                bounds: e.bounds,
                outline: e.outline.filter(|o| o.len() >= 3),
            })
            .collect();
        Ok(Self { scenes })
    }

    pub fn len(&self) -> usize {
        self.scenes.len()
    }

    /// Whether the atlas says where each scene's area ends: without that, a spot on the map
    /// can only be taken to be in the scene the player is in.
    pub fn has_bounds(&self) -> bool {
        self.scenes.iter().all(|s| s.bounds.is_some())
    }

    pub fn get(&self, index: usize) -> &Scene {
        &self.scenes[index]
    }

    /// The scene the game calls `active`, by its index: the game compares scene names
    /// without minding case, and some of its names are a scene's part.
    pub fn find(&self, active: &str) -> Option<usize> {
        let by_key = |name: &str| self.scenes.iter().position(|s| s.key.eq_ignore_ascii_case(name));
        by_key(active).or_else(|| {
            let base = PART_SUFFIXES.iter().find_map(|suffix| strip_suffix_ignore_case(active, suffix))?;
            by_key(base)
        })
    }

    /// The scene whose area has `p` in it, `preferred` first (the one the player is in).
    pub fn containing(&self, p: Vec3, preferred: Option<usize>) -> Option<usize> {
        if preferred.is_some_and(|i| self.scenes[i].contains(p)) {
            return preferred;
        }
        self.scenes.iter().position(|s| s.contains(p))
    }

    /// The region `index` is in: itself for a region, the one its door is in for an interior.
    pub fn region_of(&self, index: usize) -> Option<usize> {
        let scene = &self.scenes[index];
        match scene.kind {
            Kind::Region => Some(index),
            Kind::Interior => self.find(scene.region.as_deref()?).filter(|&i| self.scenes[i].kind == Kind::Region),
        }
    }
}

fn strip_suffix_ignore_case<'a>(name: &'a str, suffix: &str) -> Option<&'a str> {
    let cut = name.len().checked_sub(suffix.len())?;
    (name.is_char_boundary(cut) && name[cut..].eq_ignore_ascii_case(suffix)).then(|| &name[..cut])
}

/// A scene name as the game might write it another time: without parts, and in one case.
pub fn same_scene(a: &str, b: &str) -> bool {
    let base = |n: &'_ str| -> String {
        let n = PART_SUFFIXES.iter().find_map(|s| strip_suffix_ignore_case(n, s)).unwrap_or(n);
        n.to_ascii_lowercase()
    };
    base(a) == base(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    const JSON: &str = r#"{
        "scenes": {
            "LakeRegion": { "name": "Mystery Lake", "kind": "region", "offset": [0, 0], "rotation": 0, "bounds": [-1000, -1000, 1000, 1000] },
            "TracksRegion": { "name": "Broken Railroad", "kind": "region", "offset": [4000, 0], "rotation": -90, "lift": -20, "bounds": [3000, -1000, 5000, 1000] },
            "CampOffice": { "name": "Camp Office", "kind": "interior", "region": "LakeRegion", "offset": [100, -1500], "rotation": 0, "bounds": [80, -1520, 120, -1480] },
            "LostCabin": { "name": "Lost cabin", "kind": "interior", "offset": [0, -3000], "rotation": 0 }
        }
    }"#;

    fn near(a: Vec3, b: Vec3) -> bool {
        a.distance_sq(b) < 1e-4
    }

    #[test]
    fn scenes_are_found_by_the_names_the_game_uses() {
        let atlas = Atlas::parse(JSON).unwrap();
        assert_eq!(atlas.len(), 4);
        let lake = atlas.find("LakeRegion").unwrap();
        assert_eq!(atlas.get(lake).name, "Mystery Lake");
        assert_eq!(atlas.find("lakeregion"), Some(lake));
        assert_eq!(atlas.find("LakeRegion_SANDBOX"), Some(lake));
        // The DLCs' parts: Iron Road's tracks and its door to Cauldron Island.
        let tracks = atlas.find("TracksRegion").unwrap();
        assert_eq!(atlas.find("TracksRegion_TrainTracks"), Some(tracks));
        assert_eq!(atlas.find("tracksregion_dlc02"), Some(tracks));
        assert_eq!(atlas.find("MainMenu"), None);
        assert_eq!(atlas.find("Episode3"), None);
        assert!(same_scene("CampOffice", "campoffice_SANDBOX"));
        assert!(!same_scene("CampOffice", "LakeRegion"));
    }

    #[test]
    fn positions_go_onto_the_map_and_back() {
        let atlas = Atlas::parse(JSON).unwrap();
        let tracks = atlas.get(atlas.find("TracksRegion").unwrap());
        // Turned a quarter clockwise: the scene's north is east on the map; and 20 m down.
        let on_map = tracks.frame.to_map(Vec3::new(0.0, 12.0, 100.0));
        assert!(near(on_map, Vec3::new(4100.0, -8.0, 0.0)));
        assert!(near(tracks.frame.direction_to_map(Vec3::new(0.0, 0.0, 1.0)), Vec3::new(1.0, 0.0, 0.0)));
        assert!(near(tracks.frame.to_world(on_map), Vec3::new(0.0, 12.0, 100.0)));
        let office = atlas.get(atlas.find("CampOffice").unwrap());
        assert!(near(office.frame.to_map(Vec3::new(3.0, 1.0, -2.0)), Vec3::new(103.0, 1.0, -1502.0)));
    }

    #[test]
    fn a_spot_on_the_map_is_in_the_scene_whose_area_has_it() {
        let atlas = Atlas::parse(JSON).unwrap();
        let (lake, tracks, office) = (atlas.find("LakeRegion").unwrap(), atlas.find("TracksRegion").unwrap(), atlas.find("CampOffice").unwrap());
        assert_eq!(atlas.containing(Vec3::new(4100.0, 0.0, 0.0), Some(lake)), Some(tracks));
        assert_eq!(atlas.containing(Vec3::new(100.0, 0.0, -1500.0), None), Some(office));
        assert_eq!(atlas.containing(Vec3::new(0.0, 0.0, 0.0), Some(tracks)), Some(lake));
        assert_eq!(atlas.containing(Vec3::new(9000.0, 0.0, 9000.0), Some(lake)), None);
        // Without bounds, a scene has no area to be in.
        assert!(!atlas.has_bounds());
        assert_eq!(atlas.containing(Vec3::new(0.0, 0.0, -3000.0), None), None);
    }

    #[test]
    fn a_region_with_an_outline_has_only_what_is_inside_it() {
        // Two regions whose rectangles overlap, split along a diagonal.
        let json = r#"{
            "scenes": {
                "A": { "name": "A", "kind": "region", "offset": [0, 0], "bounds": [0, 0, 100, 100], "outline": [[0, 0], [100, 0], [0, 100]] },
                "B": { "name": "B", "kind": "region", "offset": [0, 0], "bounds": [0, 0, 100, 100], "outline": [[100, 0], [100, 100], [0, 100]] }
            }
        }"#;
        let atlas = Atlas::parse(json).unwrap();
        let (a, b) = (atlas.find("A").unwrap(), atlas.find("B").unwrap());
        assert_eq!(atlas.containing(Vec3::new(10.0, 0.0, 10.0), Some(b)), Some(a));
        assert_eq!(atlas.containing(Vec3::new(90.0, 0.0, 90.0), Some(a)), Some(b));
        assert_eq!(atlas.containing(Vec3::new(30.0, 0.0, 60.0), None), Some(a));
        assert_eq!(atlas.containing(Vec3::new(150.0, 0.0, 50.0), None), None);
    }

    #[test]
    fn interiors_belong_to_the_region_their_door_is_in() {
        let atlas = Atlas::parse(JSON).unwrap();
        let (lake, office, cabin) = (atlas.find("LakeRegion").unwrap(), atlas.find("CampOffice").unwrap(), atlas.find("LostCabin").unwrap());
        assert_eq!(atlas.region_of(office), Some(lake));
        assert_eq!(atlas.region_of(lake), Some(lake));
        assert_eq!(atlas.region_of(cabin), None);
    }

    #[test]
    fn a_broken_atlas_says_why() {
        assert!(Atlas::parse("{}").unwrap_err().contains("atlas"));
        assert!(Atlas::parse(r#"{"scenes": {"A": {"name": "A", "kind": "castle", "offset": [0, 0]}}}"#).is_err());
    }

    #[test]
    fn the_built_in_atlas_reads() {
        let atlas = embedded().as_ref().unwrap();
        assert!(atlas.len() > 0);
    }

    /// Doors where the game has them (each in its scene's own coordinates, from the world
    /// export), put on the map by the agent's atlas: they land where the map pack's pin for
    /// the door is, on their own region's part of the island, which is what the map draws
    /// there. Both come from `games/the-long-dark`, so a new layout is checked as it's made.
    #[test]
    fn the_agent_puts_doors_where_the_map_draws_them() {
        const PINS_JSON: &str = include_str!("../../../../../games/the-long-dark/pins.json");
        #[derive(Deserialize)]
        struct Pins {
            pins: Vec<Pin>,
        }
        #[derive(Deserialize)]
        struct Pin {
            id: String,
            position: Vec3,
        }
        let pins: Pins = serde_json::from_str(PINS_JSON).unwrap();
        let atlas = embedded().as_ref().unwrap();
        let doors = [
            ("LakeRegion", "building:LakeRegion:camp-office", Vec3::new(1019.27, 27.56, 443.68)),
            ("RuralRegion", "building:RuralRegion:", Vec3::new(1444.79, 49.93, 1031.18)),
            ("CoastalRegion", "building:CoastalRegion:", Vec3::new(761.75, 25.23, 647.06)),
            ("WhalingStationRegion", "building:WhalingStationRegion:", Vec3::new(1020.1, 23.72, 1271.33)),
            ("AshCanyonRegion", "building:AshCanyonRegion:", Vec3::new(57.17, 73.45, 178.98)),
        ];
        for (key, pin, local) in doors {
            let scene = atlas.find(key).unwrap();
            let on_map = atlas.get(scene).frame.to_map(local);
            let at = format!("@{},{}", local.x.round(), local.z.round());
            let drawn = pins.pins.iter().find(|p| p.id.starts_with(pin) && p.id.ends_with(&at)).unwrap_or_else(|| panic!("no pin {pin}…{at}"));
            assert!(on_map.distance_sq(drawn.position) < 0.05, "{key}: {on_map:?} is not the pin's {:?}", drawn.position);
            assert_eq!(atlas.containing(on_map, None), Some(scene), "{key}'s door isn't on its part of the island");
            assert_eq!(atlas.containing(on_map, atlas.find("LakeRegion")), Some(scene));
        }
    }
}
