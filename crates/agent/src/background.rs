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

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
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
/// `runInBackground` is on because of the app: the game's own setting was off.
static TURNED_ON: AtomicBool = AtomicBool::new(false);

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

/// What to do with `runInBackground`.
#[derive(Debug, PartialEq, Eq)]
enum Change {
    /// Turn it on for the app.
    On,
    /// Give the game its own setting back.
    Back,
    None,
}

/// `app_in_front`: a Game Maps window is in front. `turned_on`: the app turned it on.
/// `games_own`: asked only when it's to be turned on, as the game may have it on itself.
fn change(app_in_front: bool, turned_on: bool, games_own: impl FnOnce() -> bool) -> Change {
    match (app_in_front, turned_on) {
        (true, false) if !games_own() => Change::On,
        (false, true) => Change::Back,
        _ => Change::None,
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
    let turned_on = TURNED_ON.load(Ordering::Relaxed);
    // SAFETY: on the game's main thread, with the icalls' own signatures.
    match change(crate::focus::app_in_front(), turned_on, || unsafe {
        (calls.get)()
    }) {
        Change::On => {
            unsafe { (calls.set)(true) };
            TURNED_ON.store(true, Ordering::Relaxed);
        }
        Change::Back => {
            unsafe { (calls.set)(false) };
            TURNED_ON.store(false, Ordering::Relaxed);
        }
        Change::None => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turned_on_only_while_the_app_is_in_front_and_given_back_after() {
        assert_eq!(change(true, false, || false), Change::On);
        assert_eq!(change(true, true, || unreachable!()), Change::None);
        assert_eq!(change(false, true, || unreachable!()), Change::Back);
        assert_eq!(change(false, false, || unreachable!()), Change::None);
    }

    #[test]
    fn a_game_that_runs_in_the_background_itself_is_left_alone() {
        assert_eq!(change(true, false, || true), Change::None);
        assert_eq!(change(false, false, || unreachable!()), Change::None);
    }
}
