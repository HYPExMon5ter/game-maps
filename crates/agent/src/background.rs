//! Keeps a Unity game running while the app's map is in front of it.
//!
//! A Unity game whose `Application.runInBackground` is off (The Long Dark's is) stops its
//! whole player loop once its window loses the focus: no frames, so no ticks. The map takes
//! the focus when it opens, so the player's position would freeze, the app would take the
//! silence for a hung game, and nothing asked from the map (a teleport, a console command)
//! would be carried out until it closed. While a Game Maps window is in front, the game's
//! `runInBackground` is turned on; once none is, it's given back. Switching to any other app
//! pauses the game as before.
//!
//! The switch is made on the game's main thread, from the tick, and from the message hooks
//! (`focus`), which a paused game still runs: the map can take the focus before a tick sees
//! it coming, and the game is paused by then.

use std::sync::atomic::{AtomicU32, AtomicU8, Ordering};
use std::sync::OnceLock;

use unity_runtime::Runtime;
use windows::Win32::System::Threading::GetCurrentThreadId;

type GetFn = unsafe extern "C" fn() -> bool;
type SetFn = unsafe extern "C" fn(bool);

struct Calls {
    get: GetFn,
    set: SetFn,
}

static CALLS: OnceLock<Calls> = OnceLock::new();
/// The game's main thread, from its first tick.
static MAIN_THREAD: AtomicU32 = AtomicU32::new(0);
/// Where things stand (`State` as a number).
static STATE: AtomicU8 = AtomicU8::new(State::Idle as u8);

/// Resolves `Application.runInBackground`. Whether the game can be kept running.
pub fn install(rt: &Runtime) -> bool {
    // SAFETY: the icalls' native signatures.
    let calls = unsafe {
        let get = rt.icall::<GetFn>("UnityEngine.Application::get_runInBackground()");
        let set = rt.icall::<SetFn>("UnityEngine.Application::set_runInBackground(System.Boolean)");
        match (get, set) {
            (Ok(get), Ok(set)) => Calls { get, set },
            _ => return false,
        }
    };
    CALLS.set(calls).is_ok()
}

/// Where things stand with `runInBackground`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
enum State {
    /// No Game Maps window is in front.
    Idle = 0,
    /// One is, and the app turned it on: the game's own setting was off.
    TurnedOn = 1,
    /// One is, and the game has it on itself: left alone, and not asked again (the message
    /// hooks run many times a frame) until the app has been in front anew.
    GamesOwn = 2,
}

impl State {
    fn from_u8(value: u8) -> Self {
        match value {
            1 => Self::TurnedOn,
            2 => Self::GamesOwn,
            _ => Self::Idle,
        }
    }
}

/// What to do with `runInBackground`.
#[derive(Debug, PartialEq, Eq)]
enum Change {
    /// Turn it on for the app.
    On,
    /// Give the game its own setting back.
    Back,
    None,
}

/// What to do, and where that leaves things. `app_in_front`: a Game Maps window is in front.
/// `games_own`: asked only as the app comes in front, as the game may have it on itself.
fn change(app_in_front: bool, state: State, games_own: impl FnOnce() -> bool) -> (Change, State) {
    match (app_in_front, state) {
        (true, State::Idle) if games_own() => (Change::None, State::GamesOwn),
        (true, State::Idle) => (Change::On, State::TurnedOn),
        (false, State::TurnedOn) => (Change::Back, State::Idle),
        (false, _) => (Change::None, State::Idle),
        (true, kept) => (Change::None, kept),
    }
}

/// Called each tick, on the game's main thread.
pub fn on_tick() {
    if CALLS.get().is_none() {
        return;
    }
    let thread = unsafe { GetCurrentThreadId() };
    if MAIN_THREAD.load(Ordering::Relaxed) == 0 {
        MAIN_THREAD.store(thread, Ordering::Relaxed);
    }
    if MAIN_THREAD.load(Ordering::Relaxed) == thread {
        sync();
    }
}

/// Called from the message hooks, on any thread: acts only on the game's main thread.
pub fn on_pump() {
    if CALLS.get().is_none() {
        return;
    }
    let main = MAIN_THREAD.load(Ordering::Relaxed);
    if main != 0 && main == unsafe { GetCurrentThreadId() } {
        sync();
    }
}

fn sync() {
    let Some(calls) = CALLS.get() else { return };
    // The game is quitting: its window goes, which can put the app in front, and Unity still
    // looks for messages once the settings `set` writes to are gone.
    if crate::SHARED.get().is_some_and(|s| s.stopping.load(Ordering::Relaxed)) {
        return;
    }
    let state = State::from_u8(STATE.load(Ordering::Relaxed));
    // SAFETY: on the game's main thread, with the icalls' own signatures.
    let (todo, next) = change(crate::focus::app_in_front(), state, || unsafe { (calls.get)() });
    match todo {
        Change::On => unsafe { (calls.set)(true) },
        Change::Back => unsafe { (calls.set)(false) },
        Change::None => {}
    }
    STATE.store(next as u8, Ordering::Relaxed);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turned_on_only_while_the_app_is_in_front_and_given_back_after() {
        assert_eq!(change(true, State::Idle, || false), (Change::On, State::TurnedOn));
        assert_eq!(change(true, State::TurnedOn, || unreachable!()), (Change::None, State::TurnedOn));
        assert_eq!(change(false, State::TurnedOn, || unreachable!()), (Change::Back, State::Idle));
        assert_eq!(change(false, State::Idle, || unreachable!()), (Change::None, State::Idle));
    }

    #[test]
    fn a_game_that_runs_in_the_background_itself_is_left_alone_and_asked_once() {
        assert_eq!(change(true, State::Idle, || true), (Change::None, State::GamesOwn));
        assert_eq!(change(true, State::GamesOwn, || unreachable!()), (Change::None, State::GamesOwn));
        // Asked again the next time the app comes in front.
        assert_eq!(change(false, State::GamesOwn, || unreachable!()), (Change::None, State::Idle));
    }

    #[test]
    fn states_survive_the_atomic() {
        for state in [State::Idle, State::TurnedOn, State::GamesOwn] {
            assert_eq!(State::from_u8(state as u8), state);
        }
    }
}
