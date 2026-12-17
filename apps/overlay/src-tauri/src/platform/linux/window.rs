//! The game's window, the overlay's own, and the keyboard.
//!
//! Over a game, the overlay is a window the window manager leaves alone ("override
//! redirect", as menus and tooltips are): that's what stays above a fullscreen game. Without
//! a game in front it's an ordinary fullscreen window, which desktops know how to give the
//! keyboard.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use game_maps_protocol::Hotkey;
use gtk::cairo::Region;
use gtk::glib::object::Cast as _;
use gtk::prelude::{GtkWindowExt as _, WidgetExt as _};
use tauri::WebviewWindow;
use x11rb::connection::Connection as _;
use x11rb::protocol::xproto::{ClientMessageEvent, ConnectionExt as _, EventMask, InputFocus, Window};

use super::display::{display, Display};
use super::process::{environment, uptime};
use crate::lock;
use crate::platform::{Rect, ScreenKind};

/// A process id nothing has: someone else's window is in front, whoever that is.
const SOMEONE_ELSE: u32 = u32::MAX;
/// For this long, no window being in front can be a switch from one to the next.
const SWITCHING: Duration = Duration::from_secs(1);
/// A game this old has its window up, if one can be seen at all.
const WINDOWLESS_START: Duration = Duration::from_secs(45);
/// The map is open and takes input. In Game mode gamescope doesn't say so.
static MAP_HAS_INPUT: AtomicBool = AtomicBool::new(false);
/// The overlay was last put on screen as a window over the game.
static OVER_GAME: AtomicBool = AtomicBool::new(false);
/// The open map's window, and the one that was in front before it (see [`step_in_front`]).
static IN_FRONT: Mutex<Option<(Window, Window)>> = Mutex::new(None);

/// The game being followed and its Steam app id, which is what gamescope knows it by.
static FOLLOWED: Mutex<Option<(u32, Option<u32>)>> = Mutex::new(None);

/// The game whose window matters from now on.
pub fn follow(game: Option<u32>) {
    *lock(&FOLLOWED) = game.map(|pid| (pid, steam_app(pid)));
}

fn steam_app(pid: u32) -> Option<u32> {
    let variables = environment(pid).ok()?;
    ["SteamAppId", "SteamGameId"].iter().find_map(|name| variables.iter().find(|(n, _)| n == name)?.1.to_str()?.parse().ok())
}

/// The game's main window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GameWindow(Window);

impl GameWindow {
    pub fn find(pid: u32) -> Option<Self> {
        let display = display()?;
        if display.gamescope.is_some() {
            // Gamescope scales the game to the screen, which is what there is to draw on.
            let apps = display.numbers(display.root, display.atoms.GAMESCOPE_FOCUSABLE_APPS);
            return steam_app(pid).is_some_and(|app| apps.contains(&app)).then_some(Self(display.root));
        }
        let area = |&window: &Window| display.rect(window).map_or(0, |(_, _, w, h)| w * h);
        display.windows().into_iter().filter(|&window| display.owner(window) == Some(pid)).max_by_key(area).map(Self)
    }

    /// Whether it's still there. Games make another one on a display mode change.
    pub fn exists(&self) -> bool {
        display().is_some_and(|display| display.exists(self.0))
    }

    pub fn is_minimized(&self) -> bool {
        display().is_some_and(|display| display.numbers(self.0, display.atoms._NET_WM_STATE).contains(&display.atoms._NET_WM_STATE_HIDDEN))
    }

    pub fn rect(&self) -> Option<Rect> {
        display()?.rect(self.0)
    }

    /// The part of it the game draws on.
    pub fn client_rect(&self) -> Option<Rect> {
        self.rect()
    }

    pub fn focus(&self) {
        let Some(display) = display().filter(|d| d.gamescope.is_none()) else { return };
        step_back(display);
        if display.active_window().is_some_and(|active| active != self.0) {
            // Asked for by the player: "2" is for that, a game itself would say 1.
            let message = ClientMessageEvent::new(32, self.0, display.atoms._NET_ACTIVE_WINDOW, [2, 0, 0, 0, 0]);
            let _ = display.connection.send_event(false, display.root, EventMask::SUBSTRUCTURE_NOTIFY | EventMask::SUBSTRUCTURE_REDIRECT, message);
            let _ = display.connection.flush();
        } else {
            // The window manager never saw the map take the keyboard, so it has nothing to do.
            display.give_keyboard(self.0);
        }
    }
}

