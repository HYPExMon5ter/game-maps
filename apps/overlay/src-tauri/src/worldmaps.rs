//! Maps of generated worlds, which no map pack can have. When such a world loads, the
//! agent reads it from the game, and this turns that into what a map pack would hold:
//! `<data>/worlds/<game>/<world>/tiles/{z}/{x}/{y}.jpg`, `pins.json` and the 3D map's
//! elevation tiles (`3d/terrain.json`, as `lib/map3d.ts` reads them). The terrain never
//! changes, so it's only read the first time. Pins and `explored.bin` are read again when
//! the map opens: a game can drop locations as the world fills in (Valheim keeps one of
//! the spots a trader could be at once it's placed).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use game_maps_protocol::{WorldPin, ZonePins, WORLD_MAP_NOT_READY};
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{CompressionType, FilterType as PngFilter, PngEncoder};
use image::imageops::{self, FilterType};
use image::{ExtendedColorType, ImageBuffer, ImageEncoder, RgbImage};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::files::{swap_into_place, write_atomic};
use crate::link::{AgentLink, LoadedWorld};
use crate::platform::{self, AgentFolder};
use crate::{lock, Paths, Registry};

/// Tells the windows a world's map files changed.
const READY_EVENT: &str = "world-map-ready";
/// The agent reports the world before the player spawns, and a new world can take minutes.
const READ_TRIES: u32 = 300;
const READ_RETRY: Duration = Duration::from_secs(2);
/// Shortest time between re-reads when the map opens.
const REREAD_INTERVAL: Duration = Duration::from_secs(60);

const TILE_SIZE: u32 = 256;
const JPEG_QUALITY: u8 = 88;
/// The whole map is this tile (see `projection` in the game's `game.json`).
const BASE_ZOOM: u32 = 3;
const BASE_TILE: u32 = 3;
/// Written last, so a folder without it has no finished tiles. It gets a new name when the
/// agent draws worlds in a new way: a map from before is then made again when its world loads.
const DONE_FILE: &str = "done-3";

#[derive(Clone, Serialize)]
struct Ready {
    game_id: String,
    world_id: String,
    /// The tiles are new, not only the pins.
    tiles: bool,
    /// There's a new `explored.bin`.
    explored: bool,
}

/// What's been seen in a world, by area (see `Provider::next_zone_pins`).
#[derive(Debug, Default, Serialize, Deserialize)]
struct Remembered {
    /// By `"x,y"`. Shared, so a save can take them all without holding anything up.
    zones: BTreeMap<String, Arc<Vec<WorldPin>>>,
    #[serde(skip)]
    pin_zone: HashMap<String, String>,
    #[serde(skip)]
    indexed: bool,
    /// Something in it is new, and a save is on its way.
    #[serde(skip)]
    flush_pending: bool,
    /// The last save didn't work.
    #[serde(skip)]
    unsaved: bool,
}

impl Remembered {
    fn ensure_index(&mut self) {
        if self.indexed {
            return;
        }
        self.pin_zone.clear();
        for (zone_key, pins) in &self.zones {
            for pin in pins.iter() {
                self.pin_zone.insert(pin.id.clone(), zone_key.clone());
            }
        }
        self.indexed = true;
    }

    /// Replaces what `zone` has. Something found stays found, a timer that's running keeps
    /// its end, and what moves is only in one place.
    fn merge(&mut self, zone: ZonePins, now_ms: u64) {
        self.ensure_index();
        let key = format!("{},{}", zone.x, zone.y);
        let old = self.zones.remove(&key).unwrap_or_default();
        for pin in old.iter() {
            if self.pin_zone.get(&pin.id).is_some_and(|k| k == &key) {
                self.pin_zone.remove(&pin.id);
            }
        }
        let old_by_id: HashMap<&str, &WorldPin> = old.iter().map(|p| (p.id.as_str(), p)).collect();
        let mut pins = zone.pins;
        let mut touched_zones: HashSet<String> = HashSet::new();
        let mut moved_ids: HashSet<String> = HashSet::new();
        for pin in &mut pins {
            let before = old_by_id.get(pin.id.as_str()).copied();
            pin.hidden &= before.is_none_or(|p| p.hidden);
            pin.respawn_at = pin.respawn_seconds.map(|s| before.and_then(|p| p.respawn_at).unwrap_or(now_ms + u64::from(s) * 1000));
            if let Some(prev_zone) = self.pin_zone.insert(pin.id.clone(), key.clone()) {
                if prev_zone != key {
                    touched_zones.insert(prev_zone);
                    moved_ids.insert(pin.id.clone());
                }
            }
        }
        for other_key in touched_zones {
            let empty = if let Some(others) = self.zones.get_mut(&other_key) {
                Arc::make_mut(others).retain(|p| !moved_ids.contains(&p.id));
                others.is_empty()
            } else {
                false
            };
            if empty {
                self.zones.remove(&other_key);
            }
        }
        if !pins.is_empty() {
            self.zones.insert(key, Arc::new(pins));
        }
    }
}

