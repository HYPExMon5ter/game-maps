//! Per-frame main-thread callback via detours on engine/game methods that Unity calls
//! every frame. Running on the main thread is what makes Unity API calls safe.
//!
//! Several methods are hooked because none runs in every situation: UI event systems
//! may be disabled in gameplay, render-loop entry points only exist in scriptable
//! render pipelines, and game-specific `Update`s only run in the world. The agent's
//! tick dedupes by frame number, so extra hooks cost one cheap check each.
//!
//! Each detour is a small assembly thunk: it saves the argument registers, runs the
//! agent's tick, restores them and *jumps* into the original method. The agent's code
//! is therefore never on the stack while game code runs, so a managed exception thrown
//! by the hooked method unwinds exactly as it would without the agent (neither Mono's
//! unwinder nor IL2CPP's C++ exceptions can cross an unknown native frame safely).
//! Passing every register through also makes the thunk independent of the method's
//! signature and of backend conventions (IL2CPP's trailing `MethodInfo*`, Mono's
//! hidden arguments in r10/r11).
//!
//! On Mono the hooked code is JIT-compiled, and some game launches leave no free memory
//! near it for a detour. Then the tick runs from the message pump instead (see
//! [`enable_pump_ticks`]): Unity's main thread polls `PeekMessage` every frame, and that
//! hook lives in user32, where there's always room.
//!
//! Unreal games always tick from the message pump: their game thread pumps messages once
//! at the start of each frame, outside any world or object work.
//!
//! Keen engine games tick from the message pump too, and read the game from detours on
//! reflected ECS systems ([`install_callback`]): those run on the engine's worker threads,
//! with the system's context as their first argument, which the thunk passes on, with the
//! stack as the function found it (see [`Call`]). A callback never declares the hooked
//! function's signature, so a function that turns out to take other arguments still gets
//! all of them.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, AtomicPtr, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use minhook::MinHook;
use unity_runtime::Runtime;
use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::System::Threading::{GetCurrentProcessId, GetCurrentThreadId};
use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetClassNameW, GetWindowThreadProcessId, IsWindowVisible};

use crate::SHARED;

/// Kind of hooked method, used to find the right overload.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shape {
    /// Instance method without parameters.
    Instance0,
    /// Static method with three parameters.
    Static3,
}

#[derive(Clone, Copy, Debug)]
pub struct HookTarget {
    pub namespace: &'static str,
    pub class: &'static str,
    pub method: &'static str,
    pub shape: Shape,
}

pub const fn target(namespace: &'static str, class: &'static str, method: &'static str, shape: Shape) -> HookTarget {
    HookTarget { namespace, class, method, shape }
}

/// Engine-level candidates useful for any Unity game.
pub const ENGINE_TARGETS: &[HookTarget] = &[
    // Scriptable render pipelines (URP/HDRP): called every rendered frame.
    target("UnityEngine.Rendering", "RenderPipelineManager", "DoRenderLoop_Internal", Shape::Static3),
    // uGUI: runs while an EventSystem is active (menus, often gameplay too).
    target("UnityEngine.EventSystems", "EventSystem", "Update", Shape::Instance0),
];

/// Hook slots (frame hooks and callbacks), plus one for the quit hook.
const SLOTS: usize = 10;
const QUIT_SLOT: usize = SLOTS;
/// Hooked code addresses, and the trampolines to the original code the thunks jump to.
static TARGETS: [AtomicUsize; SLOTS + 1] = [const { AtomicUsize::new(0) }; SLOTS + 1];
static GAME_MAPS_HOOK_ORIGINALS: [AtomicUsize; SLOTS + 1] = [const { AtomicUsize::new(0) }; SLOTS + 1];

/// Threads inside [`thunk_entry`]: they go back to the game through a trampoline, so the
/// hooks can't be freed under them (see [`remove`]).
static IN_THUNK: AtomicU32 = AtomicU32::new(0);

