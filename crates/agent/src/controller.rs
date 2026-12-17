//! Lends the player's controller to the map while it's open.
//!
//! Games read controllers through XInput or Windows.Gaming.Input, and both hand out whatever
//! is pressed to anyone who asks, with or without focus. So the functions the game reads
//! through are detoured:
//!
//! - **Map closed.** The game gets every reading as it is. The readings it takes are also
//!   looked at for both sticks being held down, which opens the map: nothing is read that
//!   the game doesn't read itself.
//! - **Map open.** The game sees a controller nobody touches. The agent reads the real one
//!   on a thread of its own and tells the app whenever something changes.
//! - **Closed again.** What's still held down stays hidden until it's let go, so the button
//!   that closed the map doesn't also do something in the game.
//!
//! The real controller is read through what the game reads it through: that's where Steam
//! Input puts the one it makes up, so the map is used with the buttons the game has.

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::thread::{JoinHandle, Thread};
use std::time::{Duration, Instant};

use game_maps_protocol::{ControllerState, LogLevel};
use windows::core::{s, w, Interface, HRESULT, PCSTR, PCWSTR};
use windows::Gaming::Input::{Gamepad, GamepadButtons, GamepadReading};
use windows::Win32::Foundation::{ERROR_SUCCESS, HMODULE};
use windows::Win32::System::LibraryLoader::{GetModuleHandleExW, GetModuleHandleW, GetProcAddress};
use windows::Win32::System::SystemInformation::GetTickCount64;
use windows::Win32::System::Threading::{GetCurrentThread, GetCurrentThreadId, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL};
use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};
use windows::Win32::UI::Input::XboxController::{
    XInputGetState, XINPUT_GAMEPAD, XINPUT_GAMEPAD_LEFT_THUMB, XINPUT_GAMEPAD_LEFT_THUMB_DEADZONE, XINPUT_GAMEPAD_RIGHT_THUMB, XINPUT_GAMEPAD_RIGHT_THUMB_DEADZONE,
    XINPUT_GAMEPAD_TRIGGER_THRESHOLD, XINPUT_STATE, XUSER_MAX_COUNT,
};

use crate::agent::Shared;
use crate::{focus, SHARED};

/// How long both sticks are held down to open the map: long enough not to happen in a fight.
const CHORD_HOLD_MS: u64 = 400;
/// A game may read one controller through both interfaces: the same press opens the map once.
const CHORD_AGAIN_MS: u64 = 1000;
/// How often the controller is read while the map has it.
const POLL: Duration = Duration::from_millis(16);
/// How often the places without a controller are looked at meanwhile: Windows takes a while
/// to say that nothing is there.
const RESCAN: Duration = Duration::from_secs(2);
/// How often to look for the interfaces the game has loaded, with the map closed.
const FIND: Duration = Duration::from_secs(5);

const PADS: usize = XUSER_MAX_COUNT as usize;
/// Controllers told apart: XInput's by their number, then Windows.Gaming.Input's.
const SOURCES: usize = PADS * 2;
/// The triggers' bits beside the buttons of either interface.
const LEFT_TRIGGER: u32 = 1 << 30;
const RIGHT_TRIGGER: u32 = 1 << 31;

// --- who the controller is for -------------------------------------------------------------

/// Where a press of both sticks is, for a source in [`Gate::since`]: not pressed, or already
/// dealt with; else the tick it began.
const NOT_HELD: u64 = 0;
const DEALT_WITH: u64 = u64::MAX;

/// What the game may see of a reading.
#[derive(Debug, PartialEq)]
enum Pass {
    /// Nothing: the map has the controller.
    Nothing,
    /// All but these bits, held since the map had it.
    Without(u32),
}

struct Gate {
    to_map: AtomicBool,
    opens_map: AtomicBool,
    /// What's held since the map had the controller, for each source.
    hidden: [AtomicU32; SOURCES],
    /// Since when both sticks are held down, for each source.
    since: [AtomicU64; SOURCES],
    /// When that last opened the map.
    opened_at: AtomicU64,
}

