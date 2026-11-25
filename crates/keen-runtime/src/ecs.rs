//! A reflected ECS system's query, read inside the system: its rows, each row's entity and
//! the components the system names. Reading changes nothing in the engine.
//!
//! A query keeps its components in strided columns: a record per column holds the first
//! row's address and the stride, the components it reads first, then those it writes, each
//! in the order the system's reflection record lists them. Some systems read more columns
//! than their record names (optional components, sorted in with the others); where the
//! strides in reflected order aren't the components', each read component is the one
//! column with its stride. Every column's stride is checked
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
/// Most read columns a query is read with.
const MAX_READS: usize = 32;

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
        if columns < reads || columns > MAX_READS || written != self.components.len() - reads {
            return None;
        }
        let rows = mem::try_read::<u64>(desc + self.desc.rows)? as usize;
        let stride = |record: usize| mem::try_read::<u16>(desc + self.desc.records + record * RECORD + 8).map(usize::from);
        let mut strides = [0usize; MAX_READS];
        for (record, s) in strides.iter_mut().enumerate().take(columns) {
            *s = stride(record)?;
        }
        let strides = &strides[..columns];
        // The read components in their reflected order, when the strides there are theirs;
        // otherwise each in the one column with its stride.
        let in_order = self.components.iter().filter(|c| !c.written).all(|c| strides[c.index] == c.size);
        let mut read_records = [0u8; MAX_READS];
        for c in self.components.iter().filter(|c| !c.written) {
            read_records[c.index] = if in_order {
                c.index
            } else {
                let mut matching = strides.iter().enumerate().filter(|(_, &s)| s == c.size).map(|(r, _)| r);
                match (matching.next(), matching.next()) {
                    (Some(r), None) => r,
                    _ => return None,
                }
            } as u8;
        }
        let view = QueryView { q: self, desc, rows, lookups, columns, written, read_records };
        let sizes_match = self.components.iter().all(|c| stride(view.record(c)).is_some_and(|s| s == c.size));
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
    /// The record of each read component, by its place among them.
    read_records: [u8; MAX_READS],
}

impl QueryView<'_> {
    pub fn rows(&self) -> usize {
        self.rows
    }

    /// The record (counting read columns, then written ones) of `c`.
    fn record(&self, c: &Column) -> usize {
        if c.written {
            self.columns + c.index
        } else {
            self.read_records[c.index] as usize
        }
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
        self.cell(self.record(c), row).filter(|&p| mem::readable(p, c.size))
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

#[cfg(test)]
mod tests {
    use super::*;

    const ROWS: usize = 0x10;
    const LOOKUPS: usize = 0x18;
    const COLUMNS: usize = 0x1A;
    const WRITTEN: usize = 0x1C;
    const RECORDS: usize = 0x40;
    const ENTITIES: usize = 0x20;

    fn query(components: Vec<Column>) -> SystemQuery {
        SystemQuery {
            system: "test".into(),
            entry: 0,
            components,
            desc: DescriptorLayout { ctx_row: 8, rows: ROWS, lookups: LOOKUPS, columns: COLUMNS, written: WRITTEN, records: RECORDS },
            entities: EntityRecords { offset: ENTITIES, stride: 16 },
            resources: None,
            local: None,
            transforms: Vec::new(),
        }
    }

    fn read(name: &str, size: usize, index: usize) -> Column {
        Column { name: name.into(), size, written: false, index }
    }

    /// A descriptor with one row whose read columns have `strides`, each column's cell
    /// holding its own number; `ctx` points at it.
    struct Fake {
        desc: Vec<u8>,
        cells: Vec<Vec<u8>>,
        entities: Vec<u8>,
        ctx: Box<usize>,
    }

    fn fake(strides: &[u16]) -> Fake {
        let mut f = Fake { desc: vec![0; RECORDS + strides.len() * RECORD], cells: Vec::new(), entities: vec![0; 16], ctx: Box::new(0) };
        f.entities[..4].copy_from_slice(&7u32.to_le_bytes());
        for (i, &stride) in strides.iter().enumerate() {
            let mut cell = vec![0u8; stride.max(1) as usize];
            cell[0] = i as u8;
            f.cells.push(cell);
            let r = RECORDS + i * RECORD;
            f.desc[r..r + 8].copy_from_slice(&(f.cells[i].as_ptr() as usize).to_le_bytes());
            f.desc[r + 8..r + 10].copy_from_slice(&stride.to_le_bytes());
        }
        f.desc[ROWS..ROWS + 8].copy_from_slice(&1u64.to_le_bytes());
        f.desc[COLUMNS..COLUMNS + 2].copy_from_slice(&(strides.len() as u16).to_le_bytes());
        f.desc[ENTITIES..ENTITIES + 8].copy_from_slice(&(f.entities.as_ptr() as usize).to_le_bytes());
        *f.ctx = f.desc.as_ptr() as usize;
        f
    }

    /// The column number in the cell `view` reads for component `index`.
    fn column_of(view: &QueryView, index: usize) -> Option<u8> {
        view.component(0, index).map(|at| unsafe { *(at as *const u8) })
    }

    #[test]
    fn components_are_read_in_reflected_order_when_their_strides_are_there() {
        let q = query(vec![read("A", 40, 0), read("B", 176, 1)]);
        let f = fake(&[40, 176, 24, 40]);
        let view = unsafe { q.view(&*f.ctx as *const usize as usize) }.unwrap();
        assert_eq!(view.entity(0), Some(7));
        assert_eq!((column_of(&view, 0), column_of(&view, 1)), (Some(0), Some(1)));
    }

    #[test]
    fn optional_columns_sorted_in_are_skipped_by_stride() {
        let q = query(vec![read("MapMarker", 40, 0), read("RenderTransform", 176, 1)]);
        let f = fake(&[2, 40, 24, 8, 176, 56]);
        let view = unsafe { q.view(&*f.ctx as *const usize as usize) }.unwrap();
        assert_eq!((column_of(&view, 0), column_of(&view, 1)), (Some(1), Some(4)));
    }

    #[test]
    fn a_stride_that_two_columns_share_reads_nothing() {
        let q = query(vec![read("A", 40, 0), read("B", 176, 1)]);
        let f = fake(&[2, 40, 40, 176]);
        assert!(unsafe { q.view(&*f.ctx as *const usize as usize) }.is_none());
    }
}