/// Puts the map's window in front of the game, for everyone to know. Taking the keyboard isn't
/// enough: Wine also goes by which window is the active one, and while it thinks that's still
/// the game, it keeps the mouse for it.
fn step_in_front(display: &Display, map: Window) {
    let _ = display.connection.set_input_focus(InputFocus::PARENT, map, x11rb::CURRENT_TIME);
    let _ = display.connection.flush();
    let before = display.active_window().unwrap_or(x11rb::NONE);
    // In Game mode gamescope decides, and games are on a display of their own.
    if before != map && display.gamescope.is_none() {
        *lock(&IN_FRONT) = Some((map, before));
        display.set_active_window(map);
    }
}

/// Undoes [`step_in_front`], unless another window has come to the front since.
fn step_back(display: &Display) {
    if let Some((map, before)) = lock(&IN_FRONT).take() {
        if display.active_window() == Some(map) {
            display.set_active_window(before);
        }
    }
}

/// Whether a game has got as far as having a window. Not every one can be seen: Wine can put
/// it on Wayland, or the game can run in a gamescope of its own.
pub fn has_window(pid: u32) -> bool {
    GameWindow::find(pid).is_some() || uptime(pid).is_some_and(|up| up >= WINDOWLESS_START)
}

/// The process whose window is in front. `None` while no window is, as when switching
/// between them.
pub fn foreground_pid() -> Option<u32> {
    static NONE_SINCE: Mutex<Option<Instant>> = Mutex::new(None);
    let display = display()?;
    if display.gamescope.is_some() {
        return front_in_gamescope(display);
    }
    // Not the window manager's idea of it: that doesn't know about the open map.
    let focused = display.connection.get_input_focus().ok()?.reply().ok()?.focus;
    let nobody = focused == x11rb::NONE || focused == u32::from(InputFocus::POINTER_ROOT) || focused == display.root;
    let owner = if nobody { None } else { display.owner(focused) };
    let mut since = lock(&NONE_SINCE);
    if owner.is_some() {
        *since = None;
        return owner;
    }
    // It stays that way when a Wayland window is in front, which X knows nothing about.
    (since.get_or_insert_with(Instant::now).elapsed() >= SWITCHING).then_some(SOMEONE_ELSE)
}

fn front_in_gamescope(display: &Display) -> Option<u32> {
    let (game, app) = (*lock(&FOLLOWED))?;
    // The one says which app has the input, and the map isn't an app to gamescope. The other
    // says which is on screen, whatever is open over it.
    let map_open = MAP_HAS_INPUT.load(Ordering::Relaxed);
    if map_open && display.steam_menu_open() {
        // Gamescope gives the input to either of the two, so the map has to make way.
        return Some(SOMEONE_ELSE);
    }
    let front = if map_open { display.atoms.GAMESCOPE_FOCUSED_APP_GFX } else { display.atoms.GAMESCOPE_FOCUSED_APP };
    let front = display.numbers(display.root, front).first().copied()?;
    Some(match Some(front) == app {
        true if map_open => std::process::id(),
        true => game,
        false => SOMEONE_ELSE,
    })
}

/// Does something with the overlay's GTK window, which only the main thread may touch.
fn on_window(win: &WebviewWindow, act: impl FnOnce(&gtk::ApplicationWindow) + Send + 'static) {
    let overlay = win.clone();
    let queued = win.run_on_main_thread(move || match overlay.gtk_window() {
        Ok(window) => act(&window),
        Err(e) => log::warn!("the overlay has no window: {e}"),
    });
    if let Err(e) = queued {
        log::warn!("cannot reach the overlay's window: {e}");
    }
}

fn x_id(window: &gtk::ApplicationWindow) -> Option<Window> {
    let window = window.window()?.downcast::<gdkx11::X11Window>().ok()?;
    Window::try_from(window.xid()).ok()
}

/// Moves the overlay to this rect, unless that's where it is. On the main thread.
pub fn place_overlay(win: &WebviewWindow, (x, y, w, h): Rect) {
    let Ok(window) = win.gtk_window() else { return };
    // GTK counts in units of whole pixels on a scaled screen.
    let scale = window.scale_factor().max(1);
    let (x, y, w, h) = (x / scale, y / scale, (w / scale).max(1), (h / scale).max(1));
    if window.size_request() != (w, h) {
        window.set_size_request(w, h);
        // It can't be resized by hand, so its size is what's asked for, also when smaller.
        window.resize(w, h);
    }
    if window.position() != (x, y) {
        window.move_(x, y);
    }
}

/// Called once, when the overlay's window has been made. Its X window has to exist before
/// anything can be said about it.
pub fn prepare_overlay(win: &WebviewWindow) {
    on_window(win, |window| window.realize());
}

/// Whether something can be drawn over a game.
pub fn can_show_hud() -> bool {
    display().is_some_and(|display| display.gamescope.is_some() || display.is_composited())
}

/// Whether the HUD's window has to be as large as the game, however small the HUD is.
/// Gamescope puts anything smaller in the middle of the screen.
pub fn hud_must_cover_game() -> bool {
    in_game_mode()
}

