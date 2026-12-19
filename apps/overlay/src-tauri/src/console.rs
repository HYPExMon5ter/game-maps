//! The Console add-on's way into the game: things done the way the game's developer console
//! does them, through the agent (`Capabilities::console`). They change the player's save, so
//! the command is a plugin of its own that only the overlay and the map window may call
//! (`capabilities/console.json`), not the launcher.

use std::sync::Arc;

use game_maps_protocol::{ConsoleAction, ConsoleStatus};
use tauri::plugin::TauriPlugin;
use tauri::{State, Wry};

use crate::link::AgentLink;

pub fn init() -> TauriPlugin<Wry> {
    tauri::plugin::Builder::new("console").invoke_handler(tauri::generate_handler![run]).build()
}

/// Does `action` in the game, and how the player is after it.
#[tauri::command]
async fn run(link: State<'_, Arc<AgentLink>>, action: ConsoleAction) -> Result<ConsoleStatus, String> {
    link.inner().clone().console(action).await
}
