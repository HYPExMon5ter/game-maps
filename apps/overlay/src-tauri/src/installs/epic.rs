//! The Epic Games Launcher (Windows): a JSON manifest (`.item`) for each game it installed.
//!
//! Epic's ids for the games aren't published, so a manifest is matched by the game's name,
//! or by its exe. Only base games count: a DLC has a manifest of its own, which names the game
//! it belongs to.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use super::{is_exe_of, plain_name, reachable, Install, Store};
use crate::games::GameEntry;

/// The launcher's manifests folder, on Windows.
pub fn manifests_dir() -> Option<PathBuf> {
    if !cfg!(windows) {
        return None;
    }
    let data = std::env::var_os("ProgramData")?;
    Some(PathBuf::from(data).join(r"Epic\EpicGamesLauncher\Data\Manifests"))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Manifest {
    display_name: String,
    install_location: PathBuf,
    #[serde(default)]
    launch_executable: String,
    #[serde(default)]
    app_name: String,
    #[serde(default)]
    main_game_app_name: String,
    #[serde(default, rename = "bIsIncompleteInstall")]
    incomplete: bool,
}

impl Manifest {
    fn is_of(&self, game: &GameEntry) -> bool {
        let exe = Path::new(&self.launch_executable).file_name().and_then(|n| n.to_str());
        plain_name(&self.display_name) == plain_name(&game.name) || exe.is_some_and(|exe| is_exe_of(exe, game))
    }
}

pub fn installs(dir: &Path, games: &[GameEntry]) -> Vec<Install> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut installs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.extension().is_some_and(|e| e.eq_ignore_ascii_case("item")) {
            continue;
        }
        let manifest = match std::fs::read(&path).map_err(|e| e.to_string()).and_then(|bytes| serde_json::from_slice::<Manifest>(&bytes).map_err(|e| e.to_string())) {
            Ok(manifest) => manifest,
            Err(e) => {
                log::warn!("can't read an Epic manifest: {e}");
                continue;
            }
        };
        let base_game = manifest.main_game_app_name.is_empty() || manifest.app_name == manifest.main_game_app_name;
        if manifest.incomplete || !base_game {
            continue;
        }
        if let Some(game) = games.iter().find(|g| manifest.is_of(g)) {
            let offline = !reachable(&manifest.install_location);
            installs.push(Install { game_id: game.id.clone(), store: Store::Epic, path: manifest.install_location, offline });
        }
    }
    installs.sort_by(|a, b| a.game_id.cmp(&b.game_id));
    installs
}

#[cfg(test)]
mod tests {
    use super::super::tests::{fixture, games, Scratch};
    use super::*;

    fn manifest(dir: &Scratch, file: &str, fixture_name: &str, install: &Path) {
        let location = install.display().to_string().replace('\\', "\\\\");
        dir.file(&format!("Manifests/{file}"), fixture(fixture_name).replace("{install}", &location));
    }

    #[test]
    fn finds_base_games_by_name_or_exe() {
        let dir = Scratch::new("epic");
        let tld = dir.0.join("Games/TheLongDark");
        let stranded = dir.0.join("Games/StrandedDeep");
        std::fs::create_dir_all(&tld).unwrap();
        std::fs::create_dir_all(&stranded).unwrap();
        manifest(&dir, "A1.item", "epic-the-long-dark.item", &tld);
        manifest(&dir, "B2.item", "epic-stranded-deep.item", &stranded);
        manifest(&dir, "C3.item", "epic-tld-dlc.item", &tld);
        manifest(&dir, "D4.item", "epic-other.item", &dir.0.join("Games/Other"));
        dir.file("Manifests/broken.item", "{ not json");
        dir.file("Manifests/notes.txt", "not a manifest");
        let found = installs(&dir.0.join("Manifests"), &games());
        assert_eq!(
            found,
            vec![
                Install { game_id: "stranded-deep".into(), store: Store::Epic, path: stranded, offline: false },
                Install { game_id: "the-long-dark".into(), store: Store::Epic, path: tld, offline: false },
            ]
        );
    }

    #[test]
    fn a_game_on_a_drive_that_is_gone_is_offline() {
        let dir = Scratch::new("epic-gone");
        manifest(&dir, "A1.item", "epic-the-long-dark.item", &dir.0.join("Gone/TheLongDark"));
        let found = installs(&dir.0.join("Manifests"), &games());
        assert!(found[0].offline);
    }

    #[test]
    fn half_installed_games_and_missing_folders_count_for_nothing() {
        let dir = Scratch::new("epic-incomplete");
        let tld = dir.0.join("TheLongDark");
        let text = fixture("epic-the-long-dark.item").replace("{install}", &tld.display().to_string().replace('\\', "\\\\")).replace("\"bIsIncompleteInstall\": false", "\"bIsIncompleteInstall\": true");
        dir.file("Manifests/A1.item", text);
        assert!(installs(&dir.0.join("Manifests"), &games()).is_empty());
        assert!(installs(&dir.0.join("Nothing"), &games()).is_empty());
    }
}