impl Gate {
    const fn new() -> Self {
        Self {
            to_map: AtomicBool::new(false),
            opens_map: AtomicBool::new(false),
            hidden: [const { AtomicU32::new(0) }; SOURCES],
            since: [const { AtomicU64::new(NOT_HELD) }; SOURCES],
            opened_at: AtomicU64::new(0),
        }
    }

    fn set(&self, to_map: bool, opens_map: bool) {
        self.opens_map.store(opens_map, Ordering::SeqCst);
        if !to_map {
            self.to_map.store(false, Ordering::SeqCst);
            return;
        }
        // Whatever turns out to be held at the first reading after the map.
        for hidden in &self.hidden {
            hidden.store(u32::MAX, Ordering::SeqCst);
        }
        self.to_map.store(true, Ordering::SeqCst);
    }

    /// What of a reading of `source`, with the bits of `held` pressed, is for the game.
    fn pass(&self, source: usize, held: u32) -> Pass {
        if self.to_map.load(Ordering::SeqCst) {
            return Pass::Nothing;
        }
        let hidden = &self.hidden[source];
        // Mostly zero: no need to write for that.
        Pass::Without(if hidden.load(Ordering::Relaxed) == 0 { 0 } else { hidden.fetch_and(held, Ordering::SeqCst) & held })
    }

    /// Whether both sticks of `source` have now been held down long enough to open the map.
    fn chord(&self, source: usize, pressed: bool, now: u64) -> bool {
        let since = &self.since[source];
        if !pressed {
            since.store(NOT_HELD, Ordering::Relaxed);
            return false;
        }
        match since.load(Ordering::Relaxed) {
            NOT_HELD => since.store(now, Ordering::Relaxed),
            DEALT_WITH => {}
            began if now.saturating_sub(began) >= CHORD_HOLD_MS => {
                since.store(DEALT_WITH, Ordering::Relaxed);
                let last = self.opened_at.swap(now, Ordering::SeqCst);
                return self.opens_map.load(Ordering::Relaxed) && now.saturating_sub(last) >= CHORD_AGAIN_MS;
            }
            _ => {}
        }
        false
    }
}

static GATE: Gate = Gate::new();
/// The thread that reads the controller for the map, to wake it.
static READER: OnceLock<Thread> = OnceLock::new();
/// Its id: what it reads is not for the game.
static READER_ID: AtomicU32 = AtomicU32::new(0);

/// Called by the pipe thread: whether the map has the controller, and whether holding both
/// sticks down opens it.
pub fn set(to_map: bool, opens_map: bool) {
    GATE.set(to_map, opens_map);
    if let Some(reader) = READER.get() {
        reader.unpark();
    }
}

/// Deals with a reading the game took: what it may see, after opening the map if asked to.
fn taken(source: usize, held: u32, sticks: u32) -> Pass {
    let pass = GATE.pass(source, held);
    if let Pass::Without(hidden) = pass {
        let pressed = held & !hidden & sticks == sticks;
        if GATE.chord(source, pressed, unsafe { GetTickCount64() }) {
            if let Some(shared) = SHARED.get() {
                shared.map_chord();
            }
        }
    }
    pass
}

// --- XInput --------------------------------------------------------------------------------

type GetStateFn = unsafe extern "system" fn(u32, *mut XINPUT_STATE) -> u32;

/// The versions of XInput games use.
const XINPUT_MODULES: [PCWSTR; 3] = [w!("xinput1_4.dll"), w!("xinput1_3.dll"), w!("xinput9_1_0.dll")];
/// `XInputGetState`, and the unnamed one that also tells of the Guide button, which Unity
/// games read.
const XINPUT_FUNCTIONS: [PCSTR; 2] = [s!("XInputGetState"), PCSTR(100 as *const u8)];
const XINPUT_SLOTS: usize = XINPUT_MODULES.len() * XINPUT_FUNCTIONS.len();

static XINPUT: [AtomicUsize; XINPUT_SLOTS] = [const { AtomicUsize::new(0) }; XINPUT_SLOTS];
/// The one the game reads through (the way past its detour), once it has.
static XINPUT_USED: AtomicUsize = AtomicUsize::new(0);

