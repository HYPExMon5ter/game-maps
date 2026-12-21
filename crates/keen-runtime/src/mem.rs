//! Raw memory access: the game executable's sections, and reads that check the memory is
//! there first (the same checks `unreal-runtime` makes).

use std::cell::RefCell;
use std::ffi::c_void;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError, RwLock};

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

/// Refreshes a region stays confirmed for without a thread looking it up.
const MAX_IDLE: u32 = 60;

/// A region [`refresh`] confirmed readable.
struct Confirmed {
    start: usize,
    end: usize,
    /// Refreshes since a thread last looked it up.
    idle: AtomicU32,
}

/// The confirmed regions, sorted by start and apart from each other.
static CONFIRMED: RwLock<Vec<Confirmed>> = RwLock::new(Vec::new());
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

impl Region {
    fn holds(&self, addr: usize, end: usize, now: u64) -> bool {
        addr >= self.start && end <= self.end && now.saturating_sub(self.seen_ms) <= REGION_TTL_MS
    }
}

/// A thread's remembered regions, where the next goes, and where the one the last read was
/// in is: the next read is mostly in the same one.
struct Cache {
    regions: [Region; CACHED_REGIONS],
    next: usize,
    last: usize,
}

impl Cache {
    const EMPTY: Self = Self { regions: [Region { start: 0, end: 0, seen_ms: 0 }; CACHED_REGIONS], next: 0, last: 0 };

    /// Whether a remembered region holds `addr..end`.
    fn knows(&mut self, addr: usize, end: usize, now: u64) -> bool {
        if self.regions[self.last].holds(addr, end, now) {
            return true;
        }
        let found = self.regions.iter().position(|r| r.holds(addr, end, now));
        if let Some(i) = found {
            self.last = i;
        }
        found.is_some()
    }

    fn remember(&mut self, start: usize, end: usize, now: u64) {
        self.regions[self.next] = Region { start, end, seen_ms: now };
        self.last = self.next;
        self.next = (self.next + 1) % CACHED_REGIONS;
    }
}

