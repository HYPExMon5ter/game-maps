//! Raw memory access: the game executable's sections, and reads that check the memory is
//! there first (the same checks `unreal-runtime` makes).

use std::cell::RefCell;
use std::ffi::c_void;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, RwLock};

use windows::Win32::System::Diagnostics::Debug::{IMAGE_NT_HEADERS64, IMAGE_SCN_MEM_EXECUTE, IMAGE_SCN_MEM_WRITE, IMAGE_SECTION_HEADER};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::{VirtualQuery, MEMORY_BASIC_INFORMATION, MEM_COMMIT, PAGE_EXECUTE_READWRITE, PAGE_EXECUTE_WRITECOPY, PAGE_GUARD, PAGE_NOACCESS, PAGE_READWRITE, PAGE_WRITECOPY};
use windows::Win32::System::SystemServices::IMAGE_DOS_HEADER;

/// A section of the game's executable.
#[derive(Debug, Clone)]
pub struct Section {
    pub name: String,
    pub start: usize,
    pub len: usize,
    pub writable: bool,
    pub executable: bool,
}

impl Section {
    pub fn contains(&self, addr: usize) -> bool {
        addr >= self.start && addr < self.start + self.len
    }

    pub fn end(&self) -> usize {
        self.start + self.len
    }
}

/// The game's executable: where it's loaded and its sections.
#[derive(Debug, Clone)]
pub struct Image {
    pub base: usize,
    pub len: usize,
    pub sections: Vec<Section>,
}

impl Image {
    /// The process's main executable.
    pub fn main() -> Option<Self> {
        let base = unsafe { GetModuleHandleW(None) }.ok()?.0 as usize;
        Some(unsafe { Self::at(base) })
    }

    /// The image whose headers are mapped at `base`.
    ///
    /// # Safety
    /// A whole PE image must be mapped at `base` and stay mapped.
    pub unsafe fn at(base: usize) -> Self {
        unsafe {
            let dos = &*(base as *const IMAGE_DOS_HEADER);
            let nt = &*((base + dos.e_lfanew as usize) as *const IMAGE_NT_HEADERS64);
            let len = nt.OptionalHeader.SizeOfImage as usize;
            let first = (&nt.OptionalHeader as *const _ as usize) + nt.FileHeader.SizeOfOptionalHeader as usize;
            let sections = (0..nt.FileHeader.NumberOfSections as usize)
                .map(|i| {
                    let s = &*((first + i * std::mem::size_of::<IMAGE_SECTION_HEADER>()) as *const IMAGE_SECTION_HEADER);
                    let name = String::from_utf8_lossy(&s.Name).trim_end_matches('\0').to_owned();
                    Section {
                        name,
                        start: base + s.VirtualAddress as usize,
                        len: s.Misc.VirtualSize as usize,
                        writable: s.Characteristics.0 & IMAGE_SCN_MEM_WRITE.0 != 0,
                        executable: s.Characteristics.0 & IMAGE_SCN_MEM_EXECUTE.0 != 0,
                    }
                })
                .collect();
            Self { base, len, sections }
        }
    }

    pub fn section(&self, name: &str) -> Option<&Section> {
        self.sections.iter().find(|s| s.name == name)
    }

    pub fn is_code(&self, addr: usize) -> bool {
        self.sections.iter().any(|s| s.executable && s.contains(addr))
    }
}

/// Readable regions remembered per thread, so a walk over many pointers doesn't ask the
/// system about each.
const CACHED_REGIONS: usize = 32;
/// How long a region is trusted without asking again.
///
/// Reads run inside the game's ECS systems, where asking (`VirtualQuery`) can wait
/// milliseconds on the address space lock other threads hold while they stream: with every
/// thread asking every 250 ms, one call in a hundred took about 7 ms. So the asking is done
/// by the agent's own thread ([`refresh`], every second): game threads look regions up in
/// what it confirmed last, and ask themselves only about a region new to them. Without
/// refreshes (tests, tools), threads ask once this long.
const REGION_TTL_MS: u64 = 1_000;
/// Confirmed regions older than this aren't trusted: the refreshes stopped.
const CONFIRMED_TTL_MS: u64 = 3_000;
/// Most regions kept confirmed.
const MAX_CONFIRMED: usize = 4096;

