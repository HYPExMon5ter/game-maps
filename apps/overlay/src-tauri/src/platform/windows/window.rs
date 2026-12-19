//! The game's window, the overlay's own, and the keyboard.

use std::time::Duration;

use game_maps_protocol::Hotkey;
use tauri::WebviewWindow;
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::ClientToScreen;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VIRTUAL_KEY, VK_CONTROL, VK_MENU, VK_SHIFT};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClientRect, GetForegroundWindow, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, SetForegroundWindow, SetWindowPos, ShowWindow, SWP_NOACTIVATE,
    SWP_NOOWNERZORDER, SWP_NOZORDER, SW_SHOWNOACTIVATE,
};

use crate::platform::{Rect, ScreenKind};

/// The game's main window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GameWindow(isize);

impl GameWindow {
    pub fn find(pid: u32) -> Option<Self> {
        game_maps_injector::main_window(pid).map(|hwnd| Self(hwnd.0 as isize))
    }

    fn hwnd(self) -> HWND {
        HWND(self.0 as _)
    }

    /// Whether it's still there. Games make another one on a display mode change.
    pub fn exists(&self) -> bool {
        unsafe { IsWindow(Some(self.hwnd())) }.as_bool()
    }

    pub fn is_minimized(&self) -> bool {
        unsafe { IsIconic(self.hwnd()) }.as_bool()
    }

    pub fn rect(&self) -> Option<Rect> {
        window_rect(self.hwnd())
    }

    /// The part of it the game draws on.
    pub fn client_rect(&self) -> Option<Rect> {
        let mut client = RECT::default();
        unsafe { GetClientRect(self.hwnd(), &mut client) }.ok()?;
        let mut origin = POINT::default();
        unsafe { ClientToScreen(self.hwnd(), &mut origin) }.ok().ok()?;
        Some((origin.x, origin.y, client.right - client.left, client.bottom - client.top))
    }

    pub fn focus(&self) {
        let _ = unsafe { SetForegroundWindow(self.hwnd()) };
    }
}

/// Whether a game has got as far as having a window.
pub fn has_window(pid: u32) -> bool {
    game_maps_injector::main_window(pid).is_some()
}

/// The process whose window is in front. `None` while no window is (e.g. during alt-tab or
/// a UAC prompt).
pub fn foreground_pid() -> Option<u32> {
    let fg = unsafe { GetForegroundWindow() };
    if fg.is_invalid() {
        return None;
    }
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(fg, Some(&mut pid)) };
    Some(pid)
}

fn window_rect(hwnd: HWND) -> Option<Rect> {
    let mut r = RECT::default();
    unsafe { GetWindowRect(hwnd, &mut r) }.ok()?;
    Some((r.left, r.top, r.right - r.left, r.bottom - r.top))
}

/// Moves the overlay to this rect, unless that's where it is. On the main thread.
///
/// Tauri's `set_position`/`set_size` (and its own later style and first-show updates)
/// adjust for a title bar this undecorated window doesn't draw, shifting it by the
/// caption and border size (20 px left and down, 88 px short).
///
/// A minimized overlay (Win+D, Win+M) is brought back first, without the focus. Windows
/// keeps a minimized window parked off screen whatever it's told, and each move it's
/// asked for raises another move event, which places it again: the main thread would
/// spin there for good, and every command with it. A hidden one is left as it is until
/// it's shown, which places it again.
pub fn place_overlay(win: &WebviewWindow, (x, y, w, h): Rect) {
    let Ok(hwnd) = win.hwnd() else { return };
    let hwnd = HWND(hwnd.0 as _);
    if unsafe { IsIconic(hwnd) }.as_bool() {
        if !unsafe { IsWindowVisible(hwnd) }.as_bool() {
            return;
        }
        let _ = unsafe { ShowWindow(hwnd, SW_SHOWNOACTIVATE) };
    }
    if window_rect(hwnd) == Some((x, y, w, h)) {
        return;
    }
    let flags = SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_NOACTIVATE;
    if let Err(e) = unsafe { SetWindowPos(hwnd, None, x, y, w, h, flags) } {
        log::warn!("placing overlay at {x},{y} {w}x{h} failed: {e}");
    }
}

/// Called once, when the overlay's window has been made.
pub fn prepare_overlay(_win: &WebviewWindow) {}

/// Whether something can be drawn over a game.
pub fn can_show_hud() -> bool {
    true
}

/// Whether the HUD's window has to be as large as the game, however small the HUD is.
pub fn hud_must_cover_game() -> bool {
    false
}

/// What the player looks at. Windows has no mode of its own for a television.
pub fn screen_kind() -> ScreenKind {
    ScreenKind::Desktop
}

pub fn show_overlay(win: &WebviewWindow, _over_game: bool) {
    let _ = win.show();
}

pub fn hide_overlay(win: &WebviewWindow) {
    let _ = win.hide();
}

/// Whether clicks go through the overlay to what's under it. The focus stays there then,
/// too: otherwise Windows hands it to a window just for being shown, and the game would
/// lose it whenever the HUD comes up.
pub fn set_click_through(win: &WebviewWindow, through: bool) {
    let _ = win.set_focusable(!through);
    let _ = win.set_ignore_cursor_events(through);
}

pub fn focus_overlay(win: &WebviewWindow) {
    let _ = win.set_focus();
}

/// How often to look at a key that's being followed. A tap in between isn't missed.
pub const KEY_POLL: Duration = Duration::from_millis(150);

/// Whether the key is down, or was pressed since the last time this was asked.
pub fn key_pressed(vk: u16) -> (bool, bool) {
    let state = unsafe { GetAsyncKeyState(vk as i32) };
    (state < 0, state & 1 != 0)
}

/// Whether the modifiers held are the ones `key` needs.
pub fn modifiers_match(key: &Hotkey) -> bool {
    let held = |vk: VIRTUAL_KEY| unsafe { GetAsyncKeyState(vk.0 as i32) < 0 };
    held(VK_CONTROL) == key.ctrl && held(VK_SHIFT) == key.shift && held(VK_MENU) == key.alt
}
