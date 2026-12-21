//! Reaching the agent. It's a Windows DLL with a Windows pipe, in a Windows game: only a
//! program in the same Wine gets to either. The app puts a small one there, the helper, and
//! talks to it over its standard input and output (see `game_maps_protocol::helper`).

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;

use game_maps_protocol::helper::{Reply, Request};
use game_maps_protocol::{decode_line, encode_line};
use tokio::io::{join, AsyncBufReadExt as _, AsyncRead, AsyncWriteExt as _, BufReader, Join};
use tokio::process::{ChildStdin, ChildStdout, Command};
use tokio::time::timeout;

use super::process::{has_agent, windows_program};
use super::system::remember_prefix;
use super::wine::{lasting, Wine};
use crate::lock;
use crate::platform::{AgentFiles, LoadError, OpenError};
use crate::staging::stage;

/// Where the app keeps its files on the game's `C:` drive.
const FOLDER: &str = "ProgramData/GameMaps";
const WINDOWS_FOLDER: &str = r"C:\ProgramData\GameMaps";
/// How long the helper gets to answer. The first answer includes Wine starting it, beside a
/// game that's loading.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(60);
/// How many lines of what the helper or Wine complain about go to the log.
const MAX_COMPLAINTS: usize = 20;

/// The agent's pipe, as the helper passes it on.
pub type Pipe = Join<BufReader<ChildStdout>, ChildStdin>;

/// The helper, running beside a game. It ends by itself when this is dropped or the game
/// exits.
struct Helper {
    game: u32,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Helper {
    /// `program` is the helper's path on the game's `C:` drive.
    fn start(game: u32, program: &str) -> std::io::Result<Self> {
        let gone = || std::io::Error::other("the game has closed");
        let mut command = Command::from(Wine::of(game)?.command(program)?);
        command.arg(windows_program(game).ok_or_else(gone)?);
        let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
        let (input, output, complaints) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
        if let Some(complaints) = complaints {
            tokio::spawn(log_complaints(complaints));
        }
        tokio::spawn(async move {
            match child.wait().await {
                Ok(status) if !status.success() => log::warn!("the helper beside the game ended with {status}"),
                _ => {}
            }
        });
        Ok(Self { game, input: input.ok_or_else(gone)?, output: BufReader::new(output.ok_or_else(gone)?) })
    }

    async fn ask(&mut self, request: &Request) -> std::io::Result<Reply> {
        let answer = async {
            self.input.write_all(&encode_line(request)).await?;
            let mut line = Vec::new();
            if self.output.read_until(b'\n', &mut line).await? == 0 {
                return Err(std::io::Error::other("the helper beside the game stopped"));
            }
            decode_line(&line).map_err(std::io::Error::other)
        };
        timeout(ANSWER_TIMEOUT, answer).await.unwrap_or_else(|_| Err(std::io::Error::other("the helper beside the game does not answer")))
    }
}

async fn log_complaints(from: impl AsyncRead + Unpin) {
    let mut lines = BufReader::new(from).lines();
    let mut logged = 0;
    // Read to the end either way: a full pipe would hold the helper up.
    while let Ok(Some(line)) = lines.next_line().await {
        if logged < MAX_COMPLAINTS {
            log::info!("helper: {line}");
            logged += 1;
        }
    }
}

/// The files put on a game's `C:` drive.
struct Staged {
    game: u32,
    dll: PathBuf,
    /// The helper's path as Windows programs see it.
    helper: String,
}

pub struct AgentHost {
    files: AgentFiles,
    staged: Mutex<Option<Staged>>,
    /// Ready for the next request, until the pipe it opens is handed out.
    helper: tokio::sync::Mutex<Option<Helper>>,
}

impl AgentHost {
    pub fn new(files: AgentFiles) -> Self {
        Self { files, staged: Mutex::new(None), helper: tokio::sync::Mutex::new(None) }
    }

    /// Puts the agent and the helper on the game's `C:` drive, once per game: hashing them on
    /// every poll is wasted work. Returns the agent's path.
    pub fn stage(&self, pid: u32) -> Result<PathBuf, LoadError> {
        let mut staged = lock(&self.staged);
        if let Some(staged) = staged.as_ref().filter(|s| s.game == pid && s.dll.exists()) {
            return Ok(staged.dll.clone());
        }
        for file in [&self.files.dll, &self.files.helper] {
            if !file.is_file() {
                return Err(LoadError::Files(format!("{} not found", file.display())));
            }
        }
        let drive = Wine::of(pid).and_then(|wine| wine.drive_c()).map_err(|e| LoadError::Access(format!("cannot look into the game's Wine: {e}")))?;
        remember_prefix(&lasting(&drive));
        let folder = drive.join(FOLDER);
        let put = |file: &Path| stage(file, &folder).map_err(|e| LoadError::Files(format!("could not put {} in the game's Wine: {e}", file.display())));
        let (dll, helper) = (put(&self.files.dll)?, put(&self.files.helper)?);
        *staged = Some(Staged { game: pid, dll: dll.clone(), helper: windows_path(&helper) });
        Ok(dll)
    }

