//! Starting: choosing the display before the app itself starts, and starting together with a
//! game from Steam's launch options.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt as _, OsStringExt as _};
use std::os::unix::fs::PermissionsExt as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::LazyLock;

use rustix::event::{poll, PollFd, PollFlags};
use rustix::process::{pidfd_open, Pid, PidfdFlags};
use tauri::{AppHandle, Manager};

use super::display::Display;
use super::system::home;
use crate::files::write_atomic;
use crate::BACKGROUND_ARG;

/// Followed by a process id: quit when that process ends. Steam counts a game as running
/// until everything started with it has ended.
const UNTIL_EXIT_ARG: &str = "--until-exit";
/// The script for Steam's launch options, in the app's data folder.
const SCRIPT: &str = "with-game";

/// Called first thing, while there's only the one thread.
pub fn before_start() {
    // Before anything here changes it.
    LazyLock::force(&GIVEN_ENVIRONMENT);
    // XWayland instead of Wayland (see `display`).
    std::env::set_var("GDK_BACKEND", "x11");
    if let Some(first) = first_gamescope_display() {
        std::env::set_var("DISPLAY", first);
    }
}

/// Keeps the files that start the app pointing at where it is now: the player can move it.
pub fn remember_location(app: &AppHandle) {
    if let Err(e) = write_script(app) {
        log::warn!("cannot keep the script that starts Game Maps with a game: {e}");
    }
    if let Err(e) = correct_autostart(app) {
        log::warn!("cannot keep the entry that starts Game Maps at login: {e}");
    }
}

/// What to start to start the app: the AppImage, if it's one.
fn program(app: &AppHandle) -> std::io::Result<String> {
    let program = match app.env().appimage {
        Some(appimage) => PathBuf::from(appimage),
        None => std::env::current_exe()?,
    };
    program.into_os_string().into_string().map_err(|_| std::io::Error::other("its path isn't text"))
}

fn write_script(app: &AppHandle) -> std::io::Result<()> {
    let script = script_path(app)?;
    let wanted = script_for(&program(app)?);
    if std::fs::read(&script).is_ok_and(|there| there == wanted.as_bytes()) {
        return Ok(());
    }
    write_atomic(&script, wanted.as_bytes())?;
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
}

/// Corrects the entry the autostart plugin wrote, if there is one. The plugin doesn't quote
/// the path, so one with a space in it wouldn't start. The rest stays: desktops note there
/// that the player turned it off.
fn correct_autostart(app: &AppHandle) -> std::io::Result<()> {
    let folder = app.path().config_dir().map_err(std::io::Error::other)?.join("autostart");
    let entry = folder.join(format!("{}.desktop", app.package_info().name));
    let Ok(there) = std::fs::read_to_string(&entry) else { return Ok(()) };
    let corrected = with_exec(&there, &program(app)?);
    if corrected == there {
        return Ok(());
    }
    write_atomic(&entry, corrected.as_bytes())
}

/// The desktop entry, starting `program` in the background.
fn with_exec(entry: &str, program: &str) -> String {
    // Quoted for `Exec`, and the backslashes of that once more for the file.
    let quoted: String = program
        .chars()
        .map(|c| match c {
            '\\' => r"\\\\".to_owned(),
            '"' | '`' | '$' => format!(r"\\{c}"),
            '%' => "%%".to_owned(),
            _ => c.to_string(),
        })
        .collect();
    let exec = format!("Exec=\"{quoted}\" {BACKGROUND_ARG}");
    let lines: Vec<&str> = entry.lines().map(|line| if line.starts_with("Exec=") { &exec } else { line }).collect();
    lines.join("\n") + "\n"
}

fn script_path(app: &AppHandle) -> std::io::Result<PathBuf> {
    Ok(app.path().app_local_data_dir().map_err(std::io::Error::other)?.join(SCRIPT))
}

