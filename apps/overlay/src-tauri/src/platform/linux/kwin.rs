//! Games that draw on Wayland themselves (Proton can be told to), on KDE Plasma. Wayland lets
//! no program see another's windows, but Plasma's window manager runs scripts, and one of
//! those can say which window is in front and where. The overlay itself stays a window on
//! XWayland, which KWin shows above a fullscreen game.

use std::sync::{Mutex, OnceLock};

use zbus::blocking::{fdo::DBusProxy, Connection};

use super::display::display;
use super::events::wake;
use crate::lock;

const KWIN: &str = "org.kde.KWin";
const SCRIPTING: (&str, &str) = ("/Scripting", "org.kde.kwin.Scripting");
/// What KWin calls the script.
const NAME: &str = "game-maps";
const SCRIPT: &str = include_str!("kwin.js");

/// A window that's in front, and where: in parts of the whole desktop, since Wayland's
/// pixels aren't X's on a scaled screen.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Front {
    pub pid: u32,
    pub area: [f64; 4],
}

#[derive(Default)]
struct Seen {
    front: Option<Front>,
    /// The game being followed, and its window when that was last in front.
    followed: Option<u32>,
    game: Option<Front>,
}

static SEEN: Mutex<Seen> = Mutex::new(Seen { front: None, followed: None, game: None });

struct Session {
    bus: Connection,
    kwin_pid: u32,
}

static SESSION: OnceLock<Session> = OnceLock::new();

/// What the script calls.
struct Receiver;

#[zbus::interface(name = "com.gamemaps.Overlay")]
impl Receiver {
    fn in_front(&self, window: &str) {
        if seen(&mut lock(&SEEN), parse(window)) {
            wake();
        }
    }
}

/// Takes in a report. Returns whether it changes anything for the overlay: not when some
/// other program's window is moved.
fn seen(seen: &mut Seen, front: Option<Front>) -> bool {
    let pid = front.map(|f| f.pid);
    let is_game = pid.is_some() && pid == seen.followed;
    let changed = pid != seen.front.map(|f| f.pid) || (is_game && front != seen.game);
    if is_game {
        seen.game = front;
    }
    seen.front = front;
    changed
}

/// The process id and the area. `None` if no window is in front.
fn parse(window: &str) -> Option<Front> {
    let mut parts = window.split(' ');
    let pid = parts.next()?.parse().ok().filter(|&pid| pid != 0)?;
    let mut number = || parts.next()?.parse().ok().filter(|n: &f64| n.is_finite());
    Some(Front { pid, area: [number()?, number()?, number()?, number()?] })
}

/// Starts listening to KWin, if that's the desktop.
pub fn listen() {
    if !display().is_some_and(|display| display.gamescope.is_none() && display.is_xwayland()) {
        return;
    }
    if let Err(e) = start() {
        log::info!("only games on XWayland can be seen: {e}");
    }
}

fn start() -> Result<(), Box<dyn std::error::Error>> {
    let bus = Connection::session()?;
    let kwin_pid = DBusProxy::new(&bus)?.get_connection_unix_process_id(KWIN.try_into()?)?;
    bus.object_server().at("/", Receiver)?;
    let name = bus.unique_name().ok_or("no name on the session bus")?.to_string();
    let file = std::path::Path::new(&std::env::var("XDG_RUNTIME_DIR")?).join("game-maps-kwin.js");
    std::fs::write(&file, SCRIPT.replace("$BUS_NAME", &name))?;
    // Left there by a run that was killed.
    unload(&bus)?;
    call(&bus, "loadScript", &(file.to_str().ok_or("the runtime folder's path isn't text")?, NAME))?;
    let _ = SESSION.set(Session { bus: bus.clone(), kwin_pid });
    call(&bus, "start", &())?;
    Ok(())
}

fn call<B: serde::Serialize + zbus::zvariant::DynamicType>(bus: &Connection, method: &str, arguments: &B) -> zbus::Result<zbus::Message> {
    let (path, interface) = SCRIPTING;
    bus.call_method(Some(KWIN), path, Some(interface), method, arguments)
}

fn unload(bus: &Connection) -> zbus::Result<()> {
    call(bus, "unloadScript", &NAME).map(drop)
}

/// Takes the script out of KWin again.
pub fn stop_listening() {
    if let Some(session) = SESSION.get() {
        let _ = unload(&session.bus);
    }
}

/// The game whose window to remember.
pub fn follow(game: Option<u32>) {
    let mut seen = lock(&SEEN);
    seen.followed = game;
    seen.game = seen.front.filter(|front| Some(front.pid) == game);
}

/// The window in front as KWin has it, Wayland's included.
pub fn front() -> Option<Front> {
    lock(&SEEN).front
}

/// The followed game's window, if it has been in front.
pub fn game() -> Option<Front> {
    lock(&SEEN).game
}

/// Whether the process is KWin: it holds X's focus while a Wayland window is in front.
pub fn is_kwin(pid: u32) -> bool {
    SESSION.get().is_some_and(|session| session.kwin_pid == pid)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_the_script_says() {
        assert_eq!(parse("42 0 0.5 0.25 1"), Some(Front { pid: 42, area: [0.0, 0.5, 0.25, 1.0] }));
        assert_eq!(parse("0 0 0 1 1"), None);
        assert_eq!(parse("42 0 NaN 1 1"), None);
        assert_eq!(parse(""), None);
    }

    #[test]
    fn keeps_the_games_window_while_another_is_in_front() {
        let window = |pid, left| Some(Front { pid, area: [left, 0.0, 0.5, 1.0] });
        let mut state = Seen { followed: Some(1), ..Seen::default() };
        assert!(seen(&mut state, window(1, 0.0)));
        assert!(!seen(&mut state, window(1, 0.0)));
        assert!(seen(&mut state, window(1, 0.5)));
        assert!(seen(&mut state, window(2, 0.0)));
        assert!(!seen(&mut state, window(2, 0.1)));
        assert_eq!(state.game, window(1, 0.5));
        assert!(seen(&mut state, None));
    }
}
