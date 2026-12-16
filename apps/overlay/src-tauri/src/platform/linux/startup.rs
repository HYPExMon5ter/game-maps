//! What happens before the app itself starts: choosing its display, and starting together
//! with a game from Steam's launch options.

use std::ffi::{OsStr, OsString};
use std::os::unix::ffi::{OsStrExt as _, OsStringExt as _};
use std::os::unix::process::CommandExt as _;
use std::process::{Command, Stdio};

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
    let mut args = std::env::args_os().skip(1);
    if args.next().is_some_and(|arg| arg == WITH_GAME_ARG) {
        start_with_game(args.collect());
    }
    // XWayland instead of Wayland (see `display`), also where this isn't an AppImage, which
    // has it set already.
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
    let own = std::env::var_os("APPIMAGE").map_or_else(std::env::current_exe, |appimage| Ok(appimage.into()));
    let started = own.and_then(|app| {
        Command::new(app)
            .args([BACKGROUND_ARG, UNTIL_EXIT_ARG, &std::process::id().to_string()])
            .env_clear()
            // Steam's own libraries and its overlay are for the game.
            .envs(environment_for_others().into_iter().filter(|(name, _)| name != "LD_PRELOAD" && name != "LD_LIBRARY_PATH"))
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

/// This process's environment without what the AppImage put in it, for starting programs
/// that aren't part of it.
pub fn environment_for_others() -> Vec<(OsString, OsString)> {
    let variables = std::env::vars_os().collect();
    match std::env::var_os("APPDIR") {
        Some(appdir) => without_appimage(variables, &appdir),
        None => variables,
    }
}

fn without_appimage(variables: Vec<(OsString, OsString)>, appdir: &OsStr) -> Vec<(OsString, OsString)> {
    /// Said by the AppImage about itself, and what its start script sets for GTK.
    const OWN: &[&str] = &["APPDIR", "APPIMAGE", "ARGV0", "OWD", "GDK_BACKEND", "GTK_THEME"];
    variables
        .into_iter()
        .filter(|(name, _)| OWN.iter().all(|own| name != own))
        .filter_map(|(name, value)| {
            let inside = |path: &[u8]| path.starts_with(appdir.as_bytes());
            let parts: Vec<&[u8]> = value.as_bytes().split(|&b| b == b':').collect();
            if !parts.iter().any(|part| inside(part)) {
                return Some((name, value));
            }
            // It adds its folders to the ones that were there.
            let kept = parts.into_iter().filter(|part| !part.is_empty() && !inside(part)).collect::<Vec<_>>().join(&b':');
            (!kept.is_empty()).then(|| (name, OsString::from_vec(kept)))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn others_get_the_environment_as_it_was() {
        let variables = [
            ("APPDIR", "/tmp/.mount_GameMa1"),
            ("PATH", "/tmp/.mount_GameMa1/usr/bin:/usr/bin:/bin"),
            ("LD_LIBRARY_PATH", "/tmp/.mount_GameMa1/usr/lib:"),
            ("GDK_BACKEND", "x11"),
            ("LD_PRELOAD", ":/steam/gameoverlayrenderer.so"),
            ("SteamAppId", "892970"),
        ];
        let kept = without_appimage(variables.map(|(n, v)| (n.into(), v.into())).to_vec(), OsStr::new("/tmp/.mount_GameMa1"));
        let expected = [("PATH", "/usr/bin:/bin"), ("LD_PRELOAD", ":/steam/gameoverlayrenderer.so"), ("SteamAppId", "892970")];
        assert_eq!(kept, expected.map(|(n, v)| (n.into(), v.into())));
    }
}
