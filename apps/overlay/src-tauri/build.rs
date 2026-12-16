use tauri_build::{Attributes, DefaultPermissionRule, InlinedPlugin};

fn main() {
    // `src/rtc.rs`. Its commands are only for the windows in `capabilities/rtc.json`.
    let rtc = InlinedPlugin::new()
        .commands(&["open", "create_data_channel", "create_offer", "set_local_description", "set_remote_description", "add_ice_candidate", "send", "received", "get_stats", "close"])
        .default_permission(DefaultPermissionRule::AllowAllCommands);
    if let Err(e) = tauri_build::try_build(Attributes::new().plugin("rtc", rtc)) {
        panic!("{e:#}");
    }
}
