//! The running processes, from `/proc`. A Windows game under Proton or Wine is a process
//! like any other: its program is Wine's loader, and its first argument the game's exe.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::os::unix::ffi::{OsStrExt as _, OsStringExt as _};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub fn proc_dir(pid: u32) -> PathBuf {
    PathBuf::from(format!("/proc/{pid}"))
}

/// The program the process runs, as the process sees it.
pub fn program(pid: u32) -> Option<PathBuf> {
    fs::read_link(proc_dir(pid).join("exe")).ok()
}

fn pids() -> impl Iterator<Item = u32> {
    fs::read_dir("/proc").into_iter().flatten().flatten().filter_map(|entry| entry.file_name().to_str()?.parse().ok())
}

/// The file name in a Windows or Linux path: Wine gives a program either.
fn file_name(path: &[u8]) -> &[u8] {
    path.rsplit(|&b| b == b'/' || b == b'\\').next().unwrap_or_default()
}

/// The name of the Windows program the process runs, if it runs one.
pub fn windows_program(pid: u32) -> Option<String> {
    let command = fs::read(proc_dir(pid).join("cmdline")).ok()?;
    let name = file_name(command.split(|&b| b == 0).next()?);
    if !name.last_chunk::<4>().is_some_and(|end| end.eq_ignore_ascii_case(b".exe")) {
        return None;
    }
    let loader = program(pid)?;
    loader.file_name()?.as_bytes().starts_with(b"wine").then(|| String::from_utf8_lossy(name).into_owned())
}

/// Finds a running process named like one of `exe_names`, the first name that has one.
/// Returns its place in the list and its process id.
pub fn find_first<S: AsRef<str>>(exe_names: &[S]) -> Option<(usize, u32)> {
    pids()
        .filter_map(|pid| {
            let name = windows_program(pid)?;
            Some((exe_names.iter().position(|exe| exe.as_ref().eq_ignore_ascii_case(&name))?, pid))
        })
        .min()
}

/// Finds one of these games running as its Linux version, without a Windows process to load
/// into. Returns its place in the list.
pub fn find_linux_build(exe_names: &[&str]) -> Option<usize> {
    let builds: Vec<String> = exe_names.iter().map(|exe| format!("{}.x86_64", exe.trim_end_matches(".exe"))).collect();
    pids().filter_map(program).find_map(|exe| builds.iter().position(|name| is_named(&exe, name)))
}

/// Whether the process still runs: one that ended but wasn't waited for has no program.
pub fn is_alive(pid: u32) -> bool {
    program(pid).is_some()
}

/// How long the process has been running.
pub fn uptime(pid: u32) -> Option<Duration> {
    let stat = fs::read_to_string(proc_dir(pid).join("stat")).ok()?;
    let started = start_ticks(&stat)? as f64 / rustix::param::clock_ticks_per_second() as f64;
    let now: f64 = fs::read_to_string("/proc/uptime").ok()?.split(' ').next()?.parse().ok()?;
    Some(Duration::from_secs_f64((now - started).max(0.0)))
}

/// When a process started, from its `stat`: the 22nd value, counted from after the program's
/// name, which can have spaces and brackets in it.
fn start_ticks(stat: &str) -> Option<u64> {
    stat.rsplit_once(") ")?.1.split(' ').nth(19)?.parse().ok()
}

/// The files mapped into a process, as the process sees them, deleted ones included: an
/// older build of the agent is still loaded after its file is cleaned up.
fn mapped_files(maps: &[u8]) -> impl Iterator<Item = &Path> {
    maps.split(|&b| b == b'\n').filter_map(|line| {
        let path = &line[line.iter().position(|&b| b == b'/')?..];
        Some(Path::new(OsStr::from_bytes(path.strip_suffix(b" (deleted)").unwrap_or(path))))
    })
}

fn is_named(path: &Path, name: &str) -> bool {
    path.file_name().is_some_and(|n| n.eq_ignore_ascii_case(name))
}

/// Whether the DLL with this file name is loaded in the process. `None` if it can't be told.
pub fn module_loaded(pid: u32, name: &str) -> Option<bool> {
    let maps = fs::read(proc_dir(pid).join("maps")).ok()?;
    let found = mapped_files(&maps).any(|path| is_named(path, name));
    Some(found)
}

