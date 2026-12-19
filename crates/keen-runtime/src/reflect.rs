//! The engine's reflection data: a descriptor for every reflected type and a record for
//! every ECS system, in the executable's `.rdata`, found by the names they carry.
//!
//! Layouts follow enshwick-reflect (<https://github.com/enshwick/enshwick>, MIT, by
//! Kyrylo Lytvynov), which reads the same data from a file: a descriptor is accepted
//! only when the hash it carries is the FNV-1a hash of its own full name, so a scan
//! never takes stray data for one.
//!
//! - Type descriptor, from its short name slice: full name slice at +0x20, size (u32)
//!   and alignment (u16) at +0x40, field count at +0x48, kind (u8) at +0x4c, name hash at
//!   +0x50, field table at +0x58.
//! - Field record, 48 bytes: name slice, type descriptor pointer at +16 (pointing at the
//!   type's short name slice), offset (u64) at +24.
//! - System record: name slice, entry function at +0x10, then three `{slice*, count}`
//!   lists of component names, 0x20 apart from +0x18: triggers, reads, writes. A system
//!   with all three lists `{null, 0}` names no components; those are kept apart.

use std::collections::HashMap;
use std::ops::Range;

const DESCRIPTOR_FULL_NAME: usize = 0x20;
const DESCRIPTOR_SIZE: usize = 0x40;
const DESCRIPTOR_FIELD_COUNT: usize = 0x48;
const DESCRIPTOR_KIND: usize = 0x4c;
const DESCRIPTOR_HASH: usize = 0x50;
const DESCRIPTOR_FIELDS: usize = 0x58;
/// An enum's members: a table of `ENUM_RECORD`-byte records, a name slice and the value
/// at `ENUM_VALUE`.
const DESCRIPTOR_MEMBERS: usize = 0x60;
const ENUM_RECORD: usize = 0x28;
const ENUM_VALUE: usize = 16;
const MAX_MEMBERS: u32 = 512;
const FIELD_RECORD: usize = 48;
const FIELD_TYPE: usize = 16;
const FIELD_OFFSET: usize = 24;
const SYSTEM_ENTRY: usize = 0x10;
const SYSTEM_LISTS: [usize; 3] = [0x18, 0x38, 0x58];
const SLICE: usize = 16;
const MAX_NAME: usize = 250;
const MAX_FIELDS: u32 = 1024;
const MAX_LIST: usize = 64;

/// Kind of a reflected type (`keen::TypeKind`, as the descriptor's kind byte).
pub const KIND_STRUCT: u8 = 0x12;
pub const KIND_ENUM: u8 = 0x0c;

/// FNV-1a over 32 bits: the hash the engine keys type names and ECS component types by.
pub const fn fnv1a32(bytes: &[u8]) -> u32 {
    let mut hash = 0x811c_9dc5_u32;
    let mut i = 0;
    while i < bytes.len() {
        hash = (hash ^ bytes[i] as u32).wrapping_mul(0x0100_0193);
        i += 1;
    }
    hash
}

/// A reflected type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TypeInfo {
    pub name: String,
    pub size: u32,
    pub kind: u8,
    pub fields: Vec<Field>,
    /// An enum's members, by name, with their values.
    pub members: Vec<(String, u64)>,
}

impl TypeInfo {
    pub fn field(&self, name: &str) -> Option<&Field> {
        self.fields.iter().find(|f| f.name == name)
    }

    /// The value of enum member `name`.
    pub fn member(&self, name: &str) -> Option<u64> {
        self.members.iter().find(|(n, _)| n == name).map(|&(_, v)| v)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Field {
    pub name: String,
    pub offset: usize,
    /// The field type's full name (e.g. `keen::WorldPosition`), if it reads.
    pub type_name: Option<String>,
}

/// An ECS system: its entry function and the components its query names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct System {
    pub name: String,
    pub entry: usize,
    pub triggers: Vec<String>,
    pub reads: Vec<String>,
    pub writes: Vec<String>,
}

/// Every reflected type and system found, by name. A name found twice is ambiguous and
/// never answered.
#[derive(Debug, Default)]
pub struct Reflection {
    types: HashMap<String, Option<TypeInfo>>,
    systems: HashMap<String, Option<System>>,
    /// The entries of systems whose record names no components (all three lists empty):
    /// kept apart, as they have no query to read and don't count among [`Self::systems`].
    bare: HashMap<String, Option<usize>>,
}

/// Reads of `.rdata`, at its virtual addresses.
struct Reader<'a> {
    data: &'a [u8],
    va: usize,
}

