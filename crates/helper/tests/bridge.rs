//! The helper against a pipe served by this test, which stands in for the game.

#![cfg(windows)]

use std::process::Stdio;
use std::time::Duration;

use game_maps_protocol::helper::{Reply, Request};
use game_maps_protocol::{decode_line, encode_line, pipe_name};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::ServerOptions;
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::time::timeout;

const SOON: Duration = Duration::from_secs(10);

struct Helper {
    process: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Helper {
    /// Runs the helper for this process.
    fn start() -> Self {
        let game = std::env::current_exe().unwrap();
        let mut process = Command::new(env!("CARGO_BIN_EXE_game-maps-helper"))
            .arg(game.file_name().unwrap())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let (input, output) = (process.stdin.take().unwrap(), BufReader::new(process.stdout.take().unwrap()));
        Self { process, input, output }
    }

    async fn ask(&mut self, request: Request) -> Reply {
        self.input.write_all(&encode_line(&request)).await.unwrap();
        let mut line = Vec::new();
        timeout(SOON, self.output.read_until(b'\n', &mut line)).await.unwrap().unwrap();
        decode_line(&line).unwrap()
    }
}

#[tokio::test]
async fn passes_the_pipe_on_until_the_app_hangs_up() {
    let mut helper = Helper::start();
    assert_eq!(helper.ask(Request::Open).await, Reply::NoPipe);
    let Reply::Failed { .. } = helper.ask(Request::Inject { dll: r"C:\no\such\agent.dll".into() }).await else { panic!("loaded a DLL that isn't there") };

    let mut agent = ServerOptions::new().create(pipe_name(std::process::id())).unwrap();
    assert_eq!(helper.ask(Request::Open).await, Reply::Done);
    agent.connect().await.unwrap();

    agent.write_all(b"from the agent\n").await.unwrap();
    let mut line = String::new();
    timeout(SOON, helper.output.read_line(&mut line)).await.unwrap().unwrap();
    assert_eq!(line, "from the agent\n");

    // What's said last still arrives.
    helper.input.write_all(b"goodbye\n").await.unwrap();
    let Helper { mut process, input, .. } = helper;
    drop(input);
    let mut heard = [0; 8];
    timeout(SOON, agent.read_exact(&mut heard)).await.unwrap().unwrap();
    assert_eq!(&heard, b"goodbye\n");
    assert!(timeout(SOON, process.wait()).await.unwrap().unwrap().success());
}

#[tokio::test]
async fn doesnt_run_without_the_game() {
    let status = Command::new(env!("CARGO_BIN_EXE_game-maps-helper")).arg("no-such-game.exe").status();
    assert!(!timeout(SOON, status).await.unwrap().unwrap().success());
}
