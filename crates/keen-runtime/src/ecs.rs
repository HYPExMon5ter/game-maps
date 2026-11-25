//! A reflected ECS system's query, read inside the system: its rows, each row's entity and
//! the components the system names. Reading changes nothing in the engine.
//!
//! A query keeps its components in strided columns: a record per column holds the first
//! row's address and the stride, the components it reads first, in the order the system's
//! reflection record lists them, then those it writes. Every column's stride is checked
//! against its component's reflected size each time, so a build that orders them
//! differently reads nothing rather than the wrong thing.
//!
//! Valid only while the system runs: the engine fills a query's rows before it calls the
//! system, and moves component data between frames. Nothing read here may be kept past
//! the call it was read in.

use crate::code::{DescriptorLayout, EntityRecords, ResourceLayout};
use crate::mem;

/// A pointer read from the game, if it can be one: in the user address space, so the small
/// offsets added to it (under 64 KB, or rows times a 16-bit stride) can't wrap.
fn user_pointer(p: usize) -> Option<usize> {
    (0x10000..0x7FFF_0000_0000).contains(&p).then_some(p)
}

/// Bytes per column record.
const RECORD: usize = 16;
/// Most rows a query is read for: a bound against reading garbage.
const MAX_ROWS: usize = 1 << 16;

/// One component of a query.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Column {
    pub name: String,
    /// Its reflected size, which is the column's stride.
    pub size: usize,
    /// Read only, or written by the system.
    pub written: bool,
    /// Its place among the read columns, or among the written ones.
    pub index: usize,
}

/// How a system's query is laid out on this build (see [`crate::Keen::query`]).
#[derive(Debug, Clone)]
pub struct SystemQuery {
    pub system: String,
    pub entry: usize,
    pub components: Vec<Column>,
    pub(crate) desc: DescriptorLayout,
    pub(crate) entities: EntityRecords,
    pub(crate) resources: Option<ResourceLayout>,
    /// The local player check: the iterator word it's passed, and where the entity id is.
    pub(crate) local: Option<(usize, usize)>,
    /// Iterator words the system copies whole as a `keen::WorldTransform`.
    pub(crate) transforms: Vec<usize>,
}

impl SystemQuery {
    /// The position of `component` in [`SystemQuery::components`].
    pub fn index(&self, component: &str) -> Option<usize> {
        self.components.iter().position(|c| c.name == component)
    }

    pub fn has_local_player(&self) -> bool {
        self.local.is_some() && self.resources.is_some()
    }

    /// The query of the call with context `ctx`, if it reads as this layout.
    ///
    /// # Safety
    /// Only inside the system, with the context it was called with.
    pub unsafe fn view(&self, ctx: usize) -> Option<QueryView<'_>> {
        let desc = mem::try_read::<usize>(ctx).and_then(user_pointer)?;
        let lookups = mem::try_read::<u8>(desc + self.desc.lookups)? as usize;
        let columns = mem::try_read::<u16>(desc + self.desc.columns)? as usize;
        let written = mem::try_read::<u16>(desc + self.desc.written)? as usize;
        let reads = self.components.iter().filter(|c| !c.written).count();
        if columns < reads || written != self.components.len() - reads {
            return None;
        }
        let rows = mem::try_read::<u64>(desc + self.desc.rows)? as usize;
        let view = QueryView { q: self, desc, rows, lookups, columns, written };
        let sizes_match = self.components.iter().all(|c| view.record(c).and_then(|r| mem::try_read::<u16>(r + 8)).is_some_and(|stride| stride as usize == c.size));
        (rows <= MAX_ROWS && sizes_match).then_some(view)
    }
}

/// One call's rows.
pub struct QueryView<'a> {
    q: &'a SystemQuery,
    desc: usize,
    rows: usize,
    lookups: usize,
    columns: usize,
    written: usize,
}

impl QueryView<'_> {
    pub fn rows(&self) -> usize {
        self.rows
    }

    fn record(&self, c: &Column) -> Option<usize> {
        let at = if c.written { self.columns + c.index } else { c.index };
        Some(self.desc + self.q.desc.records + at * RECORD)
    }

    /// The address of column `record` (counting read columns, then written ones) in `row`.
    fn cell(&self, record: usize, row: usize) -> Option<usize> {
        let r = self.desc + self.q.desc.records + record * RECORD;
        let base = mem::try_read::<usize>(r).and_then(user_pointer)?;
        let stride = mem::try_read::<u16>(r + 8)? as usize;
        (base != 0).then(|| base + row * stride)
    }

    pub fn entity(&self, row: usize) -> Option<u32> {
        if row >= self.rows {
            return None;
        }
        let records = mem::try_read::<usize>(self.desc + self.q.entities.offset).and_then(user_pointer)?;
        mem::try_read::<u32>(records + row * self.q.entities.stride)
    }

    /// The address of component `index` (see [`SystemQuery::index`]) in `row`.
    pub fn component(&self, row: usize, index: usize) -> Option<usize> {
        let c = self.q.components.get(index)?;
        if row >= self.rows {
            return None;
        }
        let record = if c.written { self.columns + c.index } else { c.index };
        self.cell(record, row).filter(|&p| mem::readable(p, c.size))
    }

    /// Resource `index` of the query: what the iterator copies whole after the columns.
    fn resource(&self, index: usize) -> Option<usize> {
        let layout = self.q.resources?;
        let array = mem::try_read::<usize>(self.desc + layout.array).and_then(user_pointer)?;
        let count = mem::try_read::<u8>(array + layout.count)? as usize;
        (index < count).then(|| mem::try_read::<usize>(array + index * 8)).flatten().and_then(user_pointer)
    }

    /// The query's resource that iterator word `word` holds, if it's one.
    fn resource_word(&self, word: usize) -> Option<usize> {
        let layout = self.q.resources?;
        let first = 1 + self.lookups + self.columns + self.written * layout.written_words;
        self.resource(word.checked_sub(first)?)
    }

    /// The resources the system copies whole as a `keen::WorldTransform`, in the order its
    /// code reads them. Doesn't allocate: it runs inside the game's systems, where waiting
    /// on the heap's lock shows as a hitch.
    pub fn transform_resources(&self) -> impl Iterator<Item = usize> + '_ {
        self.q.transforms.iter().filter_map(|&w| self.resource_word(w))
    }

    /// The local player's entity id, as the system's own check reads it: from the resource
    /// it passes the check (word 0 is the context, then a word per lookup, per read column,
    /// and several per written column, then the resources).
    pub fn local_player(&self) -> Option<u32> {
        let (word, offset) = self.q.local?;
        mem::try_read::<u32>(self.resource_word(word)? + offset).filter(|&id| id != 0)
    }

    /// A line for a log about what this view holds.
    pub fn describe(&self) -> String {
        let entities: Vec<Option<u32>> = (0..self.rows.min(8)).map(|r| self.entity(r)).collect();
        format!("{} rows, entities {entities:?}, {} lookups, {} read and {} written columns, local player {:?}, {} transform resources", self.rows, self.lookups, self.columns, self.written, self.local_player(), self.transform_resources().count())
    }

    /// The local player's row, if the query has it.
    pub fn local_row(&self) -> Option<usize> {
        let id = self.local_player()?;
        (0..self.rows).find(|&r| self.entity(r) == Some(id))
    }
}
