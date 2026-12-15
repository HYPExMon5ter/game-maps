//! Reads what the map generator needs out of Enshrouded's archive, with Brabb3l's
//! kfc-parser: the archive's resources are decoded by the reflection data the game's
//! executable carries, so nothing here depends on byte offsets.
//!
//! `export` writes a data folder for `tools/mapgen/enshrouded.py` and `tools/pins/enshrouded.py`:
//!
//! - `map/`: the game's own map textures: `base_height.png` (16-bit, the whole world),
//!   `detail_<x>_<y>.png` (8-bit height detail per 1024 m tile), `fog_<x>_<y>.png` (the
//!   shroud's zones), the colour ramps the game's map shader uses, and `biome.png`.
//! - `icons/<name>.png`: the map's marker icons.
//! - `world.json`: marker types, the templates that carry a map marker, where the world
//!   scene places every template, and the names of all of it in English.
//!
//! `types` and `dump <type> [limit]` list and print resources, for finding names after a
//! game update.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::str::FromStr;

use anyhow::{bail, Context, Result};
use kfc::container::{KFCCursor, KFCReader};
use kfc::content::image::PixelFormat;
use kfc::guid::{ContentHash, Guid};
use kfc::reflection::{LookupKey, TypeRegistry};
use kfc::resource::value::{ConversionOptions, Value};
use serde_json::{json, Map as JsonMap, Value as Json};

/// The map resource's textures are named like this; the world map's `UiMapResource`
/// shares their GUID.
const MAP_TEXTURE_PREFIX: &str = "_map_shader_parameters_";

struct Game {
    types: TypeRegistry,
    archive: KFCCursor<KFCReader>,
}

/// A decoded resource and its id (`guid:part`).
struct Resource {
    guid: String,
    part: u32,
    value: Value,
}

fn get<'a>(v: &'a Value, path: &[&str]) -> Option<&'a Value> {
    let mut v = v;
    for key in path {
        v = v.as_struct()?.get(*key)?;
    }
    Some(v)
}

fn get_u64(v: &Value, path: &[&str]) -> Option<u64> {
    get(v, path)?.as_u64()
}

fn get_str<'a>(v: &'a Value, path: &[&str]) -> Option<&'a str> {
    get(v, path)?.as_string().map(String::as_str)
}

fn to_json(v: &Value) -> Json {
    serde_json::to_value(v).unwrap_or(Json::Null)
}

/// FNV-1a over a GUID's bytes: how the game turns a GUID into the 32-bit ids its
/// registries and text tables are keyed by.
fn guid_hash(guid: &str) -> Option<u32> {
    Guid::from_str(guid).ok().map(|g| g.hash32())
}

impl Game {
    fn open(dir: &Path) -> Result<Self> {
        let types = TypeRegistry::load_from_executable(dir.join("enshrouded.exe")).context("reading the executable's reflection")?;
        let archive = KFCReader::new(dir, "enshrouded").context("opening the archive")?.into_cursor()?;
        Ok(Self { types, archive })
    }

    fn type_name(&self, hash: u32) -> String {
        self.types.get_by_hash(LookupKey::Qualified(hash)).map(|t| t.qualified_name.clone()).unwrap_or_else(|| format!("{hash:08x}"))
    }

    /// Every resource of type `name`. `readable` names enums and variant types and writes
    /// GUIDs as strings; otherwise enums are numbers.
    fn resources(&mut self, name: &str, readable: bool) -> Result<Vec<Resource>> {
        self.resources_where(name, readable, |_| true)
    }

    fn resources_where(&mut self, name: &str, readable: bool, keep: impl Fn(&kfc::guid::ResourceId) -> bool) -> Result<Vec<Resource>> {
        let options = if readable { ConversionOptions::HUMAN_READABLE } else { ConversionOptions::COMPACT };
        let ty = self.types.get_by_name(LookupKey::Qualified(name)).with_context(|| format!("the game has no type {name}"))?.clone();
        let mut ids: Vec<_> = self.archive.file().resources_by_type(ty.qualified_hash).copied().filter(|id| keep(id)).collect();
        ids.sort();
        let mut out = Vec::new();
        let mut buf = Vec::new();
        for id in ids {
            buf.clear();
            if !self.archive.read_resource_into(&id, &mut buf)? {
                continue;
            }
            let value = Value::from_bytes_with_options(&self.types, &ty, &buf, options.clone()).with_context(|| format!("decoding {id}"))?;
            out.push(Resource { guid: id.guid().to_string(), part: id.part_index(), value });
        }
        Ok(out)
    }