/// Whether this is Steam's Game mode (see `platform::linux::display`).
fn in_game_mode() -> bool {
    display().is_some_and(|display| display.gamescope.is_some())
}

/// What the player looks at. It changes as a Steam Deck is put in its dock or taken out.
pub fn screen_kind() -> ScreenKind {
    if !in_game_mode() {
        ScreenKind::Desktop
    } else if shows_on_built_in_screen(Path::new("/sys/class/drm")) {
        ScreenKind::Handheld
    } else {
        ScreenKind::Tv
    }
}

/// Whether the picture goes to the device's own screen. Game mode shows it on one screen
/// only, and the kernel says which connector that is. The size doesn't tell: a handheld can
/// have as many pixels as a television.
fn shows_on_built_in_screen(connectors: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(connectors) else { return false };
    entries.flatten().any(|entry| {
        let name = entry.file_name();
        let built_in = ["-eDP-", "-LVDS-", "-DSI-"].iter().any(|kind| name.to_string_lossy().contains(kind));
        built_in && std::fs::read_to_string(entry.path().join("enabled")).is_ok_and(|state| state.trim() == "enabled")
    })
}

/// `over_game`: the game is in front, so the overlay goes over it. Otherwise it's a window
/// like any other.
pub fn show_overlay(win: &WebviewWindow, over_game: bool) {
    on_window(win, move |window| {
        let Some(surface) = window.window() else { return };
        let over_game = over_game || display().is_some_and(|d| d.gamescope.is_some());
        if window.is_visible() && OVER_GAME.load(Ordering::Relaxed) != over_game {
            window.hide();
        }
        if !window.is_visible() {
            // Read when the window is put on screen, not while it's there.
            surface.set_override_redirect(over_game);
            OVER_GAME.store(over_game, Ordering::Relaxed);
            if over_game {
                window.unfullscreen();
            } else {
                window.fullscreen();
            }
            tell_gamescope(window, true);
            window.show_all();
        }
    });
}

pub fn hide_overlay(win: &WebviewWindow) {
    MAP_HAS_INPUT.store(false, Ordering::Relaxed);
    on_window(win, |window| {
        window.hide();
        if let Some(display) = display() {
            step_back(display);
        }
        tell_gamescope(window, false);
    });
}

/// In Game mode, says what the overlay's window is. What's only looked at is one kind of
/// overlay, what takes input is another: Steam's. While it's hidden it must be neither, or
/// gamescope goes on drawing its last picture and sending it the input.
fn tell_gamescope(window: &gtk::ApplicationWindow, shown: bool) {
    let Some((display, id)) = display().filter(|d| d.gamescope.is_some()).zip(x_id(window)) else { return };
    let map_open = MAP_HAS_INPUT.load(Ordering::Relaxed);
    display.set_number(id, display.atoms.GAMESCOPE_EXTERNAL_OVERLAY, (shown && !map_open).into());
    display.set_number(id, display.atoms.STEAM_OVERLAY, (shown && map_open).into());
    display.set_number(id, display.atoms.STEAM_INPUT_FOCUS, (shown && map_open).into());
    // Steam sets the controller up for the app that has the input. That's still the game:
    // the map gets the controller from there.
    let game = display.numbers(display.root, display.atoms.GAMESCOPE_FOCUSED_APP_GFX).first().copied();
    display.set_number(id, display.atoms.STEAM_GAME, game.filter(|_| shown && map_open).unwrap_or(0));
}

/// Whether clicks go through the overlay to what's under it.
pub fn set_click_through(win: &WebviewWindow, through: bool) {
    MAP_HAS_INPUT.store(!through, Ordering::Relaxed);
    on_window(win, move |window| {
        window.input_shape_combine_region(through.then(Region::create).as_ref());
        tell_gamescope(window, window.is_visible());
    });
}

pub fn focus_overlay(win: &WebviewWindow) {
    on_window(win, |window| {
        if !OVER_GAME.load(Ordering::Relaxed) {
            window.present_with_time(gtk::gdk::ffi::GDK_CURRENT_TIME as u32);
            return;
        }
        // No window manager looks after it. Only a window that's on screen can have the
        // keyboard, so GTK has to have said so to the X server first.
        window.display().sync();
        if let Some((display, id)) = display().zip(x_id(window)) {
            step_in_front(display, id);
        }
    });
}

/// How often to look at a key that's being followed: short enough not to miss one that's
/// only tapped.
pub const KEY_POLL: Duration = Duration::from_millis(40);

/// Whether the key is down, or was pressed since the last time this was asked. (X only tells
/// the first, hence [`KEY_POLL`].)
pub fn key_pressed(vk: u16) -> (bool, bool) {
    (key_symbol(vk).is_some_and(|symbol| any_held(&[symbol])), false)
}

