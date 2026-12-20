//! Steam: its libraries, from `steamapps/libraryfolders.vdf` in each Steam folder, and the
//! games in them, from their `appmanifest_<id>.acf`.
//!
//! Steam's folders come from `steamlocate`: the registry on Windows; on Linux the usual
//! folders, Flatpak's and Snap's. A Steam Deck's SD card, like any other drive, is one of
//! the libraries.

use std::path::{Path, PathBuf};

use steamlocate::app::StateFlag;

use super::{reachable, Install, Store};
use crate::games::GameEntry;

/// The Steam folders on this computer.
pub fn roots() -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = match steamlocate::locate_all() {
        Ok(dirs) => dirs.into_iter().map(|d| d.path().to_owned()).collect(),
        Err(e) => {
            log::info!("no Steam found: {e}");
            Vec::new()
        }
    };
    // On Windows, the machine-wide key `steamlocate` reads is written by Steam's installer;
    // the user's own is written by Steam when it runs, so it's there even when the other isn't.
    roots.extend(crate::platform::steam_path().filter(|p| p.is_dir()));
    dedup_paths(&mut roots, |p| p);
    roots
}

/// One of Steam's libraries, as `libraryfolders.vdf` has it.
#[derive(Debug, PartialEq)]
pub struct LibraryFolder {
    pub path: PathBuf,
    /// The games Steam installed there, as it last knew.
    pub apps: Vec<u32>,
}

/// The libraries in a `libraryfolders.vdf`. Older Steam versions listed only their paths.
pub fn parse_libraries(text: &str) -> Result<Vec<LibraryFolder>, String> {
    let vdf = keyvalues_parser::parse(text).map_err(|e| e.to_string())?.into_vdf();
    let root = vdf.value.get_obj().ok_or("libraryfolders.vdf isn't a list")?;
    let libraries = root
        .iter()
        .filter(|(key, _)| key.parse::<u32>().is_ok())
        .filter_map(|(_, values)| {
            let value = values.first()?;
            if let Some(path) = value.get_str() {
                return Some(LibraryFolder { path: path.into(), apps: Vec::new() });
            }
            let library = value.get_obj()?;
            let path = library.get("path")?.first()?.get_str()?;
            let apps = library.get("apps").and_then(|a| a.first()?.get_obj()).map(|apps| apps.keys().filter_map(|id| id.parse().ok()).collect()).unwrap_or_default();
            Some(LibraryFolder { path: path.into(), apps })
        })
        .collect();
    Ok(libraries)
}

/// The libraries of every Steam folder, each once. A Steam folder is always a library.
fn libraries(roots: &[PathBuf]) -> Vec<LibraryFolder> {
    let mut libraries = Vec::new();
    for root in roots {
        let file = root.join("steamapps").join("libraryfolders.vdf");
        match std::fs::read_to_string(&file).map_err(|e| e.to_string()).and_then(|text| parse_libraries(&text)) {
            Ok(found) => libraries.extend(found),
            Err(e) => log::warn!("can't read Steam's library list: {e}"),
        }
        if !libraries.iter().any(|l| same_path(&l.path, root)) {
            libraries.push(LibraryFolder { path: root.clone(), apps: Vec::new() });
        }
    }
    dedup_paths(&mut libraries, |l| &l.path);
    libraries
}

/// Every game of `games` installed in the Steam folders `roots`' libraries.
pub fn installs(roots: &[PathBuf], games: &[GameEntry]) -> Vec<Install> {
    let mut installs = Vec::new();
    for library in libraries(roots) {
        let ours = games.iter().filter_map(|g| Some((g, g.steam_app_id?)));
        if !reachable(&library.path.join("steamapps")) {
            // Unplugged: the games Steam last saw there are still installed.
            let path = library.path.join("steamapps").join("common");
            installs.extend(ours.filter(|(_, id)| library.apps.contains(id)).map(|(g, _)| Install { game_id: g.id.clone(), store: Store::Steam, path: path.clone(), offline: true }));
            continue;
        }
        let found = match steamlocate::Library::from_dir(&library.path) {
            Ok(found) => found,
            Err(e) => {
                log::warn!("can't read a Steam library: {e}");
                continue;
            }
        };
        for (game, id) in ours {
            match found.app(id) {
                Some(Ok(app)) if fully_installed(&app) => {
                    installs.push(Install { game_id: game.id.clone(), store: Store::Steam, path: found.resolve_app_dir(&app), offline: false });
                }
                Some(Err(e)) => log::warn!("can't read {}'s Steam manifest: {e}", game.id),
                _ => {}
            }
        }
    }
    installs
}

/// Downloaded at least once. One that's updating still plays; one being downloaded doesn't yet.
fn fully_installed(app: &steamlocate::App) -> bool {
    app.state_flags.is_none_or(|flags| flags.flags().any(|f| f == StateFlag::FullyInstalled))
}

/// Whether two paths are the same folder: through links, and on Windows in any case.
fn same_path(a: &Path, b: &Path) -> bool {
    path_key(a) == path_key(b)
}