/// Regions [`refresh`] confirmed readable, sorted by start, as (start, end).
static CONFIRMED: RwLock<Vec<(usize, usize)>> = RwLock::new(Vec::new());
/// When [`refresh`] last confirmed them (ms since boot).
static CONFIRMED_MS: AtomicU64 = AtomicU64::new(0);
/// Regions game threads found themselves, for the next refresh to take on. Its room is
/// made by [`refresh`], on the agent's thread: a game thread only adds while there's room,
/// so it never allocates.
static FOUND: Mutex<Vec<(usize, usize)>> = Mutex::new(Vec::new());
/// Room [`refresh`] leaves in [`FOUND`].
const FOUND_ROOM: usize = 256;

#[derive(Clone, Copy, Default)]
struct Region {
    start: usize,
    end: usize,
    seen_ms: u64,
}

/// A thread's remembered regions, and where the next goes.
struct Cache {
    regions: [Region; CACHED_REGIONS],
    next: usize,
}

impl Cache {
    fn remember(&mut self, start: usize, end: usize, now: u64) {
        self.regions[self.next] = Region { start, end, seen_ms: now };
        self.next = (self.next + 1) % CACHED_REGIONS;
    }
}

thread_local! {
    static REGIONS: RefCell<Cache> = const { RefCell::new(Cache { regions: [Region { start: 0, end: 0, seen_ms: 0 }; CACHED_REGIONS], next: 0 }) };
}

fn now_ms() -> u64 {
    unsafe { windows::Win32::System::SystemInformation::GetTickCount64() }
}

/// Whether `len` bytes at `addr` are committed, readable memory.
pub fn readable(addr: usize, len: usize) -> bool {
    if addr < 0x10000 || addr.checked_add(len).is_none() || addr >= 0x7FFF_FFFF_FFFF {
        return false;
    }
    let end = addr + len;
    let now = now_ms();
    REGIONS.with(|cache| {
        let Ok(mut cache) = cache.try_borrow_mut() else { return query_range(addr, end).is_some() };
        if cache.regions.iter().any(|r| addr >= r.start && end <= r.end && now.saturating_sub(r.seen_ms) <= REGION_TTL_MS) {
            return true;
        }
        if let Some((start, region_end)) = confirmed(addr, end, now) {
            cache.remember(start, region_end, now);
            return true;
        }
        let mut at = addr;
        while at < end {
            let Some((start, region_end)) = query(at) else { return false };
            cache.remember(start, region_end, now);
            note_found(start, region_end);
            at = region_end;
        }
        true
    })
}

/// Whether `addr..end` is readable, asking the system.
fn query_range(addr: usize, end: usize) -> Option<()> {
    let mut at = addr;
    while at < end {
        at = query(at)?.1;
    }
    Some(())
}

/// Hands a region a game thread found to the next refresh, if there's room. Never waits.
fn note_found(start: usize, end: usize) {
    if let Ok(mut found) = FOUND.try_lock() {
        if found.len() < found.capacity() {
            found.push((start, end));
        }
    }
}

/// Whether `len` bytes at `addr` are committed, writable memory. Asks the system each
/// time: for checks before a write, which are rare.
pub fn writable(addr: usize, len: usize) -> bool {
    if addr < 0x10000 || addr.checked_add(len).is_none() || addr >= 0x7FFF_FFFF_FFFF {
        return false;
    }
    let mut at = addr;
    while at < addr + len {
        let mut info = MEMORY_BASIC_INFORMATION::default();
        let got = unsafe { VirtualQuery(Some(at as *const c_void), &mut info, std::mem::size_of::<MEMORY_BASIC_INFORMATION>()) };
        let write = PAGE_READWRITE.0 | PAGE_WRITECOPY.0 | PAGE_EXECUTE_READWRITE.0 | PAGE_EXECUTE_WRITECOPY.0;
        if got == 0 || info.State != MEM_COMMIT || info.Protect.0 & PAGE_GUARD.0 != 0 || info.Protect.0 & write == 0 {
            return false;
        }
        at = info.BaseAddress as usize + info.RegionSize;
    }
    true
}

/// The confirmed region holding `addr..end`, if the confirmations are current. Never waits.
fn confirmed(addr: usize, end: usize, now: u64) -> Option<(usize, usize)> {
    if now.saturating_sub(CONFIRMED_MS.load(Ordering::Relaxed)) > CONFIRMED_TTL_MS {
        return None;
    }
    let list = CONFIRMED.try_read().ok()?;
    let i = list.partition_point(|&(start, _)| start <= addr).checked_sub(1)?;
    let (start, region_end) = list[i];
    (end <= region_end).then_some((start, region_end))
}