/// A call of a hooked function, as a callback sees it before the function runs.
#[derive(Debug, Clone, Copy)]
pub struct Call {
    /// The first argument (`rcx`).
    pub first: usize,
    /// `rsp` on entry: the return address, then the caller's shadow space, then the stack
    /// arguments.
    pub stack: usize,
}

impl Call {
    /// The address of argument `n` (counting from 0), for arguments passed on the stack
    /// (the fifth on).
    pub fn stack_argument(&self, n: usize) -> Option<usize> {
        (n >= 4).then(|| self.stack + 8 * (n + 1))
    }
}

/// What a callback slot runs instead of a tick.
pub type Callback = Box<dyn Fn(Call) + Send + Sync>;
/// Each slot's callback, as a leaked `Box<Callback>` (null for none): set before its hook goes
/// on, taken back if the hook fails, never freed once the game may call it.
static CALLBACKS: [AtomicPtr<Callback>; SLOTS] = [const { AtomicPtr::new(std::ptr::null_mut()) }; SLOTS];
static CALLBACK_PANICS: AtomicUsize = AtomicUsize::new(0);

/// Called by every thunk, with all argument registers saved, before the original runs.
/// `arg` is the hooked function's first argument, `stack` its `rsp` on entry.
extern "C" fn thunk_entry(slot: usize, arg: usize, stack: usize) {
    IN_THUNK.fetch_add(1, Ordering::SeqCst);
    #[cfg(test)]
    {
        tests::ENTRIES.fetch_add(1, Ordering::SeqCst);
        let call = Call { first: arg, stack };
        let fifth = call.stack_argument(4).map(|at| unsafe { *(at as *const u64) });
        *tests::LAST_CALL.lock().unwrap() = fifth.map(|v| (arg, v));
    }
    // SAFETY: a set callback is never freed (see `CALLBACKS`).
    if let Some(callback) = CALLBACKS.get(slot).and_then(|c| unsafe { c.load(Ordering::Acquire).as_ref() }) {
        run_callback(callback, Call { first: arg, stack });
    } else if let Some(s) = SHARED.get() {
        if slot == QUIT_SLOT {
            // Unity is quitting (menu quit, Alt+F4, window close): from now on the agent
            // does no more work on the main thread, so it never touches objects or runtime
            // state that are being torn down.
            s.stopping.store(true, Ordering::SeqCst);
        } else {
            run_tick(s);
        }
    }
    IN_THUNK.fetch_sub(1, Ordering::SeqCst);
}

/// Runs a callback on whichever thread the game called the hooked function on. Never once
/// the agent is stopping, and never more after it keeps panicking.
fn run_callback(callback: &Callback, call: Call) {
    let Some(s) = SHARED.get() else { return };
    if s.stopping.load(Ordering::Relaxed) || CALLBACK_PANICS.load(Ordering::Relaxed) >= MAX_TICK_PANICS {
        return;
    }
    s.in_tick.fetch_add(1, Ordering::SeqCst);
    if catch_unwind(AssertUnwindSafe(|| callback(call))).is_err() {
        let panics = CALLBACK_PANICS.fetch_add(1, Ordering::SeqCst) + 1;
        crate::filelog::write(&format!("agent callback panicked ({panics})"));
        s.log(game_maps_protocol::LogLevel::Error, if panics >= MAX_TICK_PANICS { "a game hook keeps panicking; turned off" } else { "a game hook panicked; continuing" });
    }
    s.in_tick.fetch_sub(1, Ordering::SeqCst);
}

fn run_tick(s: &crate::agent::Shared) {
    s.in_tick.fetch_add(1, Ordering::SeqCst);
    if catch_unwind(AssertUnwindSafe(|| s.tick())).is_err() {
        // The game keeps running either way. Ticks go on, unless they keep failing.
        let panics = TICK_PANICS.fetch_add(1, Ordering::SeqCst) + 1;
        crate::filelog::write(&format!("agent tick panicked ({panics})"));
        if panics >= MAX_TICK_PANICS {
            s.log(game_maps_protocol::LogLevel::Error, "agent tick keeps panicking; live features disabled");
            s.stopping.store(true, Ordering::SeqCst);
        } else {
            s.log(game_maps_protocol::LogLevel::Error, "agent tick panicked; continuing");
        }
    }
    s.in_tick.fetch_sub(1, Ordering::SeqCst);
}

