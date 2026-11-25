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

pub use ecs::{Column, QueryView, SystemQuery};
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
        let image = Image::main().ok_or(Error::NoEngine("no main module"))?;
        let rdata = image.section(".rdata").ok_or(Error::NoEngine("no .rdata"))?.clone();
        let text = image.sections.iter().filter(|s| s.executable).map(|s| s.start..s.end()).reduce(|a, b| a.start.min(b.start)..a.end.max(b.end)).ok_or(Error::NoEngine("no code"))?;
        let bytes = unsafe { mem::section_bytes(&rdata) };
        let reflection = Reflection::scan(bytes, rdata.start, text);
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

    pub fn system(&self, name: &str) -> Result<&System> {
        self.reflection.system(name).ok_or_else(|| Error::NotFound(format!("system {name}")))
    }

    /// The layout of `system`'s query, from its entry's code: the iterator it walks, where
    /// rows keep their entities and components, and the local player check if it has one.
    pub fn query(&self, system: &str) -> Result<SystemQuery> {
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
        let column = |name: &String, written: bool, index: usize| -> Result<Column> {
            let size = self.type_info(&format!("keen::ecs::{name}"))?.size as usize;
            Ok(Column { name: name.clone(), size, written, index })
        };
        let mut components = Vec::new();
        for (i, name) in sys.reads.iter().enumerate() {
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
