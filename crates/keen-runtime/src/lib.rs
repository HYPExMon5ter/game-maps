//! Name-based access to a running Keen Games game (their Holistic engine, as in
//! Enshrouded) from code inside its process.
//!
//! The executable carries the engine's reflection data: every reflected type with its
//! fields and their offsets, and every ECS system with its entry function and the
//! components its query reads and writes. Types and fields are looked up by name there
//! ([`reflect`]); what the engine's code knows about a query's layout is found from a
//! system's entry by the shape of its instructions ([`code`]). Nothing is written down per
//! build, so a game update costs at most the lookups that no longer match, each of which
//! fails on its own with a reason.
//!
//! The executable's code may be encrypted on disk (Steam's DRM), so code is only ever
//! read from the running process.

pub mod code;
pub mod ecs;
pub mod mem;
pub mod reflect;

pub use ecs::{Column, Daytime, QueryView, SystemQuery};
pub use mem::Image;
pub use reflect::{fnv1a32, Field, Reflection, System, TypeInfo};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("not a Keen engine game: {0}")]
    NoEngine(&'static str),
    #[error("{0} not found")]
    NotFound(String),
    #[error("{0}")]
    Layout(String),
}

pub type Result<T> = std::result::Result<T, Error>;

/// Fewest reflected types a Keen game has (Enshrouded has about 15 000).
const MIN_TYPES: usize = 1000;

/// 32.32 fixed-point world coordinates (`keen::WorldPosition`) in metres.
pub fn fixed_to_metres(v: i64) -> f64 {
    v as f64 / 4_294_967_296.0
}

pub fn metres_to_fixed(v: f64) -> i64 {
    (v * 4_294_967_296.0).round() as i64
}

/// The game's reflection, read once.
pub struct Keen {
    pub image: Image,
    pub reflection: Reflection,
}

impl Keen {
    /// Reads the executable's reflection. Scans the whole of `.rdata` (a fraction of a
    /// second in Enshrouded), so a caller tries it once.
    pub fn load() -> Result<Self> {
        Self::from_image(Image::main().ok_or(Error::NoEngine("no main module"))?)
    }

    /// Reads the reflection of an image mapped in this process: the main executable in the
    /// game, or a copy of the game's image mapped at its base by a tool.
    pub fn from_image(image: Image) -> Result<Self> {
        let rdata = image.section(".rdata").ok_or(Error::NoEngine("no .rdata"))?.clone();
        // Each executable section on its own: `.text` and Steam's `.bind` have the data
        // sections between them.
        let code: Vec<_> = image.sections.iter().filter(|s| s.executable).map(|s| s.start..s.end()).collect();
        if code.is_empty() {
            return Err(Error::NoEngine("no code"));
        }
        let bytes = unsafe { mem::section_bytes(&rdata) };
        let reflection = Reflection::scan(bytes, rdata.start, &code);
        if reflection.type_count() < MIN_TYPES {
            return Err(Error::NoEngine("too little reflection data"));
        }
        Ok(Self { image, reflection })
    }

    pub fn type_info(&self, name: &str) -> Result<&TypeInfo> {
        self.reflection.type_info(name).ok_or_else(|| Error::NotFound(name.to_owned()))
    }

    /// The offset of `field` in `type_name`, checking the field's type when `field_type`
    /// is given: a field that changed type is lost rather than misread.
    pub fn field(&self, type_name: &str, field: &str, field_type: Option<&str>) -> Result<usize> {
        let f = self.type_info(type_name)?.field(field).ok_or_else(|| Error::NotFound(format!("{type_name}.{field}")))?;
        match (field_type, f.type_name.as_deref()) {
            (Some(want), Some(got)) if want != got => Err(Error::Layout(format!("{type_name}.{field} is a {got}, not a {want}"))),
            (Some(want), None) => Err(Error::Layout(format!("{type_name}.{field}'s type doesn't read (want {want})"))),
            _ => Ok(f.offset),
        }
    }

