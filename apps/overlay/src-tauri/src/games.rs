//! Game registry (`games/<id>/game.json`) and the `gamemaps://` asset protocol that
//! serves game data (tiles, icons, pins) and user files to the web UI.
//!
//! Game definitions ship with the app. Map data (tiles, icons, pins) comes from map
//! packs downloaded into the user's data folder (see `mappacks`); in development it is
//! read from the repository's `games/` folder instead.

use std::path::{Component, Path, PathBuf};

use game_maps_protocol::{Hotkey, HotkeyAction};
use serde::{Deserialize, Serialize};

use crate::mappacks::EXTRAS;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameEntry {
    pub id: String,
    pub name: String,
    pub process: String,
    /// Lets the launcher start the game through Steam.
    #[serde(default)]
    pub steam_app_id: Option<u32>,
    #[serde(default)]
    pub default_hotkeys: Vec<Hotkey>,
    /// Has an agent provider (live location, teleport); otherwise a static map.
    #[serde(default)]
    pub live_features: bool,
    /// The running game supplies the world. A separate pack can supply inventory icons.
    #[serde(default)]
    pub world_maps: bool,
    /// The game supports native map actions such as pins, pings or resource tracking.
    #[serde(default)]
    pub game_map: bool,
    /// Nobody else can play in it: the settings for friends don't apply.
    #[serde(default)]
    pub single_player: bool,
}

impl GameEntry {
    pub fn hotkeys(&self) -> Vec<Hotkey> {
        if self.default_hotkeys.is_empty() {
            vec![Hotkey { action: HotkeyAction::ToggleMap, vk: 0x4D, ctrl: false, shift: false, alt: false }]
        } else {
            self.default_hotkeys.clone()
        }
    }
}

/// Loads every `games/*/game.json`. Invalid entries are logged and skipped.
pub fn load_registry(games_dir: &Path) -> Vec<GameEntry> {
    let Ok(dirs) = std::fs::read_dir(games_dir) else {
        log::error!("games directory missing: {}", games_dir.display());
        return Vec::new();
    };
    let mut games: Vec<GameEntry> = dirs
        .flatten()
        .filter_map(|d| {
            let path = d.path().join("game.json");
            let text = std::fs::read_to_string(&path).ok()?;
            match serde_json::from_str::<GameEntry>(&text) {
                Ok(g) => Some(g),
                Err(e) => {
                    log::error!("invalid {}: {e}", path.display());
                    None
                }
            }
        })
        .collect();
    games.sort_by(|a, b| a.id.cmp(&b.id));
    games
}

/// Files that say a game runs anti-cheat, by the start of their lowercase names.
const ANTI_CHEAT_FILES: &[(&str, &str)] = &[("easyanticheat", "Easy Anti-Cheat"), ("start_protected_game", "Easy Anti-Cheat"), ("battleye", "BattlEye"), ("beservice", "BattlEye")];

/// The anti-cheat a game at `exe` comes with, if any. Loading into a game that has one
/// could get the player banned, and a game can gain one in an update, so it's checked
/// every run.
///
/// Looked for beside the exe and in every folder above it up to the game's own (the one in
/// Steam's `common`): Unreal games keep the exe in `<game>/<project>/Binaries/Win64`, and
/// the anti-cheat's files at the top.
pub fn anti_cheat_for(exe: &Path) -> Option<&'static str> {
    let in_common = |dir: &Path| dir.parent().and_then(Path::file_name).is_some_and(|n| n.eq_ignore_ascii_case("common"));
    let folders: Vec<&Path> = exe.ancestors().skip(1).collect();
    // Outside a Steam library there's no telling where the game ends: its exe's folder only.
    let depth = folders.iter().position(|dir| in_common(dir)).unwrap_or(0);
    folders.iter().take(depth + 1).find_map(|dir| anti_cheat_in(dir))
}

fn anti_cheat_in(folder: &Path) -> Option<&'static str> {
    std::fs::read_dir(folder).ok()?.flatten().find_map(|entry| {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        ANTI_CHEAT_FILES.iter().find(|(start, _)| name.starts_with(start)).map(|(_, product)| *product)
    })
}

