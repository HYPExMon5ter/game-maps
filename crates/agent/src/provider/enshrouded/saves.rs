//! Which of the player's own worlds is loaded. Nothing in the running game names it, but
//! the game writes the loaded world's save (`world<N>.ksd` in its Steam Cloud folder) while
//! it's played, and every save starts with a header holding the world's GUID (`SV2C`, GUID at
//! bytes 0x0C..0x1C; enshwick's `world_folders.rs`). So the world is the one whose save was
//! written after the player entered it; until the game first saves, it's an unsaved world,
//! whose data the app moves to the save once it's known. Only the header is read.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// Enshrouded's Steam app id: its saves are under `userdata/<account>/<app>/remote`.
const APP_ID: u32 = 1203620;
const MAGIC: &[u8; 4] = b"SV2C";
const GUID: std::ops::Range<usize> = 0x0C..0x1C;

/// A world save: its GUID (as hex) and its slot (0 for `world0.ksd`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Save {
    pub guid: String,
    pub slot: u32,
}

/// The game's save folder for the Steam account `account` (the low half of its Steam id).
pub fn folder(account: u32) -> Option<PathBuf> {
    steam_path().map(|p| p.join("userdata").join(account.to_string()).join(APP_ID.to_string()).join("remote")).filter(|p| p.is_dir())
}

fn steam_path() -> Option<PathBuf> {
    use windows::core::w;
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};
    let mut buf = [0u16; 512];
    let mut len = (buf.len() * 2) as u32;
    let ok = unsafe { RegGetValueW(HKEY_CURRENT_USER, w!("Software\\Valve\\Steam"), w!("SteamPath"), RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr().cast()), Some(&mut len)) };
    ok.is_ok().then(|| PathBuf::from(String::from_utf16_lossy(&buf[..(len as usize / 2).saturating_sub(1)])))
}

/// The world in `dir` whose save was written at or after `since`, the newest if several.
pub fn written_since(dir: &Path, since: SystemTime) -> Option<Save> {
    let mut best: Option<(SystemTime, Save)> = None;
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(slot) = name.strip_prefix("world").and_then(|r| r.strip_suffix(".ksd")).and_then(|n| n.parse::<u32>().ok()) else { continue };
        let Ok(modified) = entry.metadata().and_then(|m| m.modified()) else { continue };
        if modified < since || best.as_ref().is_some_and(|(t, _)| *t >= modified) {
            continue;
        }
        if let Some(guid) = header_guid(&entry.path()) {
            best = Some((modified, Save { guid, slot }));
        }
    }
    best.map(|(_, s)| s)
}

/// The world GUID in a save's header, as lowercase hex.
fn header_guid(path: &Path) -> Option<String> {
    use std::io::Read;
    let mut head = [0u8; 0x30];
    std::fs::File::open(path).ok()?.read_exact(&mut head).ok()?;
    (&head[..4] == MAGIC).then(|| head[GUID].iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn save(dir: &Path, name: &str, guid: u8) {
        let mut head = vec![0u8; 0x40];
        head[..4].copy_from_slice(MAGIC);
        head[GUID].fill(guid);
        std::fs::write(dir.join(name), head).unwrap();
    }

    #[test]
    fn the_world_written_since_entering_is_the_loaded_one() {
        let dir = std::env::temp_dir().join(format!("game-maps-saves-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        save(&dir, "world0.ksd", 0xaa);
        std::thread::sleep(std::time::Duration::from_millis(30));
        let entered = SystemTime::now();
        assert_eq!(written_since(&dir, entered), None);
        std::thread::sleep(std::time::Duration::from_millis(30));
        save(&dir, "world1.ksd", 0xbb);
        std::fs::write(dir.join("character0.ksd"), b"SV2Cxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx").unwrap();
        assert_eq!(written_since(&dir, entered), Some(Save { guid: "bb".repeat(16), slot: 1 }));
        std::fs::write(dir.join("world2.ksd"), b"not a save").unwrap();
        assert_eq!(written_since(&dir, entered).map(|s| s.slot), Some(1));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