    /// The pixels of a `UiTextureResource` read without `readable`: 16-bit grey for
    /// `R16_unorm`, RGBA for the rest.
    fn texture(&mut self, tex: &Value) -> Result<image::DynamicImage> {
        let n = |name: &str| get_u64(tex, &["data", "hash", name]).map(|v| v as u32).with_context(|| format!("texture without data.hash.{name}"));
        let content = ContentHash::new(n("size")?, n("hash0")?, n("hash1")?, n("hash2")?);
        let w = get_u64(tex, &["size", "x"]).context("texture without a width")? as usize;
        let h = get_u64(tex, &["size", "y"]).context("texture without a height")? as usize;
        let format = get_u64(tex, &["format"]).context("texture without a format")?;
        let data = self.archive.read_content(&content)?.context("texture data missing from the archive")?;
        // Values of the game's `keen::PixelFormat`, which follows Vulkan's `VkFormat` order.
        let format = match format {
            70 => {
                let px: Vec<u16> = data.chunks_exact(2).take(w * h).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                let img = image::ImageBuffer::<image::Luma<u16>, _>::from_raw(w as u32, h as u32, px).context("short R16 data")?;
                return Ok(image::DynamicImage::ImageLuma16(img));
            }
            37 => PixelFormat::R8G8B8A8_unorm,
            137 => PixelFormat::BC3_unorm_block,
            139 => PixelFormat::BC4_unorm_block,
            141 => PixelFormat::BC5_unorm_block,
            145 => PixelFormat::BC7_unorm_block,
            other => bail!("pixel format {other} not handled"),
        };
        let mut rgba = vec![0u8; w * h * 4];
        kfc::content::image::decode(format, w, h, &data, &mut rgba)?;
        let img = image::RgbaImage::from_raw(w as u32, h as u32, rgba).context("decoded size")?;
        Ok(image::DynamicImage::ImageRgba8(img))
    }

    /// One language's text by tag id (the FNV-1a hash of the tag's GUID).
    fn texts(&mut self, language: &str) -> Result<HashMap<u32, String>> {
        let collection = self.resources("keen::LocaTagCollectionResource", true)?;
        let collection = collection.first().context("no text collection")?;
        let translation = get(&collection.value, &["languages"])
            .and_then(Value::as_array)
            .and_then(|langs| langs.iter().find(|l| get_str(l, &["language"]) == Some(language)))
            .with_context(|| format!("no texts for {language}"))?;
        let n = |name: &str| get_u64(translation, &["data", "hash", name]).map(|v| v as u32).with_context(|| format!("no data.hash.{name}"));
        let content = ContentHash::new(n("size")?, n("hash0")?, n("hash1")?, n("hash2")?);
        let data = self.archive.read_content(&content)?.with_context(|| format!("{language} texts missing from the archive"))?;
        let ty = self.types.get_by_name(LookupKey::Qualified("keen::LocaTagCollectionResourceData")).context("no text table type")?.clone();
        let table = Value::from_bytes(&self.types, &ty, &data)?;
        let mut out = HashMap::new();
        for tag in get(&table, &["tags"]).and_then(Value::as_array).context("text table without tags")? {
            if let (Some(id), Some(text)) = (get_u64(tag, &["id", "value"]), get_str(tag, &["text"])) {
                out.insert(id as u32, text.to_owned());
            }
        }
        Ok(out)
    }
}