    /// The value of member `member` of the enum `type_name`.
    pub fn enum_value(&self, type_name: &str, member: &str) -> Result<u64> {
        self.type_info(type_name)?.member(member).ok_or_else(|| Error::NotFound(format!("{type_name}::{member}")))
    }

    pub fn system(&self, name: &str) -> Result<&System> {
        self.reflection.system(name).ok_or_else(|| Error::NotFound(format!("system {name}")))
    }

    /// The layout of `system`'s query, from its entry's code: the iterator it walks, where
    /// rows keep their entities and components, and the local player check if it has one.
    pub fn query(&self, system: &str) -> Result<SystemQuery> {
        self.query_with(system, &[])
    }

    /// [`Keen::query`], also reading `optional`: components the system's query reads that its
    /// reflection record doesn't name. Each is found, every call, as the one read column with
    /// its stride (see [`crate::ecs`]).
    pub fn query_with(&self, system: &str, optional: &[&str]) -> Result<SystemQuery> {
        let sys = self.system(system)?;
        if !sys.triggers.is_empty() {
            return Err(Error::Layout(format!("{system} has trigger components, whose place in a row isn't known")));
        }
        let entry = code::decode(sys.entry, 1200);
        let calls = code::iterator_calls(&entry).ok_or_else(|| Error::Layout(format!("{system}: no query iterator calls")))?;
        let desc = code::descriptor_layout(&code::decode(calls.next, 200)).ok_or_else(|| Error::Layout(format!("{system}: the iterator's layout doesn't read")))?;
        let resources = code::resource_layout(&code::decode(calls.init, 200));
        let targets = code::calls(&entry);
        let entities = targets.iter().find_map(|&t| code::entity_records(&code::decode(t, 24))).ok_or_else(|| Error::Layout(format!("{system}: no row entity read")))?;
        let column = |name: &str, written: bool, index: usize| -> Result<Column> {
            let size = self.type_info(&format!("keen::ecs::{name}"))?.size as usize;
            Ok(Column { name: name.to_owned(), size, written, index, optional: optional.contains(&name) })
        };
        let mut components = Vec::new();
        for (i, name) in sys.reads.iter().map(String::as_str).chain(optional.iter().copied()).enumerate() {
            components.push(column(name, false, i)?);
        }
        for (i, name) in sys.writes.iter().enumerate() {
            components.push(column(name, true, i)?);
        }
        let local = targets
            .iter()
            .find_map(|&t| code::local_player_check(&code::decode(t, 4)).map(|offset| (t, offset)))
            .and_then(|(check, offset)| Some((code::local_check_word(&entry, check, calls.buffer)?, offset)));
        let transforms = code::copied_transform_words(&entry, calls.buffer);
        Ok(SystemQuery { system: system.to_owned(), entry: sys.entry, components, desc, entities, resources, local, transforms })
    }
}

/// The client system that moves the sky on with the time of day. Its record names no
/// components: it has only resources.
const DAYTIME_SYSTEM: &str = "client_update_daytime";

impl Keen {
    /// The client's clock. `client_update_daytime` walks no rows: its iterator holds the
    /// context, then its resources, and it passes one of them, the clock, to the function
    /// that works out the time of day from the time the frame started. That function
    /// stores the time of day and compares it with the day's start and end
    /// (`mov [clock + x], rax; cmp rax, [...]`).
    pub fn daytime(&self) -> Result<Daytime> {
        let not_found = |what: &str| Error::Layout(format!("{DAYTIME_SYSTEM}: {what}"));
        let entry = self.reflection.bare_system(DAYTIME_SYSTEM).ok_or_else(|| Error::NotFound(format!("system {DAYTIME_SYSTEM}")))?;
        let code = code::decode(entry, 200);
        let (init, buffer) = code::iterator_init(&code).ok_or_else(|| not_found("no iterator"))?;
        let resources = code::resource_layout(&code::decode(init, 200)).ok_or_else(|| not_found("the iterator's resources don't read"))?;
        // Word 0 is the context; with no rows, the resources follow it.
        let (clock, time_of_day) = code::calls_on_words(&code, buffer)
            .into_iter()
            .filter(|&(word, _)| word > 0)
            .find_map(|(word, target)| Some((word - 1, code::stored_and_compared(&code::decode(target, 600))?)))
            .ok_or_else(|| not_found("no time of day stored"))?;
        Ok(Daytime { entry, resources, clock, time_of_day })
    }
}

