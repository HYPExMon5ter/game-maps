//! Writing files and folders that must never be left half written.

use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use windows::Win32::Foundation::{ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION};

/// Whether another program has the file open for a moment (an antivirus scan, the map
/// reading it), so trying again soon can work.
fn in_use(e: &std::io::Error) -> bool {
    let sharing = |code: i32| code == ERROR_SHARING_VIOLATION.0 as i32 || code == ERROR_LOCK_VIOLATION.0 as i32;
    e.kind() == ErrorKind::PermissionDenied || e.raw_os_error().is_some_and(sharing)
}

/// Writes `bytes` to `path`, whole or not at all: a crash or a full disk leaves what was
/// there before. The folder is made if it's missing.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    // A name of its own: two writes of the same file at once mustn't share their half-written one.
    static WRITES: AtomicU64 = AtomicU64::new(0);
    let mut name = path.file_name().unwrap_or_default().to_owned();
    name.push(format!(".{}-{}.tmp", std::process::id(), WRITES.fetch_add(1, Ordering::Relaxed)));
    let partial = path.with_file_name(name);
    // The folder is nearly always there already.
    let created = std::fs::File::create_new(&partial).or_else(|e| match path.parent() {
        Some(dir) if e.kind() == ErrorKind::NotFound => {
            std::fs::create_dir_all(dir)?;
            std::fs::File::create_new(&partial)
        }
        _ => Err(e),
    });
    let written = created.and_then(|mut file| {
        file.write_all(bytes)?;
        file.sync_all()
    });
    // Replaces the file in one step (on Windows too).
    let result = written.and_then(|()| retry(8, Duration::from_millis(25), || std::fs::rename(&partial, path)));
    if result.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    result
}

/// Replaces the folder `target` with `staging`. The old folder is renamed aside first
/// (`<target>.old`), so a failure leaves it in place.
pub fn swap_into_place(staging: &Path, target: &Path) -> std::io::Result<()> {
    // Folder renames take longer to come through: anything open in them holds them up.
    let rename = |from: &Path, to: &Path| retry(11, Duration::from_millis(200), || std::fs::rename(from, to));
    let mut old_name = target.as_os_str().to_os_string();
    old_name.push(".old");
    let old = PathBuf::from(old_name);
    if target.exists() {
        let _ = std::fs::remove_dir_all(&old);
        rename(target, &old)?;
    }
    if let Err(e) = rename(staging, target) {
        if old.exists() {
            let _ = rename(&old, target);
        }
        return Err(e);
    }
    let _ = std::fs::remove_dir_all(&old);
    Ok(())
}

/// Runs `op` up to `tries` times while another program has what it needs open.
fn retry(tries: u32, wait: Duration, mut op: impl FnMut() -> std::io::Result<()>) -> std::io::Result<()> {
    for _ in 1..tries {
        match op() {
            Err(e) if in_use(&e) => std::thread::sleep(wait),
            done => return done,
        }
    }
    op()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_for_a_file_another_program_has_open() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = std::env::temp_dir().join(format!("game-maps-files-open-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("pins.json");
        std::fs::write(&file, b"one").unwrap();

        // Open without letting anyone else in, as a virus scanner does.
        let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(&file).unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(60));
            drop(held);
        });
        write_atomic(&file, b"two").unwrap();
        release.join().unwrap();

        assert_eq!(std::fs::read(&file).unwrap(), b"two");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn swaps_a_folder_whole_or_not_at_all() {
        let dir = std::env::temp_dir().join(format!("game-maps-files-swap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (staging, target) = (dir.join("tiles.staging"), dir.join("tiles"));
        for (folder, file) in [(&staging, "new"), (&target, "stale")] {
            std::fs::create_dir_all(folder).unwrap();
            std::fs::write(folder.join(file), b"x").unwrap();
        }

        swap_into_place(&staging, &target).unwrap();
        assert!(target.join("new").exists() && !target.join("stale").exists());
        assert!(!dir.join("tiles.old").exists());

        // Nothing to put in its place: what's there stays.
        assert!(swap_into_place(&staging, &target).is_err());
        assert!(target.join("new").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn replaces_a_file_and_leaves_nothing_behind() {
        let dir = std::env::temp_dir().join(format!("game-maps-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let file = dir.join("nested").join("pins.json");

        write_atomic(&file, b"one").unwrap();
        write_atomic(&file, b"two").unwrap();

        assert_eq!(std::fs::read(&file).unwrap(), b"two");
        assert_eq!(std::fs::read_dir(file.parent().unwrap()).unwrap().count(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
