//! Folders the player added, for games installed where no store says: each is searched for
//! the games' exes, breadth first, a few folders down and no further than a set number of
//! folders, so a whole drive can't keep it busy.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};

use super::{is_exe_of, reachable, Install, Store};
use crate::games::GameEntry;

/// Enough for an Unreal game in a Steam library: `steamapps\common\<game>\<project>\Binaries\Win64`.
const MAX_DEPTH: usize = 6;
/// Folders looked in, at most, in each added folder.
const MAX_FOLDERS: usize = 20_000;
/// Folders no game is in, which can be big.
const SKIPPED: &[&str] = &["$recycle.bin", "system volume information", "windows", "windowsapps", "node_modules", ".git", "compatdata", "shadercache"];

/// The games found in `folders`, and the folders that aren't there.
pub fn installs(folders: &[PathBuf], games: &[GameEntry]) -> (Vec<Install>, Vec<PathBuf>) {
    let mut installs = Vec::new();
    let mut missing = Vec::new();
    for folder in folders {
        if !reachable(folder) {
            missing.push(folder.clone());
            continue;
        }
        for (game, exe) in search(folder, games) {
            if !installs.iter().any(|i: &Install| i.game_id == game.id) {
                installs.push(Install { game_id: game.id.clone(), store: Store::Folder, path: exe, offline: false });
            }
        }
    }
    (installs, missing)
}

fn search<'a>(root: &Path, games: &'a [GameEntry]) -> Vec<(&'a GameEntry, PathBuf)> {
    let mut found: Vec<(&GameEntry, PathBuf)> = Vec::new();
    let mut queue = VecDeque::from([(root.to_owned(), 0)]);
    let mut looked = 0;
    while let Some((dir, depth)) = queue.pop_front() {
        looked += 1;
        if looked > MAX_FOLDERS {
            log::info!("stopped looking for games in an added folder after {MAX_FOLDERS} folders");
            break;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            // Not through links, which can go round in circles.
            let Ok(kind) = entry.file_type() else { continue };
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if kind.is_dir() {
                if depth < MAX_DEPTH && !SKIPPED.iter().any(|s| name.eq_ignore_ascii_case(s)) {
                    queue.push_back((entry.path(), depth + 1));
                }
            } else if kind.is_file() {
                for game in games.iter().filter(|g| is_exe_of(&name, g)) {
                    if !found.iter().any(|(g, _)| g.id == game.id) {
                        found.push((game, entry.path()));
                    }
                }
            }
        }
        if found.len() == games.len() {
            break;
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::super::tests::{games, Scratch};
    use super::*;

    #[test]
    fn finds_exes_a_few_folders_down() {
        let dir = Scratch::new("folders");
        let grounded = dir.file("Games/Grounded2/Grounded2/Binaries/Win64/Grounded2Steam-Win64-Shipping.exe", "");
        let tld = dir.file("Games/TLD/TLD.EXE", "");
        dir.file("Games/Other/other.exe", "");
        let (found, missing) = installs(&[dir.0.join("Games"), dir.0.join("Unplugged")], &games());
        let mut found: Vec<(&str, &Path)> = found.iter().map(|i| (i.game_id.as_str(), i.path.as_path())).collect();
        found.sort();
        assert_eq!(found, [("grounded-2", grounded.as_path()), ("the-long-dark", tld.as_path())]);
        assert_eq!(missing, [dir.0.join("Unplugged")]);
    }

    #[test]
    fn stops_at_the_depth_it_was_given() {
        let dir = Scratch::new("folders-deep");
        dir.file("a/b/c/d/e/f/g/valheim.exe", "");
        assert!(installs(std::slice::from_ref(&dir.0), &games()).0.is_empty());
        dir.file("a/b/c/d/e/f/valheim.exe", "");
        assert_eq!(installs(std::slice::from_ref(&dir.0), &games()).0.len(), 1);
    }

    #[test]
    fn leaves_out_proton_prefixes() {
        let dir = Scratch::new("folders-proton");
        dir.file("steamapps/compatdata/892970/pfx/drive_c/valheim.exe", "");
        assert!(installs(std::slice::from_ref(&dir.0), &games()).0.is_empty());
    }

    #[test]
    fn a_game_in_two_folders_is_found_once() {
        let dir = Scratch::new("folders-twice");
        dir.file("one/valheim.exe", "");
        dir.file("two/valheim.exe", "");
        let (found, _) = installs(&[dir.0.join("one"), dir.0.join("two")], &games());
        assert_eq!(found.len(), 1);
    }
}