const XINPUT_STICKS: u32 = (XINPUT_GAMEPAD_LEFT_THUMB.0 | XINPUT_GAMEPAD_RIGHT_THUMB.0) as u32;

fn xinput_held(pad: &XINPUT_GAMEPAD) -> u32 {
    let trigger = |value: u8, bit: u32| if value > XINPUT_GAMEPAD_TRIGGER_THRESHOLD.0 as u8 { bit } else { 0 };
    pad.wButtons.0 as u32 | trigger(pad.bLeftTrigger, LEFT_TRIGGER) | trigger(pad.bRightTrigger, RIGHT_TRIGGER)
}

fn xinput_filter(state: &mut XINPUT_STATE, pass: Pass) {
    let pad = &mut state.Gamepad;
    match pass {
        Pass::Nothing => {
            *pad = XINPUT_GAMEPAD::default();
            // Games skip readings with the number of the last one, which had buttons in it.
            state.dwPacketNumber ^= 1 << 31;
        }
        Pass::Without(hidden) => {
            pad.wButtons.0 &= !(hidden as u16);
            if hidden & LEFT_TRIGGER != 0 {
                pad.bLeftTrigger = 0;
            }
            if hidden & RIGHT_TRIGGER != 0 {
                pad.bRightTrigger = 0;
            }
        }
    }
}

unsafe fn xinput_get_state(slot: usize, user: u32, state: *mut XINPUT_STATE) -> u32 {
    let _inside = focus::enter();
    let original = XINPUT[slot].load(Ordering::Relaxed);
    let result = std::mem::transmute::<usize, GetStateFn>(original)(user, state);
    if result != ERROR_SUCCESS.0 || state.is_null() || user as usize >= PADS || GetCurrentThreadId() == READER_ID.load(Ordering::Relaxed) {
        return result;
    }
    XINPUT_USED.store(original, Ordering::Relaxed);
    let state = &mut *state;
    let pass = taken(user as usize, xinput_held(&state.Gamepad), XINPUT_STICKS);
    xinput_filter(state, pass);
    result
}

macro_rules! xinput_detours {
    ($($slot:literal => $name:ident;)*) => {
        $(
            unsafe extern "system" fn $name(user: u32, state: *mut XINPUT_STATE) -> u32 {
                xinput_get_state($slot, user, state)
            }
        )*
        const XINPUT_DETOURS: [GetStateFn; XINPUT_SLOTS] = [$($name),*];
    };
}

xinput_detours! {
    0 => xinput_0;
    1 => xinput_1;
    2 => xinput_2;
    3 => xinput_3;
    4 => xinput_4;
    5 => xinput_5;
}

/// Detours the XInput functions the game has loaded since the last look. `done` is every
/// address dealt with. How many there were.
unsafe fn hook_xinput(done: &mut Vec<usize>) -> Result<usize, String> {
    let mut targets = Vec::new();
    for (m, module) in XINPUT_MODULES.into_iter().enumerate() {
        let mut handle = HMODULE::default();
        if GetModuleHandleW(module).is_err() {
            continue;
        }
        for (f, function) in XINPUT_FUNCTIONS.into_iter().enumerate() {
            let slot = m * XINPUT_FUNCTIONS.len() + f;
            // Kept loaded: the detour is in its code.
            if XINPUT[slot].load(Ordering::Relaxed) != 0 || handle.is_invalid() && GetModuleHandleExW(0, module, &mut handle).is_err() {
                continue;
            }
            let Some(target) = GetProcAddress(handle, function) else { continue };
            if done.contains(&(target as usize)) {
                continue;
            }
            done.push(target as usize);
            targets.push(focus::create(target as *mut c_void, XINPUT_DETOURS[slot] as *mut c_void, &XINPUT[slot])?);
        }
    }
    if targets.is_empty() { Ok(0) } else { focus::enable(&targets) }
}

// --- Windows.Gaming.Input ------------------------------------------------------------------