/// What's been seen in the worlds played since the app started, by world folder.
#[derive(Default)]
struct Worlds {
    known: HashMap<PathBuf, Remembered>,
    /// Areas seen in a world whose record hasn't been read yet, and when (ms).
    waiting: HashMap<PathBuf, Vec<(ZonePins, u64)>>,
    /// Worlds whose record is being read.
    reading: HashSet<PathBuf>,
}

static WORLDS: LazyLock<Mutex<Worlds>> = LazyLock::new(Mutex::default);

/// New things are saved and shown in batches: pins are slow to rebuild for a few more.
const REMEMBER_DELAY: Duration = Duration::from_secs(10);
const REMEMBERED_FILE: &str = "resources.json";
const HOST_PINS_FILE: &str = "host-pins.json";

/// What's on record for a world; nothing when it has no record yet. A file that's there and
/// can't be read (another program has it open) is an error, not an empty record.
fn read_remembered(file: &Path) -> std::io::Result<Remembered> {
    match std::fs::read(file) {
        // Written whole or not at all, so one that doesn't parse was made by something else.
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or_default()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Remembered::default()),
        Err(e) => Err(e),
    }
}

/// The agent saw what's in an area of `world`.
pub fn remember(app: &AppHandle, game: &str, world: &str, zone: ZonePins) {
    let Some(dir) = world_dir(&app.state::<Paths>().worlds, game, world) else { return };
    let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    let unread = {
        let mut worlds = lock(&WORLDS);
        if let Some(known) = worlds.known.get_mut(&dir) {
            known.merge(zone, now_ms);
            if std::mem::replace(&mut known.flush_pending, true) {
                return;
            }
            false
        } else {
            worlds.waiting.entry(dir.clone()).or_default().push((zone, now_ms));
            if !worlds.reading.insert(dir.clone()) {
                return;
            }
            true
        }
    };
    let (app, game, world) = (app.clone(), game.to_owned(), world.to_owned());
    tauri::async_runtime::spawn(async move {
        if unread {
            let folder = dir.clone();
            let read = tauri::async_runtime::spawn_blocking(move || recall(&folder)).await.map_err(std::io::Error::other).flatten();
            if let Err(e) = read {
                return log::warn!("could not read what was seen in {world}: {e}");
            }
        }
        tokio::time::sleep(REMEMBER_DELAY).await;
        let saved = tauri::async_runtime::spawn_blocking(move || save_remembered(&dir)).await.map_err(std::io::Error::other).flatten();
        match saved {
            Ok(true) => {
                let _ = app.emit(READY_EVENT, Ready { game_id: game, world_id: world, tiles: false, explored: false });
            }
            Ok(false) => {}
            Err(e) => log::warn!("could not save what was seen in {world}: {e}"),
        }
    });
}

/// Reads a world's record and adds what was seen there meanwhile, all of it still to save.
///
/// One that can't be read isn't taken for a world nothing was seen in: the next save would
/// replace everything the player has seen there with the last few areas. Those are kept for
/// when it can be read (with the next one): the agent has told of them, and won't again
/// while nothing in them changes.
fn recall(dir: &Path) -> std::io::Result<()> {
    let read = read_remembered(&dir.join(REMEMBERED_FILE)).map(|mut known| {
        known.ensure_index();
        known
    });
    let mut worlds = lock(&WORLDS);
    worlds.reading.remove(dir);
    let mut known = read?;
    for (zone, seen_ms) in worlds.waiting.remove(dir).unwrap_or_default() {
        known.merge(zone, seen_ms);
    }
    known.flush_pending = true;
    worlds.known.insert(dir.to_owned(), known);
    Ok(())
}

/// Saves what's been seen in a world; false when all of it is saved already.
fn save_remembered(dir: &Path) -> std::io::Result<bool> {
    // One at a time, from taking what's known to having it on disk: a slow write finishing
    // after the next one would put older contents back.
    static WRITING: Mutex<()> = Mutex::new(());
    let _writing = lock(&WRITING);
    let seen = {
        let mut worlds = lock(&WORLDS);
        let Some(known) = worlds.known.get_mut(dir).filter(|known| known.flush_pending || known.unsaved) else { return Ok(false) };
        (known.flush_pending, known.unsaved) = (false, false);
        Remembered { zones: known.zones.clone(), ..Default::default() }
    };
    // Whole or not at all: it's a record of everywhere the player has been.
    let saved = serde_json::to_vec(&seen).map_err(std::io::Error::other).and_then(|bytes| write_atomic(&dir.join(REMEMBERED_FILE), &bytes));
    if saved.is_err() {
        // For the save when the app closes: nothing else may be seen here by then.
        if let Some(known) = lock(&WORLDS).known.get_mut(dir) {
            known.unsaved = true;
        }
    }
    saved.map(|()| true)
}