fn path_key(path: &Path) -> String {
    let real = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_owned());
    let text = real.to_string_lossy().replace('\\', "/");
    let text = text.trim_start_matches("//?/").trim_end_matches('/');
    if cfg!(windows) { text.to_lowercase() } else { text.to_owned() }
}

fn dedup_paths<T>(items: &mut Vec<T>, path: impl Fn(&T) -> &Path) {
    let mut seen = Vec::new();
    items.retain(|item| {
        let key = path_key(path(item));
        let new = !seen.contains(&key);
        seen.push(key);
        new
    });
}

#[cfg(test)]
mod tests {
    use super::super::tests::{fixture, games, Scratch};
    use super::*;

    #[test]
    fn reads_a_windows_library_list() {
        let libraries = parse_libraries(&fixture("libraryfolders-windows.vdf")).unwrap();
        assert_eq!(libraries.len(), 2);
        assert_eq!(libraries[0].path, PathBuf::from(r"C:\Program Files (x86)\Steam"));
        assert_eq!(libraries[0].apps, vec![228980, 250820]);
        assert_eq!(libraries[1].path, PathBuf::from(r"D:\SteamLibrary"));
        assert!(libraries[1].apps.contains(&1326470) && libraries[1].apps.contains(&2661300));
    }

    #[test]
    fn reads_a_steam_deck_library_list() {
        let libraries = parse_libraries(&fixture("libraryfolders-deck.vdf")).unwrap();
        let paths: Vec<&Path> = libraries.iter().map(|l| l.path.as_path()).collect();
        assert_eq!(paths, [Path::new("/home/deck/.local/share/Steam"), Path::new("/run/media/mmcblk0p1")]);
        assert_eq!(libraries[1].apps, vec![305620, 892970]);
    }

    #[test]
    fn reads_the_old_library_list() {
        let libraries = parse_libraries(&fixture("libraryfolders-old.vdf")).unwrap();
        assert_eq!(libraries, vec![LibraryFolder { path: r"E:\Games\Steam".into(), apps: Vec::new() }]);
    }

    #[test]
    fn rejects_what_isnt_a_library_list() {
        assert!(parse_libraries("\"libraryfolders\" \"oops\"").is_err());
        assert!(parse_libraries("{{{").is_err());
    }

    /// A Steam folder with a second library on another drive, as `libraryfolders.vdf` says.
    fn steam(dir: &Scratch, second: &Path) -> PathBuf {
        let steam = dir.0.join("Steam");
        let escape = |p: &Path| p.display().to_string().replace('\\', "\\\\");
        let list = fixture("libraryfolders-template.vdf").replace("{steam}", &escape(&steam)).replace("{second}", &escape(second));
        dir.file("Steam/steamapps/libraryfolders.vdf", list);
        steam
    }

    #[test]
    fn finds_games_in_every_library() {
        let dir = Scratch::new("steam");
        let second = dir.0.join("SteamLibrary");
        let steam = steam(&dir, &second);
        dir.file("Steam/steamapps/appmanifest_892970.acf", fixture("appmanifest_892970.acf"));
        dir.file("SteamLibrary/steamapps/appmanifest_1326470.acf", fixture("appmanifest_1326470.acf"));
        // Being downloaded for the first time: not there yet.
        dir.file("SteamLibrary/steamapps/appmanifest_2661300.acf", fixture("appmanifest_2661300-downloading.acf"));
        let found = installs(std::slice::from_ref(&steam), &games());
        let found: Vec<(&str, &Path, bool)> = found.iter().map(|i| (i.game_id.as_str(), i.path.as_path(), i.offline)).collect();
        assert_eq!(
            found,
            [
                ("valheim", steam.join("steamapps/common/Valheim").as_path(), false),
                ("sons-of-the-forest", second.join("steamapps/common/Sons Of The Forest").as_path(), false),
            ]
        );
    }

    #[test]
    fn games_on_an_unplugged_drive_are_still_installed() {
        let dir = Scratch::new("steam-unplugged");
        // Never made: the drive isn't there.
        let second = dir.0.join("Gone");
        let steam = steam(&dir, &second);
        let found = installs(&[steam], &games());
        let ids: Vec<&str> = found.iter().map(|i| i.game_id.as_str()).collect();
        assert_eq!(ids, ["grounded-2", "sons-of-the-forest"]);
        assert!(found.iter().all(|i| i.offline && i.path == second.join("steamapps/common")));
    }

    #[test]
    fn a_library_listed_twice_counts_once() {
        let dir = Scratch::new("steam-twice");
        let second = dir.0.join("SteamLibrary");
        let steam = steam(&dir, &second);
        dir.file("SteamLibrary/steamapps/appmanifest_1326470.acf", fixture("appmanifest_1326470.acf"));
        // As Linux has it: the same Steam under two names.
        let found = installs(&[steam.clone(), steam], &games());
        assert_eq!(found.len(), 1);
    }

    #[test]
    fn no_steam_no_games() {
        let dir = Scratch::new("steam-none");
        assert!(installs(&[dir.0.join("nothing")], &games()).is_empty());
        assert!(installs(&[], &games()).is_empty());
    }
}