/// Systems that look up an item's info: the function both call directly, less the query
/// helpers most systems call, is where the client input builder's caller is found.
const ITEM_INFO_SYSTEMS: [&str; 2] = ["pickup_item_setup", "server_player_input_begin_frame"];
/// A function called by this share of all systems or more is a helper, not what's looked for.
/// In client 27063612 the item info function is called by 26% of the systems (193 of 755)
/// and the helpers the two systems share by 52% or more, so the line sits between.
const HELPER_SHARE: f64 = 0.4;

impl Keen {
    /// The client's input builder, `(input, ..., mode, ...)`: it writes the local player's
    /// input record the client sends the server, once a step (mode 0) and once a frame
    /// (mode 1), on the interface's thread. Found by structure: among the callers of the
    /// item info function (the one function two reflected systems both call, helpers
    /// aside), a call made with the mode 1 stack argument (`mov dword [rsp+38h], 1`) to a
    /// function that saves all four register arguments.
    pub fn input_builder(&self) -> Result<usize> {
        let not_found = |what: &str| Error::Layout(format!("input builder: {what}"));
        let systems: Vec<&System> = ITEM_INFO_SYSTEMS.iter().map(|n| self.system(n)).collect::<Result<_>>()?;
        let mut common: Option<Vec<usize>> = None;
        for sys in &systems {
            let called = code::decode_calls(sys.entry, 4000);
            common = Some(match common {
                None => called,
                Some(c) => c.into_iter().filter(|t| called.contains(t)).collect(),
            });
        }
        let common = common.unwrap_or_default();
        // How many of all systems call each candidate.
        let mut users = vec![0usize; common.len()];
        let all = self.reflection.systems();
        for sys in &all {
            let called = code::decode_calls(sys.entry, 4000);
            for (i, c) in common.iter().enumerate() {
                users[i] += called.contains(c) as usize;
            }
        }
        let limit = (all.len() as f64 * HELPER_SHARE) as usize;
        let text = self.image.section(".text").ok_or_else(|| not_found("no .text"))?;
        let bytes = unsafe { mem::section_bytes(text) };
        // Each remaining candidate with its call sites, the least called first: the first
        // whose callers make exactly one call that looks like the builder's wins.
        let targets: Vec<usize> = common.iter().zip(&users).filter(|(_, &n)| n < limit).map(|(&c, _)| c).collect();
        let mut candidates = code::call_sites(bytes, text.start, &targets);
        candidates.sort_by_key(Vec::len);
        for sites in candidates {
            let mut builders = Vec::new();
            let mut starts = Vec::new();
            for site in sites {
                let Some(start) = code::function_start(bytes, text.start, site) else { continue };
                if starts.contains(&start) {
                    continue;
                }
                starts.push(start);
                for target in code::calls_with_stack_argument(&code::decode(start, 4000), 0x38, 1) {
                    if !builders.contains(&target) && code::saves_register_arguments(&code::decode(target, 4)) {
                        builders.push(target);
                    }
                }
            }
            if let [builder] = builders[..] {
                return Ok(builder);
            }
        }
        Err(not_found("no single call matches"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_point_metres() {
        assert_eq!(fixed_to_metres(3 << 32), 3.0);
        assert_eq!(fixed_to_metres(-(1 << 31)), -0.5);
        assert_eq!(metres_to_fixed(1.25), 5 << 30);
    }

    #[test]
    fn a_non_keen_process_is_not_detected() {
        assert!(matches!(Keen::load(), Err(Error::NoEngine(_))));
    }
}