/// Saves what was seen in the last few seconds, for when the app is about to end.
pub fn save_all_remembered() {
    let dirs: Vec<PathBuf> = lock(&WORLDS).known.keys().cloned().collect();
    for dir in dirs {
        if let Err(e) = save_remembered(&dir) {
            log::warn!("could not save what was seen in {}: {e}", dir.display());
        }
    }
}

/// Host's lists that aren't on disk yet, the last one for each world folder.
static HOST_PINS: LazyLock<Mutex<HashMap<PathBuf, Vec<WorldPin>>>> = LazyLock::new(Mutex::default);

/// Keeps the locations a world's host shared, which a joining player's game doesn't have.
/// They're written in the background: of two lists given right after each other, the last
/// one stays.
pub fn save_host_pins(app: &AppHandle, game: &str, world: &str, pins: Vec<WorldPin>) -> Result<(), String> {
    let dir = world_dir(&app.state::<Paths>().worlds, game, world).ok_or("unusable world id")?;
    lock(&HOST_PINS).insert(dir.clone(), pins);
    let (app, game, world) = (app.clone(), game.to_owned(), world.to_owned());
    tauri::async_runtime::spawn_blocking(move || match write_host_pins(&dir) {
        Ok(true) => {
            let _ = app.emit(READY_EVENT, Ready { game_id: game, world_id: world, tiles: false, explored: false });
        }
        Ok(false) => {}
        Err(e) => log::warn!("could not save the host's locations in {world}: {e}"),
    });
    Ok(())
}

/// Writes the last list there is for a world; false when an earlier turn already did.
fn write_host_pins(dir: &Path) -> std::io::Result<bool> {
    // One at a time, from taking the list to having it on disk, or an older one could end up
    // over a newer one.
    static WRITING: Mutex<()> = Mutex::new(());
    let _writing = lock(&WRITING);
    let Some(pins) = lock(&HOST_PINS).remove(dir) else { return Ok(false) };
    let bytes = serde_json::to_vec(&PinFile { version: 1, pins: &pins })?;
    write_atomic(&dir.join(HOST_PINS_FILE), &bytes)?;
    Ok(true)
}

#[derive(Serialize)]
struct PinFile<'a> {
    version: u32,
    pins: &'a [WorldPin],
}

/// Worlds being read, so two reads never write the same files.
static REFRESHING: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(Mutex::default);

/// A world's folder. World ids come from the game, so only plain ones are used.
fn world_dir(root: &Path, game: &str, world: &str) -> Option<PathBuf> {
    let plain = !world.is_empty() && world.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    plain.then(|| root.join(game).join(world))
}

struct RefreshGuard(PathBuf);

impl Drop for RefreshGuard {
    fn drop(&mut self) {
        lock(&REFRESHING).remove(&self.0);
    }
}

/// Reads the map of `world`, the loaded one, in the background. Its folder and what the
/// agent calls it stay together from here on: by the time the game has built the map, the
/// player may be in another world, whose map must not end up in this one's folder.
pub fn refresh_soon(app: &AppHandle, game: &str, world: &LoadedWorld) {
    let Some(dir) = world_dir(&app.state::<Paths>().worlds, game, &world.id) else {
        log::warn!("world map: unusable world id {:?}", world.id);
        return;
    };
    if !lock(&REFRESHING).insert(dir.clone()) {
        return;
    }
    let guard = RefreshGuard(dir.clone());
    let (app, game, world) = (app.clone(), game.to_owned(), world.clone());
    tauri::async_runtime::spawn(async move {
        let _guard = guard;
        let result = refresh(&app, &dir, &world.agent_id).await;
        match result {
            Ok(tiles) => {
                let _ = app.emit(READY_EVENT, Ready { game_id: game, world_id: world.id, tiles, explored: true });
            }
            Err(e) => log::warn!("world map {}: {e}", world.id),
        }
    });
}

/// The full map opened: catches up with what changed in the world, now and then.
pub fn map_opened(app: &AppHandle) {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    let link = app.state::<Arc<AgentLink>>();
    let Some((game, world)) = link.game_id().zip(link.world()) else { return };
    if !app.state::<Registry>().0.iter().any(|g| g.id == game && g.world_maps) {
        return;
    }
    let mut last = lock(&LAST);
    if last.is_none_or(|t| t.elapsed() >= REREAD_INTERVAL) {
        *last = Some(Instant::now());
        refresh_soon(app, &game, &world);
    }
}

