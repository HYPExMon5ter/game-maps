//! Raw memory access: the game executable's sections, and reads that check the memory is
//! there first (the same checks `unreal-runtime` makes).

use std::cell::Cell;
use std::ffi::c_void;

use windows::Win32::System::Diagnostics::Debug::{IMAGE_NT_HEADERS64, IMAGE_SCN_MEM_EXECUTE, IMAGE_SCN_MEM_WRITE, IMAGE_SECTION_HEADER};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::{VirtualQuery, MEMORY_BASIC_INFORMATION, MEM_COMMIT, PAGE_GUARD, PAGE_NOACCESS};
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
        unsafe {
            let base = GetModuleHandleW(None).ok()?.0 as usize;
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
            Some(Self { base, len, sections })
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
/// How long a region is trusted without asking again. Reads run inside the game's ECS
/// systems, where asking (`VirtualQuery`) can wait milliseconds on the address space lock
/// other threads hold while they stream: with 250 ms, one call in a hundred took about 7 ms.
/// The engine's allocators keep their memory mapped, so a region rarely goes away.
const REGION_TTL_MS: u64 = 5_000;

#[derive(Clone, Copy, Default)]
struct Region {
    start: usize,
    end: usize,
    seen_ms: u64,
}

thread_local! {
    static REGIONS: Cell<([Region; CACHED_REGIONS], usize)> = const { Cell::new(([Region { start: 0, end: 0, seen_ms: 0 }; CACHED_REGIONS], 0)) };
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
    let (mut regions, mut next) = REGIONS.with(Cell::get);
    if regions.iter().any(|r| addr >= r.start && end <= r.end && now.saturating_sub(r.seen_ms) <= REGION_TTL_MS) {
        return true;
    }
    let mut at = addr;
    while at < end {
        let mut info = MEMORY_BASIC_INFORMATION::default();
        let got = unsafe { VirtualQuery(Some(at as *const c_void), &mut info, std::mem::size_of::<MEMORY_BASIC_INFORMATION>()) };
        if got == 0 || info.State != MEM_COMMIT || info.Protect.0 & (PAGE_NOACCESS.0 | PAGE_GUARD.0) != 0 || info.Protect.0 == 0 {
            return false;
        }
        let region_end = info.BaseAddress as usize + info.RegionSize;
        regions[next] = Region { start: info.BaseAddress as usize, end: region_end, seen_ms: now };
        next = (next + 1) % CACHED_REGIONS;
        at = region_end;
    }
    REGIONS.with(|r| r.set((regions, next)));
    true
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
    fn reads_the_test_executable() {
        let image = Image::main().expect("main image");
        assert!(image.section(".text").is_some());
        assert!(image.is_code(reads_the_test_executable as *const () as usize));
    }
}
