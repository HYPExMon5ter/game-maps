//! The X display the app is on. On Wayland that's XWayland, where Wine's windows are too:
//! Wayland itself lets no program see or cover another one's windows.
//!
//! In Steam's Game mode the display belongs to gamescope, which shows one game at a time and
//! is told what to do by properties on windows.

use std::sync::LazyLock;

use x11rb::connection::{Connection as _, RequestConnection as _};
use x11rb::protocol::res::{ClientIdMask, ClientIdSpec, ConnectionExt as _};
use x11rb::protocol::xproto::{AtomEnum, ClientMessageEvent, ConnectionExt as _, EventMask, InputFocus, MapState, PropMode, Window};
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

use crate::platform::Rect;

x11rb::atom_manager! {
    pub Atoms: AtomsCookie {
        _NET_ACTIVE_WINDOW,
        _NET_CLIENT_LIST,
        _NET_SUPPORTED,
        _NET_SUPPORTING_WM_CHECK,
        _NET_WM_NAME,
        _NET_WM_STATE,
        _NET_WM_STATE_HIDDEN,
        WM_PROTOCOLS,
        WM_TAKE_FOCUS,
        GAMESCOPE_XWAYLAND_SERVER_ID,
        GAMESCOPE_FOCUSED_APP,
        GAMESCOPE_FOCUSED_APP_GFX,
        GAMESCOPE_FOCUSED_WINDOW,
        GAMESCOPE_FOCUSABLE_WINDOWS,
        GAMESCOPE_EXTERNAL_OVERLAY,
        GAMESCOPECTRL_BASELAYER_APPID,
        STEAM_GAME,
        STEAM_OVERLAY,
        STEAM_INPUT_FOCUS,
    }
}

pub struct Display {
    pub connection: RustConnection,
    pub root: Window,
    pub atoms: Atoms,
    /// What a compositor on this screen owns.
    compositor: u32,
    /// Which of gamescope's displays this is, if it's one: it has one for Steam, the first,
    /// and others for games.
    pub gamescope: Option<u32>,
}

/// The app's connection for asking about windows. Any thread can use it.
pub fn display() -> Option<&'static Display> {
    static DISPLAY: LazyLock<Option<Display>> = LazyLock::new(|| Display::connect(None).inspect_err(|e| log::warn!("no X display: {e}")).ok());
    DISPLAY.as_ref()
}

impl Display {
    /// Connects to the display with this name, or the one in `DISPLAY`.
    pub fn connect(name: Option<&str>) -> Result<Self, Box<dyn std::error::Error>> {
        let (connection, screen) = RustConnection::connect(name)?;
        let root = connection.setup().roots[screen].root;
        let atoms = Atoms::new(&connection)?.reply()?;
        let compositor = connection.intern_atom(false, format!("_NET_WM_CM_S{screen}").as_bytes())?.reply()?.atom;
        let mut display = Self { connection, root, atoms, compositor, gamescope: None };
        display.gamescope = display.numbers(root, display.atoms.GAMESCOPE_XWAYLAND_SERVER_ID).first().copied();
        Ok(display)
    }

    /// The numbers in a property: window ids, atoms or plain values. None if it isn't there.
    pub fn numbers(&self, window: Window, property: u32) -> Vec<u32> {
        let reply = self.connection.get_property(false, window, property, AtomEnum::ANY, 0, 4096).ok().and_then(|cookie| cookie.reply().ok());
        reply.and_then(|reply| reply.value32().map(Iterator::collect)).unwrap_or_default()
    }

    pub fn set_number(&self, window: Window, property: u32, value: u32) {
        let _ = self.connection.change_property32(PropMode::REPLACE, window, property, AtomEnum::CARDINAL, &[value]);
        let _ = self.connection.flush();
    }

    /// The window that's in front, as far as the desktop knows.
    pub fn active_window(&self) -> Option<Window> {
        self.numbers(self.root, self.atoms._NET_ACTIVE_WINDOW).first().copied()
    }

    /// Makes a window belong to another one, which it then stays above, or to none. Done when
    /// this returns, so it counts for what's asked on another connection next.
    pub fn set_parent(&self, window: Window, parent: Window) {
        if let Ok(request) = self.connection.change_property32(PropMode::REPLACE, window, AtomEnum::WM_TRANSIENT_FOR, AtomEnum::WINDOW, &[parent]) {
            let _ = request.check();
        }
    }

    /// Whether the window manager is the one in wlroots, as on Sway: it takes the keyboard
    /// back from any window it doesn't look after.
    pub fn is_wlroots(&self) -> bool {
        let manager = self.numbers(self.root, self.atoms._NET_SUPPORTING_WM_CHECK).first().copied();
        let name = manager.and_then(|window| self.connection.get_property(false, window, self.atoms._NET_WM_NAME, AtomEnum::ANY, 0, 64).ok()?.reply().ok());
        name.is_some_and(|name| name.value == b"wlroots wm")
    }