type GetReadingFn = unsafe extern "system" fn(*mut c_void, *mut GamepadReading) -> HRESULT;

static WGI: AtomicUsize = AtomicUsize::new(0);
/// The controllers the game reads, as it knows them.
static WGI_PADS: [AtomicUsize; SOURCES - PADS] = [const { AtomicUsize::new(0) }; SOURCES - PADS];

const WGI_STICKS: u32 = GamepadButtons::LeftThumbstick.0 | GamepadButtons::RightThumbstick.0;

/// Which source a Windows.Gaming.Input controller is. There's one for as many as XInput has;
/// any more share the last.
fn wgi_source(pad: usize) -> usize {
    let mine = |slot: &AtomicUsize| {
        let known = slot.load(Ordering::Relaxed);
        known == pad || known == 0 && slot.compare_exchange(0, pad, Ordering::Relaxed, Ordering::Relaxed).is_ok()
    };
    PADS + WGI_PADS.iter().position(mine).unwrap_or(WGI_PADS.len() - 1)
}

fn wgi_held(reading: &GamepadReading) -> u32 {
    let trigger = |value: f64, bit: u32| if value * 255.0 > XINPUT_GAMEPAD_TRIGGER_THRESHOLD.0 as f64 { bit } else { 0 };
    reading.Buttons.0 | trigger(reading.LeftTrigger, LEFT_TRIGGER) | trigger(reading.RightTrigger, RIGHT_TRIGGER)
}

fn wgi_filter(reading: &mut GamepadReading, pass: Pass) {
    match pass {
        // With another time than the last one, for games that only look at new readings.
        Pass::Nothing => *reading = GamepadReading { Timestamp: reading.Timestamp.wrapping_add(1), ..Default::default() },
        Pass::Without(hidden) => {
            reading.Buttons.0 &= !hidden;
            if hidden & LEFT_TRIGGER != 0 {
                reading.LeftTrigger = 0.0;
            }
            if hidden & RIGHT_TRIGGER != 0 {
                reading.RightTrigger = 0.0;
            }
        }
    }
}

unsafe extern "system" fn wgi_get_reading(this: *mut c_void, reading: *mut GamepadReading) -> HRESULT {
    let _inside = focus::enter();
    let result = std::mem::transmute::<usize, GetReadingFn>(WGI.load(Ordering::Relaxed))(this, reading);
    if result.is_ok() && !reading.is_null() {
        let reading = &mut *reading;
        let pass = taken(wgi_source(this as usize), wgi_held(reading), WGI_STICKS);
        wgi_filter(reading, pass);
    }
    result
}

/// Detours `IGamepad::GetCurrentReading`, once the game uses Windows.Gaming.Input and a
/// controller is there to find it through. Whether it's done.
unsafe fn hook_wgi() -> Result<bool, String> {
    let error = |e: windows::core::Error| e.to_string();
    let pads = Gamepad::Gamepads().map_err(error)?;
    if pads.Size().map_err(error)? == 0 {
        return Ok(false);
    }
    let pad = pads.GetAt(0).map_err(error)?;
    let target = Interface::vtable(&pad).GetCurrentReading;
    focus::enable(&[focus::create(target as *mut c_void, wgi_get_reading as *mut c_void, &WGI)?])?;
    Ok(true)
}

// --- reading for the map -------------------------------------------------------------------

/// A stick's position as the app hears it: nothing within the part it wobbles in at rest, and
/// from there evenly up to the edge.
fn stick(x: i16, y: i16, dead: f32) -> [f32; 2] {
    let full = i16::MAX as f32;
    let (x, y, dead) = (x as f32 / full, y as f32 / full, dead / full);
    let length = x.hypot(y);
    if length <= dead {
        return [0.0; 2];
    }
    let scale = ((length - dead) / (1.0 - dead)).min(1.0) / length;
    [hundredths(x * scale), hundredths(y * scale)]
}