/// Reads the map of the world the agent calls `agent_world` into `dir`. Returns whether
/// the tiles were made.
async fn refresh(app: &AppHandle, dir: &Path, agent_world: &str) -> Result<bool, String> {
    let link = app.state::<Arc<AgentLink>>().inner().clone();
    let needs_terrain = !dir.join("tiles").join(DONE_FILE).is_file();
    let pid = link.status().pid.ok_or("the game is not running")?;
    let exchange = AgentFolder::new(pid, dir).map_err(|e| format!("no folder the game can write to: {e}"))?;
    let mut tries = 0;
    let map = loop {
        match link.read_world_map(exchange.for_agent(), agent_world.to_owned(), needs_terrain).await {
            Ok(map) => break map,
            // Anything else won't change by asking again: least of all another world loaded.
            Err(e) if e != WORLD_MAP_NOT_READY || tries + 1 >= READ_TRIES => return Err(e),
            Err(_) => {
                tries += 1;
                tokio::time::sleep(READ_RETRY).await;
            }
        }
    };
    match &map.pins {
        Some(pins) => log::info!("world map: {} pins read into {}", pins.len(), dir.display()),
        None => log::warn!("world map: the pins could not be read; keeping the ones in {}", dir.display()),
    }
    let dir = dir.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        exchange.collect().map_err(|e| format!("could not fetch the world map: {e}"))?;
        if let Some(pins) = &map.pins {
            let pins = serde_json::to_vec(&PinFile { version: 1, pins }).map_err(|e| e.to_string())?;
            write_atomic(&dir.join("pins.json"), &pins).map_err(|e| e.to_string())?;
        }
        if needs_terrain {
            // The player has just spawned in this world: half the cores, and only when the
            // game doesn't want them.
            let pool = rayon::ThreadPoolBuilder::new()
                .num_threads(std::thread::available_parallelism().map_or(1, |n| n.get().div_ceil(2)))
                .start_handler(|_| platform::lower_thread_priority())
                .build()
                .map_err(|e| e.to_string())?;
            // The tiles last: once they're done, so is the rest (see `DONE_FILE`).
            pool.install(|| build_elevation(&dir).and_then(|()| build_tiles(&dir, map.size)))?;
        }
        Ok::<bool, String>(needs_terrain)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Cuts `terrain.rgb` into tiles, then removes it. On the current thread pool.
fn build_tiles(dir: &Path, size: u32) -> Result<(), String> {
    let started = std::time::Instant::now();
    let raw = dir.join("terrain.rgb");
    let unread = |e: std::io::Error| format!("could not read the terrain: {e}");
    // The deepest level shows the terrain at its own size, each one above it at half that.
    let across = size.div_ceil(TILE_SIZE).next_power_of_two();
    let side = across * TILE_SIZE;
    let terrain: Box<dyn Read + Send> = if side == size {
        Box::new(std::fs::File::open(&raw).map_err(unread)?)
    } else {
        let image: RgbImage = ImageBuffer::from_raw(size, size, std::fs::read(&raw).map_err(unread)?).ok_or("the terrain has the wrong size")?;
        Box::new(Cursor::new(imageops::resize(&image, side, side, FilterType::CatmullRom).into_raw()))
    };
    let tiles = dir.join("tiles");
    let staging = dir.join("tiles.staging");
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
    let mut halved = cut_level(&staging, across, terrain)?;
    for level in (0..across.ilog2()).rev() {
        halved = cut_level(&staging, 1 << level, halved.as_slice())?;
    }
    std::fs::write(staging.join(DONE_FILE), []).map_err(|e| e.to_string())?;
    swap_into_place(&staging, &tiles).map_err(|e| format!("could not put the tiles in place: {e}"))?;
    let _ = std::fs::remove_file(raw);
    log::info!("world map: tiles built in {:.1} s", started.elapsed().as_secs_f32());
    Ok(())
}

/// What `lib/map3d.ts` reads as a map's `TerrainInfo`.
#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct TerrainFile {
    url: String,
    tile_size: u32,
    min_native_zoom: u32,
    max_native_zoom: u32,
    min_height: f32,
    max_height: f32,
}

