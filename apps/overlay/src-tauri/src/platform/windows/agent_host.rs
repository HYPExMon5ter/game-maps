//! Reaching the agent: loading it into the game, and its named pipe.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use game_maps_injector::{self as injector, InjectError};
use game_maps_protocol::pipe_name;
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};

use crate::lock;
use crate::platform::{AgentFiles, LoadError, OpenError};
use crate::staging::stage;

pub type Pipe = NamedPipeClient;

const ERROR_FILE_NOT_FOUND: i32 = 2;
const ERROR_PIPE_BUSY: i32 = 231;

impl From<InjectError> for LoadError {
    fn from(e: InjectError) -> Self {
        match e {
            InjectError::OpenProcess(_) => Self::Access(e.to_string()),
            InjectError::Win32(_) | InjectError::LoadFailed => Self::Injection(e.to_string()),
        }
    }
}

pub struct AgentHost {
    files: AgentFiles,
    /// The agent build staged for injecting.
    staged: Mutex<Option<PathBuf>>,
}

impl AgentHost {
    pub fn new(files: AgentFiles) -> Self {
        Self { files, staged: Mutex::new(None) }
    }

    /// The agent build to load into the game, staged once: hashing it on every poll is
    /// wasted work.
    pub fn stage(&self, _pid: u32) -> Result<PathBuf, LoadError> {
        let mut staged = lock(&self.staged);
        if let Some(dll) = staged.as_ref().filter(|p| p.exists()) {
            return Ok(dll.clone());
        }
        if !self.files.dll.is_file() {
            return Err(LoadError::Files(format!("agent DLL not found at {}", self.files.dll.display())));
        }
        let dll = stage(&self.files.dll, &self.files.staging_dir).map_err(|e| LoadError::Files(format!("could not stage agent DLL: {e}")))?;
        *staged = Some(dll.clone());
        Ok(dll)
    }

    pub async fn open(&self, pid: u32) -> Result<Pipe, OpenError> {
        ClientOptions::new().open(pipe_name(pid)).map_err(|e| match e.raw_os_error() {
            Some(ERROR_PIPE_BUSY) => OpenError::Busy,
            Some(ERROR_FILE_NOT_FOUND) => OpenError::NoPipe,
            _ => OpenError::Failed(e.to_string()),
        })
    }

    /// Loads `dll` (from [`AgentHost::stage`]) into the game.
    pub async fn inject(&self, pid: u32, dll: &Path) -> Result<(), LoadError> {
        let dll = dll.to_owned();
        tokio::task::spawn_blocking(move || injector::inject(pid, &dll)).await.map_err(|e| LoadError::Injection(e.to_string()))?.map_err(LoadError::from)
    }
}

/// Where the agent in a game writes files for the app: here, right where they're wanted.
pub struct AgentFolder(PathBuf);

impl AgentFolder {
    pub fn new(_pid: u32, wanted: &Path) -> std::io::Result<Self> {
        Ok(Self(wanted.to_owned()))
    }

    /// The folder's path as the agent knows it.
    pub fn for_agent(&self) -> String {
        self.0.to_string_lossy().into_owned()
    }

    /// Puts what the agent wrote where it's wanted.
    pub fn collect(self) -> std::io::Result<()> {
        Ok(())
    }
}