// Windows x64: on entry rsp = 8 (mod 16). Six pushes (48 bytes) plus 0x68 keep the call
// below 16-byte aligned with 32 bytes of shadow space; xmm0-3 (float arguments) are
// saved above the shadow space. r10/r11 carry Mono's hidden arguments in some calls. The
// hooked function's first argument (rcx) goes to the entry as its second, and its rsp on
// entry (above the six pushes and 0x68) as its third.
macro_rules! thunks {
    ($($slot:literal => $name:ident),* $(,)?) => {
        $(
            std::arch::global_asm!(
                concat!(".globl ", stringify!($name)),
                concat!(stringify!($name), ":"),
                "push rcx",
                "push rdx",
                "push r8",
                "push r9",
                "push r10",
                "push r11",
                "sub rsp, 0x68",
                "movdqu [rsp + 0x20], xmm0",
                "movdqu [rsp + 0x30], xmm1",
                "movdqu [rsp + 0x40], xmm2",
                "movdqu [rsp + 0x50], xmm3",
                "mov rdx, rcx",
                "lea r8, [rsp + 0x98]",
                concat!("mov ecx, ", stringify!($slot)),
                "call {entry}",
                "movdqu xmm0, [rsp + 0x20]",
                "movdqu xmm1, [rsp + 0x30]",
                "movdqu xmm2, [rsp + 0x40]",
                "movdqu xmm3, [rsp + 0x50]",
                "add rsp, 0x68",
                "pop r11",
                "pop r10",
                "pop r9",
                "pop r8",
                "pop rdx",
                "pop rcx",
                concat!("jmp qword ptr [rip + {originals} + ", stringify!($slot), " * 8]"),
                entry = sym thunk_entry,
                originals = sym GAME_MAPS_HOOK_ORIGINALS,
            );
        )*
        extern "C" {
            $( fn $name(); )*
        }
        fn thunk_for(slot: usize) -> *mut std::ffi::c_void {
            match slot {
                $( $slot => $name as *mut std::ffi::c_void, )*
                _ => unreachable!("slot out of range"),
            }
        }
    };
}

thunks! {
    0 => game_maps_hook_thunk_0,
    1 => game_maps_hook_thunk_1,
    2 => game_maps_hook_thunk_2,
    3 => game_maps_hook_thunk_3,
    4 => game_maps_hook_thunk_4,
    5 => game_maps_hook_thunk_5,
    6 => game_maps_hook_thunk_6,
    7 => game_maps_hook_thunk_7,
    8 => game_maps_hook_thunk_8,
    9 => game_maps_hook_thunk_9,
    10 => game_maps_hook_thunk_quit,
}

fn param_count(shape: Shape) -> i32 {
    match shape {
        Shape::Instance0 => 0,
        Shape::Static3 => 3,
    }
}

/// Detours `code` to the thunk of `slot`.
unsafe fn hook(slot: usize, code: usize) -> Result<(), String> {
    let target = code as *mut std::ffi::c_void;
    let original = MinHook::create_hook(target, thunk_for(slot)).map_err(|e| format!("hook failed {e:?}"))?;
    // The thunk may run as soon as the hook is enabled, so publish the trampoline first.
    GAME_MAPS_HOOK_ORIGINALS[slot].store(original as usize, Ordering::SeqCst);
    if let Err(e) = MinHook::enable_hook(target) {
        let _ = MinHook::remove_hook(target);
        return Err(format!("enable failed {e:?}"));
    }
    TARGETS[slot].store(code, Ordering::SeqCst);
    Ok(())
}

/// A slot nothing is hooked through yet.
fn free_slot() -> Option<usize> {
    (0..SLOTS).find(|&s| TARGETS[s].load(Ordering::SeqCst) == 0 && CALLBACKS[s].load(Ordering::SeqCst).is_null())
}

