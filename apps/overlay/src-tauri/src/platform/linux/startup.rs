//! What happens before the app itself starts: choosing its display, and starting together
//! with a game from Steam's launch options.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt as _, OsStringExt as _};
use std::os::unix::process::CommandExt as _;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::LazyLock;

use rustix::event::{poll, PollFd, PollFlags};
use rustix::process::{pidfd_open, Pid, PidfdFlags};
use tauri::AppHandle;

use super::display::Display;
use crate::BACKGROUND_ARG;

/// In a game's launch options, before `%command%`: starts the app in the background and then
/// the game. In Game mode there's no other way to have both.
const WITH_GAME_ARG: &str = "--with-game";
/// Followed by a process id: quit when that process ends. Steam counts a game as running
/// until everything started with it has ended.
const UNTIL_EXIT_ARG: &str = "--until-exit";

/// Called first thing, while there's only the one thread.
pub fn before_start() {
    // Before anything here changes it.
    LazyLock::force(&GIVEN_ENVIRONMENT);
    let mut args = std::env::args_os().skip(1);
    if args.next().is_some_and(|arg| arg == WITH_GAME_ARG) {
        start_with_game(args.collect());
    }
    // XWayland instead of Wayland (see `display`).
    std::env::set_var("GDK_BACKEND", "x11");
    if let Some(first) = first_gamescope_display() {
        std::env::set_var("DISPLAY", first);
    }
}

/// Starts the app in the background, then becomes the game.
fn start_with_game(command: Vec<OsString>) -> ! {
    let Some((program, args)) = command.split_first() else {
        eprintln!("Game Maps: {WITH_GAME_ARG} goes before %command% in a game's launch options");
        std::process::exit(2);
    };
    // The AppImage's start script goes to a folder of its own. What it leaves alone is the
    // variable a shell keeps the folder in.
    let from_appimage = appdir().is_some();
    if from_appimage {
        if let Some(folder) = std::env::var_os("PWD").map(PathBuf::from).filter(|folder| folder.is_absolute() && folder.is_dir()) {
            if let Err(e) = std::env::set_current_dir(&folder) {
                eprintln!("Game Maps cannot go back to {}: {e}", folder.display());
            }
        }
    }
    let own = std::env::var_os("APPIMAGE").filter(|_| from_appimage).map_or_else(std::env::current_exe, |appimage| Ok(appimage.into()));
    let started = own.and_then(|app| {
        Command::new(app)
            .args([BACKGROUND_ARG, UNTIL_EXIT_ARG, &std::process::id().to_string()])
            .env_clear()
            // Steam's own libraries and its overlay are for the game.
            .envs(environment_for_others().filter(|(name, _)| name != "LD_PRELOAD" && name != "LD_LIBRARY_PATH"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .spawn()
    });
    if let Err(e) = started {
        // The game comes first.
        eprintln!("Game Maps did not start: {e}");
    }
    let failed = Command::new(program).args(args).env_clear().envs(environment_for_others()).exec();
    eprintln!("Game Maps cannot start {}: {failed}", program.to_string_lossy());
    std::process::exit(127);
}

/// Quits the app when the game it was started with does.
pub fn quit_with_game(app: &AppHandle) {
    let mut args = std::env::args().skip_while(|arg| arg != UNTIL_EXIT_ARG).skip(1);
    let Some(game) = args.next().and_then(|pid| Pid::from_raw(pid.parse().ok()?)) else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        // Without one the process has ended already.
        if let Ok(game) = pidfd_open(game, PidfdFlags::empty()) {
            while poll(&mut [PollFd::new(&game, PollFlags::IN)], None).is_err() {}
        }
        log::info!("the game has closed; quitting with it");
        app.exit(0);
    });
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
}
