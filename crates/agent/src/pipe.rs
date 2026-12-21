//! Named-pipe server for the overlay app. One client at a time; reconnects freely.
//! Only an explicit `Detach` ends it: transient pipe errors are logged and retried, so
//! the agent outlives app restarts.

use std::time::{Duration, Instant};

use game_maps_protocol::{append_line, decode_line, encode_line_into, pipe_name, AppMessage, LogLevel, PROTOCOL_VERSION};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use tokio::sync::mpsc;

use crate::agent::{Command, Content, Outgoing, Shared};
use crate::diff::Stream;
use crate::filelog;

const RETRY_DELAY: Duration = Duration::from_millis(500);
/// Cap pipe writes so a hung overlay can never block the agent's session loop forever.
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
/// What the pipe holds each way, and about how much is written at once: the messages that
/// are ready go together.
const BUFFER: usize = 64 * 1024;

/// Serves until the app asks the agent to detach.
pub async fn serve(shared: &'static Shared, mut outbox: mpsc::Receiver<Outgoing>) {
    let name = pipe_name(std::process::id());
    let mut first = true;
    loop {
        // The first instance is created exclusively so no other process can squat the name.
        let server = match ServerOptions::new().first_pipe_instance(first).in_buffer_size(BUFFER as u32).out_buffer_size(BUFFER as u32).create(&name) {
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
        while let Ok(out) = outbox.try_recv() {
            shared.taken(out);
        }
        let detach = session(shared, server, &mut outbox).await;
        crate::focus::set_app_pid(0);
        crate::controller::set(false, false);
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

/// Writes all of `bytes`, unless the app stops reading.
async fn write(to: &mut (impl AsyncWrite + Unpin), bytes: &[u8]) -> bool {
    matches!(tokio::time::timeout(WRITE_TIMEOUT, to.write_all(bytes)).await, Ok(Ok(())))
}

/// Runs one client session. Returns true if the app asked the agent to detach.
async fn session(shared: &Shared, pipe: impl AsyncRead + AsyncWrite, outbox: &mut mpsc::Receiver<Outgoing>) -> bool {
    let (read_half, mut write_half) = tokio::io::split(pipe);
    let mut reader = BufReader::with_capacity(BUFFER, read_half);
    // Keeps a half-read line when the other branch of the select below wins: only emptied
    // once a whole one has been dealt with.
    let mut line = Vec::new();
    let mut stream = Stream::default();
    let mut write_buf = Vec::with_capacity(BUFFER);
    // Whether the app speaks this agent's protocol.
    let mut compatible = true;

    encode_line_into(&shared.hello(), &mut write_buf);
    if !write(&mut write_half, &write_buf).await {
        return false;
    }
    shared.set_connected(true);

    loop {
        tokio::select! {
            out = outbox.recv() => {
                let Some(out) = out else { return true };
                write_buf.clear();
                let mut next = Some(out);
                while let Some(out) = next {
                    match shared.taken(out) {
                        Some(Content::Message(mut message)) => {
                            message.sanitize();
                            append_line(&message, &mut write_buf);
                        }
                        Some(Content::Sample(sample)) => stream.write(*sample, Instant::now(), &mut write_buf),
                        None => {}
                    }
                    next = if write_buf.len() < BUFFER { outbox.try_recv().ok() } else { None };
                }
                // Most samples have nothing to say while the player stands still: no write (and
                // no timer for one) then.
                if !write_buf.is_empty() && !write(&mut write_half, &write_buf).await {
                    return false;
                }
                // Not kept after a big answer.
                write_buf.shrink_to(BUFFER);
            }
            read = reader.read_until(b'\n', &mut line) => {
                if read.is_err() || line.last() != Some(&b'\n') {
                    return false;
                }
                match decode_line::<AppMessage>(&line) {
                    Ok(AppMessage::Hello { protocol_version }) if protocol_version != PROTOCOL_VERSION => {
                        // Still connected: the app can tell this agent to make way for its own.
                        compatible = false;
                        shared.log(LogLevel::Error, format!("app protocol {protocol_version} != agent protocol {PROTOCOL_VERSION}"));
                    }
                    Ok(AppMessage::Detach) => return true,
                    // Not a command: the game may react to losing the keyboard before its next frame.
                    Ok(AppMessage::MapInFront { in_front }) => crate::focus::set_map_in_front(in_front),
                    Ok(AppMessage::Controller { to_map, opens_map }) if compatible => crate::controller::set(to_map, opens_map),
                    Ok(message) if compatible => {
                        if let Some(command) = command(message) {
                            shared.push_command(command);
                        }
                    }
                    Ok(_) => {}
                    Err(e) => shared.log(LogLevel::Warn, format!("bad message from app: {e}")),
                }
                line.clear();
                line.shrink_to(BUFFER);
            }
        }
    }
}

/// What the game's main thread has to do about `message`, if anything.
fn command(message: AppMessage) -> Option<Command> {
    Some(match message {
        AppMessage::Hello { .. } | AppMessage::Detach | AppMessage::MapInFront { .. } | AppMessage::Controller { .. } => return None,
        AppMessage::SetHotkeys { hotkeys } => Command::SetHotkeys(hotkeys),
        AppMessage::SetStreamRate { max_hz } => Command::SetStreamRate(max_hz),
        AppMessage::MapOpened => Command::MapOpened,
        AppMessage::Teleport { request_id, target } => Command::Teleport { request_id, target },
        AppMessage::MovePlayer { request_id, player, to } => Command::MovePlayer { request_id, player, to },
        AppMessage::GatherPlayers { request_id } => Command::GatherPlayers { request_id },
        AppMessage::ExportWorld { request_id } => Command::ExportWorld { request_id },
        AppMessage::FindPath { request_id, to } => Command::FindPath { request_id, to },
        AppMessage::CheckRoute { request_id, points } => Command::CheckRoute { request_id, points },
        AppMessage::ProbeGround { request_id, points } => Command::ProbeGround { request_id, points },
        AppMessage::PlaceInfo { request_id, position } => Command::PlaceInfo { request_id, position },
        AppMessage::CompanionOrders { request_id, companion } => Command::CompanionOrders { request_id, companion },
        AppMessage::CompanionOrder { request_id, companion, order } => Command::CompanionOrder { request_id, companion, order },
        AppMessage::Console { request_id, action } => Command::Console { request_id, action },
        AppMessage::ReadWorldMap { request_id, dir, world, terrain } => Command::ReadWorldMap { request_id, dir, world, terrain },
        AppMessage::SetGamePins { pins } => Command::SetGamePins(pins),
        AppMessage::GamePing { request_id, position } => Command::GamePing { request_id, position },
        AppMessage::SurveyResource { request_id, world, row } => Command::SurveyResource { request_id, world, row },
        AppMessage::SetGameWaypoint { position } => Command::SetGameWaypoint(position),
        AppMessage::SetGameOptions { options } => Command::SetGameOptions(options),
    })
}

#[cfg(test)]
mod tests {
    use game_maps_protocol::{encode_line, AgentMessage};
    use tokio::io::DuplexStream;

    use super::*;
    use crate::agent::tests::connected;

    async fn next(app: &mut BufReader<DuplexStream>) -> AgentMessage {
        let mut line = Vec::new();
        app.read_until(b'\n', &mut line).await.unwrap();
        decode_line(&line).unwrap()
    }

    /// Runs `app` against a session, then has it say goodbye.
    fn with_session<F: std::future::Future<Output = BufReader<DuplexStream>>>(app: impl FnOnce(BufReader<DuplexStream>, std::sync::Arc<Shared>) -> F) {
        let (shared, mut outbox, _) = connected(64);
        let shared = std::sync::Arc::new(shared);
        let (ours, theirs) = tokio::io::duplex(1 << 20);
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
            let app = async {
                let mut app = app(BufReader::new(theirs), shared.clone()).await;
                app.write_all(&encode_line(&AppMessage::Detach)).await.unwrap();
                app
            };
            let (detached, _app) = tokio::join!(session(&shared, ours, &mut outbox), app);
            assert!(detached);
        });
    }

    #[test]
    fn a_line_that_arrives_in_pieces_is_read_whole() {
        with_session(|mut app, shared| async move {
            assert!(matches!(next(&mut app).await, AgentMessage::Hello { .. }));
            let bad = b"{\"type\":\"no_such_message\"}\n";
            for piece in bad.chunks(5) {
                app.write_all(piece).await.unwrap();
                // Something to write in between: the read is dropped halfway.
                shared.log(LogLevel::Info, "meanwhile");
                assert!(matches!(next(&mut app).await, AgentMessage::Log { .. }));
            }
            // The line was read as one bad message.
            let AgentMessage::Log { message, .. } = next(&mut app).await else { panic!("a log line") };
            assert!(message.contains("no_such_message"), "{message}");
            app
        });
    }

    #[test]
    fn an_app_of_another_protocol_is_only_obeyed_when_it_says_goodbye() {
        let (shared, mut outbox, seen) = connected(64);
        let (ours, theirs) = tokio::io::duplex(1 << 20);
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
            let app = async {
                let mut app = BufReader::new(theirs);
                let teleport = AppMessage::Teleport { request_id: 1, target: game_maps_protocol::TeleportTarget::Player { id: "1".into() } };
                for message in [AppMessage::Hello { protocol_version: PROTOCOL_VERSION + 1 }, teleport, AppMessage::Detach] {
                    app.write_all(&encode_line(&message)).await.unwrap();
                }
                app
            };
            let (detached, _app) = tokio::join!(session(&shared, ours, &mut outbox), app);
            assert!(detached);
        });
        shared.tick();
        assert_eq!(seen.lock().unwrap().teleports, 0);
    }
}