fn trigger(value: u8) -> f32 {
    let rest = XINPUT_GAMEPAD_TRIGGER_THRESHOLD.0 as f32;
    hundredths(((value as f32 - rest) / (u8::MAX as f32 - rest)).max(0.0))
}

/// Coarse enough that a stick held still says nothing new.
fn hundredths(value: f32) -> f32 {
    (value * 100.0).round() / 100.0 + 0.0
}

fn state_of(pad: &XINPUT_GAMEPAD) -> ControllerState {
    ControllerState {
        buttons: pad.wButtons.0,
        left: stick(pad.sThumbLX, pad.sThumbLY, XINPUT_GAMEPAD_LEFT_THUMB_DEADZONE.0 as f32),
        right: stick(pad.sThumbRX, pad.sThumbRY, XINPUT_GAMEPAD_RIGHT_THUMB_DEADZONE.0 as f32),
        triggers: [trigger(pad.bLeftTrigger), trigger(pad.bRightTrigger)],
    }
}

/// The controllers while the map has them: the one last touched counts.
struct Reading {
    /// Whether one was there at the last look, by number.
    there: [bool; PADS],
    looked_at: Option<Instant>,
    current: usize,
    sent: ControllerState,
}

impl Reading {
    fn new() -> Self {
        Self { there: [true; PADS], looked_at: None, current: 0, sent: ControllerState::default() }
    }

    /// Reads them through `read`. What to tell the app, if that changed.
    fn poll(&mut self, now: Instant, mut read: impl FnMut(usize) -> Option<XINPUT_GAMEPAD>) -> Option<ControllerState> {
        let look = self.looked_at.is_none_or(|at| now - at >= RESCAN);
        if look {
            self.looked_at = Some(now);
        }
        let states: [Option<ControllerState>; PADS] = std::array::from_fn(|i| if self.there[i] || look { read(i).map(|pad| state_of(&pad)) } else { None });
        self.there = states.map(|s| s.is_some());
        let idle = ControllerState::default();
        let touched = |i: usize| states[i].is_some_and(|s| s != idle);
        if !touched(self.current) {
            self.current = (0..PADS).find(|&i| touched(i)).unwrap_or(self.current);
        }
        let state = states[self.current].unwrap_or(idle);
        (state != self.sent).then(|| {
            self.sent = state;
            state
        })
    }
}

fn read_xinput(user: usize) -> Option<XINPUT_GAMEPAD> {
    let mut state = XINPUT_STATE::default();
    let used = XINPUT_USED.load(Ordering::Relaxed);
    let result = unsafe {
        match used {
            // The game doesn't use XInput, or hasn't found a controller with it yet.
            0 => XInputGetState(user as u32, &mut state),
            original => std::mem::transmute::<usize, GetStateFn>(original)(user as u32, &mut state),
        }
    };
    (result == ERROR_SUCCESS.0).then_some(state.Gamepad)
}

/// Looks for the interfaces as the game loads them.
struct Finder {
    xinput: Vec<usize>,
    wgi: Wgi,
}

enum Wgi {
    NotLoaded,
    /// Loaded by the game, and this thread can use it.
    Loaded,
    /// Nothing more to look for.
    Settled,
}

impl Finder {
    fn look(&mut self, shared: &Shared) {
        match unsafe { hook_xinput(&mut self.xinput) } {
            Ok(0) => {}
            Ok(n) => shared.log(LogLevel::Info, format!("controller: {n} XInput functions")),
            Err(e) => shared.log(LogLevel::Warn, format!("controller: XInput unavailable: {e}")),
        }
        if matches!(self.wgi, Wgi::NotLoaded) && unsafe { GetModuleHandleW(w!("windows.gaming.input.dll")) }.is_ok() {
            self.wgi = if unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.is_ok() { Wgi::Loaded } else { Wgi::Settled };
        }
        if matches!(self.wgi, Wgi::Loaded) {
            match unsafe { hook_wgi() } {
                Ok(false) => return,
                Ok(true) => shared.log(LogLevel::Info, "controller: Windows.Gaming.Input"),
                Err(e) => shared.log(LogLevel::Warn, format!("controller: Windows.Gaming.Input unavailable: {e}")),
            }
            unsafe { RoUninitialize() };
            self.wgi = Wgi::Settled;
        }
    }
}

