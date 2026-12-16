//! Copies of the files that go into a running game. Each is named by its contents, so the
//! original can be rebuilt or updated while a copy is loaded in a game.

use std::io::Result;
use std::path::{Path, PathBuf};

/// Copies `file` to `<dir>/<its name>-<hash>.<extension>` and returns that path.
pub fn stage(file: &Path, dir: &Path) -> Result<PathBuf> {
    let bytes = std::fs::read(file)?;
    let part = |name: Option<&std::ffi::OsStr>| name.unwrap_or_default().to_string_lossy().into_owned();
    let (prefix, suffix) = (format!("{}-", part(file.file_stem())), format!(".{}", part(file.extension())));
    std::fs::create_dir_all(dir)?;
    let staged = dir.join(format!("{prefix}{:016x}{suffix}", fnv1a64(&bytes)));
    if !staged.exists() {
        let tmp = staged.with_extension("tmp");
        std::fs::write(&tmp, &bytes)?;
        std::fs::rename(&tmp, &staged)?;
    }
    remove_stale(dir, &staged, &prefix, &suffix);
    Ok(staged)
}

/// Deletes older copies. Windows locks the ones still loaded in a running game: they're
/// skipped until a later run. (On Linux a deleted file lives on for as long as it's used.)
fn remove_stale(dir: &Path, keep: &Path, prefix: &str, suffix: &str) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        if path != keep && name.starts_with(prefix) && name.ends_with(suffix) {
            let _ = std::fs::remove_file(&path);
        }
    }
}

fn fnv1a64(data: &[u8]) -> u64 {
    data.iter().fold(0xcbf2_9ce4_8422_2325, |h, &b| (h ^ b as u64).wrapping_mul(0x0000_0100_0000_01b3))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn staging_is_content_addressed_and_idempotent() {
        let dir = std::env::temp_dir().join(format!("gm-stage-test-{}", std::process::id()));
        let (src, staged) = (dir.join("agent.dll"), dir.join("staged"));
        std::fs::create_dir_all(&staged).unwrap();
        std::fs::write(staged.join("helper-0.exe"), b"").unwrap();
        std::fs::write(&src, b"abc").unwrap();
        let a = stage(&src, &staged).unwrap();
        let b = stage(&src, &staged).unwrap();
        assert_eq!(a, b);
        let name = a.file_name().unwrap().to_string_lossy().into_owned();
        assert!(name.starts_with("agent-") && name.ends_with(".dll"), "{name}");
        std::fs::write(&src, b"abcd").unwrap();
        let c = stage(&src, &staged).unwrap();
        assert_ne!(a, c);
        assert!(!a.exists(), "stale staged agent is cleaned up");
        assert!(c.exists());
        assert!(staged.join("helper-0.exe").exists(), "other files stay");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