/// Whether the modifiers held are the ones `key` needs.
pub fn modifiers_match(key: &Hotkey) -> bool {
    const CONTROL: [u32; 2] = [0xffe3, 0xffe4];
    const SHIFT: [u32; 2] = [0xffe1, 0xffe2];
    const ALT: [u32; 2] = [0xffe9, 0xffea];
    any_held(&CONTROL) == key.ctrl && any_held(&SHIFT) == key.shift && any_held(&ALT) == key.alt
}

/// Whether one of the keys with these symbols is down.
fn any_held(symbols: &[u32]) -> bool {
    /// The keyboard's first key code, how many symbols each key has, and all of them.
    static KEYBOARD: OnceLock<Option<(u8, usize, Vec<u32>)>> = OnceLock::new();
    let Some(display) = display() else { return false };
    let keyboard = KEYBOARD.get_or_init(|| {
        let (first, last) = (display.connection.setup().min_keycode, display.connection.setup().max_keycode);
        let keys = display.connection.get_keyboard_mapping(first, last - first + 1).ok()?.reply().ok()?;
        Some((first, usize::from(keys.keysyms_per_keycode).max(1), keys.keysyms))
    });
    let Some((first, per_key, all)) = keyboard else { return false };
    let Some(down) = display.connection.query_keymap().ok().and_then(|cookie| cookie.reply().ok()) else { return false };
    all.chunks(*per_key).enumerate().filter(|(_, key)| key.iter().any(|s| symbols.contains(s))).any(|(index, _)| {
        let code = usize::from(*first) + index;
        down.keys[code / 8] & (1 << (code % 8)) != 0
    })
}

/// The X symbol of a Windows key code, for the keys the settings let one choose.
fn key_symbol(vk: u16) -> Option<u32> {
    Some(match vk {
        // Digits and letters have their character's code in both; letters in lower case here.
        0x30..=0x39 => vk.into(),
        0x41..=0x5A => u32::from(vk) + 0x20,
        // The number pad's digits, and F1 to F24.
        0x60..=0x69 => 0xffb0 + u32::from(vk - 0x60),
        0x70..=0x87 => 0xffbe + u32::from(vk - 0x70),
        0x08 => 0xff08,
        0x09 => 0xff09,
        0x0D => 0xff0d,
        0x13 => 0xff13,
        0x14 => 0xffe5,
        0x1B => 0xff1b,
        0x20 => 0x20,
        0x21 => 0xff55,
        0x22 => 0xff56,
        0x23 => 0xff57,
        0x24 => 0xff50,
        // Left, up, right, down: the same order in both.
        0x25..=0x28 => 0xff51 + u32::from(vk - 0x25),
        0x2D => 0xff63,
        0x2E => 0xffff,
        // The number pad's * + , - . /: the same order in both.
        0x6A..=0x6F => 0xffaa + u32::from(vk - 0x6A),
        0x91 => 0xff14,
        0xBA => ';'.into(),
        0xBB => '='.into(),
        0xBC => ','.into(),
        0xBD => '-'.into(),
        0xBE => '.'.into(),
        0xBF => '/'.into(),
        0xC0 => '`'.into(),
        0xDB => '['.into(),
        0xDC => '\\'.into(),
        0xDD => ']'.into(),
        0xDE => '\''.into(),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_the_keys_by_their_x_names() {
        assert_eq!(key_symbol(0x4D), Some('m'.into()));
        assert_eq!(key_symbol(0x37), Some('7'.into()));
        assert_eq!(key_symbol(0x70), Some(0xffbe)); // F1
        assert_eq!(key_symbol(0x6B), Some(0xffab)); // Number pad +
        assert_eq!(key_symbol(0x28), Some(0xff54)); // Down
        assert_eq!(key_symbol(0xFF), None);
    }

    #[test]
    fn a_docked_handheld_shows_on_the_television() {
        let drm = std::env::temp_dir().join(format!("game-maps-drm-{}", std::process::id()));
        let light = |connector: &str, state: &str| {
            std::fs::create_dir_all(drm.join(connector)).unwrap();
            std::fs::write(drm.join(connector).join("enabled"), format!("{state}\n")).unwrap();
        };
        assert!(!shows_on_built_in_screen(&drm), "nothing to read");
        light("card0-eDP-1", "enabled");
        light("card0-DP-1", "disabled");
        assert!(shows_on_built_in_screen(&drm));
        light("card0-eDP-1", "disabled");
        light("card0-DP-1", "enabled");
        assert!(!shows_on_built_in_screen(&drm));
        std::fs::remove_dir_all(&drm).unwrap();
    }
}