/// The Steam build of the game at `exe`, from its `appmanifest_<id>.acf`.
pub fn steam_build(exe: &Path, app_id: u32) -> Option<String> {
    let steamapps = exe.ancestors().find(|p| p.file_name().is_some_and(|n| n.eq_ignore_ascii_case("steamapps")))?;
    let manifest = std::fs::read_to_string(steamapps.join(format!("appmanifest_{app_id}.acf"))).ok()?;
    manifest.lines().find_map(|line| {
        let mut parts = line.split('"').filter(|p| !p.trim().is_empty());
        (parts.next()? == "buildid").then(|| parts.next().map(str::to_owned)).flatten()
    })
}

/// Where asset requests are looked up.
pub struct AssetRoots<'a> {
    /// Game definitions bundled with the app (and, in development, all map data).
    pub games: &'a Path,
    /// Installed map packs (`<packs>/<game id>/...`, optional parts in
    /// `<packs>/extras/<part>/<game id>/<part>/...`).
    pub packs: &'a Path,
    /// Maps made from the running game (`<worlds>/<game id>/<world id>/...`).
    pub worlds: &'a Path,
    pub user: &'a Path,
    /// `games` has map data, too, and goes before `packs`: for development, where it's the
    /// repository and a pack downloaded by the installed app would otherwise hide what's being
    /// worked on.
    pub games_first: bool,
}

/// Resolves a protocol path (`games/...`, `worlds/...` or `user/...`) to the files that may serve it,
/// in priority order. Rejects traversal and absolute components.
pub fn resolve_asset(path: &str, roots: &AssetRoots) -> Vec<PathBuf> {
    let path = path.trim_start_matches('/');
    let Some((root, rest)) = path.split_once('/') else { return Vec::new() };
    let rel = Path::new(rest);
    if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Vec::new();
    }
    match root {
        "games" => {
            let inside = rel.components().nth(1).map(Component::as_os_str);
            // An optional part (`<id>/3d/...`, `<id>/guide/...`) has a folder of its own.
            // Packs have neither those nor the game's definition, which comes with the app
            // (see `tools/mappack/publish.py`), so they're the last place to look for one.
            let extra = EXTRAS.iter().find(|e| inside.is_some_and(|i| i == **e)).map(|part| roots.packs.join("extras").join(part).join(rel));
            let definition = inside.is_some_and(|i| i == "game.json");
            let (pack, bundled) = (roots.packs.join(rel), roots.games.join(rel));
            if definition {
                return vec![bundled, pack];
            }
            // The app comes with the definitions only: looking there for a tile the pack doesn't
            // have, which the map asks for all the time, would never find it.
            roots.games_first.then_some(bundled).into_iter().chain(extra).chain([pack]).collect()
        }
        "worlds" => vec![roots.worlds.join(rel)],
        "user" => vec![roots.user.join(rel)],
        _ => Vec::new(),
    }
}