/// Cuts `heights.bin` (see the agent's `worldmap::Terrain::heights`) into elevation tiles for
/// the 3D map, `3d/dem/{z}/{x}/{y}.png` with `3d/terrain.json`, then removes it. Without it
/// (the agent couldn't read them), the world has no 3D map. On the current thread pool.
fn build_elevation(dir: &Path) -> Result<(), String> {
    let raw = dir.join("heights.bin");
    let target = dir.join("3d");
    let bytes = match std::fs::read(&raw) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return std::fs::remove_dir_all(&target).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e.to_string()) });
        }
        Err(e) => return Err(format!("could not read the heights: {e}")),
    };
    let (heights, rest) = bytes.as_chunks::<4>();
    let whole = rest.is_empty();
    let heights: Vec<f32> = heights.iter().map(|b| f32::from_le_bytes(*b)).collect();
    // A big world's are tens of megabytes, beside a game: each copy goes once it's been used.
    drop(bytes);
    let size = heights.len().isqrt() as u32;
    if size == 0 || (size * size) as usize != heights.len() || !whole || !heights.iter().all(|h| h.is_finite()) {
        return Err("the heights are not a square grid".into());
    }
    let (min, max) = heights.iter().fold((f32::MAX, f32::MIN), |(lo, hi), &h| (lo.min(h), hi.max(h)));
    let across = size.div_ceil(TILE_SIZE).next_power_of_two();
    let side = across * TILE_SIZE;
    let mut level = if side == size { heights } else { resample(heights, size as usize, side as usize) };
    let staging = dir.join("3d.staging");
    let _ = std::fs::remove_dir_all(&staging);
    let mut tiles_across = across;
    loop {
        cut_elevation(&staging.join("dem"), tiles_across, &level)?;
        if tiles_across == 1 {
            break;
        }
        level = halve_heights(&level, (tiles_across * TILE_SIZE) as usize);
        tiles_across /= 2;
    }
    let info = TerrainFile {
        url: "3d/dem/{z}/{x}/{y}.png".into(),
        tile_size: TILE_SIZE,
        min_native_zoom: BASE_ZOOM,
        max_native_zoom: BASE_ZOOM + across.ilog2(),
        min_height: min,
        max_height: max,
    };
    std::fs::write(staging.join("terrain.json"), serde_json::to_vec(&info).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    swap_into_place(&staging, &target).map_err(|e| format!("could not put the 3D map in place: {e}"))?;
    let _ = std::fs::remove_file(raw);
    Ok(())
}

/// Heights `size` per side at `side` per side, between the nearest four (the image crate's
/// resizing holds floats to 0..1).
fn resample(heights: Vec<f32>, size: usize, side: usize) -> Vec<f32> {
    let scale = size as f32 / side as f32;
    let at = |i: usize| {
        let v = ((i as f32 + 0.5) * scale - 0.5).clamp(0.0, (size - 1) as f32);
        let first = (v as usize).min(size.saturating_sub(2));
        (first, (first + 1).min(size - 1), v - first as f32)
    };
    let mut out = vec![0.0; side * side];
    out.par_chunks_exact_mut(side).enumerate().for_each(|(row, out)| {
        let (r0, r1, fr) = at(row);
        for (column, h) in out.iter_mut().enumerate() {
            let (c0, c1, fc) = at(column);
            let along = |r: usize| heights[r * size + c0] * (1.0 - fc) + heights[r * size + c1] * fc;
            *h = along(r0) * (1.0 - fr) + along(r1) * fr;
        }
    });
    out
}

/// Writes the level of the elevation tiles that's `across` tiles per side, from its heights.
fn cut_elevation(dem: &Path, across: u32, heights: &[f32]) -> Result<(), String> {
    let zoom = BASE_ZOOM + across.ilog2();
    let first = BASE_TILE * across;
    let side = (across * TILE_SIZE) as usize;
    let tile = TILE_SIZE as usize;
    let columns = column_folders(dem, zoom, first, across)?;
    (0..across * across).into_par_iter().try_for_each_init(
        || (Vec::with_capacity(TILE_BYTES), Vec::new()),
        |(rgb, png), i| {
            let (column, row) = ((i % across) as usize, (i / across) as usize);
            rgb.clear();
            for line in heights[row * tile * side..].chunks_exact(side).take(tile) {
                rgb.extend(line[column * tile..][..tile].iter().flat_map(|&h| terrain_rgb(h)));
            }
            png.clear();
            // Paeth is what choosing a filter for each row comes to on heights: the same size,
            // without trying them all.
            PngEncoder::new_with_quality(&mut *png, CompressionType::Fast, PngFilter::Paeth)
                .write_image(rgb, TILE_SIZE, TILE_SIZE, ExtendedColorType::Rgb8)
                .map_err(|e| e.to_string())?;
            std::fs::write(columns[column].join(format!("{}.png", first as usize + row)), png).map_err(|e| e.to_string())
        },
    )
}

/// Makes the folders of a level that's `across` tiles per side, one per column from `first` on.
fn column_folders(tiles: &Path, zoom: u32, first: u32, across: u32) -> Result<Vec<PathBuf>, String> {
    let level = tiles.join(zoom.to_string());
    (first..first + across)
        .map(|column| {
            let folder = level.join(column.to_string());
            std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
            Ok(folder)
        })
        .collect()
}