impl<'a> Reader<'a> {
    fn bytes(&self, va: usize, len: usize) -> Option<&'a [u8]> {
        let at = va.checked_sub(self.va)?;
        self.data.get(at..at.checked_add(len)?)
    }

    fn u64(&self, va: usize) -> Option<u64> {
        self.bytes(va, 8).map(|b| u64::from_le_bytes(b.try_into().unwrap()))
    }

    fn u32(&self, va: usize) -> Option<u32> {
        self.bytes(va, 4).map(|b| u32::from_le_bytes(b.try_into().unwrap()))
    }

    /// The string slice at `va`: a pointer into `.rdata` and a length, NUL-terminated
    /// right at the length.
    fn slice(&self, va: usize) -> Option<&'a str> {
        let ptr = self.u64(va)? as usize;
        let len = self.u64(va + 8)? as usize;
        if len == 0 || len >= MAX_NAME {
            return None;
        }
        let (nul, text) = self.bytes(ptr, len + 1)?.split_last()?;
        if *nul != 0 || text.contains(&0) || !text.is_ascii() {
            return None;
        }
        std::str::from_utf8(text).ok()
    }

    /// The type descriptor at `va`, where a short name slice was read.
    fn descriptor(&self, va: usize) -> Option<TypeInfo> {
        let name = self.slice(va + DESCRIPTOR_FULL_NAME)?;
        if self.u32(va + DESCRIPTOR_HASH)? != fnv1a32(name.as_bytes()) {
            return None;
        }
        let count = self.u32(va + DESCRIPTOR_FIELD_COUNT)?;
        let kind = *self.bytes(va + DESCRIPTOR_KIND, 1)?.first()?;
        let fields = if kind == KIND_STRUCT && count > 0 && count <= MAX_FIELDS { self.fields(self.u64(va + DESCRIPTOR_FIELDS)? as usize, count as usize) } else { Vec::new() };
        let members = if kind == KIND_ENUM && count > 0 && count <= MAX_MEMBERS { self.members(self.u64(va + DESCRIPTOR_MEMBERS)? as usize, count as usize) } else { Vec::new() };
        Some(TypeInfo { name: name.to_owned(), size: self.u32(va + DESCRIPTOR_SIZE)?, kind, fields, members })
    }

    fn fields(&self, table: usize, count: usize) -> Vec<Field> {
        (0..count)
            .filter_map(|i| {
                let record = table.checked_add(i * FIELD_RECORD)?;
                let name = self.slice(record)?;
                let type_name = self.u64(record + FIELD_TYPE).and_then(|ty| self.slice(ty as usize + DESCRIPTOR_FULL_NAME)).map(str::to_owned);
                Some(Field { name: name.to_owned(), offset: self.u64(record + FIELD_OFFSET)? as usize, type_name })
            })
            .collect()
    }

    fn members(&self, table: usize, count: usize) -> Vec<(String, u64)> {
        (0..count)
            .map_while(|i| {
                let record = table.checked_add(i * ENUM_RECORD)?;
                Some((self.slice(record)?.to_owned(), self.u64(record + ENUM_VALUE)?))
            })
            .collect()
    }

    fn system(&self, va: usize, name: &str, code: &[Range<usize>]) -> Option<System> {
        let entry = self.u64(va + SYSTEM_ENTRY)? as usize;
        if entry != 0 && !code.iter().any(|c| c.contains(&entry)) {
            return None;
        }
        let [triggers, reads, writes] = SYSTEM_LISTS.map(|at| self.list(va + at));
        if triggers.is_empty() && reads.is_empty() && writes.is_empty() {
            return None;
        }
        Some(System { name: name.to_owned(), entry, triggers, reads, writes })
    }

    /// The entry of a system record that names no components: an entry in code and all
    /// three lists exactly `{null, 0}`, which stray data rarely is.
    fn bare_entry(&self, va: usize, code: &[Range<usize>]) -> Option<usize> {
        let entry = self.u64(va + SYSTEM_ENTRY)? as usize;
        let empty = SYSTEM_LISTS.iter().all(|&at| self.u64(va + at) == Some(0) && self.u64(va + at + 8) == Some(0));
        (empty && code.iter().any(|c| c.contains(&entry))).then_some(entry)
    }

    fn list(&self, va: usize) -> Vec<String> {
        let (Some(ptr), Some(count)) = (self.u64(va), self.u64(va + 8)) else { return Vec::new() };
        let (ptr, count) = (ptr as usize, count as usize);
        if ptr == 0 || count == 0 || count > MAX_LIST {
            return Vec::new();
        }
        (0..count).map_while(|i| self.slice(ptr + i * SLICE).map(str::to_owned)).collect()
    }
}

