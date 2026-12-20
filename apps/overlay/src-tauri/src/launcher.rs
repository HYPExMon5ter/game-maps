//! The launcher: a regular window listing supported games, their status and map
//! downloads, plus app settings. Closing it keeps the app running in the tray.

use tauri::{AppHandle, Manager, Window, WindowEvent};

use crate::platform;

pub const WINDOW_LABEL: &str = "launcher";

pub fn show(app: &AppHandle) {
    // A game may have been installed or removed since the launcher was last open.
    crate::installs::look_again(app);
    let window = match app.get_webview_window(WINDOW_LABEL) {
        Some(window) => Ok(window),
        None => crate::create_window(app, WINDOW_LABEL),
    };
    match window {
        Ok(window) => {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
        Err(e) => log::error!("cannot open the launcher: {e}"),
    }
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        // The app keeps watching for games from the tray.
        if platform::KEEPS_LAUNCHER {
            api.prevent_close();
            let _ = window.hide();
        }
    }
}
