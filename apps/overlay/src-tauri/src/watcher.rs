//! The thread that keeps the overlay in step with the game. Windows tells it when another
//! window comes to the front, when one is minimized or restored, when the game's window
//! moves and when the game exits; the rest of the time it sleeps.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, WAIT_OBJECT_0, WPARAM};
use windows::Win32::System::Threading::{GetCurrentThreadId, OpenProcess, INFINITE, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE};
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, MsgWaitForMultipleObjectsEx, PeekMessageW, PostThreadMessageW, EVENT_OBJECT_LOCATIONCHANGE, EVENT_SYSTEM_FOREGROUND,
    EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_MINIMIZESTART, MSG, MWMO_INPUTAVAILABLE, OBJID_WINDOW, PM_NOREMOVE, PM_REMOVE, QS_ALLINPUT,
    WINEVENT_OUTOFCONTEXT, WM_APP,
};

use crate::link::AgentLink;
use crate::{checks, injector, overlay};

/// How long after another window came to the front to look: switching between windows goes
/// through a few of them.
const SETTLE: Duration = Duration::from_millis(50);
/// Moves of the game's window are followed this often at most, about once a frame.
const MOVE_INTERVAL: Duration = Duration::from_millis(16);
/// How often to look if Windows won't say when something happens.
const WITHOUT_EVENTS: Duration = Duration::from_millis(150);
/// How often the game is asked about its fullscreen mode while nothing else happens.
const FULLSCREEN_INTERVAL: Duration = Duration::from_secs(2);

/// This thread's id, once it can be sent messages.
static THREAD: AtomicU32 = AtomicU32::new(0);
/// Another window is in front, or one was minimized or restored.
static FRONT_CHANGED: AtomicBool = AtomicBool::new(false);
static GAME_MOVED: AtomicBool = AtomicBool::new(false);
const WAKE: u32 = WM_APP;

/// Looks again soon: something changed that Windows doesn't announce.
pub fn wake() {
    let thread = THREAD.load(Ordering::Acquire);
    if thread != 0 {
        let _ = unsafe { PostThreadMessageW(thread, WAKE, WPARAM(0), LPARAM(0)) };
    }
}

/// Runs on the watcher's thread, while it goes through its messages.
unsafe extern "system" fn on_event(_hook: HWINEVENTHOOK, event: u32, _window: HWND, object: i32, child: i32, _thread: u32, _time: u32) {
    if object != OBJID_WINDOW.0 || child != 0 {
        return;
    }
    let what = if event == EVENT_OBJECT_LOCATIONCHANGE { &GAME_MOVED } else { &FRONT_CHANGED };
    what.store(true, Ordering::Relaxed);
}

/// Events Windows reports, until dropped.
struct Events(HWINEVENTHOOK);

impl Events {
    /// `pid`: only that process's, or everyone's with 0.
    fn listen(first: u32, last: u32, pid: u32) -> Option<Self> {
        let hook = unsafe { SetWinEventHook(first, last, None, Some(on_event), pid, 0, WINEVENT_OUTOFCONTEXT) };
        (!hook.is_invalid()).then_some(Self(hook))
    }
}

impl Drop for Events {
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
    _moves: Option<Events>,
}

impl Game {
    fn new(pid: u32) -> Self {
        let process = unsafe { OpenProcess(PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, false, pid) };
        Self { pid, process: process.ok().map(Process), _moves: Events::listen(EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE, pid) }
    }
}

pub fn start(app: AppHandle) {
    std::thread::Builder::new().name("overlay-watcher".into()).spawn(move || run(&app)).expect("spawn overlay watcher");
}

/// How long to wait for something to happen before `due`.
fn wait_millis(due: Option<Instant>, now: Instant) -> u32 {
    let Some(due) = due else { return INFINITE };
    // Rounded up: waking just before it's due would only mean waiting again.
    let micros = due.saturating_duration_since(now).as_micros();
    micros.div_ceil(1000).min(INFINITE as u128 - 1) as u32
}

