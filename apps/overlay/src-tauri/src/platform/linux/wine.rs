//! The Wine a game runs in: its prefix (the folder that is the game's `C:` drive and
//! registry), and starting another Windows program beside the game.

use std::ffi::{OsStr, OsString};
use std::io::{Error, Result};
use std::os::unix::ffi::{OsStrExt as _, OsStringExt as _};
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};
use std::process::Command;

use super::process::{environment, proc_dir, program, seen_by};

/// What Wine gives each program it starts about itself. Another program started from this
/// environment mustn't take the game's.
const OF_THE_GAME: &[&str] = &["WINESERVERSOCKET", "WINEPRELOADRESERVE"];

pub struct Wine {
    pid: u32,
    environment: Vec<(OsString, OsString)>,
}

impl Wine {
    /// The Wine that runs the game `pid`.
    pub fn of(pid: u32) -> Result<Self> {
        Ok(Self { pid, environment: environment(pid)? })
    }

    fn variable(&self, name: &str) -> Option<&OsStr> {
        self.environment.iter().find(|(n, _)| n == name).map(|(_, value)| value.as_os_str())
    }

    /// The game's `C:` drive, as a folder this process can use while the game runs.
    pub fn drive_c(&self) -> Result<PathBuf> {
        let prefix = match self.variable("WINEPREFIX") {
            Some(prefix) if !prefix.is_empty() => PathBuf::from(prefix),
            _ => Path::new(self.variable("HOME").ok_or_else(|| Error::other("the game has no home folder"))?).join(".wine"),
        };
        Ok(seen_by(self.pid, &prefix).join("drive_c"))
    }

    /// The command that starts a Windows program (by its Windows path) in the same Wine, and
    /// in the same container if the game is in one.
    pub fn command(&self, windows_program: &str) -> Result<Command> {
        let running = program(self.pid).ok_or_else(|| Error::other("the game has closed"))?;
        // The way Wine starts programs itself: its own loader, the one the game runs on,
        // through the preloader if there is one. Plain `wine` would pick a loader first, and
        // that takes 32-bit libraries no game here needs.
        let mut line = vec![running.clone().into_os_string()];
        if let Some(loader) = running.as_os_str().as_bytes().strip_suffix(b"-preloader") {
            line.push(OsString::from_vec(loader.to_vec()));
        }
        line.push(windows_program.into());

        let mut variables: Vec<(OsString, OsString)> = self.environment.clone();
        // Preloaded libraries are Steam's overlay and the like, for games.
        variables.retain(|(name, _)| name != "LD_PRELOAD" && OF_THE_GAME.iter().all(|n| name != n));
        variables.extend([("WINELOADERNOEXEC".into(), "1".into()), ("WINEDEBUG".into(), "-all".into())]);

        let enter = self.container_options();
        if enter.is_empty() {
            let mut command = Command::new(&line[0]);
            command.args(&line[1..]).env_clear().envs(variables);
            return Ok(command);
        }
        // Where to find libraries is for inside the container only. The rest can be handed
        // over as it is; on the command line everyone could read it.
        let (inside, through): (Vec<_>, Vec<_>) = variables.into_iter().partition(|(name, _)| name.as_bytes().starts_with(b"LD_"));
        let mut command = Command::new("/usr/bin/nsenter");
        command.arg(format!("--target={}", self.pid)).args(enter).args(["--", "/usr/bin/env"]);
        for (name, value) in inside {
            let mut assignment = name;
            assignment.push("=");
            assignment.push(value);
            command.arg(assignment);
        }
        command.args(line).env_clear().envs(through);
        Ok(command)
    }

    /// What of the game's surroundings is separate from this process's, as options for
    /// `nsenter`. Steam's runtime container and Flatpak each make their own.
    fn container_options(&self) -> Vec<&'static str> {
        let differs = |kind: &str| {
            let of = |process: PathBuf| std::fs::read_link(process.join("ns").join(kind)).ok();
            let theirs = of(proc_dir(self.pid));
            theirs.is_some() && theirs != of(proc_dir(std::process::id()))
        };
        // The user namespace first: it's what allows entering the others.
        [("user", &["--user", "--preserve-credentials"][..]), ("mnt", &["--mount"]), ("pid", &["--pid"])]
            .iter()
            .filter(|(kind, _)| differs(kind))
            .flat_map(|(_, options)| options.iter().copied())
            .collect()
    }
}

/// A path from [`seen_by`] without the detour over the process, so it stays valid after it
/// ends. The same path if what's there is something else outside the game's container.
pub fn lasting(path: &Path) -> PathBuf {
    let mut parts = path.components();
    // "/", "proc", the process id and "root".
    let outside = Path::new("/").join(parts.by_ref().skip(4).collect::<PathBuf>());
    let id = |path: &Path| std::fs::metadata(path).map(|m| (m.dev(), m.ino())).ok();
    if path.starts_with("/proc") && id(&outside).is_some() && id(&outside) == id(path) {
        outside
    } else {
        path.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_prefix() {
        let wine = |variables: &[(&str, &str)]| Wine { pid: 12, environment: variables.iter().map(|(n, v)| (n.into(), v.into())).collect() };
        let proton = wine(&[("HOME", "/home/deck"), ("WINEPREFIX", "/home/deck/compatdata/1/pfx/")]);
        assert_eq!(proton.drive_c().unwrap(), Path::new("/proc/12/root/home/deck/compatdata/1/pfx/drive_c"));
        assert_eq!(wine(&[("HOME", "/home/deck")]).drive_c().unwrap(), Path::new("/proc/12/root/home/deck/.wine/drive_c"));
        assert!(wine(&[]).drive_c().is_err());
    }

    #[test]
    fn a_path_outlives_the_process_it_was_seen_by() {
        let pid = std::process::id();
        let here = std::env::current_exe().unwrap();
        assert_eq!(lasting(&seen_by(pid, &here)), here);
        let missing = seen_by(pid, Path::new("/no/such/file"));
        assert_eq!(lasting(&missing), missing);
    }

    #[test]
    fn needs_no_container_for_a_process_beside_this_one() {
        let wine = Wine { pid: std::process::id(), environment: vec![("LD_PRELOAD".into(), "overlay.so".into()), ("A".into(), "b".into())] };
        assert!(wine.container_options().is_empty());
        let command = wine.command(r"C:\helper.exe").unwrap();
        assert_eq!(command.get_args().last().unwrap(), r"C:\helper.exe");
        let names: Vec<_> = command.get_envs().map(|(name, _)| name.to_owned()).collect();
        assert!(names.contains(&"A".into()) && !names.contains(&"LD_PRELOAD".into()));
    }
}
