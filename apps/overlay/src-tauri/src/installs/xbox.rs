//! The Xbox app (Windows), for Game Pass and the Microsoft Store: games it installs go in a
//! folder of each drive's choosing (`C:\XboxGames`), which the drive's `.GamingRoot` names. Each
//! game has a folder there with `Content\MicrosoftGame.config`, which has its exes and its
//! name. A game is matched by its exe, or by its name there or in its folder's: the Xbox app
//! adds "(Game Preview)" to games in early access, which [`plain_name`] leaves out.
//!
//! Games the older Microsoft Store put in `C:\Program Files\WindowsApps` aren't found: only
//! administrators can look in there.

use std::path::{Path, PathBuf};

use super::{is_exe_of, plain_name, Install, Store};
use crate::games::GameEntry;

/// The Xbox app's game folders on every drive there is now.
pub fn roots() -> Vec<PathBuf> {
    crate::platform::local_drives()
        .into_iter()
        .flat_map(|drive| {
            let folders = std::fs::read(drive.join(".GamingRoot")).ok().map(|bytes| parse_gaming_root(&bytes)).unwrap_or_default();
            folders.into_iter().map(move |folder| drive.join(folder))
        })
        .collect()
}

/// The folders a `.GamingRoot` names, from the root of its drive: "RGBX", how many, then each
/// in UTF-16 with a 0 after it.
pub fn parse_gaming_root(bytes: &[u8]) -> Vec<String> {
    let Some(rest) = bytes.strip_prefix(b"RGBX") else { return Vec::new() };
    let Some((count, rest)) = rest.split_first_chunk::<4>() else { return Vec::new() };
    let units: Vec<u16> = rest.as_chunks::<2>().0.iter().map(|&pair| u16::from_le_bytes(pair)).collect();
    units.split(|&u| u == 0).filter(|s| !s.is_empty()).take(u32::from_le_bytes(*count) as usize).map(String::from_utf16_lossy).collect()
}

/// What a `MicrosoftGame.config` says about its game.
#[derive(Debug, Default, PartialEq)]
pub struct GameConfig {
    pub name: Option<String>,
    pub exes: Vec<String>,
}

pub fn parse_config(text: &str) -> Result<GameConfig, String> {
    let doc = roxmltree::Document::parse(text).map_err(|e| e.to_string())?;
    let mut config = GameConfig::default();
    for node in doc.descendants().filter(roxmltree::Node::is_element) {
        match node.tag_name().name() {
            "ShellVisuals" => config.name = node.attribute("DefaultDisplayName").map(str::to_owned),
            "Executable" => config.exes.extend(node.attribute("Name").map(|n| n.rsplit(['/', '\\']).next().unwrap_or(n).to_owned())),
            _ => {}
        }
    }
    Ok(config)
}

impl GameConfig {
    /// `folder`: the name of the game's folder, which the Xbox app makes from the game's.
    fn is_of(&self, game: &GameEntry, folder: &str) -> bool {
        let name = plain_name(&game.name);
        self.exes.iter().any(|exe| is_exe_of(exe, game)) || self.name.as_deref().is_some_and(|n| plain_name(n) == name) || plain_name(folder) == name
    }
}

/// `Content\MicrosoftGame.config`, whatever the case of its name.
fn config_in(content: &Path) -> Option<String> {
    let file = std::fs::read_dir(content).ok()?.flatten().find(|e| e.file_name().eq_ignore_ascii_case("MicrosoftGame.config"))?;
    std::fs::read_to_string(file.path()).ok()
}

pub fn installs(roots: &[PathBuf], games: &[GameEntry]) -> Vec<Install> {
    let mut installs = Vec::new();
    for root in roots {
        let Ok(folders) = std::fs::read_dir(root) else { continue };
        for folder in folders.flatten() {
            let content = folder.path().join("Content");
            let Some(text) = config_in(&content) else { continue };
            let config = match parse_config(&text) {
                Ok(config) => config,
                Err(e) => {
                    log::warn!("can't read an Xbox game's config: {e}");
                    continue;
                }
            };
            let name = folder.file_name().to_string_lossy().into_owned();
            if let Some(game) = games.iter().find(|g| config.is_of(g, &name)) {
                installs.push(Install { game_id: game.id.clone(), store: Store::Xbox, path: content, offline: false });
            }
        }
    }
    installs.sort_by(|a, b| a.game_id.cmp(&b.game_id));
    installs
}

#[cfg(test)]
mod tests {
    use super::super::tests::{fixture, games, Scratch};
    use super::*;

    fn gaming_root(folders: &[&str]) -> Vec<u8> {
        let mut bytes = b"RGBX".to_vec();
        bytes.extend((folders.len() as u32).to_le_bytes());
        for folder in folders {
            bytes.extend(folder.encode_utf16().chain([0]).flat_map(u16::to_le_bytes));
        }
        bytes
    }

    #[test]
    fn reads_a_gaming_root() {
        assert_eq!(parse_gaming_root(&gaming_root(&["XboxGames"])), ["XboxGames"]);
        assert_eq!(parse_gaming_root(&gaming_root(&["XboxGames", r"Games\Xbox"])), ["XboxGames", r"Games\Xbox"]);
        assert!(parse_gaming_root(b"RGBX").is_empty());
        assert!(parse_gaming_root(b"something else").is_empty());
    }

    #[test]
    fn reads_a_game_config_without_its_comments() {
        let config = parse_config(&fixture("MicrosoftGame-grounded-2.config")).unwrap();
        assert_eq!(config, GameConfig { name: Some("Grounded 2 (Game Preview)".into()), exes: vec!["Grounded2-WinGDK-Shipping.exe".into()] });
        assert!(parse_config("<Game>").is_err());
    }

    #[test]
    fn finds_games_by_name_or_folder() {
        let dir = Scratch::new("xbox");
        dir.file("XboxGames/Grounded 2/Content/MicrosoftGame.config", fixture("MicrosoftGame-grounded-2.config"));
        // Named by its folder alone, with the config's name as the Xbox app writes it.
        dir.file("XboxGames/Valheim/Content/MicrosoftGame.Config", "<Game><ShellVisuals DefaultDisplayName=\"ms-resource:Title\" /></Game>");
        dir.file("XboxGames/Minecraft Launcher/Content/MicrosoftGame.config", "<Game><StoreId>9PGW18NPBZV5</StoreId><ExecutableList><Executable Name=\"Minecraft.exe\" /></ExecutableList></Game>");
        dir.file("XboxGames/GameSave/readme.txt", "");
        let found = installs(&[dir.0.join("XboxGames"), dir.0.join("Elsewhere")], &games());
        let found: Vec<(&str, &Path)> = found.iter().map(|i| (i.game_id.as_str(), i.path.as_path())).collect();
        let content = |name: &str| dir.0.join("XboxGames").join(name).join("Content");
        assert_eq!(found, [("grounded-2", content("Grounded 2").as_path()), ("valheim", content("Valheim").as_path())]);
    }

    #[test]
    fn a_game_by_its_exe_in_a_folder_of_another_name() {
        let dir = Scratch::new("xbox-exe");
        dir.file("XboxGames/TLD/Content/MicrosoftGame.config", "<Game><ExecutableList><Executable Name=\"TLD.EXE\" /></ExecutableList></Game>");
        dir.file("XboxGames/Broken/Content/MicrosoftGame.config", "<Game>");
        let found = installs(&[dir.0.join("XboxGames")], &games());
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].game_id, "the-long-dark");
    }
}