fn sooner(due: Option<Instant>, at: Instant) -> Option<Instant> {
    Some(due.map_or(at, |d| d.min(at)))
}

fn run(app: &AppHandle) {
    // Asking for a message makes the queue that `wake` and the events go through.
    let mut msg = MSG::default();
    let _ = unsafe { PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE) };
    THREAD.store(unsafe { GetCurrentThreadId() }, Ordering::Release);
    let front = Events::listen(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, 0);
    let minimized = Events::listen(EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND, 0);
    let hears_events = front.is_some() && minimized.is_some();
    if !hears_events {
        log::warn!("Windows won't report window changes; checking for them instead");
    }

    let mut game: Option<Game> = None;
    let mut due = Some(Instant::now());
    let mut fullscreen_due = Instant::now();
    loop {
        let attached = overlay::game_pid(app);
        if game.as_ref().map(|g| g.pid) != attached {
            game = attached.map(Game::new);
        }
        let process = game.as_ref().and_then(|g| g.process.as_ref()).map(|p| [p.0]);
        let waited = unsafe { MsgWaitForMultipleObjectsEx(process.as_ref().map(|p| p.as_slice()), wait_millis(due, Instant::now()), QS_ALLINPUT, MWMO_INPUTAVAILABLE) };
        let now = Instant::now();
        if process.is_some() && waited == WAIT_OBJECT_0 {
            // It stays signalled from here on: never waited for again.
            if let Some(game) = &mut game {
                game.process = None;
            }
            due = Some(now);
        }
        while unsafe { PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE) }.as_bool() {
            if msg.message == WAKE && msg.hwnd.is_invalid() {
                FRONT_CHANGED.store(true, Ordering::Relaxed);
            } else {
                unsafe { DispatchMessageW(&msg) };
            }
        }
        if FRONT_CHANGED.swap(false, Ordering::Relaxed) {
            due = sooner(due, now + SETTLE);
            fullscreen_due = now;
        }
        if GAME_MOVED.swap(false, Ordering::Relaxed) {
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
        due = if hears_events { again } else { Some(WITHOUT_EVENTS) }.map(|wait| Instant::now() + wait);
    }
}

/// What only the window in front can tell: whether the game is in exclusive fullscreen, or
/// that a game has just started.
fn look_at_front(app: &AppHandle) {
    let Some(front) = checks::foreground_pid() else { return };
    match overlay::game_pid(app) {
        Some(game) if game == front => checks::sample_fullscreen(app, game),
        Some(_) => {}
        None => {
            let Some(exe) = injector::exe_path(front) else { return };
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
    fn waits_until_something_is_due() {
        let now = Instant::now();
        assert_eq!(wait_millis(None, now), INFINITE);
        assert_eq!(wait_millis(Some(now), now), 0);
        assert_eq!(wait_millis(Some(now + Duration::from_micros(15_200)), now), 16);
        // Overdue.
        assert_eq!(wait_millis(Some(now), now + Duration::from_secs(1)), 0);
    }

    #[test]
    fn events_bring_the_next_look_forward_but_never_put_it_off() {
        let now = Instant::now();
        assert_eq!(sooner(None, now + SETTLE), Some(now + SETTLE));
        assert_eq!(sooner(Some(now + MOVE_INTERVAL), now + SETTLE), Some(now + MOVE_INTERVAL));
        assert_eq!(sooner(Some(now + Duration::from_secs(2)), now + SETTLE), Some(now + SETTLE));
    }

    #[test]
    fn hears_a_process_exit() {
        let mut child = std::process::Command::new("cmd.exe").args(["/c", "exit"]).spawn().unwrap();
        let game = Game::new(child.id());
        child.wait().unwrap();
        let process = [game.process.as_ref().expect("a process of our own can be waited for").0];
        let waited = unsafe { MsgWaitForMultipleObjectsEx(Some(&process), 5000, Default::default(), MWMO_INPUTAVAILABLE) };
        assert_eq!(waited, WAIT_OBJECT_0);
    }
}