/// Detours the function at `code` to run `callback` before the function itself, on
/// whichever thread calls it.
pub fn install_callback(code: usize, callback: Callback) -> Result<(), String> {
    if TARGETS.iter().any(|t| t.load(Ordering::SeqCst) == code) {
        return Err("already hooked".into());
    }
    let slot = free_slot().ok_or("no free hook slot")?;
    let boxed = Box::into_raw(Box::new(callback));
    if CALLBACKS[slot].compare_exchange(std::ptr::null_mut(), boxed, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        // SAFETY: never published.
        drop(unsafe { Box::from_raw(boxed) });
        return Err("hook slot taken".into());
    }
    let result = unsafe { hook(slot, code) };
    if result.is_err() {
        // The hook never went on, so nothing can be calling it: the slot is free again.
        let taken = CALLBACKS[slot].swap(std::ptr::null_mut(), Ordering::SeqCst);
        // SAFETY: the pointer set above, which no thunk could load.
        drop(unsafe { Box::from_raw(taken) });
    }
    result
}

/// Installs every resolvable target. Returns the installed method names; errors for
/// targets that couldn't be hooked are returned alongside. On Mono, resolving native
/// code JIT-compiles methods, so call this on an attached thread.
pub fn install(rt: &Runtime, targets: &[HookTarget]) -> (Vec<String>, Vec<String>) {
    let mut installed = Vec::new();
    let mut errors = Vec::new();
    for t in targets {
        let label = format!("{}.{}::{}", t.namespace, t.class, t.method).trim_start_matches('.').to_owned();
        let Some(slot) = free_slot() else {
            errors.push(format!("{label}: no free hook slot"));
            continue;
        };
        let m = match rt.class(t.namespace, t.class).and_then(|c| rt.method(c, t.method, param_count(t.shape))) {
            Ok(m) => m,
            Err(e) => {
                errors.push(e.to_string());
                continue;
            }
        };
        if m.is_static != (t.shape == Shape::Static3) {
            errors.push(format!("{label}: unexpected static/instance kind"));
            continue;
        }
        let code = rt.method_pointer(&m) as usize;
        if code == 0 {
            errors.push(format!("{label}: no code"));
            continue;
        }
        // Identical code folding can make several methods share one body; hook it once.
        if TARGETS.iter().any(|t| t.load(Ordering::SeqCst) == code) {
            installed.push(format!("{label} (shared code)"));
            continue;
        }
        match unsafe { hook(slot, code) } {
            Ok(()) => installed.push(label),
            Err(e) => errors.push(format!("{label}: {e}")),
        }
    }
    (installed, errors)
}

/// Hooks `UnityEngine.Application.Internal_ApplicationQuit`, which Unity calls once
/// when the application is quitting (see [`thunk_entry`]).
pub fn install_quit_hook(rt: &Runtime) -> Result<(), String> {
    let m = rt
        .class("UnityEngine", "Application")
        .and_then(|c| rt.method(c, "Internal_ApplicationQuit", 0))
        .map_err(|e| e.to_string())?;
    let code = rt.method_pointer(&m) as usize;
    if code == 0 || !m.is_static {
        return Err("Application.Internal_ApplicationQuit has no static code".into());
    }
    unsafe { hook(QUIT_SLOT, code) }
}

static TICK_PANICS: AtomicUsize = AtomicUsize::new(0);
/// Give up on live features after this many panics, rather than risk the game.
const MAX_TICK_PANICS: usize = 10;

/// Ticks from the message pump are on; see the module docs.
static PUMP_TICKS: AtomicBool = AtomicBool::new(false);
/// Class of the game's main window, whose thread runs the game.
static PUMP_WINDOW_CLASS: OnceLock<&'static str> = OnceLock::new();
/// The game's main thread (the one with its window), once found.
static PUMP_THREAD: AtomicU32 = AtomicU32::new(0);
static PUMP_LAST_MS: AtomicU64 = AtomicU64::new(0);
/// Shortest time between pump ticks: the pump is polled several times a frame.
const PUMP_INTERVAL_MS: u64 = 8;
/// How often the game's window is looked for until it's found.
const PUMP_SEARCH_MS: u64 = 500;

