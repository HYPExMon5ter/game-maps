//! Maps of generated worlds, which no map pack can have. When such a world loads, the
//! agent reads it from the game, and this turns that into what a map pack would hold:
//! `<data>/worlds/<game>/<world>/tiles/{z}/{x}/{y}.jpg` and `pins.json`. The terrain never
//! changes, so it's only read the first time. Pins and `explored.bin` are read again when
//! the map opens: a game can drop locations as the world fills in (Valheim keeps one of
//! the spots a trader could be at once it's placed).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use game_maps_protocol::{WorldPin, ZonePins, WORLD_MAP_NOT_READY};
use image::codecs::jpeg::JpegEncoder;
use image::imageops::{self, FilterType};
use image::{ExtendedColorType, ImageBuffer, RgbImage};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::files::{swap_into_place, write_atomic};
use crate::link::{AgentLink, LoadedWorld};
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
/// Zoom levels below the base; the deepest is 16 tiles across, 2x the game's texture.
const LEVELS: u32 = 5;
/// Written last, so a folder without it has no finished tiles.
const DONE_FILE: &str = "done";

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

/// Keeps the locations a world's host shared, which a joining player's game doesn't have.
pub fn save_host_pins(app: &AppHandle, game: &str, world: &str, pins: &[WorldPin]) -> Result<(), String> {
    let dir = world_dir(&app.state::<Paths>().worlds, game, world).ok_or("unusable world id")?;
    let bytes = serde_json::to_vec(&PinFile { version: 1, pins }).map_err(|e| e.to_string())?;
    write_atomic(&dir.join(HOST_PINS_FILE), &bytes).map_err(|e| e.to_string())?;
    let _ = app.emit(READY_EVENT, Ready { game_id: game.to_owned(), world_id: world.to_owned(), tiles: false, explored: false });
    Ok(())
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
    let Some((game, world)) = link.status().game_id.zip(link.world()) else { return };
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
    let mut tries = 0;
    let map = loop {
        match link.read_world_map(dir.to_string_lossy().into_owned(), agent_world.to_owned(), needs_terrain).await {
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
        if let Some(pins) = &map.pins {
            let pins = serde_json::to_vec(&PinFile { version: 1, pins }).map_err(|e| e.to_string())?;
            write_atomic(&dir.join("pins.json"), &pins).map_err(|e| e.to_string())?;
        }
        if needs_terrain {
            build_tiles(&dir, map.size)?;
        }
        Ok::<bool, String>(needs_terrain)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Cuts `terrain.rgb` into tiles, then removes it.
fn build_tiles(dir: &Path, size: u32) -> Result<(), String> {
    let started = std::time::Instant::now();
    let raw = dir.join("terrain.rgb");
    let bytes = std::fs::read(&raw).map_err(|e| format!("could not read the terrain: {e}"))?;
    let terrain: RgbImage = ImageBuffer::from_raw(size, size, bytes).ok_or("the terrain has the wrong size")?;
    let tiles = dir.join("tiles");
    let staging = dir.join("tiles.staging");
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;

    // Deepest first: each level below the terrain's own size is the one before it halved.
    let mut halved: Option<RgbImage> = None;
    for level in (0..LEVELS).rev() {
        let across = 1u32 << level;
        let side = TILE_SIZE * across;
        let zoom = BASE_ZOOM + level;
        if side == size {
            halved = None;
            write_level(&staging, zoom, across, |column, row, tile| copy_tile(&terrain, column, row, tile))?;
        } else if side == size * 2 {
            // Every tile straight from its part of the terrain, instead of by way of an
            // image of the whole level (48 MB for Valheim's).
            write_level(&staging, zoom, across, |column, row, tile| double_tile(&terrain, column, row, tile))?;
        } else {
            let from = halved.as_ref().unwrap_or(&terrain);
            let image = if side * 2 == from.width() {
                halve(from)
            } else {
                let filter = if side > from.width() { FilterType::CatmullRom } else { FilterType::Triangle };
                imageops::resize(from, side, side, filter)
            };
            write_level(&staging, zoom, across, |column, row, tile| copy_tile(&image, column, row, tile))?;
            halved = Some(image);
        }
    }
    std::fs::write(staging.join(DONE_FILE), []).map_err(|e| e.to_string())?;
    swap_into_place(&staging, &tiles).map_err(|e| format!("could not put the tiles in place: {e}"))?;
    let _ = std::fs::remove_file(raw);
    log::info!("world map: tiles built in {:.1} s", started.elapsed().as_secs_f32());
    Ok(())
}

/// Bytes in a row of a tile, and in the whole of it.
const TILE_ROW: usize = TILE_SIZE as usize * 3;
const TILE_BYTES: usize = TILE_SIZE as usize * TILE_ROW;

/// Writes the level at `zoom`, `across` tiles per side, across worker threads. `draw` fills
/// in the tile at a column and row. The first failure stops the rest.
fn write_level(tiles: &Path, zoom: u32, across: u32, draw: impl Fn(u32, u32, &mut [u8]) + Sync) -> Result<(), String> {
    let first = BASE_TILE * across;
    let columns: Vec<PathBuf> = (0..across).map(|column| tiles.join(zoom.to_string()).join((first + column).to_string())).collect();
    for folder in &columns {
        std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    }
    // In order of rows, as the image is in memory.
    (0..across * across).into_par_iter().try_for_each_init(
        || (vec![0u8; TILE_BYTES], Vec::new()),
        |(tile, jpeg), index| {
            let (row, column) = (index / across, index % across);
            draw(column, row, tile);
            jpeg.clear();
            JpegEncoder::new_with_quality(&mut *jpeg, JPEG_QUALITY).encode(tile, TILE_SIZE, TILE_SIZE, ExtendedColorType::Rgb8).map_err(|e| e.to_string())?;
            std::fs::write(columns[column as usize].join(format!("{}.jpg", first + row)), jpeg).map_err(|e| e.to_string())
        },
    )
}

/// The tile at a column and row of `image`.
fn copy_tile(image: &RgbImage, column: u32, row: u32, tile: &mut [u8]) {
    let stride = image.width() as usize * 3;
    let start = row as usize * TILE_SIZE as usize * stride + column as usize * TILE_ROW;
    for (y, out) in tile.as_chunks_mut::<TILE_ROW>().0.iter_mut().enumerate() {
        out.copy_from_slice(&image.as_raw()[start + y * stride..][..TILE_ROW]);
    }
}

/// Catmull-Rom weights (in 128ths) of the four pixels around a spot a quarter of a pixel
/// past the second one. Doubling an image only ever needs these, forwards and backwards.
const QUARTER: [i32; 4] = [-9, 111, 29, -3];

/// The tile at a column and row of `image` at twice its size.
fn double_tile(image: &RgbImage, column: u32, row: u32, tile: &mut [u8]) {
    const HALF: usize = TILE_SIZE as usize / 2;
    /// Rows of the image a tile is made from: its own, and two more on each side.
    const ROWS: usize = HALF + 4;
    let (width, height) = (image.width() as usize, image.height() as usize);
    let raw = image.as_raw();
    let (left, top) = (column as usize * HALF, row as usize * HALF);
    // Each pixel of the tile sits a quarter of a pixel before or after the middle of one of
    // the image's: an even one between it and the one before, an odd one and the one after.
    let weights = |at: usize| if at.is_multiple_of(2) { (at / 2, [QUARTER[3], QUARTER[2], QUARTER[1], QUARTER[0]]) } else { (at / 2 + 1, QUARTER) };

    // Along the rows first, in 128ths.
    let mut wide = vec![[0i32; 3]; ROWS * TILE_SIZE as usize];
    for (y, out) in wide.as_chunks_mut::<{ TILE_SIZE as usize }>().0.iter_mut().enumerate() {
        let line = &raw[(top + y).saturating_sub(2).min(height - 1) * width * 3..][..width * 3];
        // With two more on each side too, so the edges of the image need no care below.
        let mut pixels = [[0i32; 3]; ROWS];
        for (x, pixel) in pixels.iter_mut().enumerate() {
            let at = (left + x).saturating_sub(2).min(width - 1) * 3;
            *pixel = [i32::from(line[at]), i32::from(line[at + 1]), i32::from(line[at + 2])];
        }
        for (x, out) in out.iter_mut().enumerate() {
            let (from, w) = weights(x);
            let p = &pixels[from..from + 4];
            for c in 0..3 {
                out[c] = p[0][c] * w[0] + p[1][c] * w[1] + p[2][c] * w[2] + p[3][c] * w[3];
            }
        }
    }
    // Then down the columns.
    for (y, out) in tile.as_chunks_mut::<TILE_ROW>().0.iter_mut().enumerate() {
        let (from, w) = weights(y);
        let line = |i: usize| &wide[(from + i) * TILE_SIZE as usize..][..TILE_SIZE as usize];
        let (a, b, c, d) = (line(0), line(1), line(2), line(3));
        for (x, out) in out.as_chunks_mut::<3>().0.iter_mut().enumerate() {
            for i in 0..3 {
                let sum = a[x][i] * w[0] + b[x][i] * w[1] + c[x][i] * w[2] + d[x][i] * w[3];
                out[i] = ((sum + (1 << 13)) >> 14).clamp(0, 255) as u8;
            }
        }
    }
}

/// `image` at half its size, each pixel the average of the four it covers.
fn halve(image: &RgbImage) -> RgbImage {
    let (width, height) = (image.width() / 2, image.height() / 2);
    let stride = image.width() as usize * 3;
    let mut out = vec![0u8; width as usize * height as usize * 3];
    out.par_chunks_exact_mut(width as usize * 3).enumerate().for_each(|(y, out)| {
        let rows = &image.as_raw()[y * 2 * stride..][..stride * 2];
        let (upper, lower) = rows.split_at(stride);
        for ((out, a), b) in out.as_chunks_mut::<3>().0.iter_mut().zip(upper.as_chunks::<6>().0).zip(lower.as_chunks::<6>().0) {
            for c in 0..3 {
                let sum = u16::from(a[c]) + u16::from(a[c + 3]) + u16::from(b[c]) + u16::from(b[c + 3]);
                out[c] = ((sum + 2) >> 2) as u8;
            }
        }
    });
    RgbImage::from_raw(width, height, out).expect("as many bytes as pixels")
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
    fn doubled_tiles_match_a_doubled_image() {
        let terrain = noise(512);
        let whole = imageops::resize(&terrain, 1024, 1024, FilterType::CatmullRom);
        let mut tile = vec![0u8; TILE_BYTES];
        for (column, row) in [(0, 0), (1, 2), (2, 1), (3, 3)] {
            double_tile(&terrain, column, row, &mut tile);
            let (left, top) = (column * TILE_SIZE, row * TILE_SIZE);
            for (i, got) in tile.as_chunks::<3>().0.iter().enumerate() {
                let (x, y) = (left + i as u32 % TILE_SIZE, top + i as u32 / TILE_SIZE);
                // The image's own edges, where there's nothing to look past, are handled differently.
                if [x, y].iter().any(|&at| !(4..1020).contains(&at)) {
                    continue;
                }
                let want = whole.get_pixel(x, y).0;
                assert!(got.iter().zip(want).all(|(a, b)| a.abs_diff(b) <= 1), "{got:?} instead of {want:?} at {x}, {y}");
            }
        }
    }

    #[test]
    fn a_flat_map_stays_flat_up_to_its_edges() {
        let terrain = RgbImage::from_pixel(256, 256, image::Rgb([7, 130, 255]));
        let mut tile = vec![0u8; TILE_BYTES];
        double_tile(&terrain, 0, 1, &mut tile);
        assert!(tile.as_chunks::<3>().0.iter().all(|p| *p == [7, 130, 255]));
        assert!(halve(&terrain).pixels().all(|p| p.0 == [7, 130, 255]));
    }

    #[test]
    fn halving_averages_each_four_pixels() {
        let image = RgbImage::from_raw(2, 2, vec![0, 10, 255, 1, 20, 255, 1, 30, 255, 1, 41, 254]).unwrap();
        assert_eq!(halve(&image).as_raw(), &[1, 25, 255]);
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

    /// `cargo test --release -p game-maps-overlay -- --ignored --nocapture times_a_whole_map`
    #[test]
    #[ignore = "a benchmark"]
    fn times_a_whole_map() {
        let dir = std::env::temp_dir().join(format!("game-maps-tiles-bench-{}", std::process::id()));
        for _ in 0..3 {
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("terrain.rgb"), noise(2048).as_raw()).unwrap();
            let started = Instant::now();
            build_tiles(&dir, 2048).unwrap();
            println!("341 tiles in {:.0} ms", started.elapsed().as_secs_f64() * 1000.0);
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn cuts_every_zoom_level_with_north_on_top() {
        let dir = std::env::temp_dir().join(format!("game-maps-tiles-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let size = 512u32;
        // The north half is white, the south half black.
        let mut bytes = vec![0u8; (size * size * 3) as usize];
        bytes[..(size * size * 3 / 2) as usize].fill(255);
        std::fs::write(dir.join("terrain.rgb"), bytes).unwrap();

        build_tiles(&dir, size).unwrap();

        let tiles = dir.join("tiles");
        assert!(tiles.join(DONE_FILE).is_file());
        assert!(!dir.join("terrain.rgb").exists());
        assert!(tiles.join("3/3/3.jpg").is_file());
        // The deepest level starts at tile (3 * 16, 3 * 16).
        let north = image::open(tiles.join("7/48/48.jpg")).unwrap().to_rgb8();
        let south = image::open(tiles.join("7/48/63.jpg")).unwrap().to_rgb8();
        assert!(north.get_pixel(5, 5).0[0] > 200);
        assert!(south.get_pixel(5, 5).0[0] < 50);
        assert_eq!(std::fs::read_dir(tiles.join("7")).unwrap().count(), 16);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