/// A position in a scene chunk: whole metres in the high half, the fraction in the low one.
fn position(transform: &Value) -> Option<[f64; 3]> {
    let axis = |a: &str| Some(get_u64(transform, &[&format!("position{a}1")])? as f64 + get_u64(transform, &[&format!("position{a}0")])? as f64 / 65536.0);
    Some([axis("X")?, axis("Y")?, axis("Z")?])
}

fn save_png(img: &image::DynamicImage, path: &Path) -> Result<()> {
    img.save(path).with_context(|| format!("writing {}", path.display()))
}

fn export(game: &mut Game, out: &Path) -> Result<()> {
    let map_dir = out.join("map");
    let icon_dir = out.join("icons");
    std::fs::create_dir_all(&map_dir)?;
    std::fs::create_dir_all(&icon_dir)?;
    let texts = game.texts("En_Us")?;
    let text = |guid: Option<&str>| guid.and_then(guid_hash).and_then(|h| texts.get(&h)).cloned();

    // The map: the UI map resource says how many tiles; its textures share its GUID.
    let ui_map = game.resources("keen::UiMapResource", false)?;
    let ui_map = ui_map.first().context("no UI map resource")?;
    let tiles = (get_u64(&ui_map.value, &["tileCount", "x"]).unwrap_or(0), get_u64(&ui_map.value, &["tileCount", "y"]).unwrap_or(0));
    let map_guid = ui_map.guid.clone();
    let textures = game.resources("keen::UiTextureResource", false)?;
    let mut by_image: HashMap<String, Vec<&Resource>> = HashMap::new();
    for t in &textures {
        by_image.entry(t.guid.clone()).or_default().push(t);
    }
    let mut map_files = JsonMap::new();
    for t in textures.iter().filter(|t| t.guid == map_guid) {
        let name = get_str(&t.value, &["debugName"]).unwrap_or_default().to_owned();
        let file = if let Some(rest) = name.strip_prefix(MAP_TEXTURE_PREFIX) {
            match rest {
                "baseHeight" => "base_height.png".to_owned(),
                "baseGradient" => "base_gradient.png".to_owned(),
                "isolineGradient" => "isoline_gradient.png".to_owned(),
                _ => continue,
            }
        } else if let Some(xy) = name.strip_prefix("DetailHeight(").and_then(|s| s.strip_suffix(')')) {
            format!("detail_{}.png", xy.replace(',', "_"))
        } else if let Some(xy) = name.strip_prefix("FogZone(").and_then(|s| s.strip_suffix(')')) {
            format!("fog_{}.png", xy.replace(',', "_"))
        } else {
            continue;
        };
        let mut img = game.texture(&t.value)?;
        // Single-channel tiles keep only their channel.
        if file.starts_with("detail_") {
            img = image::DynamicImage::ImageLuma8(image::GrayImage::from_fn(img.width(), img.height(), |x, y| image::Luma([img.as_rgba8().map_or(0, |i| i.get_pixel(x, y)[0])])));
        }
        save_png(&img, &map_dir.join(&file))?;
        // The heights also as raw little-endian u16, for tools without an image library.
        if let image::DynamicImage::ImageLuma16(heights) = &img {
            let raw: Vec<u8> = heights.as_raw().iter().flat_map(|h| h.to_le_bytes()).collect();
            std::fs::write(map_dir.join("base_height.bin"), raw)?;
        }
        map_files.insert(name, Json::String(file));
    }

    // The world scene: the one with the most entity chunks.
    let scenes = game.resources("keen::SceneResource", true)?;
    let scene = scenes
        .iter()
        .max_by_key(|s| get_u64(&s.value, &["entityChunkCount", "x"]).unwrap_or(0) * get_u64(&s.value, &["entityChunkCount", "y"]).unwrap_or(0))
        .context("no scene")?;
    let scene_guid = scene.guid.clone();
    let chunk_count = [get_u64(&scene.value, &["entityChunkCount", "x"]).unwrap_or(0), get_u64(&scene.value, &["entityChunkCount", "y"]).unwrap_or(0)];
    let bounds = get(&scene.value, &["resetPlayersOutOfBounds"]).map(to_json).unwrap_or(Json::Null);

    // Its biome map, by its scene's GUID.
    let biome = game.resources("keen::BiomeMapResource", false)?.into_iter().find(|b| b.guid == scene_guid).context("no biome map for the world scene")?;
    let biome_size = [get_u64(&biome.value, &["worldSize", "x"]).unwrap_or(0) as u32, get_u64(&biome.value, &["worldSize", "y"]).unwrap_or(0) as u32];
    let cells: Vec<u8> = get(&biome.value, &["biomeMap"]).and_then(Value::as_array).context("no biome cells")?.iter().map(|v| v.as_u64().unwrap_or(0) as u8).collect();
    let biome_img = image::GrayImage::from_raw(biome_size[0], biome_size[1], cells).context("biome map size")?;
    save_png(&image::DynamicImage::ImageLuma8(biome_img), &map_dir.join("biome.png"))?;
    let biome_frame = json!({
        "origin": [get_u64(&biome.value, &["worldOrigin", "x"]), get_u64(&biome.value, &["worldOrigin", "y"])],
        "size": biome_size,
        "cell": get(&biome.value, &["mapScale"]).map(to_json),
    });

    // Where there's water: each water chunk has a bit per tile that holds any.
    let water_world = game.resources("keen::WaterWorldResource", false)?.into_iter().find(|w| w.guid == scene_guid).context("no water world for the world scene")?;
    let water_chunks = [get_u64(&water_world.value, &["tileCount", "x"]).unwrap_or(0) as u32, get_u64(&water_world.value, &["tileCount", "y"]).unwrap_or(0) as u32];
    let water = game.resources_where("keen::WaterChunkResource", false, |id| id.guid().to_string() == scene_guid)?;
    let mut tiles_per_chunk = 0u32;
    let mut water_cells: HashMap<u32, Vec<u64>> = HashMap::new();
    for chunk in &water {
        let mask: Vec<u64> = get(&chunk.value, &["waterTileNotEmptyMask"]).and_then(Value::as_array).unwrap_or_default().iter().filter_map(Value::as_u64).collect();
        tiles_per_chunk = tiles_per_chunk.max(((mask.len() * 64) as f64).sqrt() as u32);
        water_cells.insert(chunk.part, mask);
    }
    let side = water_chunks[0] * tiles_per_chunk;
    let mut water_img = image::GrayImage::new(side, water_chunks[1] * tiles_per_chunk);
    for (part, mask) in &water_cells {
        let (cx, cz) = (part % water_chunks[0], part / water_chunks[0]);
        for bit in 0..(tiles_per_chunk * tiles_per_chunk) {
            if mask.get((bit / 64) as usize).is_some_and(|w| w >> (bit % 64) & 1 == 1) {
                let (tx, tz) = (bit % tiles_per_chunk, bit / tiles_per_chunk);
                water_img.put_pixel(cx * tiles_per_chunk + tx, cz * tiles_per_chunk + tz, image::Luma([255]));
            }
        }
    }
    save_png(&image::DynamicImage::ImageLuma8(water_img), &map_dir.join("water.png"))?;
    let water_frame = json!({ "chunks": water_chunks, "tilesPerChunk": tiles_per_chunk });

    // Marker types, with their icons.
    let registry = game.resources("keen::MapMarkerRegistryResource", true)?;
    let registry = registry.first().context("no map marker registry")?;
    let keys = get(&registry.value, &["mapMarkers", "keys"]).and_then(Value::as_array).context("marker registry without keys")?;
    let values = get(&registry.value, &["mapMarkers", "values"]).and_then(Value::as_array).context("marker registry without values")?;
    let mut icon_names = HashSet::new();
    let mut marker_types = Vec::new();
    for (key, value) in keys.iter().zip(values) {
        let mut icons = JsonMap::new();
        for field in ["icon", "mutedIcon"] {
            let Some(image) = get_str(value, &[field, "image"]) else { continue };
            let Some(tex) = by_image.get(image).and_then(|t| t.first()) else { continue };
            let name = get_str(&tex.value, &["debugName"]).unwrap_or(image).to_owned();
            if icon_names.insert(name.clone()) {
                save_png(&game.texture(&tex.value)?, &icon_dir.join(format!("{name}.png")))?;
            }
            icons.insert(field.to_owned(), Json::String(name));
        }
        let mut entry = to_json(value);
        if let Json::Object(o) = &mut entry {
            o.insert("id".into(), json!(get_u64(key, &["value"])));
            o.insert("name".into(), json!(text(get_str(value, &["typeName"]))));
            o.insert("icons".into(), Json::Object(icons));
            o.remove("icon");
            o.remove("mutedIcon");
        }
        marker_types.push(entry);
    }

    // Native quest reward illustrations are more specific than the shared loot marker.
    for (name, asset) in [
        ("gold-chest", "quest_reward_icon_chest_gold_icon"),
        ("silver-chest", "quest_reward_icon_chest_silver_icon"),
        ("shroud-root", "quest_reward_icon_shroud_root_icon"),
    ] {
        if let Some(tex) = textures.iter().find(|t| get_str(&t.value, &["debugName"]) == Some(asset)) {
            save_png(&game.texture(&tex.value)?, &icon_dir.join(format!("item-{name}.png")))?;
        }
    }

    // Icons baked from a model have no explicit image GUID. Their texture names
    // use the exact ItemInfo key, including the number of each collection piece.
    let by_name: HashMap<_, _> = textures.iter().filter_map(|t| get_str(&t.value, &["debugName"]).map(|s| (s, t))).collect();
    let mut item_images = HashMap::new();
    let mut item_names: HashMap<u64, String> = HashMap::new();
    for item in game.resources("keen::ItemInfo", true)? {
        if let (Some(id), Some(name)) = (get_u64(&item.value, &["itemId", "value"]), text(get_str(&item.value, &["name"]))) {
            item_names.insert(id, name);
            let texture = get_str(&item.value, &["iconImage"])
                .and_then(|guid| by_image.get(guid)?.first().copied())
                .or_else(|| {
                    let key = get_str(&item.value, &["debugName"])?;
                    by_name.get(format!("{key}_icon").as_str()).copied()
                });
            if let Some(tex) = texture {
                item_images.insert(id, tex);
            }
        }
    }

    // Templates: names for all, the map marker of those with one, and what can be picked up
    // from those that are a pickup.
    let templates = game.resources("keen::ecs::TemplateResource", true)?;
    let mut template_names = JsonMap::new();
    let mut marked = JsonMap::new();
    let mut pickups = JsonMap::new();
    let mut pickup_icons = JsonMap::new();
    for t in &templates {
        let name = get_str(&t.value, &["name"]).unwrap_or_default();
        template_names.insert(t.guid.clone(), json!(name));
        let components = get(&t.value, &["components"]).and_then(Value::as_array).unwrap_or_default();
        let component = |ty: &str| components.iter().find(|c| get_str(c, &["$type"]) == Some(ty)).and_then(|c| get(c, &["$value"]));
        if let Some(id) = component("keen::ecs::RuntimePickupItem").and_then(|p| get_u64(p, &["data", "itemId", "value"])) {
            if let Some(item) = item_names.get(&id) {
                pickups.insert(t.guid.clone(), json!(item));
            }
            if name.starts_with("LootPickup_Collections_") {
                if let Some(tex) = item_images.get(&id) {
                    let label = get_str(&tex.value, &["debugName"])
                        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
                        .unwrap_or(&tex.guid);
                    let icon = format!("item-{label}");
                    if icon_names.insert(icon.clone()) {
                        save_png(&game.texture(&tex.value)?, &icon_dir.join(format!("{icon}.png")))?;
                    }
                    pickup_icons.insert(t.guid.clone(), Json::String(icon));
                }
            }
        }
        if let Some(marker) = component("keen::ecs::MapMarker") {
            let label = get_str(marker, &["markerId"]);
            marked.insert(
                t.guid.clone(),
                json!({
                    "name": name,
                    "label": text(label),
                    "markerType": get_str(marker, &["markerType"]).and_then(guid_hash),
                    "dungeonId": get_u64(marker, &["dungeonId", "value"]),
                    "inBigDungeon": get(marker, &["isInBigDungeon"]).and_then(Value::as_bool),
                    "location": component("keen::ecs::Location").map(to_json),
                    "text": component("keen::ecs::LocaTagComponent").and_then(|c| get_str(c, &["locaTag"])).and_then(|g| text(Some(g))),
                }),
            );
        }
    }

    // Every entity the world scene places, grouped by template.
    let chunks = game.resources_where("keen::SceneEntityChunkResource", true, |id| id.guid().to_string() == scene_guid)?;
    let mut placed: BTreeMap<String, Vec<[f64; 3]>> = BTreeMap::new();
    for chunk in &chunks {
        let templates: Vec<&str> = get(&chunk.value, &["templates"]).and_then(Value::as_array).map(|a| a.iter().filter_map(|t| t.as_string().map(String::as_str)).collect()).unwrap_or_default();
        for entity in get(&chunk.value, &["entities"]).and_then(Value::as_array).unwrap_or_default() {
            let Some(template) = get_u64(entity, &["templateIndex"]).and_then(|i| templates.get(i as usize)) else { continue };
            let Some(at) = get(entity, &["transform"]).and_then(position) else { continue };
            placed.entry((*template).to_owned()).or_default().push(at.map(|v| (v * 100.0).round() / 100.0));
        }
    }

    let summary = format!("{} marker types, {} marker templates, {} placed templates in {} chunks", marker_types.len(), marked.len(), placed.len(), chunks.len());
    let world = json!({
        "gameVersion": game.archive.file().game_version(),
        "scene": scene_guid,
        "entityChunks": chunk_count,
        "bounds": bounds,
        "mapTiles": [tiles.0, tiles.1],
        "mapTextures": map_files,
        "biomeMap": biome_frame,
        "water": water_frame,
        "markerTypes": marker_types,
        "markerTemplates": marked,
        "templateNames": template_names,
        "pickups": pickups,
        "pickupIcons": pickup_icons,
        "placements": placed,
    });
    std::fs::write(out.join("world.json"), serde_json::to_string(&world)?)?;
    eprintln!("{summary}");
    Ok(())
}