fn is_system_name(name: &str) -> bool {
    name.len() >= 4 && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

impl Reflection {
    /// Scans `rdata` (mapped at `rdata_va`) for type descriptors and system records whose
    /// entries lie in one of the executable sections `code`.
    pub fn scan(rdata: &[u8], rdata_va: usize, code: &[Range<usize>]) -> Self {
        let reader = Reader { data: rdata, va: rdata_va };
        let mut types: HashMap<String, Option<TypeInfo>> = HashMap::new();
        let mut systems: HashMap<String, Option<System>> = HashMap::new();
        let mut bare: HashMap<String, Option<usize>> = HashMap::new();
        let mut va = rdata_va;
        while va + SLICE <= rdata_va + rdata.len() {
            if let Some(name) = reader.slice(va) {
                if let Some(info) = reader.descriptor(va) {
                    types.entry(info.name.clone()).and_modify(|e| *e = None).or_insert(Some(info));
                } else if is_system_name(name) {
                    if let Some(system) = reader.system(va, name, code) {
                        systems.entry(system.name.clone()).and_modify(|e| *e = None).or_insert(Some(system));
                    } else if let Some(entry) = reader.bare_entry(va, code) {
                        bare.entry(name.to_owned()).and_modify(|e| *e = None).or_insert(Some(entry));
                    }
                }
            }
            va += 8;
        }
        Self { types, systems, bare }
    }

    /// The entry of the system `name` whose record names no components.
    pub fn bare_system(&self, name: &str) -> Option<usize> {
        *self.bare.get(name)?
    }

    pub fn type_info(&self, name: &str) -> Option<&TypeInfo> {
        self.types.get(name)?.as_ref()
    }

    pub fn system(&self, name: &str) -> Option<&System> {
        self.systems.get(name)?.as_ref()
    }

    /// Every system with a unique name.
    pub fn systems(&self) -> Vec<&System> {
        self.systems.values().filter_map(Option::as_ref).collect()
    }

    pub fn type_count(&self) -> usize {
        self.types.len()
    }

    pub fn system_count(&self) -> usize {
        self.systems.len()
    }

    pub fn type_names(&self) -> impl Iterator<Item = &str> {
        self.types.keys().map(String::as_str)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub const VA: usize = 0x1_4000_0000;

    /// `.rdata` built by hand at `VA`.
    pub struct Fake(pub Vec<u8>);

    impl Fake {
        pub fn new(len: usize) -> Self {
            Self(vec![0; len])
        }

        pub fn put(&mut self, va: usize, data: &[u8]) {
            let at = va - VA;
            self.0[at..at + data.len()].copy_from_slice(data);
        }

        pub fn u64(&mut self, va: usize, v: u64) {
            self.put(va, &v.to_le_bytes());
        }

        /// `text` NUL-terminated at `at`, and a slice to it at `slot`.
        pub fn slice(&mut self, slot: usize, at: usize, text: &str) {
            self.put(at, text.as_bytes());
            self.put(at + text.len(), &[0]);
            self.u64(slot, at as u64);
            self.u64(slot + 8, text.len() as u64);
        }

        /// A struct descriptor at `at` with `fields` (name, offset), strings from `strings`.
        pub fn descriptor(&mut self, at: usize, name: &str, size: u32, fields: &[(&str, u64)], strings: &mut usize, table: usize) {
            let short = name.rsplit("::").next().unwrap();
            self.slice(at, *strings, short);
            *strings += 64;
            self.slice(at + DESCRIPTOR_FULL_NAME, *strings, name);
            *strings += 64;
            self.put(at + DESCRIPTOR_SIZE, &size.to_le_bytes());
            self.put(at + DESCRIPTOR_FIELD_COUNT, &(fields.len() as u32).to_le_bytes());
            self.put(at + DESCRIPTOR_KIND, &[KIND_STRUCT]);
            self.put(at + DESCRIPTOR_HASH, &fnv1a32(name.as_bytes()).to_le_bytes());
            self.u64(at + DESCRIPTOR_FIELDS, table as u64);
            for (i, (field, offset)) in fields.iter().enumerate() {
                let record = table + i * FIELD_RECORD;
                self.slice(record, *strings, field);
                *strings += 32;
                self.u64(record + FIELD_OFFSET, *offset);
            }
        }
    }

    #[test]
    fn finds_an_enum_and_its_members() {
        let mut f = Fake::new(0x2000);
        let (at, name) = (VA + 0x100, "keen::ecs::TeleporterType");
        f.slice(at, VA + 0x1000, "TeleporterType");
        f.slice(at + DESCRIPTOR_FULL_NAME, VA + 0x1040, name);
        f.put(at + DESCRIPTOR_SIZE, &1u32.to_le_bytes());
        f.put(at + DESCRIPTOR_FIELD_COUNT, &2u32.to_le_bytes());
        f.put(at + DESCRIPTOR_KIND, &[KIND_ENUM]);
        f.put(at + DESCRIPTOR_HASH, &fnv1a32(name.as_bytes()).to_le_bytes());
        f.u64(at + DESCRIPTOR_MEMBERS, (VA + 0x400) as u64);
        f.slice(VA + 0x400, VA + 0x1100, "None");
        f.slice(VA + 0x400 + ENUM_RECORD, VA + 0x1120, "Normal");
        f.u64(VA + 0x400 + ENUM_RECORD + ENUM_VALUE, 1);
        let r = Reflection::scan(&f.0, VA, &[]);
        let t = r.type_info(name).expect("found");
        assert_eq!((t.member("None"), t.member("Normal"), t.member("FallenCrypt")), (Some(0), Some(1), None));
    }

    #[test]
    fn fnv1a32_matches_reference_values() {
        assert_eq!(fnv1a32(b""), 0x811c_9dc5);
        assert_eq!(fnv1a32(b"a"), 0xe40c_292c);
        assert_eq!(fnv1a32(b"foobar"), 0xbf9c_f968);
    }

    #[test]
    fn finds_a_descriptor_and_its_fields() {
        let mut f = Fake::new(0x2000);
        let mut strings = VA + 0x1000;
        f.descriptor(VA + 0x100, "keen::ecs::PlayerWaypoint", 0x20, &[("enabled", 0), ("waypointPosition", 8)], &mut strings, VA + 0x400);
        let r = Reflection::scan(&f.0, VA, &[]);
        let t = r.type_info("keen::ecs::PlayerWaypoint").expect("found");
        assert_eq!((t.size, t.fields.len()), (0x20, 2));
        assert_eq!(t.field("waypointPosition").map(|f| f.offset), Some(8));
    }

    #[test]
    fn a_descriptor_whose_hash_is_wrong_is_not_one() {
        let mut f = Fake::new(0x2000);
        let mut strings = VA + 0x1000;
        f.descriptor(VA + 0x100, "keen::ecs::Health", 4, &[], &mut strings, VA + 0x400);
        f.put(VA + 0x100 + DESCRIPTOR_HASH, &0u32.to_le_bytes());
        assert!(Reflection::scan(&f.0, VA, &[]).type_info("keen::ecs::Health").is_none());
    }

    #[test]
    fn a_system_and_its_components_are_found_and_duplicates_are_refused() {
        let text = 0x1000..0x2000;
        let mut f = Fake::new(0x2000);
        let record = VA + 0x100;
        f.slice(record, VA + 0x800, "player_ui");
        f.u64(record + SYSTEM_ENTRY, 0x1040);
        f.u64(record + SYSTEM_LISTS[1], (VA + 0x600) as u64);
        f.u64(record + SYSTEM_LISTS[1] + 8, 2);
        f.slice(VA + 0x600, VA + 0x900, "PlayerState");
        f.slice(VA + 0x610, VA + 0x920, "RenderTransform");
        let r = Reflection::scan(&f.0, VA, std::slice::from_ref(&text));
        let s = r.system("player_ui").expect("found");
        assert_eq!((s.entry, s.reads.clone()), (0x1040, vec!["PlayerState".to_owned(), "RenderTransform".to_owned()]));

        // An entry between two code sections (in `.rdata` or `.data`) isn't one.
        let gap = Reflection::scan(&f.0, VA, &[0x0..0x1000, 0x1100..0x2000]);
        assert!(gap.system("player_ui").is_none());

        let copy = f.0[0x100..0x180].to_vec();
        f.put(VA + 0x200, &copy);
        assert!(Reflection::scan(&f.0, VA, &[text]).system("player_ui").is_none());
    }

    #[test]
    fn a_system_that_names_no_components_is_kept_apart() {
        let text = 0x1000..0x2000;
        let mut f = Fake::new(0x2000);
        let record = VA + 0x100;
        f.slice(record, VA + 0x800, "client_update_daytime");
        f.u64(record + SYSTEM_ENTRY, 0x1080);
        let r = Reflection::scan(&f.0, VA, std::slice::from_ref(&text));
        assert_eq!(r.bare_system("client_update_daytime"), Some(0x1080));
        assert!(r.system("client_update_daytime").is_none() && r.systems().is_empty());

        // A list that isn't exactly empty (a pointer with no count) isn't a bare record.
        f.u64(record + SYSTEM_LISTS[0], (VA + 0x600) as u64);
        assert!(Reflection::scan(&f.0, VA, &[text]).bare_system("client_update_daytime").is_none());
    }
}