/// Starts the app in the background, for as long as the game runs. In Game mode there's no
/// other way to have both. It's a script and not the app itself so that the game starts
/// whatever has become of the app, and in the environment Steam gave it.
fn script_for(program: &str) -> String {
    let program = quoted(program);
    format!(
        r#"#!/bin/sh
# Written by Game Maps each time it starts. It starts Game Maps together with a game, from the
# game's launch options in Steam:
#     with-game & %command%
# or, for a game in a gamescope of its own:
#     gamescope -f -- with-game %command%
[ $# -eq 0 ] && game=$PPID || game=$$
# Steam's own libraries and its overlay are for the game.
env -u LD_PRELOAD -u LD_LIBRARY_PATH {program} {BACKGROUND_ARG} {UNTIL_EXIT_ARG} "$game" </dev/null >/dev/null 2>&1 &
[ $# -eq 0 ] || exec "$@"
"#
    )
}

/// As one word for a shell.
fn quoted(word: &str) -> String {
    format!("'{}'", word.replace('\'', r"'\''"))
}

/// What goes into a game's launch options in Steam, to start the app with it.
pub fn launch_option(app: &AppHandle) -> Option<String> {
    let script = script_path(app).ok()?;
    Some(format!("{} & %command%", script_word(&script, Path::new(&home()))))
}

/// The script's path for the line in Steam, without the player's name if it can be.
fn script_word(script: &Path, home: &Path) -> String {
    let plain = |path: &&str| path.bytes().all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b));
    match script.strip_prefix(home).ok().and_then(Path::to_str).filter(plain) {
        Some(inside) => format!("~/{inside}"),
        None => quoted(&script.to_string_lossy()),
    }
}

/// How many games the app was started with still run. None if the player started it.
static STARTED_WITH: AtomicUsize = AtomicUsize::new(0);

/// Quits the app when the game it was started with ends, if it was: `args` says so.
pub fn quit_with_game(app: &AppHandle, args: &[String]) {
    let Some(game) = game_in(args) else { return };
    STARTED_WITH.fetch_add(1, Ordering::SeqCst);
    let app = app.clone();
    std::thread::spawn(move || {
        // Without one the process has ended already.
        if let Ok(game) = pidfd_open(game, PidfdFlags::empty()) {
            while poll(&mut [PollFd::new(&game, PollFlags::IN)], None).is_err() {}
        }
        if STARTED_WITH.fetch_sub(1, Ordering::SeqCst) == 1 {
            log::info!("the game has closed; quitting with it");
            app.exit(0);
        }
    });
}

/// The app was started once more while it runs. If it's here because of a game, and so is
/// this, it stays for both.
pub fn started_again(app: &AppHandle, args: &[String]) {
    if STARTED_WITH.load(Ordering::SeqCst) > 0 {
        quit_with_game(app, args);
    }
}

fn game_in(args: &[String]) -> Option<Pid> {
    Pid::from_raw(args.iter().skip_while(|arg| *arg != UNTIL_EXIT_ARG).nth(1)?.parse().ok()?)
}

/// The name of gamescope's first display, if the app is on another one of them: only there
/// does gamescope take overlays.
fn first_gamescope_display() -> Option<String> {
    let current = Display::connect(None).ok()?;
    if current.gamescope? == 0 {
        return None;
    }
    std::fs::read_dir("/tmp/.X11-unix")
        .ok()?
        .flatten()
        .filter_map(|socket| Some(format!(":{}", socket.file_name().to_str()?.strip_prefix('X')?)))
        .find(|name| Display::connect(Some(name)).is_ok_and(|display| display.gamescope == Some(0)))
}

/// What Steam or the desktop started the app with.
static GIVEN_ENVIRONMENT: LazyLock<Vec<(OsString, OsString)>> = LazyLock::new(|| {
    let variables = std::env::vars_os().collect();
    match appdir() {
        Some(appdir) => without_appimage(variables, &appdir),
        None => variables,
    }
});

/// The environment for programs that aren't part of the app: as it was given, without what
/// the AppImage and the app itself put in it.
pub fn environment_for_others() -> impl Iterator<Item = (OsString, OsString)> {
    GIVEN_ENVIRONMENT.iter().cloned()
}

