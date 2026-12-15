//! The game's own window, found once and kept: finding it goes through every window there is.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM, RECT};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, GetClassNameW, GetClientRect, GetWindowThreadProcessId, IsWindowVisible};

/// How long a window is kept before looking for a better one (the game's, after its splash
/// screen).
const LOOK_AGAIN: Duration = Duration::from_secs(10);
/// How long after finding none to look again.
const RETRY: Duration = Duration::from_secs(1);

/// Which of the process's visible windows is the game's: the largest, of class `class` when
/// given.
pub struct GameWindow {
    class: Option<&'static str>,
    /// The window (its handle), if one was found, and when that was looked for.
    found: Mutex<Option<(Option<isize>, Instant)>>,
}

/// The size of a window's inside, if it's a visible window of this process.
fn size(hwnd: HWND) -> Option<(i32, i32)> {
    let (mut pid, mut rect) = (0, RECT::default());
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid != GetCurrentProcessId() || !IsWindowVisible(hwnd).as_bool() {
            return None;
        }
        GetClientRect(hwnd, &mut rect).ok()?;
    }
    let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
    (width > 0 && height > 0).then_some((width, height))
}

fn is_class(hwnd: HWND, class: &str) -> bool {
    let mut name = [0u16; 64];
    let len = unsafe { GetClassNameW(hwnd, &mut name) }.max(0) as usize;
    name[..len].iter().copied().eq(class.encode_utf16())
}

struct Search {
    class: Option<&'static str>,
    best: Option<(isize, i64)>,
}

unsafe extern "system" fn visit(hwnd: HWND, data: LPARAM) -> BOOL {
    let search = &mut *(data.0 as *mut Search);
    if let Some((width, height)) = size(hwnd).filter(|_| search.class.is_none_or(|c| is_class(hwnd, c))) {
        let area = width as i64 * height as i64;
        if search.best.is_none_or(|(_, best)| area > best) {
            search.best = Some((hwnd.0 as isize, area));
        }
    }
    BOOL(1)
}

fn find(class: Option<&'static str>) -> Option<isize> {
    let mut search = Search { class, best: None };
    unsafe {
        let _ = EnumWindows(Some(visit), LPARAM(&mut search as *mut Search as isize));
    }
    search.best.map(|(hwnd, _)| hwnd)
}

impl GameWindow {
    pub const fn new(class: Option<&'static str>) -> Self {
        Self { class, found: Mutex::new(None) }
    }

    /// The window's aspect ratio now, or 16:9 while there's no window.
    pub fn aspect(&self) -> f32 {
        let mut found = crate::lock(&self.found);
        let current = found.and_then(|(hwnd, at)| match hwnd {
            // Minimised or gone is looked for again, but no more than once a second.
            Some(h) => match size(HWND(h as _)) {
                Some(s) if at.elapsed() < LOOK_AGAIN => Some(Some(s)),
                None if at.elapsed() < RETRY => Some(None),
                _ => None,
            },
            None => (at.elapsed() < RETRY).then_some(None),
        });
        let size = current.unwrap_or_else(|| {
            let hwnd = find(self.class);
            *found = Some((hwnd, Instant::now()));
            hwnd.and_then(|h| size(HWND(h as _)))
        });
        size.map_or(16.0 / 9.0, |(width, height)| width as f32 / height as f32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_a_window_the_aspect_is_the_usual_one() {
        let window = GameWindow::new(Some("NoSuchWindowClass"));
        assert_eq!(window.aspect(), 16.0 / 9.0);
        assert!(matches!(*window.found.lock().unwrap(), Some((None, _))));
    }
}
