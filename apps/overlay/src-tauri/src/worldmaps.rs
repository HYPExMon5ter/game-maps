//! Maps of generated worlds, which no map pack can have. When such a world loads, the
//! agent reads it from the game, and this turns that into what a map pack would hold:
//! `<data>/worlds/<game>/<world>/tiles/{z}/{x}/{y}.jpg` and `pins.json`. The terrain never
//! changes, so it's only read the first time. Pins and `explored.bin` are read again when
//! the map opens: a game can drop locations as the world fills in (Valheim keeps one of
//! the spots a trader could be at once it's placed).

use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use game_maps_protocol::{WorldPin, ZonePins, WORLD_MAP_NOT_READY};
use image::imageops::{self, FilterType};
use image::{ImageBuffer, RgbImage};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::files::write_atomic;
use crate::link::{AgentLink, LoadedWorld};
use crate::{Paths, Registry};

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
    /// By `"x,y"`.
    zones: BTreeMap<String, Vec<WorldPin>>,
    #[serde(skip)]
    pin_zone: HashMap<String, String>,
    #[serde(skip)]
    indexed: bool,
    #[serde(skip)]
    flush_pending: bool,
}

impl Remembered {
    fn ensure_index(&mut self) {
        if self.indexed {
            return;
        }
        self.pin_zone.clear();
        for (zone_key, pins) in &self.zones {
            for pin in pins {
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
        for pin in &old {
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
                others.retain(|p| !moved_ids.contains(&p.id));
                others.is_empty()
            } else {
                false
            };
            if empty {
                self.zones.remove(&other_key);
            }
        }
        if !pins.is_empty() {
            self.zones.insert(key, pins);
        }
    }
}

/// By world folder.
static REMEMBERED: LazyLock<Mutex<HashMap<PathBuf, Remembered>>> = LazyLock::new(Mutex::default);
/// Areas seen in a world whose record couldn't be read yet, by world folder. Only locked
/// with `REMEMBERED` held.
static UNREAD: LazyLock<Mutex<HashMap<PathBuf, Vec<ZonePins>>>> = LazyLock::new(Mutex::default);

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
    let mut worlds = REMEMBERED.lock().unwrap();
    let mut waiting = UNREAD.lock().unwrap();
    let known = match worlds.entry(dir.clone()) {
        Entry::Occupied(known) => known.into_mut(),
        Entry::Vacant(unread) => match read_remembered(&dir.join(REMEMBERED_FILE)) {
            Ok(known) => unread.insert(known),
            // Not taken for a world nothing was seen in: the next save would replace
            // everything the player has seen there with this area alone. The area is kept
            // for when the record can be read (with the next one): the agent has told of
            // it, and won't again while nothing in it changes.
            Err(e) => {
                waiting.entry(dir).or_default().push(zone);
                return log::warn!("could not read what was seen in {world}: {e}");
            }
        },
    };
    for earlier in waiting.remove(&dir).unwrap_or_default() {
        known.merge(earlier, now_ms);
    }
    known.merge(zone, now_ms);
    if std::mem::replace(&mut known.flush_pending, true) {
        return;
    }
    let (app, game, world) = (app.clone(), game.to_owned(), world.to_owned());
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(REMEMBER_DELAY).await;
        let world_name = world.clone();
        let saved = tauri::async_runtime::spawn_blocking(move || {
            // One at a time, from taking what's known to having it on disk: a slow write
            // finishing after the next one would put older contents back.
            static WRITING: Mutex<()> = Mutex::new(());
            let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
            let bytes = {
                let mut worlds = REMEMBERED.lock().unwrap_or_else(|e| e.into_inner());
                let Some(known) = worlds.get_mut(&dir) else { return Ok(false) };
                known.flush_pending = false;
                serde_json::to_vec(known).map_err(|e| e.to_string())?
            };
            // Whole or not at all: it's a record of everywhere the player has been.
            write_atomic(&dir.join(REMEMBERED_FILE), &bytes).map_err(|e| e.to_string())?;
            Ok::<bool, String>(true)
        })
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
        match saved {
            Ok(true) => {
                let _ = app.emit(READY_EVENT, Ready { game_id: game, world_id: world, tiles: false, explored: false });
            }
            Ok(false) => {}
            Err(e) => log::warn!("could not save what was seen in {world_name}: {e}"),
        }
    });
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
        REFRESHING.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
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
    if !REFRESHING.lock().unwrap_or_else(|e| e.into_inner()).insert(dir.clone()) {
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
    let mut last = LAST.lock().unwrap();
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

    // Build top-down so the deepest level borrows `terrain` directly when `side == size`
    // (no 48 MB clone) and each lower zoom halves the previous level instead of resampling
    // from the full-resolution source every time.
    let mut mip: Option<RgbImage> = None;
    for level in (0..LEVELS).rev() {
        let across = 1u32 << level;
        let side = TILE_SIZE * across;
        let current: &RgbImage = if side == size {
            &terrain
        } else {
            let src: &RgbImage = mip.as_ref().unwrap_or(&terrain);
            let filter = if side > src.width() { FilterType::CatmullRom } else { FilterType::Triangle };
            mip.insert(imageops::resize(src, side, side, filter))
        };
        write_level(&staging, current, BASE_ZOOM + level, across)?;
    }
    std::fs::write(staging.join(DONE_FILE), []).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_dir_all(&tiles);
    std::fs::rename(&staging, &tiles).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(raw);
    log::info!("world map: tiles built in {:.1} s", started.elapsed().as_secs_f32());
    Ok(())
}