    /// Says which window is in front. That's for the window manager to say, except about a
    /// window it doesn't look after.
    pub fn set_active_window(&self, window: Window) {
        let _ = self.connection.change_property32(PropMode::REPLACE, self.root, self.atoms._NET_ACTIVE_WINDOW, AtomEnum::WINDOW, &[window]);
        let _ = self.connection.flush();
    }

    /// Gives the keyboard to a window the way a window manager does.
    pub fn give_keyboard(&self, window: Window) {
        let _ = self.connection.set_input_focus(InputFocus::PARENT, window, x11rb::CURRENT_TIME);
        // Wine only believes it when it's told, too.
        if self.numbers(window, self.atoms.WM_PROTOCOLS).contains(&self.atoms.WM_TAKE_FOCUS) {
            let message = ClientMessageEvent::new(32, window, self.atoms.WM_PROTOCOLS, [self.atoms.WM_TAKE_FOCUS, x11rb::CURRENT_TIME, 0, 0, 0]);
            let _ = self.connection.send_event(false, window, EventMask::NO_EVENT, message);
        }
        let _ = self.connection.flush();
    }

    /// The process a window belongs to, as the X server knows it. (What a window says itself
    /// in `_NET_WM_PID` is wrong for a game in a container.)
    pub fn owner(&self, window: Window) -> Option<u32> {
        self.owners(&[window])[0]
    }

    /// The [`owner`](Self::owner) of each window. All asked for before the first answer is
    /// waited for: the X server is in another process, and each wait costs more than an answer.
    pub fn owners(&self, windows: &[Window]) -> Vec<Option<u32>> {
        let ask = |&client: &Window| self.connection.res_query_client_ids(&[ClientIdSpec { client, mask: ClientIdMask::LOCAL_CLIENT_PID }]).ok();
        let asked: Vec<_> = windows.iter().map(ask).collect();
        asked.into_iter().map(|cookie| cookie?.reply().ok()?.ids.first()?.value.first().copied()).collect()
    }

    /// The application windows there are. With a window manager, that has a list of them.
    pub fn windows(&self) -> Vec<Window> {
        let listed = self.numbers(self.root, self.atoms._NET_CLIENT_LIST);
        if !listed.is_empty() {
            return listed;
        }
        self.top_windows().into_iter().filter(|&w| self.is_shown(w)).collect()
    }

    /// Every window directly on the screen, also the hidden ones.
    pub fn top_windows(&self) -> Vec<Window> {
        let tree = self.connection.query_tree(self.root).ok().and_then(|cookie| cookie.reply().ok());
        tree.map(|tree| tree.children).unwrap_or_default()
    }

    /// Whether this is Steam's Game mode, and not a gamescope someone started on the desktop.
    /// There, Steam says which of its apps to show.
    pub fn is_game_mode(&self) -> bool {
        self.gamescope.is_some() && !self.numbers(self.root, self.atoms.GAMESCOPECTRL_BASELAYER_APPID).is_empty()
    }

    /// In Game mode: whether one of Steam's menus is open and takes the input.
    pub fn steam_menu_open(&self) -> bool {
        // Its keyboard asks for the mouse only, with a 2.
        let takes_input = |w| self.numbers(w, self.atoms.STEAM_INPUT_FOCUS) == [1] && self.numbers(w, self.atoms.STEAM_OVERLAY) == [1];
        self.top_windows().into_iter().any(|w| takes_input(w) && self.owner(w) != Some(std::process::id()))
    }

    pub fn exists(&self, window: Window) -> bool {
        self.connection.get_window_attributes(window).is_ok_and(|cookie| cookie.reply().is_ok())
    }

    pub fn is_shown(&self, window: Window) -> bool {
        self.connection.get_window_attributes(window).ok().and_then(|cookie| cookie.reply().ok()).is_some_and(|a| a.map_state == MapState::VIEWABLE)
    }

    /// Where a window's contents are on the screen.
    pub fn rect(&self, window: Window) -> Option<Rect> {
        // Both asked for before the first answer is waited for.
        let (size, at) = (self.connection.get_geometry(window).ok()?, self.connection.translate_coordinates(window, self.root, 0, 0).ok()?);
        let (size, at) = (size.reply().ok()?, at.reply().ok()?);
        Some((at.dst_x.into(), at.dst_y.into(), size.width.into(), size.height.into()))
    }

    /// Whether see-through windows are drawn see-through. XWayland only exists inside a
    /// program that does.
    pub fn is_composited(&self) -> bool {
        let has_compositor = || Some(self.connection.get_selection_owner(self.compositor).ok()?.reply().ok()?.owner != x11rb::NONE);
        self.is_xwayland() || has_compositor().unwrap_or(false)
    }

    /// Whether the desktop itself is on Wayland.
    pub fn is_xwayland(&self) -> bool {
        self.connection.extension_information("XWAYLAND").is_ok_and(|found| found.is_some())
    }
}
