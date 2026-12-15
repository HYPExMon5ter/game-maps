//! Each world's explored areas (fog of war), one file per world:
//! `<data>/fog/<game>/<name>.bin`, and `<data>/fog/<game>/unsaved/<name>.bin` for new games
//! not saved yet. `<name>` is the SHA-256 of the world's id: ids come from the game and can
//! hold anything, and Windows file names ignore case.
//!
//! The windows own the contents (see `lib/fog` in the UI); this only keeps the bytes, whole
//! or not at all. They were in `user-data.json` once, which then had to be rewritten in full
//! every few seconds of exploring.
//!
//! On disk they're compressed, after [`PACKED`]: mostly unexplored, a world takes a few KB
//! instead of half a MB. Files from before that are the bytes themselves.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use sha2::{Digest, Sha256};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::State;

use crate::files::write_atomic;
use crate::{lock, percent_decode, Paths, Registry};

/// World ids of new games that haven't been saved (see `isUnsaved` in the UI).
const UNSAVED_PREFIX: &str = "unsaved:";
const UNSAVED_DIR: &str = "unsaved";
/// The largest fog there is: 2048 x 2048 cells, a bit each, and a header.
const MAX_BYTES: usize = 2048 * 2048 / 8 + 1024;
/// What compressed files start with.
const PACKED: &[u8; 4] = b"GMFZ";

fn pack(bytes: &[u8]) -> std::io::Result<Vec<u8>> {
    // The lightest there is: long runs of nothing explored shrink as much at any level.
    let mut encoder = DeflateEncoder::new(PACKED.to_vec(), Compression::fast());
    encoder.write_all(bytes)?;
    encoder.finish()
}

fn unpack(file: Vec<u8>) -> std::io::Result<Vec<u8>> {
    let Some(packed) = file.strip_prefix(PACKED) else { return Ok(file) };
    let mut bytes = Vec::new();
    DeflateDecoder::new(packed).take(MAX_BYTES as u64).read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// One at a time, so a save can't land after the delete that was meant to follow it.
static FILES: Mutex<()> = Mutex::new(());

fn fog_file(root: &Path, game: &str, world: &str) -> PathBuf {
    let name: String = Sha256::digest(world.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
    let dir = root.join(game);
    let dir = if world.starts_with(UNSAVED_PREFIX) { dir.join(UNSAVED_DIR) } else { dir };
    dir.join(format!("{name}.bin"))
}

/// Only games the app knows have fog: the id becomes a folder's name.
fn known_game(registry: &Registry, game: &str) -> Result<(), String> {
    registry.0.iter().any(|g| g.id == game).then_some(()).ok_or_else(|| format!("unknown game {game:?}"))
}

fn remove(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// A world's saved fog; empty when it has none.
#[tauri::command]
pub async fn load_fog(paths: State<'_, Paths>, registry: State<'_, Registry>, game: String, world: String) -> Result<Response, String> {
    known_game(&registry, &game)?;
    let path = fog_file(&paths.fog, &game, &world);
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let _files = lock(&FILES);
        match std::fs::read(path).and_then(unpack) {
            Ok(bytes) => Ok(bytes),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(e.to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Response::new(bytes))
}

/// Saves a world's fog: the request's body, with the game and the world (percent-encoded)
/// in its `game` and `world` headers.
#[tauri::command]
pub async fn save_fog(paths: State<'_, Paths>, registry: State<'_, Registry>, request: Request<'_>) -> Result<(), String> {
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).map(|v| percent_decode(v).into_owned()).ok_or_else(|| format!("missing {name}"));
    let (game, world) = (header("game")?, header("world")?);
    known_game(&registry, &game)?;
    let bytes: Vec<u8> = match request.body() {
        InvokeBody::Raw(bytes) => {
            if bytes.len() > MAX_BYTES {
                return Err("the fog is too large".into());
            }
            bytes.clone()
        }
        // How bytes arrive when the web view has had to fall back to its slower way of calling.
        InvokeBody::Json(json) => {
            let arr = json.as_array().ok_or("the fog must be sent as bytes")?;
            if arr.len() > MAX_BYTES {
                return Err("the fog is too large".into());
            }
            let mut out = Vec::with_capacity(arr.len());
            for v in arr {
                let n = v.as_u64().filter(|&n| n <= 255).ok_or("the fog must be sent as bytes")?;
                out.push(n as u8);
            }
            out
        }
    };
    let path = fog_file(&paths.fog, &game, &world);
    tauri::async_runtime::spawn_blocking(move || {
        let packed = pack(&bytes).map_err(|e| e.to_string())?;
        let _files = lock(&FILES);
        write_atomic(&path, &packed).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn delete_fog(paths: State<'_, Paths>, registry: State<'_, Registry>, game: String, world: String) -> Result<(), String> {
    known_game(&registry, &game)?;
    let path = fog_file(&paths.fog, &game, &world);
    tauri::async_runtime::spawn_blocking(move || {
        let _files = lock(&FILES);
        remove(&path)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Forgets the fog of every new game of `game` that was never saved.
#[tauri::command]
pub async fn delete_unsaved_fog(paths: State<'_, Paths>, registry: State<'_, Registry>, game: String) -> Result<(), String> {
    known_game(&registry, &game)?;
    let dir = paths.fog.join(&game).join(UNSAVED_DIR);
    tauri::async_runtime::spawn_blocking(move || {
        let _files = lock(&FILES);
        match std::fs::remove_dir_all(dir) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worlds_that_differ_only_in_case_get_their_own_files() {
        let root = Path::new("C:/fog");
        let (upper, lower) = (fog_file(root, "sunkenland", "joined:Bay"), fog_file(root, "sunkenland", "joined:bay"));
        assert!(!upper.to_string_lossy().eq_ignore_ascii_case(&lower.to_string_lossy()));
        assert_eq!(upper.parent(), Some(root.join("sunkenland").as_path()));
        assert_eq!(upper.file_name().unwrap().len(), 64 + ".bin".len());
    }

    #[test]
    fn packed_fog_comes_back_as_it_was() {
        // A mostly unexplored world, with some of everything in the middle.
        let mut fog = vec![0u8; MAX_BYTES];
        fog[..4].copy_from_slice(b"GMFG");
        for (i, byte) in fog.iter_mut().enumerate().skip(200_000).take(4000) {
            *byte = (i * 31) as u8;
        }
        let packed = pack(&fog).unwrap();
        assert!(packed.len() < fog.len() / 20, "{} bytes", packed.len());
        assert_eq!(unpack(packed).unwrap(), fog);
        assert_eq!(unpack(pack(&[]).unwrap()).unwrap(), Vec::<u8>::new());
    }

    #[test]
    fn fog_from_before_it_was_packed_still_loads() {
        let file = b"GMFG\x01\x00\x00\x00rest".to_vec();
        assert_eq!(unpack(file.clone()).unwrap(), file);
        assert_eq!(unpack(Vec::new()).unwrap(), Vec::<u8>::new());
    }

    #[test]
    fn a_damaged_packed_file_is_an_error_not_an_empty_world() {
        let mut packed = pack(&[7u8; 5000]).unwrap();
        packed.truncate(packed.len() - 3);
        assert!(unpack(packed).is_err());
    }

    #[test]
    fn unsaved_worlds_are_kept_apart() {
        let root = Path::new("C:/fog");
        assert_eq!(fog_file(root, "sotf", "unsaved:12-1").parent(), Some(root.join("sotf").join(UNSAVED_DIR).as_path()));
        assert_eq!(fog_file(root, "sotf", "sp:12").parent(), Some(root.join("sotf").as_path()));
    }
}