pub fn content_type(path: &Path) -> &'static str {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return "application/octet-stream";
    };
    if ext.eq_ignore_ascii_case("webp") {
        "image/webp"
    } else if ext.eq_ignore_ascii_case("png") {
        "image/png"
    } else if ext.eq_ignore_ascii_case("jpg") || ext.eq_ignore_ascii_case("jpeg") {
        "image/jpeg"
    } else if ext.eq_ignore_ascii_case("svg") {
        "image/svg+xml"
    } else if ext.eq_ignore_ascii_case("json") {
        "application/json"
    } else if ext.eq_ignore_ascii_case("glb") {
        "model/gltf-binary"
    } else if ext.eq_ignore_ascii_case("gltf") {
        "model/gltf+json"
    } else {
        "application/octet-stream"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_only_inside_roots() {
        let (g, p, w, u) = (Path::new("C:/g"), Path::new("C:/p"), Path::new("C:/w"), Path::new("C:/u"));
        let roots = AssetRoots { games: g, packs: p, worlds: w, user: u, games_first: false };
        assert_eq!(resolve_asset("/games/sotf/tiles/0/0/0.webp", &roots), vec![p.join("sotf/tiles/0/0/0.webp")]);
        assert_eq!(resolve_asset("user/icons/a.png", &roots), vec![u.join("icons/a.png")]);
        assert_eq!(resolve_asset("worlds/valheim/world-1/pins.json", &roots), vec![w.join("valheim/world-1/pins.json")]);
        assert_eq!(resolve_asset("games/sotf/3d/index.json", &roots), vec![p.join("extras/3d/sotf/3d/index.json"), p.join("sotf/3d/index.json")]);
        assert_eq!(resolve_asset("games/tld/guide/guide.json", &roots), vec![p.join("extras/guide/tld/guide/guide.json"), p.join("tld/guide/guide.json")]);
        // The app's own, whatever a pack says.
        assert_eq!(resolve_asset("games/sotf/game.json", &roots), vec![g.join("sotf/game.json"), p.join("sotf/game.json")]);
        let local = AssetRoots { games_first: true, ..roots };
        assert_eq!(
            resolve_asset("games/sotf/3d/index.json", &local),
            vec![g.join("sotf/3d/index.json"), p.join("extras/3d/sotf/3d/index.json"), p.join("sotf/3d/index.json")]
        );
        assert_eq!(resolve_asset("games/sotf/pins.json", &local), vec![g.join("sotf/pins.json"), p.join("sotf/pins.json")]);
        assert!(resolve_asset("games/../secret", &roots).is_empty());
        assert!(resolve_asset("other/x", &roots).is_empty());
        assert!(resolve_asset("games//x/../../y", &roots).is_empty());
        // Elsewhere that's a folder's name.
        #[cfg(windows)]
        assert!(resolve_asset("games/C:/x", &roots).is_empty());
    }

    /// What [`resolve_asset`] goes by.
    #[test]
    fn the_app_comes_with_definitions_only() {
        for config in [include_str!("../tauri.conf.json"), include_str!("../tauri.linux.conf.json")] {
            let config: serde_json::Value = serde_json::from_str(config).unwrap();
            let bundled = config["bundle"]["resources"].as_object().unwrap().values().map(|to| to.as_str().unwrap());
            for file in bundled.filter(|to| to.starts_with("games/")) {
                assert!(file.ends_with("/game.json"), "{file} comes with the app, but is only looked for in the packs");
            }
        }
    }

    #[test]
    fn parses_sotf_game_json() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../games");
        let games = load_registry(&path);
        let sotf = games.iter().find(|g| g.id == "sons-of-the-forest").expect("sotf registered");
        assert_eq!(sotf.process, "SonsOfTheForest.exe");
        assert_eq!(sotf.steam_app_id, Some(1326470));
        assert_eq!(sotf.hotkeys()[0].vk, 0x4D);
    }

    #[test]
    fn finds_anti_cheat_in_a_game_folder() {
        let dir = std::env::temp_dir().join(format!("game-maps-ac-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("EasyAntiCheat")).unwrap();
        assert_eq!(anti_cheat_for(&dir.join("game.exe")), Some("Easy Anti-Cheat"));
        std::fs::remove_dir_all(dir.join("EasyAntiCheat")).unwrap();
        assert_eq!(anti_cheat_for(&dir.join("game.exe")), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn finds_anti_cheat_above_an_unreal_games_exe() {
        let root = std::env::temp_dir().join(format!("game-maps-ac-unreal-{}", std::process::id()));
        let common = root.join("steamapps").join("common");
        let game = common.join("Game");
        let exe = game.join("Project").join("Binaries").join("Win64").join("Game-Win64-Shipping.exe");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        assert_eq!(anti_cheat_for(&exe), None);
        // Another game's, next to this one: not this game's.
        std::fs::create_dir_all(common.join("EasyAntiCheat")).unwrap();
        assert_eq!(anti_cheat_for(&exe), None);
        std::fs::write(game.join("start_protected_game.exe"), b"").unwrap();
        assert_eq!(anti_cheat_for(&exe), Some("Easy Anti-Cheat"));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn outside_a_steam_library_only_the_exes_folder_counts() {
        let root = std::env::temp_dir().join(format!("game-maps-ac-loose-{}", std::process::id()));
        let game = root.join("Games").join("Game");
        std::fs::create_dir_all(game.join("bin")).unwrap();
        std::fs::create_dir_all(root.join("Games").join("BattlEye")).unwrap();
        assert_eq!(anti_cheat_for(&game.join("bin").join("game.exe")), None);
        std::fs::create_dir_all(game.join("bin").join("BattlEye")).unwrap();
        assert_eq!(anti_cheat_for(&game.join("bin").join("game.exe")), Some("BattlEye"));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn reads_the_steam_build() {
        let root = std::env::temp_dir().join(format!("game-maps-build-{}", std::process::id()));
        let game = root.join("steamapps").join("common").join("Game");
        std::fs::create_dir_all(&game).unwrap();
        std::fs::write(root.join("steamapps/appmanifest_7.acf"), "\"AppState\"\n{\n\t\"buildid\"\t\t\"123\"\n}\n").unwrap();
        assert_eq!(steam_build(&game.join("game.exe"), 7).as_deref(), Some("123"));
        assert_eq!(steam_build(&game.join("game.exe"), 8), None);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn every_category_is_in_one_group() {
        // Every game there is, so a new one is held to this without being added here.
        let games = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../games");
        let files: Vec<PathBuf> = std::fs::read_dir(&games).unwrap().flatten().map(|d| d.path().join("game.json")).filter(|f| f.exists()).collect();
        assert!(files.len() >= 5, "only {} games found in {}", files.len(), games.display());
        for file in files {
            let game: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
            let ids: Vec<&str> = game["categories"].as_array().unwrap().iter().map(|c| c["id"].as_str().unwrap()).collect();
            let grouped: Vec<&str> = game["groups"].as_array().unwrap().iter().flat_map(|g| g["categories"].as_array().unwrap()).map(|c| c.as_str().unwrap()).collect();
            for id in &grouped {
                assert!(ids.contains(id), "{id} isn't a category");
                assert_eq!(grouped.iter().filter(|g| *g == id).count(), 1, "{id} is in two groups");
            }
            // The player's own pins go in a group the app makes.
            for id in ids.iter().filter(|id| **id != "custom") {
                assert!(grouped.contains(id), "{id} isn't in a group");
            }
        }
    }

    #[test]
    fn parses_valheim_game_json() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../games");
        let games = load_registry(&path);
        let game = games.iter().find(|g| g.id == "valheim").expect("valheim registered");
        assert_eq!(game.process, "valheim.exe");
        assert_eq!(game.steam_app_id, Some(892970));
        assert!(game.live_features && game.world_maps);
    }

    #[test]
    fn parses_grounded2_game_json() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../games");
        let games = load_registry(&path);
        let game = games.iter().find(|g| g.id == "grounded-2").expect("grounded-2 registered");
        assert_eq!(game.process, "Grounded2Steam-Win64-Shipping.exe");
        assert_eq!(game.steam_app_id, Some(2661300));
        assert!(game.live_features && !game.world_maps && game.game_map);
    }

    #[test]
    fn parses_enshrouded_game_json() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../games");
        let games = load_registry(&path);
        let game = games.iter().find(|g| g.id == "enshrouded").expect("enshrouded registered");
        assert_eq!(game.process, "enshrouded.exe");
        assert_eq!(game.steam_app_id, Some(1203620));
        // A fixed world: its map is a map pack.
        assert!(!game.world_maps);
    }

    #[test]
    fn parses_subnautica2_game_json() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../games");
        let games = load_registry(&path);
        let game = games.iter().find(|g| g.id == "subnautica-2").expect("subnautica-2 registered");
        assert_eq!(game.process, "Subnautica2-Win64-Shipping.exe");
        assert_eq!(game.steam_app_id, Some(1962700));
        // A fixed world with native pings.
        assert!(game.live_features && !game.world_maps && game.game_map);
    }

    #[test]
    fn parses_sunkenland_game_json() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../games");
        let games = load_registry(&path);
        let game = games.iter().find(|g| g.id == "sunkenland").expect("sunkenland registered");
        assert_eq!(game.process, "Sunkenland.exe");
        assert_eq!(game.steam_app_id, Some(2080690));
        assert!(game.live_features);
    }

    #[test]
    fn parses_stranded_deep_game_json() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../games");
        let games = load_registry(&path);
        let game = games.iter().find(|g| g.id == "stranded-deep").expect("stranded deep registered");
        // Not Stranded_Deep_x64.exe: that's the launcher that picks the graphics API.
        assert_eq!(game.process, "Stranded_Deep.exe");
        assert_eq!(game.steam_app_id, Some(313120));
        assert!(game.live_features && game.world_maps);
    }

    #[test]
    fn parses_the_long_dark_game_json() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../games");
        let games = load_registry(&path);
        let game = games.iter().find(|g| g.id == "the-long-dark").expect("the long dark registered");
        // Survival; Wintermute and the fifth episode run as tld.exe of their own, under tld_dlc.
        assert_eq!(game.process, "tld.exe");
        assert_eq!(game.steam_app_id, Some(305620));
        // A fixed world of regions and buildings, on the game's own map too, played alone.
        assert!(game.live_features && !game.world_maps && game.game_map && game.single_player);
    }
}