/// Writes `image`, `across` tiles per side, at `zoom`, across worker threads.
fn write_level(tiles: &Path, image: &RgbImage, zoom: u32, across: u32) -> Result<(), String> {
    let zoom_dir = tiles.join(zoom.to_string());
    let threads = std::thread::available_parallelism().map_or(1, usize::from).min(across as usize).max(1);
    let cols_per_worker = (across as usize).div_ceil(threads);
    let src_bytes = image.as_raw();
    let img_stride = image.width() as usize * 3;
    let tile_row_bytes = TILE_SIZE as usize * 3;
    let first_err: Mutex<Option<String>> = Mutex::new(None);

    std::thread::scope(|s| {
        for worker in 0..threads {
            let col_start = (worker * cols_per_worker) as u32;
            let col_end = ((worker + 1) * cols_per_worker).min(across as usize) as u32;
            if col_start >= col_end {
                continue;
            }
            let zoom_dir = &zoom_dir;
            let first_err = &first_err;
            s.spawn(move || {
                let mut tile_buf = vec![0u8; TILE_SIZE as usize * tile_row_bytes];
                for column in col_start..col_end {
                    if first_err.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
                        return;
                    }
                    let x = BASE_TILE * across + column;
                    let folder = zoom_dir.join(x.to_string());
                    if let Err(e) = std::fs::create_dir_all(&folder) {
                        let mut err = first_err.lock().unwrap_or_else(|e| e.into_inner());
                        if err.is_none() {
                            *err = Some(e.to_string());
                        }
                        return;
                    }
                    let col_byte_off = column as usize * tile_row_bytes;
                    for row in 0..across {
                        let y = BASE_TILE * across + row;
                        let row_start = row as usize * TILE_SIZE as usize;
                        for r in 0..TILE_SIZE as usize {
                            let src_off = (row_start + r) * img_stride + col_byte_off;
                            let dst_off = r * tile_row_bytes;
                            tile_buf[dst_off..dst_off + tile_row_bytes].copy_from_slice(&src_bytes[src_off..src_off + tile_row_bytes]);
                        }
                        let res = std::fs::File::create(folder.join(format!("{y}.jpg"))).map_err(|e| e.to_string()).and_then(|file| {
                            let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(std::io::BufWriter::new(file), JPEG_QUALITY);
                            encoder.encode(&tile_buf, TILE_SIZE, TILE_SIZE, image::ExtendedColorType::Rgb8).map_err(|e| e.to_string())
                        });
                        if let Err(msg) = res {
                            let mut err = first_err.lock().unwrap_or_else(|e| e.into_inner());
                            if err.is_none() {
                                *err = Some(msg);
                            }
                            return;
                        }
                    }
                }
            });
        }
    });
    if let Some(msg) = first_err.into_inner().unwrap_or_else(|e| e.into_inner()) {
        return Err(msg);
    }
    Ok(())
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