/// What `VirtualQuery` says of the region at `addr`: its bounds, if it's readable.
fn query(addr: usize) -> Option<(usize, usize)> {
    let mut info = MEMORY_BASIC_INFORMATION::default();
    let got = unsafe { VirtualQuery(Some(addr as *const c_void), &mut info, std::mem::size_of::<MEMORY_BASIC_INFORMATION>()) };
    let ok = got != 0 && info.State == MEM_COMMIT && info.Protect.0 & (PAGE_NOACCESS.0 | PAGE_GUARD.0) == 0 && info.Protect.0 != 0;
    ok.then(|| (info.BaseAddress as usize, info.BaseAddress as usize + info.RegionSize))
}

/// Asks the system again about every region the game threads use, so they don't have to:
/// call about once a second from a thread of the agent's own, never a game thread.
pub fn refresh() {
    let found = FOUND.lock().map(|mut f| std::mem::replace(&mut *f, Vec::with_capacity(FOUND_ROOM))).unwrap_or_default();
    let known = CONFIRMED.read().map(|c| c.clone()).unwrap_or_default();
    let mut regions: Vec<(usize, usize)> = known.iter().chain(&found).filter_map(|&(start, _)| query(start)).collect();
    regions.sort_unstable();
    regions.dedup_by(|b, a| b.0 < a.1);
    regions.truncate(MAX_CONFIRMED);
    if let Ok(mut c) = CONFIRMED.write() {
        *c = regions;
    }
    CONFIRMED_MS.store(now_ms(), Ordering::Relaxed);
}

/// Reads a `T` at `addr` if the memory is there.
pub fn try_read<T: Copy>(addr: usize) -> Option<T> {
    readable(addr, std::mem::size_of::<T>()).then(|| unsafe { read(addr) })
}

/// Reads a `T` at `addr`.
///
/// # Safety
/// `addr` must point to `size_of::<T>()` readable bytes.
pub unsafe fn read<T: Copy>(addr: usize) -> T {
    std::ptr::read_unaligned(addr as *const T)
}

/// `len` bytes at `addr`, if they're all readable.
pub fn try_bytes(addr: usize, len: usize) -> Option<&'static [u8]> {
    readable(addr, len).then(|| unsafe { std::slice::from_raw_parts(addr as *const u8, len) })
}

/// A view of one section's bytes, for scanning it.
///
/// # Safety
/// The section must be mapped and readable for as long as the slice is used (the
/// executable's own read-only sections are, for the life of the process).
pub unsafe fn section_bytes(s: &Section) -> &'static [u8] {
    std::slice::from_raw_parts(s.start as *const u8, s.len)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_memory_before_reading() {
        let value = 0x1234_5678_u32;
        assert_eq!(try_read::<u32>(&value as *const u32 as usize), Some(0x1234_5678));
        assert_eq!(try_read::<u32>(0x10), None);
        assert_eq!(try_read::<u32>(usize::MAX - 2), None);
    }

    #[test]
    fn refreshed_regions_are_known_to_every_thread() {
        let value = Box::new([7u8; 64]);
        let at = value.as_ptr() as usize;
        let region = query(at).expect("the heap is readable");
        // As a game thread hands it on (`readable` may find it cached and not).
        FOUND.lock().unwrap().push(region);
        refresh();
        let now = now_ms();
        assert!(confirmed(at, at + 64, now).is_some());
        assert!(std::thread::spawn(move || confirmed(at, at + 64, now_ms()).is_some()).join().unwrap());
        assert_eq!(confirmed(0x10, 0x20, now), None);
    }

    #[test]
    fn the_heap_is_writable_and_code_is_not() {
        let value = Box::new([0u8; 16]);
        assert!(writable(value.as_ptr() as usize, 16));
        assert!(!writable(the_heap_is_writable_and_code_is_not as *const () as usize, 16));
        assert!(!writable(0x10, 4));
    }

    #[test]
    fn reads_the_test_executable() {
        let image = Image::main().expect("main image");
        assert!(image.section(".text").is_some());
        assert!(image.is_code(reads_the_test_executable as *const () as usize));
    }
}