/// Where the AppImage this runs from is mounted. `None` if it isn't one: the variable can
/// also be another program's.
fn appdir() -> Option<OsString> {
    let appdir = std::env::var_os("APPDIR").filter(|dir| !dir.is_empty())?;
    std::env::current_exe().is_ok_and(|exe| exe.starts_with(&appdir)).then_some(appdir)
}

/// Undoes what the AppImage's start scripts do (linuxdeploy's `AppRun` and its GTK plugin).
fn without_appimage(variables: Vec<(OsString, OsString)>, appdir: &OsStr) -> Vec<(OsString, OsString)> {
    const OWN: &[&str] = &[
        "APPDIR",
        "APPIMAGE",
        "ARGV0",
        "OWD",
        "GTK_THEME",
        "PYTHONDONTWRITEBYTECODE",
        // Filled in with another variable's value, so what they were is lost.
        "GST_PLUGIN_SYSTEM_PATH",
        "GST_PLUGIN_SYSTEM_PATH_1_0",
    ];
    variables
        .into_iter()
        .filter(|(name, _)| OWN.iter().all(|own| name != own))
        .filter_map(|(name, value)| {
            let parts: Vec<&[u8]> = value.as_bytes().split(|&b| b == b':').collect();
            // Its own folders go before the ones that were there.
            let Some(last) = parts.iter().rposition(|part| part.starts_with(appdir.as_bytes())) else { return Some((name, value)) };
            let mut given = &parts[last + 1..];
            if name == "XDG_DATA_DIRS" && given.first() == Some(&b"/usr/share".as_slice()) {
                // This one, too.
                given = &given[1..];
            }
            let given = given.join(&b':');
            (!given.is_empty()).then(|| (name, OsString::from_vec(given)))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn given(variables: &[(&str, &str)]) -> Vec<(String, String)> {
        let variables = variables.iter().map(|(n, v)| (n.into(), v.into())).collect();
        let given = without_appimage(variables, OsStr::new("/tmp/.mount_GameMa1"));
        given.into_iter().map(|(n, v)| (n.into_string().unwrap(), v.into_string().unwrap())).collect()
    }

    #[test]
    fn others_get_the_environment_as_it_was() {
        let kept = given(&[
            ("APPDIR", "/tmp/.mount_GameMa1"),
            ("PATH", "/tmp/.mount_GameMa1/usr/bin/:/tmp/.mount_GameMa1/sbin/:/usr/bin:/bin"),
            ("LD_LIBRARY_PATH", "/tmp/.mount_GameMa1/usr/lib/:/tmp/.mount_GameMa1/lib64/::/steam/ubuntu12_32"),
            ("PYTHONHOME", "/tmp/.mount_GameMa1/usr/"),
            ("PYTHONDONTWRITEBYTECODE", "1"),
            ("GST_PLUGIN_SYSTEM_PATH_1_0", "/tmp/.mount_GameMa1/usr/lib/gstreamer-1.0:/usr/lib/qt/plugins"),
            ("GTK_THEME", "Adwaita:light"),
            ("GDK_BACKEND", "wayland"),
            ("LD_PRELOAD", ":/steam/gameoverlayrenderer.so"),
            ("SteamAppId", "892970"),
        ]);
        let expected = [
            ("PATH", "/usr/bin:/bin"),
            ("LD_LIBRARY_PATH", ":/steam/ubuntu12_32"),
            ("GDK_BACKEND", "wayland"),
            ("LD_PRELOAD", ":/steam/gameoverlayrenderer.so"),
            ("SteamAppId", "892970"),
        ];
        assert_eq!(kept, expected.map(|(n, v)| (n.to_owned(), v.to_owned())));
    }

    #[test]
    fn others_get_the_data_folders_they_had() {
        let own = "/tmp/.mount_GameMa1/usr/share/:/tmp/.mount_GameMa1/usr/share:/usr/share:";
        assert_eq!(given(&[("XDG_DATA_DIRS", own)]), []);
        let had = "/usr/share:/var/lib/flatpak/exports/share";
        assert_eq!(given(&[("XDG_DATA_DIRS", &format!("{own}{had}"))]), [("XDG_DATA_DIRS".to_owned(), had.to_owned())]);
    }

    #[test]
    fn the_script_starts_the_app_and_the_game() {
        let dir = std::env::temp_dir().join(format!("game-maps-script-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let program = |path: &Path, text: &str| {
            std::fs::write(path, text).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        };
        // Says what it was started with, and whether Steam's libraries were left out.
        let app = dir.join("it's my app");
        program(&app, "#!/bin/sh\necho \"app $* [$LD_LIBRARY_PATH]\" >> \"$SAID\"\n");
        let script = dir.join(SCRIPT);
        program(&script, &script_for(app.to_str().unwrap()));
        let said = dir.join("said");
        let run = |line: &str| {
            let _ = std::fs::remove_file(&said);
            let mut shell = std::process::Command::new("sh");
            shell.args(["-c", line]).env("WITH_GAME", &script).env("SAID", &said).env("LD_LIBRARY_PATH", "/steam");
            let shell = shell.output().unwrap();
            let mut lines: Vec<String> = std::fs::read_to_string(&said).unwrap_or_default().lines().map(Into::into).collect();
            lines.sort();
            (String::from_utf8(shell.stdout).unwrap().trim().to_owned(), lines)
        };
        // In the background, until the shell with the game ends.
        let (shell, lines) = run(r#""$WITH_GAME" & echo "game [$LD_LIBRARY_PATH]" >> "$SAID"; echo $$; sleep 0.5"#);
        assert_eq!(lines, [format!("app --background --until-exit {shell} []"), "game [/steam]".into()]);
        // Before the game, which it then becomes.
        let (game, lines) = run(r#""$WITH_GAME" sh -c 'echo "game $1 [$LD_LIBRARY_PATH]" >> "$SAID"; echo $$; sleep 0.5' sh "a b""#);
        assert_eq!(lines, [format!("app --background --until-exit {game} []"), "game a b [/steam]".into()]);
        // The game starts, whatever is missing.
        std::fs::remove_file(&app).unwrap();
        assert_eq!(run(r#""$WITH_GAME" echo game"#).0, "game");
        std::fs::remove_file(&script).unwrap();
        assert_eq!(run(r#""$WITH_GAME" & echo game"#).0, "game");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_line_for_steam_leaves_out_the_players_name() {
        let home = Path::new("/home/deck");
        assert_eq!(script_word(Path::new("/home/deck/.local/share/app/with-game"), home), "~/.local/share/app/with-game");
        assert_eq!(script_word(Path::new("/home/deck/my data/with-game"), home), "'/home/deck/my data/with-game'");
        assert_eq!(script_word(Path::new("/data/with-game"), home), "'/data/with-game'");
    }

    #[test]
    fn starts_at_login_from_any_folder() {
        let entry = "[Desktop Entry]\nName=Game Maps\nExec=/old/Game Maps.AppImage --background\nHidden=true";
        let corrected = |exec| format!("[Desktop Entry]\nName=Game Maps\nExec={exec} --background\nHidden=true\n");
        let wanted = corrected(r#""/home/deck/Área de Trabalho/Game Maps.AppImage""#);
        assert_eq!(with_exec(entry, "/home/deck/Área de Trabalho/Game Maps.AppImage"), wanted);
        assert_eq!(with_exec(&wanted, "/home/deck/Área de Trabalho/Game Maps.AppImage"), wanted);
        assert_eq!(with_exec(entry, r#"/a "b" $c\100%"#), corrected(r#""/a \\"b\\" \\$c\\\\100%%""#));
    }

    #[test]
    fn knows_which_game_it_was_started_with() {
        let game = |args: &[&str]| game_in(&args.iter().map(|arg| (*arg).to_owned()).collect::<Vec<_>>());
        assert_eq!(game(&["app", "--background", "--until-exit", "42"]), Pid::from_raw(42));
        assert_eq!(game(&["app", "--background"]), None);
        assert_eq!(game(&["app", "--until-exit"]), None);
        assert_eq!(game(&["app", "--until-exit", "game"]), None);
    }
}