/// Runs the tick from the message pump on the thread of the game's window of class
/// `window_class`: for Unity games when no frame hook could be installed, and always for
/// Unreal games, whose game thread pumps messages at the start of every frame, before
/// the world ticks.
pub fn enable_pump_ticks(window_class: &'static str) {
    let _ = PUMP_WINDOW_CLASS.set(window_class);
    PUMP_TICKS.store(true, Ordering::SeqCst);
}

unsafe extern "system" fn find_game_thread(hwnd: HWND, found: LPARAM) -> BOOL {
    let mut pid = 0u32;
    let thread = GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if pid != GetCurrentProcessId() || !IsWindowVisible(hwnd).as_bool() {
        return BOOL(1);
    }
    let Some(expected) = PUMP_WINDOW_CLASS.get() else {
        return BOOL(0);
    };
    let mut class = [0u16; 32];
    let len = GetClassNameW(hwnd, &mut class).max(0) as usize;
    if class[..len].iter().copied().eq(expected.encode_utf16()) {
        *(found.0 as *mut u32) = thread;
        return BOOL(0);
    }
    BOOL(1)
}

/// Called on every `PeekMessage`, from any thread.
pub fn pump_tick() {
    if !PUMP_TICKS.load(Ordering::Relaxed) {
        return;
    }
    // Reject non-game threads before touching QPC (`Instant::now`).
    let thread = PUMP_THREAD.load(Ordering::Relaxed);
    if thread != 0 && unsafe { GetCurrentThreadId() } != thread {
        return;
    }
    static START: OnceLock<Instant> = OnceLock::new();
    let now = START.get_or_init(Instant::now).elapsed().as_millis() as u64;
    let last = PUMP_LAST_MS.load(Ordering::Relaxed);
    if thread == 0 {
        if now.saturating_sub(last) >= PUMP_SEARCH_MS {
            PUMP_LAST_MS.store(now, Ordering::Relaxed);
            let mut found = 0u32;
            unsafe {
                let _ = EnumWindows(Some(find_game_thread), LPARAM(&mut found as *mut u32 as isize));
            }
            PUMP_THREAD.store(found, Ordering::Relaxed);
            if found != 0 {
                crate::filelog::write(&format!("ticking on thread {found}; polled from thread {}", unsafe { GetCurrentThreadId() }));
            }
        }
        return;
    }
    if now.saturating_sub(last) < PUMP_INTERVAL_MS {
        return;
    }
    PUMP_LAST_MS.store(now, Ordering::Relaxed);
    if let Some(s) = SHARED.get() {
        run_tick(s);
    }
}

/// How taking the hooks out went (see [`remove`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Removed {
    /// Nothing of the agent is in use any more: the module can be unloaded.
    Clean,
    /// Every hook is off, but a game thread is still inside the agent (waiting for a window
    /// message, in a long tick, saving a map): it comes back through here, so the module
    /// and the trampolines stay. Nothing new enters, and another agent can take over.
    InUse,
    /// A hook couldn't be turned off: the game still calls into this agent.
    StillHooked,
}

/// How long ticks that already started get to finish, and after the hooks are off, threads
/// inside the detours to leave.
const QUIESCE: Duration = Duration::from_secs(2);
/// How long map saves get to finish (drawing a world's terrain takes seconds).
const SAVES: Duration = Duration::from_secs(10);
/// For a thread in the few instructions that can't be counted: between a patched jump and
/// its detour, or between a detour's end and its jump back to the game's code.
const GRACE: Duration = Duration::from_millis(50);

