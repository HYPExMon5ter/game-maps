//! What the X server tells the overlay's watcher: another window came to the front, or a
//! window moved. That the game exited comes from the kernel.

use std::os::fd::{AsFd as _, OwnedFd};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use rustix::event::{eventfd, poll, EventfdFlags, PollFd, PollFlags, Timespec};
use rustix::process::{pidfd_open, Pid, PidfdFlags};
use x11rb::connection::Connection as _;
use x11rb::protocol::xproto::{ChangeWindowAttributesAux, ConnectionExt as _, EventMask, Window};
use x11rb::protocol::Event;

use super::display::Display;
use super::{kwin, window};
use crate::platform::Happened;

/// Written to for ending the wait.
static WAKE: OnceLock<OwnedFd> = OnceLock::new();

/// Ends the wait: something changed that the X server doesn't announce.
pub fn wake() {
    if let Some(wake) = WAKE.get() {
        let _ = rustix::io::write(wake, &1u64.to_ne_bytes());
    }
}

struct Game {
    pid: u32,
    /// Readable once the game has exited. `None` if it can't be waited for; the overlay then
    /// notices within its heartbeat.
    exit: Option<OwnedFd>,
}

impl Game {
    fn new(pid: u32) -> Self {
        let exit = i32::try_from(pid).ok().and_then(Pid::from_raw).and_then(|pid| pidfd_open(pid, PidfdFlags::empty()).ok());
        Self { pid, exit }
    }
}

pub struct Events {
    /// A connection of its own: events come in on the one that asked for them.
    display: Option<Display>,
    game: Option<Game>,
}

impl Events {
    pub fn listen() -> Self {
        if let Ok(wake) = eventfd(0, EventfdFlags::NONBLOCK | EventfdFlags::CLOEXEC) {
            let _ = WAKE.set(wake);
        }
        kwin::listen();
        Self { display: Display::connect(None).ok().filter(listen_to_root), game: None }
    }

    /// Whether changes of windows are reported. Without a window manager that says which one
    /// is active, they have to be looked for.
    pub fn hears_windows(&self) -> bool {
        self.display.as_ref().is_some_and(|d| d.gamescope.is_some() || d.numbers(d.root, d.atoms._NET_SUPPORTED).contains(&d.atoms._NET_ACTIVE_WINDOW))
    }

    /// The game whose window and end to hear about from now on.
    pub fn follow(&mut self, game: Option<u32>) {
        if self.game.as_ref().map(|g| g.pid) != game {
            window::follow(game);
            self.game = game.map(Game::new);
        }
    }

    /// Waits until something happens, for `timeout` at most.
    pub fn wait(&mut self, timeout: Option<Duration>) -> Happened {
        let deadline = timeout.map(|t| Instant::now() + t);
        loop {
            // Some may have come in with the answer to something else.
            let mut happened = self.read_events();
            let left = if happened == Happened::default() { deadline.map(|d| d.saturating_duration_since(Instant::now())) } else { Some(Duration::ZERO) };
            let [x, woken, exited] = self.poll(left);
            if woken {
                happened.front_changed = true;
                let _ = WAKE.get().map(|wake| rustix::io::read(wake, &mut [0u8; 8]));
            }
            if exited {
                happened.game_exited = true;
                // It stays readable from here on: never waited for again.
                if let Some(game) = &mut self.game {
                    game.exit = None;
                }
            }
            let over = deadline.is_some_and(|d| Instant::now() >= d);
            if happened != Happened::default() || (over && !x) {
                return happened;
            }
        }
    }

    /// Waits for the X server, [`wake`] or the game's end, and says which it was.
    fn poll(&self, timeout: Option<Duration>) -> [bool; 3] {
        let sources = [
            self.display.as_ref().map(|d| d.connection.stream().as_fd()),
            WAKE.get().map(|wake| wake.as_fd()),
            self.game.as_ref().and_then(|g| g.exit.as_ref()).map(|exit| exit.as_fd()),
        ];
        let mut waiting: Vec<PollFd<'_>> = sources.iter().flatten().map(|fd| PollFd::from_borrowed_fd(*fd, PollFlags::IN)).collect();
        let timeout = timeout.map(|t| Timespec { tv_sec: t.as_secs() as _, tv_nsec: t.subsec_nanos() as _ });
        if poll(&mut waiting, timeout.as_ref()).is_err() {
            return [false; 3];
        }
        let mut ready = waiting.iter().map(|source| !source.revents().is_empty());
        sources.map(|source| source.is_some() && ready.next().unwrap_or(false))
    }

    /// What the X server has sent so far.
    fn read_events(&mut self) -> Happened {
        let mut happened = Happened::default();
        let Some(display) = &self.display else { return happened };
        loop {
            match display.connection.poll_for_event() {
                Ok(Some(Event::PropertyNotify(changed))) => {
                    let atoms = &display.atoms;
                    let who_is_in_front = [
                        atoms._NET_ACTIVE_WINDOW,
                        atoms.GAMESCOPE_FOCUSED_APP,
                        atoms.GAMESCOPE_FOCUSED_APP_GFX,
                        atoms.GAMESCOPE_FOCUSED_WINDOW,
                        atoms.STEAM_INPUT_FOCUS,
                    ];
                    happened.front_changed |= who_is_in_front.contains(&changed.atom);
                }
                Ok(Some(Event::CreateNotify(created))) if display.gamescope.is_some() => listen_to_steam(display, created.window),
                // Whose window it was can't be told: the window manager puts each in a frame.
                Ok(Some(Event::ConfigureNotify(_) | Event::MapNotify(_) | Event::UnmapNotify(_))) => happened.game_moved = self.game.is_some(),
                Ok(Some(_)) => {}
                Ok(None) => return happened,
                Err(e) => {
                    log::warn!("lost the X display: {e}");
                    self.display = None;
                    return happened;
                }
            }
        }
    }
}

/// Asks for what happens to the windows on the screen, and to what the window manager says.
fn listen_to_root(display: &Display) -> bool {
    let wanted = ChangeWindowAttributesAux::new().event_mask(EventMask::SUBSTRUCTURE_NOTIFY | EventMask::PROPERTY_CHANGE);
    let listening = display.connection.change_window_attributes(display.root, &wanted).is_ok_and(|request| request.check().is_ok());
    if display.gamescope.is_some() {
        display.top_windows().into_iter().for_each(|w| listen_to_steam(display, w));
    }
    listening
}

/// In Game mode, what Steam says on its own window is the only sign of its menu opening.
/// Any window can be Steam's: it makes new ones.
fn listen_to_steam(display: &Display, window: Window) {
    let wanted = ChangeWindowAttributesAux::new().event_mask(EventMask::PROPERTY_CHANGE);
    let _ = display.connection.change_window_attributes(window, &wanted);
    let _ = display.connection.flush();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hears_a_process_exit_and_being_woken() {
        let mut child = std::process::Command::new("sleep").arg("0.1").spawn().unwrap();
        let mut events = Events::listen();
        events.follow(Some(child.id()));
        while !events.wait(Some(Duration::from_secs(5))).game_exited {}
        child.wait().unwrap();
        // Only once.
        assert!(!events.wait(Some(Duration::from_millis(50))).game_exited);

        wake();
        assert!(events.wait(Some(Duration::from_secs(5))).front_changed);
    }
}