/// Positional arguments: everything that isn't a `--flag` or its value.
fn positional(args: &[String]) -> Vec<&str> {
    let mut out = Vec::new();
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if a.starts_with("--") {
            it.next();
        } else {
            out.push(a.as_str());
        }
    }
    out
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let flag = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).map(PathBuf::from);
    let Some(dir) = flag("--game") else { bail!("usage: enshrouded-extract --game <game folder> (export --out <dir> | types | texts [language] | dump <type> [limit])") };
    let mut game = Game::open(&dir)?;
    match positional(&args).as_slice() {
        ["export"] => export(&mut game, &flag("--out").context("export needs --out <dir>")?)?,
        ["types"] => {
            let mut counts: BTreeMap<String, usize> = BTreeMap::new();
            for id in game.archive.file().resources().keys() {
                *counts.entry(game.type_name(id.type_hash())).or_default() += 1;
            }
            for (name, n) in counts {
                println!("{n:8} {name}");
            }
        }
        ["texts", rest @ ..] if rest.len() <= 1 => {
            let language = rest.first().copied().unwrap_or("En_Us");
            let mut texts: Vec<(u32, String)> = game.texts(language)?.into_iter().collect();
            texts.sort();
            for (id, text) in texts {
                println!("{id:08x}\t{}", text.replace('\n', "\\n"));
            }
        }
        ["dump", name, rest @ ..] => {
            let limit: usize = rest.first().map(|s| s.parse()).transpose()?.unwrap_or(usize::MAX);
            let shown: BTreeMap<String, Json> = game.resources(name, true)?.into_iter().take(limit).map(|r| (format!("{}:{}", r.guid, r.part), to_json(&r.value))).collect();
            println!("{}", serde_json::to_string_pretty(&shown)?);
        }
        _ => bail!("commands: export --out <dir>, types, texts [language], dump <type> [limit]"),
    }
    Ok(())
}