/// Waits until `done`, at most `limit`. Whether it was.
fn wait_until(limit: Duration, done: impl Fn() -> bool) -> bool {
    let deadline = Instant::now() + limit;
    while !done() {
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    true
}

/// Takes the agent out of the game's code. Call with `Shared::stopping` set, so no tick
/// starts work. In this order: ticks that had started finish (one may still start a map
/// save), then the saves, then the hooks go off, then whoever is inside them leaves. Only
/// with all of that done are the trampolines freed: a thread still in a detour returns
/// through its trampoline, and through this module's code.
pub fn remove() -> Removed {
    PUMP_TICKS.store(false, Ordering::SeqCst);
    let in_tick = || SHARED.get().is_some_and(|s| s.in_tick.load(Ordering::SeqCst) != 0);
    // The saves are only looked at once no tick can be starting one: a tick mustn't find
    // their list held by this thread.
    let saved = wait_until(QUIESCE, || !in_tick()) && wait_until(SAVES, || !crate::worldmap::saving());

    let mut unhooked = crate::focus::disable();
    for t in TARGETS.iter() {
        let code = t.swap(0, Ordering::SeqCst) as *mut std::ffi::c_void;
        if !code.is_null() {
            unhooked &= unsafe { MinHook::disable_hook(code) }.is_ok();
        }
    }
    if !unhooked {
        return Removed::StillHooked;
    }
    let inside = || in_tick() || IN_THUNK.load(Ordering::SeqCst) != 0 || crate::focus::thread_inside();
    let left = saved && wait_until(QUIESCE, || !inside());
    std::thread::sleep(GRACE);
    if !left || inside() {
        return Removed::InUse;
    }
    // Their threads are over, not only their work: the last of a thread's code is this module's.
    crate::worldmap::join_saves();
    // Frees every hook and trampoline.
    MinHook::uninitialize();
    Removed::Clean
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) static ENTRIES: AtomicUsize = AtomicUsize::new(0);

    /// Integer and float register arguments plus stack arguments, mixed so that each
    /// of rcx/rdx/r8/r9 and xmm0-3 carries a value.
    #[inline(never)]
    extern "C" fn sample(a: u64, b: f64, c: u64, d: f32, e: u64, f: f64) -> f64 {
        a as f64 * 1000.0 + b * 100.0 + c as f64 * 10.0 + d as f64 + e as f64 * 0.1 + f * 0.01
    }

    /// The last call the thunks passed on: the first argument, and the fifth read from the stack.
    pub(super) static LAST_CALL: std::sync::Mutex<Option<(usize, u64)>> = std::sync::Mutex::new(None);

    #[inline(never)]
    extern "C" fn five(a: u64, b: u64, c: u64, d: u64, e: u64) -> u64 {
        a + b + c + d + e
    }

    /// Held by each test: they read what the thunks last noted, which is one for all slots.
    static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn the_thunk_passes_the_first_argument_and_the_stack() {
        let _alone = ONE_AT_A_TIME.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let f: extern "C" fn(u64, u64, u64, u64, u64) -> u64 = std::hint::black_box(five);
        unsafe { hook(SLOTS - 2, f as usize).expect("hook") };
        assert_eq!(f(7, 2, 3, 4, 55), 71);
        assert_eq!(*LAST_CALL.lock().unwrap(), Some((7, 55)));
        unsafe {
            let _ = MinHook::disable_hook(f as *mut std::ffi::c_void);
        }
    }

    #[test]
    fn thunk_runs_entry_and_preserves_arguments() {
        let _alone = ONE_AT_A_TIME.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let f: extern "C" fn(u64, f64, u64, f32, u64, f64) -> f64 = std::hint::black_box(sample);
        let expected = f(1, 2.0, 3, 4.0, 5, 6.0);
        unsafe { hook(SLOTS - 1, f as usize).expect("hook") };
        let before = ENTRIES.load(Ordering::SeqCst);
        let got = f(1, 2.0, 3, 4.0, 5, 6.0);
        assert_eq!(ENTRIES.load(Ordering::SeqCst), before + 1);
        assert_eq!(got, expected);
        unsafe {
            let _ = MinHook::disable_hook(f as *mut std::ffi::c_void);
        }
    }
}