    pub async fn open(&self, pid: u32) -> Result<Pipe, OpenError> {
        let mut slot = self.helper.lock().await;
        // Without an agent there's no pipe, and no need to start anything to know that.
        // Not on this thread: the list of what a game has loaded can run to megabytes.
        if slot.as_ref().is_none_or(|h| h.game != pid) && !tokio::task::spawn_blocking(move || has_agent(pid)).await.unwrap_or(false) {
            return Err(OpenError::NoPipe);
        }
        let (helper, reply) = self.ask(slot.take(), pid, &Request::Open).await.map_err(|e| OpenError::Failed(e.to_string()))?;
        match reply {
            Reply::Done => Ok(join(helper.output, helper.input)),
            Reply::NoPipe => {
                *slot = Some(helper);
                Err(OpenError::NoPipe)
            }
            Reply::Busy => {
                *slot = Some(helper);
                Err(OpenError::Busy)
            }
            Reply::Failed { message } => Err(OpenError::Failed(message)),
        }
    }

    /// Loads `dll` (from [`AgentHost::stage`]) into the game.
    pub async fn inject(&self, pid: u32, dll: &Path) -> Result<(), LoadError> {
        let mut slot = self.helper.lock().await;
        let request = Request::Inject { dll: windows_path(dll) };
        let (helper, reply) = self.ask(slot.take(), pid, &request).await.map_err(|e| LoadError::Access(e.to_string()))?;
        *slot = Some(helper);
        match reply {
            Reply::Done => Ok(()),
            Reply::Failed { message } => Err(LoadError::Injection(message)),
            Reply::NoPipe | Reply::Busy => Err(LoadError::Injection("the helper gave an answer to another question".into())),
        }
    }

    /// Asks `helper`, or a new one if that isn't the one beside this game.
    async fn ask(&self, helper: Option<Helper>, pid: u32, request: &Request) -> std::io::Result<(Helper, Reply)> {
        let mut helper = match helper.filter(|h| h.game == pid) {
            Some(helper) => helper,
            None => {
                let program = lock(&self.staged).as_ref().filter(|s| s.game == pid).map(|s| s.helper.clone());
                Helper::start(pid, &program.ok_or_else(|| std::io::Error::other("the helper is not in the game's Wine yet"))?)?
            }
        };
        let reply = helper.ask(request).await?;
        Ok((helper, reply))
    }
}

/// A file in [`FOLDER`] as Windows programs see it.
fn windows_path(file: &Path) -> String {
    format!(r"{WINDOWS_FOLDER}\{}", file.file_name().unwrap_or_default().to_string_lossy())
}

/// Where the agent in a game writes files for the app: on the game's `C:` drive, the one
/// place both can reach whatever the game is closed in with.
pub struct AgentFolder {
    name: String,
    folder: PathBuf,
    wanted: PathBuf,
}

impl AgentFolder {
    pub fn new(pid: u32, wanted: &Path) -> std::io::Result<Self> {
        let name = wanted.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let folder = Wine::of(pid)?.drive_c()?.join(FOLDER).join("worlds").join(&name);
        std::fs::create_dir_all(&folder)?;
        // The game may close before everything is fetched.
        Ok(Self { name, folder: lasting(&folder), wanted: wanted.to_owned() })
    }

    /// The folder's path as the agent knows it.
    pub fn for_agent(&self) -> String {
        format!(r"{WINDOWS_FOLDER}\worlds\{}", self.name)
    }

    /// Puts what the agent wrote where it's wanted.
    pub fn collect(self) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.wanted)?;
        for entry in std::fs::read_dir(&self.folder)? {
            let file = entry?.path();
            let wanted = self.wanted.join(file.file_name().unwrap_or_default());
            // The game can be on another disk than the app's data, such as an SD card.
            if std::fs::rename(&file, &wanted).is_err() {
                std::fs::copy(&file, &wanted)?;
                std::fs::remove_file(&file)?;
            }
        }
        std::fs::remove_dir(&self.folder)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_where_windows_programs_find_its_files() {
        assert_eq!(windows_path(Path::new("/pfx/drive_c/ProgramData/GameMaps/game_maps_agent-1.dll")), r"C:\ProgramData\GameMaps\game_maps_agent-1.dll");
    }

    #[test]
    fn fetches_what_the_agent_wrote() {
        let dir = std::env::temp_dir().join(format!("game-maps-exchange-{}", std::process::id()));
        let exchange = AgentFolder { name: "world-1".into(), folder: dir.join("theirs").join("world-1"), wanted: dir.join("ours").join("world-1") };
        assert_eq!(exchange.for_agent(), r"C:\ProgramData\GameMaps\worlds\world-1");
        std::fs::create_dir_all(&exchange.folder).unwrap();
        std::fs::write(exchange.folder.join("explored.bin"), b"new").unwrap();
        std::fs::create_dir_all(&exchange.wanted).unwrap();
        std::fs::write(exchange.wanted.join("explored.bin"), b"old").unwrap();
        let (folder, wanted) = (exchange.folder.clone(), exchange.wanted.clone());
        exchange.collect().unwrap();
        assert_eq!(std::fs::read(wanted.join("explored.bin")).unwrap(), b"new");
        assert!(!folder.exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