/// A height as Terrain-RGB: height = -10000 + (R * 65536 + G * 256 + B) / 10.
fn terrain_rgb(height: f32) -> [u8; 3] {
    let v = ((f64::from(height) + 10000.0) * 10.0).round().clamp(0.0, f64::from((1 << 24) - 1)) as u32;
    [(v >> 16) as u8, (v >> 8) as u8, v as u8]
}

/// Heights `side` per side at half that, each the average of the four it covers.
fn halve_heights(heights: &[f32], side: usize) -> Vec<f32> {
    let half = side / 2;
    let mut out = vec![0.0; half * half];
    out.par_chunks_exact_mut(half).zip(heights.par_chunks_exact(side * 2)).for_each(|(out, rows)| {
        let (upper, lower) = rows.split_at(side);
        for ((out, a), b) in out.iter_mut().zip(upper.as_chunks::<2>().0).zip(lower.as_chunks::<2>().0) {
            *out = (a[0] + a[1] + b[0] + b[1]) / 4.0;
        }
    });
    out
}

/// Bytes in a row of a tile, and in the whole of it.
const TILE_ROW: usize = TILE_SIZE as usize * 3;
const TILE_BYTES: usize = TILE_SIZE as usize * TILE_ROW;

/// Writes the level that's `across` tiles per side from its `picture`, and returns that at
/// half its size for the level above. The first failure stops the rest.
///
/// A row of tiles at a time: the deepest level's whole picture is 200 MB, beside a game.
fn cut_level(tiles: &Path, across: u32, mut picture: impl Read) -> Result<Vec<u8>, String> {
    let zoom = BASE_ZOOM + across.ilog2();
    let first = BASE_TILE * across;
    let columns = column_folders(tiles, zoom, first, across)?;
    let stride = across as usize * TILE_ROW;
    let mut strip = vec![0u8; across as usize * TILE_BYTES];
    let mut halved = vec![0u8; across as usize * strip.len() / 4];
    for (row, halved) in halved.chunks_exact_mut(strip.len() / 4).enumerate() {
        picture.read_exact(&mut strip).map_err(|e| format!("could not read the terrain: {e}"))?;
        let file = format!("{}.jpg", first as usize + row);
        columns.par_iter().enumerate().try_for_each_init(
            || (vec![0u8; TILE_BYTES], Vec::new()),
            |(tile, jpeg), (column, folder)| {
                for (out, line) in tile.as_chunks_mut::<TILE_ROW>().0.iter_mut().zip(strip.chunks_exact(stride)) {
                    out.copy_from_slice(&line[column * TILE_ROW..][..TILE_ROW]);
                }
                jpeg.clear();
                JpegEncoder::new_with_quality(&mut *jpeg, JPEG_QUALITY).encode(tile, TILE_SIZE, TILE_SIZE, ExtendedColorType::Rgb8).map_err(|e| e.to_string())?;
                std::fs::write(folder.join(&file), jpeg).map_err(|e| e.to_string())
            },
        )?;
        halve(&strip, stride, halved);
    }
    Ok(halved)
}