/// Whether a build of the agent is loaded in the process.
pub fn has_agent(pid: u32) -> bool {
    let maps = fs::read(proc_dir(pid).join("maps")).unwrap_or_default();
    let found = mapped_files(&maps).any(|path| path.file_name().is_some_and(|n| n.as_bytes().starts_with(b"game_maps_agent")));
    found
}

/// A path as the process sees it, for this one: Steam runs games in a container, where the
/// same path can be another file.
pub fn seen_by(pid: u32, path: &Path) -> PathBuf {
    proc_dir(pid).join("root").join(path.strip_prefix("/").unwrap_or(path))
}

/// The program's file: a Windows program's exe, not Wine. `None` unless it can be read.
pub fn exe_path(pid: u32) -> Option<PathBuf> {
    let inside = match windows_program(pid) {
        Some(name) => {
            let maps = fs::read(proc_dir(pid).join("maps")).ok()?;
            let exe = mapped_files(&maps).find(|path| is_named(path, &name))?.to_owned();
            exe
        }
        None => program(pid)?,
    };
    Some(seen_by(pid, &inside)).filter(|exe| exe.is_file())
}

pub fn environment(pid: u32) -> std::io::Result<Vec<(OsString, OsString)>> {
    let block = fs::read(proc_dir(pid).join("environ"))?;
    Ok(block
        .split(|&b| b == 0)
        .filter_map(|entry| {
            let equals = entry.iter().position(|&b| b == b'=')?;
            Some((OsString::from_vec(entry[..equals].to_vec()), OsString::from_vec(entry[equals + 1..].to_vec())))
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_windows_programs_however_they_were_started() {
        assert_eq!(file_name(br"Z:\home\deck\Steam\steamapps\common\Valheim\valheim.exe"), b"valheim.exe");
        assert_eq!(file_name(b"/home/deck/valheim.exe"), b"valheim.exe");
        assert_eq!(file_name(b"./valheim.exe"), b"valheim.exe");
        assert_eq!(file_name(b"valheim.exe"), b"valheim.exe");
    }

    #[test]
    fn reads_mapped_files() {
        let maps = b"140000000-140001000 r--p 00000000 08:30 411874                     /games/Sons Of The Forest/SonsOfTheForest.exe\n\
            7f0000000000-7f0000001000 rw-p 00000000 00:00 0 \n\
            7f0000002000-7f0000003000 rw-p 00000000 00:00 0                          [heap]\n\
            7f0000004000-7f0000005000 r--p 00000000 08:30 5                          /usr/lib/libc.so.6 (deleted)\n";
        let files: Vec<&Path> = mapped_files(maps).collect();
        assert_eq!(files, [Path::new("/games/Sons Of The Forest/SonsOfTheForest.exe"), Path::new("/usr/lib/libc.so.6")]);
        assert!(is_named(files[0], "sonsoftheforest.exe"));
    }

    #[test]
    fn reads_when_a_process_started() {
        let stat = "1019 (Game (x) y) S 1 2 2 0 -1 4194560 100 0 0 0 5 6 0 0 20 0 9 0 777 1000 20 1 2 3";
        assert_eq!(start_ticks(stat), Some(777));
    }

    #[test]
    fn knows_this_process() {
        let pid = std::process::id();
        assert!(is_alive(pid));
        assert!(uptime(pid).unwrap() < Duration::from_secs(3600));
        assert!(exe_path(pid).unwrap().is_file());
        assert_eq!(module_loaded(pid, "no-such-library.so"), Some(false));
        assert!(!has_agent(pid));
        assert!(environment(pid).unwrap().iter().any(|(name, _)| name == "PATH"));
        // Not Wine, so not a Windows program, whatever it's called.
        assert_eq!(windows_program(pid), None);
    }

    #[test]
    fn an_ended_process_is_gone_before_it_is_waited_for() {
        let mut child = std::process::Command::new("true").spawn().unwrap();
        let ended = (0..100).any(|_| {
            std::thread::sleep(Duration::from_millis(20));
            !is_alive(child.id())
        });
        assert!(ended);
        child.wait().unwrap();
    }
}
