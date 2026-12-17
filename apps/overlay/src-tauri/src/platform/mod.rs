//! Everything the app needs from the operating system: finding the game and its window,
//! drawing over it, hearing what happens to it, and reaching the agent inside it. `windows`
//! and `linux` each have all of it under the same names, so the rest of the app doesn't
//! need to know which one it runs on.

#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
pub use self::linux::*;
#[cfg(windows)]
pub use self::windows::*;

use std::path::PathBuf;

/// Physical screen rect (x, y, width, height).
pub type Rect = (i32, i32, i32, i32);

/// What the player looks at, which decides how large things have to be.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ScreenKind {
    /// A monitor on a desk, or a laptop.
    Desktop,
    /// Steam's Game mode on the screen of a handheld.
    #[cfg_attr(windows, allow(dead_code))]
    Handheld,
    /// Steam's Game mode on anything else: a television, most of the time.
    #[cfg_attr(windows, allow(dead_code))]
    Tv,
}

/// What happened while [`Events::wait`] waited. Nothing, if only the time ran out.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Happened {
    /// Another window is in front, or one was minimized or restored. Also [`wake`].
    pub front_changed: bool,
    pub game_moved: bool,
    pub game_exited: bool,
}

/// What's wrong with a window's web view (see [`watch_webview`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebviewFailure {
    /// Every window's: only starting the app again helps.
    All,
    /// This window's, which reloads by itself.
    Page,
}

/// Where the files that go into a game come from.
#[derive(Debug, Clone)]
pub struct AgentFiles {
    pub dll: PathBuf,
    /// Runs beside the game in Wine (Linux only).
    #[cfg_attr(windows, allow(dead_code))]
    pub helper: PathBuf,
    /// The app's own folder for copies of the DLL (Windows only).
    #[cfg_attr(not(windows), allow(dead_code))]
    pub staging_dir: PathBuf,
}

/// Why there's no agent in the game after trying.
#[derive(Debug, thiserror::Error)]
pub enum LoadError {
    /// The app's own files are missing or can't be put where the game can read them.
    #[error("{0}")]
    Files(String),
    /// The game's process can't be reached.
    #[error("{0}")]
    Access(String),
    #[error("{0}")]
    Injection(String),
}

/// Why the agent's pipe didn't open.
#[derive(Debug, PartialEq, Eq)]
pub enum OpenError {
    /// There's no agent in the game.
    NoPipe,
    /// The agent is still busy with the connection before this one.
    Busy,
    Failed(String),
}