/// An image (`stride` bytes per row) at half its size, each pixel the average of the four it
/// covers.
fn halve(image: &[u8], stride: usize, out: &mut [u8]) {
    out.par_chunks_exact_mut(stride / 2).zip(image.par_chunks_exact(stride * 2)).for_each(|(out, rows)| {
        let (upper, lower) = rows.split_at(stride);
        for ((out, a), b) in out.as_chunks_mut::<3>().0.iter_mut().zip(upper.as_chunks::<6>().0).zip(lower.as_chunks::<6>().0) {
            for c in 0..3 {
                let sum = u16::from(a[c]) + u16::from(a[c + 3]) + u16::from(b[c]) + u16::from(b[c + 3]);
                out[c] = ((sum + 2) >> 2) as u8;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pin(id: &str, hidden: bool, respawn_seconds: Option<u32>) -> WorldPin {
        WorldPin { id: id.into(), category: "x".into(), name: "x".into(), position: game_maps_protocol::Vec3::ZERO, hidden, respawn_seconds, respawn_at: None }
    }

    fn zone(x: i32, pins: Vec<WorldPin>) -> ZonePins {
        ZonePins { x, y: 0, pins }
    }

    #[test]
    fn an_area_replaces_what_it_had() {
        let mut r = Remembered::default();
        r.merge(zone(1, vec![pin("a", false, None), pin("b", false, None)]), 0);
        r.merge(zone(1, vec![pin("b", false, None)]), 0);
        assert_eq!(r.zones["1,0"].len(), 1);
        r.merge(zone(1, vec![]), 0);
        assert!(r.zones.is_empty());
    }

    #[test]
    fn something_found_stays_found() {
        let mut r = Remembered::default();
        r.merge(zone(1, vec![pin("silver", false, None)]), 0);
        r.merge(zone(1, vec![pin("silver", true, None)]), 0);
        assert!(!r.zones["1,0"][0].hidden);
    }

    #[test]
    fn what_moves_is_only_in_one_place() {
        let mut r = Remembered::default();
        r.merge(zone(1, vec![pin("ship", false, None)]), 0);
        r.merge(zone(2, vec![pin("ship", false, None)]), 0);
        assert!(!r.zones.contains_key("1,0"));
        assert_eq!(r.zones["2,0"].len(), 1);
    }

    #[test]
    fn a_running_timer_keeps_its_end() {
        let mut r = Remembered::default();
        r.merge(zone(1, vec![pin("berries", false, Some(60))]), 1000);
        assert_eq!(r.zones["1,0"][0].respawn_at, Some(61000));
        r.merge(zone(1, vec![pin("berries", false, Some(50))]), 11000);
        assert_eq!(r.zones["1,0"][0].respawn_at, Some(61000));
        r.merge(zone(1, vec![pin("berries", false, None)]), 70000);
        assert_eq!(r.zones["1,0"][0].respawn_at, None);
    }

    #[test]
    fn only_plain_world_ids_make_folders() {
        let root = Path::new("C:/w");
        assert_eq!(world_dir(root, "valheim", "world--123"), Some(root.join("valheim").join("world--123")));
        assert_eq!(world_dir(root, "valheim", "../secret"), None);
        assert_eq!(world_dir(root, "valheim", "a:b"), None);
        assert_eq!(world_dir(root, "valheim", ""), None);
    }

    /// An image with something different everywhere, sharp edges included.
    fn noise(size: u32) -> RgbImage {
        let mut state = 1u32;
        RgbImage::from_fn(size, size, |x, y| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let hill = (x * 255 / size) as u8;
            image::Rgb([hill, (state >> 24) as u8, if (x / 16 + y / 16) % 2 == 0 { 250 } else { 5 }])
        })
    }

    #[test]
    fn halving_averages_each_four_pixels() {
        let mut pixel = [0; 3];
        halve(&[0, 10, 255, 1, 20, 255, 1, 30, 255, 1, 41, 254], 6, &mut pixel);
        assert_eq!(pixel, [1, 25, 255]);
    }

    #[test]
    fn what_was_seen_is_added_to_the_record_once_its_read() {
        let dir = std::env::temp_dir().join(format!("game-maps-remembered-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut before = Remembered::default();
        before.merge(zone(1, vec![pin("old", false, None)]), 0);
        write_atomic(&dir.join(REMEMBERED_FILE), &serde_json::to_vec(&before).unwrap()).unwrap();

        lock(&WORLDS).waiting.insert(dir.clone(), vec![(zone(2, vec![pin("berries", false, Some(60))]), 1000)]);
        recall(&dir).unwrap();
        assert!(save_remembered(&dir).unwrap());
        assert!(!save_remembered(&dir).unwrap(), "nothing new since");

        let after = read_remembered(&dir.join(REMEMBERED_FILE)).unwrap();
        assert_eq!(after.zones["1,0"][0].id, "old");
        // Counted from when it was seen, not from when the record could be read.
        assert_eq!(after.zones["2,0"][0].respawn_at, Some(61000));

        // Left for the app's end to save.
        lock(&WORLDS).known.get_mut(&dir).unwrap().merge(zone(3, vec![pin("late", false, None)]), 0);
        lock(&WORLDS).known.get_mut(&dir).unwrap().flush_pending = true;
        save_all_remembered();
        assert!(read_remembered(&dir.join(REMEMBERED_FILE)).unwrap().zones.contains_key("3,0"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_hosts_last_list_is_the_one_written() {
        let dir = std::env::temp_dir().join(format!("game-maps-host-pins-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        lock(&HOST_PINS).insert(dir.clone(), vec![pin("first", false, None)]);
        lock(&HOST_PINS).insert(dir.clone(), vec![pin("first", false, None), pin("second", false, None)]);
        assert!(write_host_pins(&dir).unwrap());
        assert!(!write_host_pins(&dir).unwrap(), "the turn of the list that was replaced");
        let written: serde_json::Value = serde_json::from_slice(&std::fs::read(dir.join(HOST_PINS_FILE)).unwrap()).unwrap();
        assert_eq!(written["pins"].as_array().unwrap().len(), 2);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// `cargo test --release -p game-maps-overlay -- --ignored --nocapture times_a_whole_map`
    #[test]
    #[ignore = "a benchmark"]
    fn times_a_whole_map() {
        let dir = std::env::temp_dir().join(format!("game-maps-tiles-bench-{}", std::process::id()));
        for _ in 0..3 {
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("terrain.rgb"), noise(8192).as_raw()).unwrap();
            let started = Instant::now();
            build_tiles(&dir, 8192).unwrap();
            println!("1365 tiles in {:.0} ms", started.elapsed().as_secs_f64() * 1000.0);
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn heights_become_elevation_tiles_for_the_3d_map() {
        let dir = std::env::temp_dir().join(format!("game-maps-elevation-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let write = |size: usize, height: &dyn Fn(usize) -> f32| {
            let bytes: Vec<u8> = (0..size * size).flat_map(|i| height(i / size).to_le_bytes()).collect();
            std::fs::write(dir.join("heights.bin"), bytes).unwrap();
        };
        // A hill 120.5 m high in the north half, sea floor 40 m deep in the south half.
        write(512, &|row| if row < 256 { 120.5 } else { -40.0 });
        build_elevation(&dir).unwrap();

        let info: TerrainFile = serde_json::from_slice(&std::fs::read(dir.join("3d/terrain.json")).unwrap()).unwrap();
        let expected = TerrainFile { url: "3d/dem/{z}/{x}/{y}.png".into(), tile_size: 256, min_native_zoom: 3, max_native_zoom: 4, min_height: -40.0, max_height: 120.5 };
        assert_eq!(info, expected);
        let height = |tile: &str, x: u32, y: u32| {
            let [r, g, b] = image::open(dir.join("3d/dem").join(tile)).unwrap().to_rgb8().get_pixel(x, y).0;
            -10000.0 + f64::from(u32::from(r) * 65536 + u32::from(g) * 256 + u32::from(b)) / 10.0
        };
        assert_eq!(height("4/6/6.png", 9, 9), 120.5);
        assert_eq!(height("4/7/7.png", 9, 9), -40.0);
        assert_eq!(height("3/3/3.png", 9, 9), 120.5);
        assert_eq!(height("3/3/3.png", 9, 200), -40.0);
        assert!(!dir.join("heights.bin").exists() && !dir.join("5").exists());

        // A size no level has is enlarged to the next one that does.
        write(300, &|row| 7.0 + row as f32 / 10.0);
        build_elevation(&dir).unwrap();
        assert_eq!(height("4/6/6.png", 0, 0), 7.0);
        assert!((height("4/7/7.png", 255, 255) - 36.9).abs() < 0.05, "to a tenth of a meter");
        // A world read without heights has no 3D map, not an old one.
        build_elevation(&dir).unwrap();
        assert!(!dir.join("3d").exists());
        // Nor one that isn't whole.
        std::fs::write(dir.join("heights.bin"), [0u8; 12]).unwrap();
        assert!(build_elevation(&dir).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn cuts_every_zoom_level_with_north_on_top() {
        let dir = std::env::temp_dir().join(format!("game-maps-tiles-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let size = 512u32;
        // Red in the north half, green in the west half.
        let terrain = RgbImage::from_fn(size, size, |x, y| image::Rgb([if y < size / 2 { 255 } else { 0 }, if x < size / 2 { 255 } else { 0 }, 0]));
        std::fs::write(dir.join("terrain.rgb"), terrain.as_raw()).unwrap();

        build_tiles(&dir, size).unwrap();

        let tiles = dir.join("tiles");
        assert!(tiles.join(DONE_FILE).is_file());
        assert!(!dir.join("terrain.rgb").exists());
        let is = |tile: &str, x: u32, y: u32, north: bool, west: bool| {
            let [red, green, _] = image::open(tiles.join(tile)).unwrap().to_rgb8().get_pixel(x, y).0;
            assert!((red > 200) == north && (green > 200) == west, "{tile} at {x}, {y}: {red} {green}");
        };
        // The deepest level starts at tile (3 * 2, 3 * 2), and is the terrain at its own size.
        is("4/6/6.jpg", 5, 5, true, true);
        is("4/7/6.jpg", 5, 5, true, false);
        is("4/6/7.jpg", 5, 5, false, true);
        is("4/7/7.jpg", 5, 5, false, false);
        // All of them, in the one above.
        is("3/3/3.jpg", 50, 50, true, true);
        is("3/3/3.jpg", 200, 50, true, false);
        is("3/3/3.jpg", 50, 200, false, true);
        assert_eq!(std::fs::read_dir(tiles.join("4")).unwrap().count(), 2);
        assert!(!tiles.join("5").exists());

        // A size no level has is enlarged to the next one that does.
        std::fs::write(dir.join("terrain.rgb"), vec![90u8; 300 * 300 * 3]).unwrap();
        build_tiles(&dir, 300).unwrap();
        assert!(tiles.join("4/7/7.jpg").is_file() && !tiles.join("5").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
