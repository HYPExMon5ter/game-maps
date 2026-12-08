//! Named-pipe server for the overlay app. One client at a time; reconnects freely.
//! Only an explicit `Detach` ends it: transient pipe errors are logged and retried, so
//! the agent outlives app restarts.

use std::time::Duration;

use game_maps_protocol::{decode_line, encode_line_into, pipe_name, AppMessage, LogLevel, PROTOCOL_VERSION};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use tokio::sync::mpsc;

use crate::agent::{Command, Outgoing, Shared};
use crate::filelog;

const RETRY_DELAY: Duration = Duration::from_millis(500);
/// Cap pipe writes so a hung overlay can never block the agent's session loop forever.
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
/// Cap scratch buffer retention after occasional large messages.
const MAX_RETAINED_BUF: usize = 64 * 1024;

/// Serves until the app asks the agent to detach.
pub async fn serve(shared: &'static Shared, mut outbox: mpsc::Receiver<Outgoing>) {
    let name = pipe_name(std::process::id());
    let mut first = true;
    loop {
        // The first instance is created exclusively so no other process can squat the name.
        let server = match ServerOptions::new().first_pipe_instance(first).create(&name) {
            Ok(s) => s,
            Err(e) => {
                filelog::write(&format!("create pipe failed: {e}"));
                tokio::time::sleep(RETRY_DELAY).await;
                continue;
            }
        };
        first = false;
        if let Err(e) = server.connect().await {
            filelog::write(&format!("pipe connect failed: {e}"));
            tokio::time::sleep(RETRY_DELAY).await;
            continue;
        }

        crate::focus::set_app_pid(client_pid(&server));
        // Discard anything queued while no one was listening.
        while outbox.try_recv().is_ok() {}
        let detach = session(shared, server, &mut outbox).await;
        crate::focus::set_app_pid(0);
        shared.set_connected(false);
        if detach {
            return;
        }
    }
}

/// Process id of the connected app (0 if unknown).
fn client_pid(server: &NamedPipeServer) -> u32 {
    use std::os::windows::io::AsRawHandle;
    let mut pid = 0u32;
    let handle = windows::Win32::Foundation::HANDLE(server.as_raw_handle());
    unsafe {
        let _ = windows::Win32::System::Pipes::GetNamedPipeClientProcessId(handle, &mut pid);
    }
    pid
}

/// Runs one client session. Returns true if the app asked the agent to detach.
async fn session(shared: &'static Shared, server: NamedPipeServer, outbox: &mut mpsc::Receiver<Outgoing>) -> bool {
    let (read_half, mut write_half) = tokio::io::split(server);
    let mut reader = BufReader::new(read_half);
    let mut write_buf = Vec::with_capacity(4096);
    let mut read_buf = String::with_capacity(1024);

    encode_line_into(&shared.hello(), &mut write_buf);
    if !matches!(tokio::time::timeout(WRITE_TIMEOUT, write_half.write_all(&write_buf)).await, Ok(Ok(()))) {
        return false;
    }
    shared.set_connected(true);

    loop {
        read_buf.clear();
        tokio::select! {
            msg = outbox.recv() => {
                let Some(msg) = msg else { return true };
                // Queued for an app that has gone (an answer that took a while, say): this
                // one never asked, and numbers its own requests the same way.
                if msg.session != shared.session() {
                    continue;
                }
                encode_line_into(&msg.message, &mut write_buf);
                let ok = matches!(tokio::time::timeout(WRITE_TIMEOUT, write_half.write_all(&write_buf)).await, Ok(Ok(())));
                if write_buf.capacity() > MAX_RETAINED_BUF {
                    write_buf.shrink_to(4096);
                }
                if !ok {
                    return false;
                }
            }
            read = reader.read_line(&mut read_buf) => {
                match read {
                    Ok(0) | Err(_) => return false,
                    Ok(_) => {}
                }
                let trimmed = read_buf.trim_end_matches(['\r', '\n']);
                match decode_line::<AppMessage>(trimmed.as_bytes()) {
                    Ok(AppMessage::Hello { protocol_version }) if protocol_version != PROTOCOL_VERSION => {
                        shared.log(LogLevel::Error, format!("app protocol {protocol_version} != agent protocol {PROTOCOL_VERSION}"));
                    }
                    Ok(AppMessage::Hello { .. }) => {}
                    Ok(AppMessage::SetHotkeys { hotkeys }) => shared.push_command(Command::SetHotkeys(hotkeys)),
                    Ok(AppMessage::SetStreamRate { max_hz }) => shared.push_command(Command::SetStreamRate(max_hz)),
                    Ok(AppMessage::MapOpened) => shared.push_command(Command::MapOpened),
                    Ok(AppMessage::Teleport { request_id, target }) => shared.push_command(Command::Teleport { request_id, target }),
                    Ok(AppMessage::ExportWorld { request_id }) => shared.push_command(Command::ExportWorld { request_id }),
                    Ok(AppMessage::FindPath { request_id, to }) => shared.push_command(Command::FindPath { request_id, to }),
                    Ok(AppMessage::CheckRoute { request_id, points }) => shared.push_command(Command::CheckRoute { request_id, points }),
                    Ok(AppMessage::ProbeGround { request_id, points }) => shared.push_command(Command::ProbeGround { request_id, points }),
                    Ok(AppMessage::PlaceInfo { request_id, position }) => shared.push_command(Command::PlaceInfo { request_id, position }),
                    Ok(AppMessage::CompanionOrders { request_id, companion }) => shared.push_command(Command::CompanionOrders { request_id, companion }),
                    Ok(AppMessage::CompanionOrder { request_id, companion, order }) => shared.push_command(Command::CompanionOrder { request_id, companion, order }),
                    Ok(AppMessage::ReadWorldMap { request_id, dir, world, terrain }) => shared.push_command(Command::ReadWorldMap { request_id, dir, world, terrain }),
                    Ok(AppMessage::SetGamePins { pins }) => shared.push_command(Command::SetGamePins(pins)),
                    Ok(AppMessage::GamePing { position }) => shared.push_command(Command::GamePing(position)),
                    Ok(AppMessage::SetGameWaypoint { position }) => shared.push_command(Command::SetGameWaypoint(position)),
                    Ok(AppMessage::SetGameOptions { options }) => shared.push_command(Command::SetGameOptions(options)),
                    Ok(AppMessage::Detach) => return true,
                    Err(e) => shared.log(LogLevel::Warn, format!("bad message from app: {e}")),
                }
                if read_buf.capacity() > MAX_RETAINED_BUF {
                    read_buf.shrink_to(1024);
                }
            }
        }
    }
}