thread_local! {
    static REGIONS: RefCell<Cache> = const { RefCell::new(Cache::EMPTY) };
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
        if cache.knows(addr, end, now) {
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
    let region = &list[list.partition_point(|r| r.start <= addr).checked_sub(1)?];
    if end > region.end {
        return None;
    }
    // Written only when it changes anything: every one of the game's threads looks the same
    // regions up, and a write takes the line away from all the others.
    if region.idle.load(Ordering::Relaxed) != 0 {
        region.idle.store(0, Ordering::Relaxed);
    }
    Some((region.start, region.end))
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
    let room = Vec::with_capacity(FOUND_ROOM);
    let found = std::mem::replace(&mut *FOUND.lock().unwrap_or_else(PoisonError::into_inner), room);
    // Where each region starts, and how long it's been out of use.
    let mut starts: Vec<(usize, u32)> = found.into_iter().map(|(start, _)| (start, 0)).collect();
    starts.extend(CONFIRMED.read().unwrap_or_else(PoisonError::into_inner).iter().map(|r| (r.start, r.idle.load(Ordering::Relaxed) + 1)));
    let regions = keep(starts, query);
    *CONFIRMED.write().unwrap_or_else(PoisonError::into_inner) = regions;
    CONFIRMED_MS.store(now_ms(), Ordering::Relaxed);
}

/// The regions at `starts` (each with how many refreshes it's been out of use) that `query`
/// still reads, each asked about once: the ones in use most recently, if there are too many.
fn keep(mut starts: Vec<(usize, u32)>, query: impl Fn(usize) -> Option<(usize, usize)>) -> Vec<Confirmed> {
    starts.sort_unstable();
    // The first of each start is the one used last.
    starts.dedup_by_key(|&mut (start, _)| start);
    starts.retain(|&(_, idle)| idle <= MAX_IDLE);
    if starts.len() > MAX_CONFIRMED {
        starts.select_nth_unstable_by_key(MAX_CONFIRMED, |&(_, idle)| idle);
        starts.truncate(MAX_CONFIRMED);
    }
    let mut regions: Vec<Confirmed> = starts.into_iter().filter_map(|(at, idle)| query(at).map(|(start, end)| Confirmed { start, end, idle: idle.into() })).collect();
    regions.sort_unstable_by_key(|r| r.start);
    // What was two regions may be one by now, or overlap.
    regions.dedup_by(|b, a| {
        let overlaps = b.start < a.end;
        if overlaps {
            a.end = a.end.max(b.end);
            *a.idle.get_mut() = (*a.idle.get_mut()).min(*b.idle.get_mut());
        }
        overlaps
    });
    regions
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
        // Out of use for a refresh, until it's looked up again. (In this test, as it's the
        // only one that refreshes: another's would count too.)
        refresh();
        assert!(confirmed(at, at + 64, now_ms()).is_some());
        let idle = CONFIRMED.read().unwrap().iter().find(|r| at >= r.start && at < r.end).map(|r| r.idle.load(Ordering::Relaxed));
        assert_eq!(idle, Some(0));
    }

    #[test]
    fn remembered_regions_are_known_until_they_are_old_or_make_way() {
        let mut cache = Cache::EMPTY;
        cache.remember(0x1000, 0x3000, 10);
        cache.remember(0x8000, 0x9000, 10);
        // Each from the other, as the last one looked at.
        for _ in 0..2 {
            assert!(cache.knows(0x1000, 0x1008, 20) && cache.knows(0x8000, 0x8008, 20));
        }
        assert!(!cache.knows(0x2FFC, 0x3004, 20), "past the region's end");
        assert!(!cache.knows(0x1000, 0x1008, 11 + REGION_TTL_MS), "too old");
        assert!(cache.knows(0x1000, 0x1008, 20));
        // The oldest makes way, though it was the last one looked at.
        for i in 0..CACHED_REGIONS - 1 {
            cache.remember(0x10_0000 + i * 0x1000, 0x10_1000 + i * 0x1000, 20);
        }
        assert!(!cache.knows(0x1000, 0x1008, 20) && cache.knows(0x8000, 0x8008, 20));
    }

    fn bounds(regions: &[Confirmed]) -> Vec<(usize, usize)> {
        regions.iter().map(|r| (r.start, r.end)).collect()
    }

    #[test]
    fn overlapping_regions_become_one_that_reaches_the_furthest_end() {
        let asked = std::cell::RefCell::new(Vec::new());
        let query = |at: usize| {
            asked.borrow_mut().push(at);
            match at {
                0x1000 => Some((0x1000, 0x3000)),
                0x2000 => Some((0x2000, 0x5000)),
                0x8000 => Some((0x8000, 0x9000)),
                _ => None,
            }
        };
        let kept = keep(vec![(0x8000, 1), (0x2000, 0), (0x1000, 3), (0x2000, 2), (0x7000, 0)], query);
        assert_eq!(bounds(&kept), [(0x1000, 0x5000), (0x8000, 0x9000)]);
        assert_eq!(kept[0].idle.load(Ordering::Relaxed), 0);
        assert_eq!(*asked.borrow(), [0x1000, 0x2000, 0x7000, 0x8000]);
    }

    #[test]
    fn regions_out_of_use_make_way_for_the_others() {
        let query = |at: usize| Some((at, at + 0x1000));
        // The ones in use are the highest addresses.
        let starts = (0..MAX_CONFIRMED + 10).map(|i| (0x10000 + i * 0x1000, if i < 10 { 5 } else { 0 })).collect();
        let kept = keep(starts, query);
        assert_eq!((kept.len(), kept[0].start), (MAX_CONFIRMED, 0x10000 + 10 * 0x1000));
        assert!(keep(vec![(0x1000, MAX_IDLE + 1)], query).is_empty());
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