impl Drop for Finder {
    fn drop(&mut self) {
        if matches!(self.wgi, Wgi::Loaded) {
            unsafe { RoUninitialize() };
        }
    }
}

/// The thread that finds what the game reads controllers through, and reads them for the map.
pub struct Reader {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Reader {
    pub fn start(shared: &'static Shared) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let thread = std::thread::spawn(move || {
            unsafe {
                let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
                READER_ID.store(GetCurrentThreadId(), Ordering::SeqCst);
            }
            let mut finder = Finder { xinput: Vec::new(), wgi: Wgi::NotLoaded };
            let mut reading = None;
            while !stopped.load(Ordering::SeqCst) {
                if GATE.to_map.load(Ordering::SeqCst) {
                    if let Some(state) = reading.get_or_insert_with(Reading::new).poll(Instant::now(), read_xinput) {
                        shared.send_controller(state);
                    }
                    std::thread::park_timeout(POLL);
                } else {
                    reading = None;
                    finder.look(shared);
                    std::thread::park_timeout(FIND);
                }
            }
        });
        let _ = READER.set(thread.thread().clone());
        Self { stop, thread: Some(thread) }
    }
}

impl Drop for Reader {
    /// Gives the controller back and waits for the thread to end: the module is unloaded
    /// after this.
    fn drop(&mut self) {
        GATE.set(false, false);
        self.stop.store(true, Ordering::SeqCst);
        if let Some(thread) = self.thread.take() {
            thread.thread().unpark();
            let _ = thread.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use windows::Win32::UI::Input::XboxController::{XINPUT_GAMEPAD_A, XINPUT_GAMEPAD_B};

    use super::*;

    const A: u32 = XINPUT_GAMEPAD_A.0 as u32;
    const B: u32 = XINPUT_GAMEPAD_B.0 as u32;

    #[test]
    fn the_game_sees_everything_until_the_map_opens() {
        let gate = Gate::new();
        assert_eq!(gate.pass(0, A), Pass::Without(0));
        gate.set(true, true);
        assert_eq!(gate.pass(0, A), Pass::Nothing);
        assert_eq!(gate.pass(5, 0), Pass::Nothing);
    }

    #[test]
    fn what_closed_the_map_stays_hidden_until_it_is_let_go() {
        let gate = Gate::new();
        gate.set(true, true);
        gate.set(false, true);
        // B closed it, and A was pressed only after.
        assert_eq!(gate.pass(0, B), Pass::Without(B));
        assert_eq!(gate.pass(0, B | A), Pass::Without(B));
        assert_eq!(gate.pass(0, A), Pass::Without(0));
        assert_eq!(gate.pass(0, B), Pass::Without(0));
        // Each controller on its own.
        assert_eq!(gate.pass(1, A | LEFT_TRIGGER), Pass::Without(A | LEFT_TRIGGER));
    }

    #[test]
    fn holding_both_sticks_opens_the_map_once() {
        let gate = Gate::new();
        gate.set(false, true);
        let start = 10_000;
        assert!(!gate.chord(0, true, start));
        assert!(!gate.chord(0, true, start + CHORD_HOLD_MS - 1));
        assert!(gate.chord(0, true, start + CHORD_HOLD_MS));
        assert!(!gate.chord(0, true, start + 3 * CHORD_HOLD_MS), "still the same press");
        // The same controller through the game's other interface.
        assert!(!gate.chord(4, true, start + 10));
        assert!(!gate.chord(4, true, start + 10 + CHORD_HOLD_MS));
        // Let go and pressed again.
        assert!(!gate.chord(0, false, start + 5000));
        assert!(!gate.chord(0, true, start + 5001));
        assert!(gate.chord(0, true, start + 5001 + CHORD_HOLD_MS));
    }

    #[test]
    fn a_short_press_or_the_setting_off_opens_nothing() {
        let gate = Gate::new();
        gate.set(false, true);
        assert!(!gate.chord(0, true, 10_000));
        assert!(!gate.chord(0, false, 10_100));
        assert!(!gate.chord(0, true, 10_000 + CHORD_HOLD_MS));
        gate.set(false, false);
        assert!(!gate.chord(0, true, 20_000));
    }

    #[test]
    fn a_reading_is_emptied_or_thinned_out() {
        let state = || XINPUT_STATE {
            dwPacketNumber: 7,
            Gamepad: XINPUT_GAMEPAD { wButtons: XINPUT_GAMEPAD_A | XINPUT_GAMEPAD_B, bLeftTrigger: 200, bRightTrigger: 200, sThumbLX: 9000, ..Default::default() },
        };
        let mut nothing = state();
        xinput_filter(&mut nothing, Pass::Nothing);
        assert_eq!(nothing.Gamepad, XINPUT_GAMEPAD::default());
        assert_ne!(nothing.dwPacketNumber, 7);
        let mut thinned = state();
        xinput_filter(&mut thinned, Pass::Without(B | RIGHT_TRIGGER));
        let pad = thinned.Gamepad;
        assert_eq!((pad.wButtons, pad.bLeftTrigger, pad.bRightTrigger, pad.sThumbLX, thinned.dwPacketNumber), (XINPUT_GAMEPAD_A, 200, 0, 9000, 7));

        let mut reading = GamepadReading { Timestamp: 3, Buttons: GamepadButtons::A | GamepadButtons::B, LeftTrigger: 0.5, LeftThumbstickX: 0.4, ..Default::default() };
        assert_eq!(wgi_held(&reading), GamepadButtons::A.0 | GamepadButtons::B.0 | LEFT_TRIGGER);
        wgi_filter(&mut reading, Pass::Without(GamepadButtons::A.0 | LEFT_TRIGGER));
        assert_eq!((reading.Buttons, reading.LeftTrigger, reading.LeftThumbstickX), (GamepadButtons::B, 0.0, 0.4));
        wgi_filter(&mut reading, Pass::Nothing);
        assert_eq!((reading.Buttons, reading.LeftThumbstickX), (GamepadButtons::None, 0.0));
    }

    #[test]
    fn sticks_rest_at_zero_and_reach_the_edge() {
        let dead = XINPUT_GAMEPAD_LEFT_THUMB_DEADZONE.0 as f32;
        assert_eq!(stick(5000, -5000, dead), [0.0, 0.0]);
        assert_eq!(stick(i16::MAX, 0, dead), [1.0, 0.0]);
        assert_eq!(stick(0, i16::MIN, dead), [0.0, -1.0]);
        let [x, y] = stick(23_000, 23_000, dead);
        assert!((x - y).abs() < 0.001 && (x.hypot(y) - 0.99).abs() < 0.02, "{x} {y}");
        assert_eq!((trigger(20), trigger(255)), (0.0, 1.0));
    }

    #[test]
    fn the_controller_last_touched_is_the_maps() {
        let pressed = XINPUT_GAMEPAD { wButtons: XINPUT_GAMEPAD_A, ..Default::default() };
        let idle = XINPUT_GAMEPAD::default();
        let start = Instant::now();
        let mut reading = Reading::new();
        let pads = |a, b| move |i: usize| [a, b, None, None][i];
        assert_eq!(reading.poll(start, pads(Some(idle), Some(idle))), None, "nothing to say about one at rest");
        assert_eq!(reading.poll(start, pads(Some(idle), Some(pressed))).map(|s| s.buttons), Some(A as u16));
        assert_eq!(reading.poll(start, pads(Some(idle), Some(pressed))), None, "nothing changed");
        // Taken away while pressed.
        assert_eq!(reading.poll(start, pads(Some(idle), None)), Some(ControllerState::default()));
        // One plugged in meanwhile is only found at the next look.
        assert_eq!(reading.poll(start, pads(Some(idle), Some(pressed))), None);
        assert!(reading.poll(start + RESCAN, pads(Some(idle), Some(pressed))).is_some());
    }
}
