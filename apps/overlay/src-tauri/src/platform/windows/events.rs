//! What Windows tells the overlay's watcher: another window came to the front, one was
//! minimized or restored, the game's window moved, the game exited.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, WAIT_OBJECT_0, WPARAM};
use windows::Win32::System::Threading::{GetCurrentThreadId, OpenProcess, INFINITE, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE};
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, MsgWaitForMultipleObjectsEx, PeekMessageW, PostThreadMessageW, EVENT_OBJECT_LOCATIONCHANGE, EVENT_SYSTEM_FOREGROUND,
    EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_MINIMIZESTART, MSG, MWMO_INPUTAVAILABLE, OBJID_WINDOW, PM_NOREMOVE, PM_REMOVE, QS_ALLINPUT,
    WINEVENT_OUTOFCONTEXT, WM_APP,
};

use crate::platform::Happened;

/// The waiting thread's id, once it can be sent messages.
static THREAD: AtomicU32 = AtomicU32::new(0);
static FRONT_CHANGED: AtomicBool = AtomicBool::new(false);
static GAME_MOVED: AtomicBool = AtomicBool::new(false);
const WAKE: u32 = WM_APP;

/// Ends the wait: something changed that Windows doesn't announce.
pub fn wake() {
    let thread = THREAD.load(Ordering::Acquire);
    if thread != 0 {
        let _ = unsafe { PostThreadMessageW(thread, WAKE, WPARAM(0), LPARAM(0)) };
    }
}

/// Runs on the waiting thread, while it goes through its messages.
unsafe extern "system" fn on_event(_hook: HWINEVENTHOOK, event: u32, _window: HWND, object: i32, child: i32, _thread: u32, _time: u32) {
    if object != OBJID_WINDOW.0 || child != 0 {
        return;
    }
    let what = if event == EVENT_OBJECT_LOCATIONCHANGE { &GAME_MOVED } else { &FRONT_CHANGED };
    what.store(true, Ordering::Relaxed);
}

/// Events Windows reports, until dropped.
struct Hook(HWINEVENTHOOK);

impl Hook {
    /// `pid`: only that process's, or everyone's with 0.
    fn set(first: u32, last: u32, pid: u32) -> Option<Self> {
        let hook = unsafe { SetWinEventHook(first, last, None, Some(on_event), pid, 0, WINEVENT_OUTOFCONTEXT) };
        (!hook.is_invalid()).then_some(Self(hook))
    }
}

impl Drop for Hook {
    fn drop(&mut self) {
        let _ = unsafe { UnhookWinEvent(self.0) };
    }
}

/// The process of the game being followed, to hear when it exits.
struct Process(HANDLE);

impl Drop for Process {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.0) };
    }
}

struct Game {
    pid: u32,
    /// `None` if it can't be waited for; the overlay then notices within its heartbeat.
    process: Option<Process>,
    _moves: Option<Hook>,
}

impl Game {
    fn new(pid: u32) -> Self {
        let process = unsafe { OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, false, pid) };
        Self { pid, process: process.ok().map(Process), _moves: Hook::set(EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE, pid) }
    }
}

/// What to wait for. Used on the thread that made it: that's where Windows delivers.
pub struct Events {
    front: Option<Hook>,
    minimized: Option<Hook>,
    game: Option<Game>,
}

impl Events {
    pub fn listen() -> Self {
        // Asking for a message makes the queue that `wake` and the events go through.
        let _ = unsafe { PeekMessageW(&mut MSG::default(), None, 0, 0, PM_NOREMOVE) };
        THREAD.store(unsafe { GetCurrentThreadId() }, Ordering::Release);
        Self {
            front: Hook::set(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, 0),
            minimized: Hook::set(EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND, 0),
            game: None,
        }
    }

    /// Whether changes of windows are reported. Without, they have to be looked for.
    pub fn hears_windows(&self) -> bool {
        self.front.is_some() && self.minimized.is_some()
    }

    /// The game whose window and end to hear about from now on.
    pub fn follow(&mut self, game: Option<u32>) {
        if self.game.as_ref().map(|g| g.pid) != game {
            self.game = game.map(Game::new);
        }
    }

    /// Waits until something happens, for `timeout` at most.
    pub fn wait(&mut self, timeout: Option<Duration>) -> Happened {
        let process = self.game.as_ref().and_then(|g| g.process.as_ref()).map(|p| [p.0]);
        let waited = unsafe { MsgWaitForMultipleObjectsEx(process.as_ref().map(|p| p.as_slice()), wait_millis(timeout), QS_ALLINPUT, MWMO_INPUTAVAILABLE) };
        let game_exited = process.is_some() && waited == WAIT_OBJECT_0;
        if game_exited {
            // It stays signalled from here on: never waited for again.
            if let Some(game) = &mut self.game {
                game.process = None;
            }
        }
        let mut msg = MSG::default();
        while unsafe { PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE) }.as_bool() {
            if msg.message == WAKE && msg.hwnd.is_invalid() {
                FRONT_CHANGED.store(true, Ordering::Relaxed);
            } else {
                unsafe { DispatchMessageW(&msg) };
            }
        }
        Happened { front_changed: FRONT_CHANGED.swap(false, Ordering::Relaxed), game_moved: GAME_MOVED.swap(false, Ordering::Relaxed), game_exited }
    }
}

fn wait_millis(timeout: Option<Duration>) -> u32 {
    let Some(timeout) = timeout else { return INFINITE };
    // Rounded up: waking just before it's due would only mean waiting again.
    timeout.as_micros().div_ceil(1000).min(INFINITE as u128 - 1) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_in_whole_milliseconds() {
        assert_eq!(wait_millis(None), INFINITE);
        assert_eq!(wait_millis(Some(Duration::ZERO)), 0);
        assert_eq!(wait_millis(Some(Duration::from_micros(15_200))), 16);
    }

    #[test]
    fn hears_a_process_exit() {
        let mut child = std::process::Command::new("cmd.exe").args(["/c", "exit"]).spawn().unwrap();
        let mut events = Events::listen();
        events.follow(Some(child.id()));
        child.wait().unwrap();
        assert!(events.wait(Some(Duration::from_secs(5))).game_exited);
        // Only once.
        assert!(!events.wait(Some(Duration::ZERO)).game_exited);
    }
}
