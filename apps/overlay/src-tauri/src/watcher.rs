//! The thread that keeps the overlay in step with the game. The system tells it when another
//! window comes to the front, when one is minimized or restored, when the game's window
//! moves and when the game exits; the rest of the time it sleeps.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use crate::link::AgentLink;
use crate::platform::{self, Events};
use crate::{checks, overlay};

/// How long after another window came to the front to look: switching between windows goes
/// through a few of them.
const SETTLE: Duration = Duration::from_millis(50);
/// Moves of the game's window are followed this often at most, about once a frame.
const MOVE_INTERVAL: Duration = Duration::from_millis(16);
/// How often to look if the system won't say when something happens.
const WITHOUT_EVENTS: Duration = Duration::from_millis(150);
/// How often the game is asked about its fullscreen mode while nothing else happens.
const FULLSCREEN_INTERVAL: Duration = Duration::from_secs(2);

pub fn start(app: AppHandle) {
    std::thread::Builder::new().name("overlay-watcher".into()).spawn(move || run(&app)).expect("spawn overlay watcher");
}

fn sooner(due: Option<Instant>, at: Instant) -> Option<Instant> {
    Some(due.map_or(at, |d| d.min(at)))
}

fn run(app: &AppHandle) {
    let mut events = Events::listen();
    let hears_windows = events.hears_windows();
    if !hears_windows {
        log::warn!("{} won't report window changes; checking for them instead", platform::NAME);
    }

    let mut due = Some(Instant::now());
    let mut fullscreen_due = Instant::now();
    loop {
        events.follow(overlay::game_pid(app));
        let happened = events.wait(due.map(|d| d.saturating_duration_since(Instant::now())));
        let now = Instant::now();
        if happened.game_exited {
            due = Some(now);
        }
        if happened.front_changed {
            due = sooner(due, now + SETTLE);
            fullscreen_due = now;
        }
        if happened.game_moved {
            due = sooner(due, now + MOVE_INTERVAL);
        }
        if due.is_none_or(|d| d > now) {
            continue;
        }
        // Must keep running: it's what hides the overlay when the game goes away.
        let again = catch_unwind(AssertUnwindSafe(|| {
            let again = overlay::sync_with_game(app);
            if now >= fullscreen_due {
                fullscreen_due = now + FULLSCREEN_INTERVAL;
                look_at_front(app);
            }
            again
        }))
        .unwrap_or(Some(FULLSCREEN_INTERVAL));
        due = if hears_windows { again } else { Some(WITHOUT_EVENTS) }.map(|wait| Instant::now() + wait);
    }
}

/// What only the window in front can tell: whether the game is in exclusive fullscreen, or
/// that a game has just started.
fn look_at_front(app: &AppHandle) {
    let Some(front) = platform::foreground_pid() else { return };
    match overlay::game_pid(app) {
        Some(game) if game == front => checks::sample_fullscreen(app, game),
        Some(_) => {}
        None => {
            let Some(exe) = platform::exe_path(front) else { return };
            let is_game = |g: &crate::GameEntry| exe.file_name().is_some_and(|name| name.eq_ignore_ascii_case(&g.process));
            if app.try_state::<crate::Registry>().is_some_and(|games| games.0.iter().any(is_game)) {
                if let Some(link) = app.try_state::<Arc<AgentLink>>() {
                    link.look_for_games();
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_bring_the_next_look_forward_but_never_put_it_off() {
        let now = Instant::now();
        assert_eq!(sooner(None, now + SETTLE), Some(now + SETTLE));
        assert_eq!(sooner(Some(now + MOVE_INTERVAL), now + SETTLE), Some(now + MOVE_INTERVAL));
        assert_eq!(sooner(Some(now + Duration::from_secs(2)), now + SETTLE), Some(now + SETTLE));
    }
}
