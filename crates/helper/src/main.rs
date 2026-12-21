//! Runs beside a game in its Wine prefix, for the Linux app: loads the agent into the game
//! and passes the agent's pipe on. See `game_maps_protocol::helper` for what's said.
//!
//! It only obeys its standard input, which only the app that started it holds. It ends when
//! that closes, when the pipe does, and when the game exits: Proton waits for every program
//! in the prefix before Steam shows the game as closed.

// No console window, which Wine would open a terminal for.
#![windows_subsystem = "windows"]

use std::path::Path;
use std::time::Duration;

use game_maps_injector as injector;
use game_maps_protocol::helper::{Reply, Request};
use game_maps_protocol::{decode_line, encode_line, pipe_name};
use tokio::io::{copy, copy_buf, sink, stdin, stdout, AsyncBufReadExt, AsyncWriteExt, BufReader, Stdin, Stdout};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use tokio::time::timeout;
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, INFINITE, PROCESS_SYNCHRONIZE};

const ERROR_FILE_NOT_FOUND: i32 = 2;
const ERROR_PIPE_BUSY: i32 = 231;
/// Room for what's passed on at a time, about as much as the agent writes at once: every read
/// and write goes through Wine.
const BUFFER: usize = 64 * 1024;
/// How long the agent gets to read what it was sent last, such as being told to leave.
const LAST_WORDS: Duration = Duration::from_millis(500);

fn main() {
    let Some(process) = std::env::args().nth(1) else { std::process::exit(2) };
    let Some((_, game)) = injector::find_first(&[process]) else { std::process::exit(3) };
    std::thread::spawn(move || {
        wait_for_exit(game);
        std::process::exit(0);
    });
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("a runtime");
    runtime.block_on(serve(game));
    // Not by returning: a read of standard input can't be given up.
    std::process::exit(0);
}

fn wait_for_exit(pid: u32) {
    unsafe {
        let Ok(process) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) else { return };
        WaitForSingleObject(process, INFINITE);
        let _ = CloseHandle(process);
    }
}

async fn serve(game: u32) {
    let (mut input, mut output) = (BufReader::with_capacity(BUFFER, stdin()), stdout());
    let mut line = Vec::new();
    loop {
        line.clear();
        if !matches!(input.read_until(b'\n', &mut line).await, Ok(read) if read > 0) {
            return;
        }
        let (reply, pipe) = match decode_line::<Request>(&line) {
            Ok(Request::Inject { dll }) => (inject(game, &dll), None),
            Ok(Request::Open) => open(game),
            Err(e) => (Reply::Failed { message: e.to_string() }, None),
        };
        if output.write_all(&encode_line(&reply)).await.is_err() || output.flush().await.is_err() {
            return;
        }
        if let Some(pipe) = pipe {
            return relay(input, output, pipe).await;
        }
    }
}

fn inject(game: u32, dll: &str) -> Reply {
    match injector::inject(game, Path::new(dll)) {
        Ok(()) => Reply::Done,
        Err(e) => Reply::Failed { message: e.to_string() },
    }
}

fn open(game: u32) -> (Reply, Option<NamedPipeClient>) {
    match ClientOptions::new().open(pipe_name(game)) {
        Ok(pipe) => (Reply::Done, Some(pipe)),
        Err(e) if e.raw_os_error() == Some(ERROR_FILE_NOT_FOUND) => (Reply::NoPipe, None),
        Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) => (Reply::Busy, None),
        Err(e) => (Reply::Failed { message: e.to_string() }, None),
    }
}

async fn relay(mut input: BufReader<Stdin>, mut output: Stdout, pipe: NamedPipeClient) {
    let (from_agent, mut to_agent) = tokio::io::split(pipe);
    let mut from_agent = BufReader::with_capacity(BUFFER, from_agent);
    tokio::select! {
        _ = copy_buf(&mut from_agent, &mut output) => {
            let _ = output.flush().await;
            return;
        }
        _ = copy_buf(&mut input, &mut to_agent) => {}
    }
    // The app hung up. An agent that was told to leave closes its end once it has read that.
    let _ = timeout(LAST_WORDS, copy(&mut from_agent, &mut sink())).await;
}
