//! A reflected ECS system's query, read inside the system: its rows, each row's entity and
//! the components the system names. Reading changes nothing in the engine.
//!
//! A query keeps its components in strided columns: a record per column holds the first
//! row's address and the stride, the components it reads first, then those it writes, each
//! in the order the system's reflection record lists them. Some systems have more columns
//! than their record names (optional components, sorted in with the others); where the
//! strides in reflected order aren't the components', each component is the one column of
//! its group (read or written) with its stride. Every column's stride is checked
//! against its component's reflected size each time, so a build that orders them
//! differently reads nothing rather than the wrong thing.
//!
//! Valid only while the system runs: the engine fills a query's rows before it calls the
//! system, and moves component data between frames. Nothing read here may be kept past
//! the call it was read in.

use std::cell::Cell;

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
/// Most columns of each group (read, written) a query is read with.
const MAX_COLUMNS: usize = 32;
/// The record of an optional component a call has no column for.
const NO_RECORD: u8 = u8::MAX;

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
    /// Not named by the system's reflection record: an optional component, which some
    /// calls have no column for (it reads as missing then).
    pub optional: bool,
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
        // The header is checked as one, and so are the records: this runs on every call of a
        // watched system.
        if !mem::readable(desc, self.desc.header_len()) {
            return None;
        }
        let lookups = mem::read::<u8>(desc + self.desc.lookups) as usize;
        let columns = mem::read::<u16>(desc + self.desc.columns) as usize;
        let written = mem::read::<u16>(desc + self.desc.written) as usize;
        let rows = mem::read::<u64>(desc + self.desc.rows) as usize;
        let reads = self.components.iter().filter(|c| !c.written).count();
        let writes = self.components.len() - reads;
        if columns < reads || written < writes || columns > MAX_COLUMNS || written > MAX_COLUMNS || self.components.len() > MAX_COLUMNS {
            return None;
        }
        if !mem::readable(desc + self.desc.records, (columns + written) * RECORD) {
            return None;
        }
        let stride = |record: usize| mem::read::<u16>(desc + self.desc.records + record * RECORD + 8) as usize;
        let mut records = [0u8; MAX_COLUMNS];
        for (is_written, first, count) in [(false, 0, columns), (true, columns, written)] {
            let mut strides = [0usize; MAX_COLUMNS];
            for (i, s) in strides.iter_mut().enumerate().take(count) {
                *s = stride(first + i);
            }
            let strides = &strides[..count];
            let group = || self.components.iter().enumerate().filter(move |(_, c)| c.written == is_written);
            // In their reflected order, when the strides there are theirs; otherwise each in
            // the one column with its stride.
            let in_order = group().all(|(_, c)| !c.optional && c.index < count && strides[c.index] == c.size);
            for (at, c) in group() {
                let column = if in_order {
                    c.index
                } else {
                    let mut matching = strides.iter().enumerate().filter(|(_, &s)| s == c.size).map(|(r, _)| r);
                    match (matching.next(), matching.next()) {
                        (Some(r), None) => r,
                        (None, _) if c.optional => {
                            records[at] = NO_RECORD;
                            continue;
                        }
                        _ => return None,
                    }
                };
                records[at] = (first + column) as u8;
            }
        }
        // Every component's stride is its size here: both ways of finding its column are by it.
        (rows <= MAX_ROWS).then(|| QueryView { q: self, desc, rows, lookups, columns, written, records, entities: Cell::new(Start::Unchecked), cells: [const { Cell::new(Start::Unchecked) }; MAX_COLUMNS] })
    }
}

/// Resource `index` of the query whose descriptor is at `desc`.
fn resource(desc: usize, layout: ResourceLayout, index: usize) -> Option<usize> {
    let array = mem::try_read::<usize>(desc + layout.array).and_then(user_pointer)?;
    let count = mem::try_read::<u8>(array + layout.count)? as usize;
    (index < count).then(|| mem::try_read::<usize>(array + index * 8)).flatten().and_then(user_pointer)
}

/// The client's clock: `client_update_daytime`, a system with only resources, keeps the
/// time of day in one of them (see [`crate::Keen::daytime`]).
#[derive(Debug, Clone, Copy)]
pub struct Daytime {
    pub entry: usize,
    pub(crate) resources: ResourceLayout,
    /// Which resource is the clock.
    pub(crate) clock: usize,
    /// Where the clock keeps the time of day: nanoseconds since midnight.
    pub(crate) time_of_day: usize,
}

/// Nanoseconds in a day: the clock's time of day is under this.
const DAY_NANOS: i64 = 86_400 * 1_000_000_000;

impl Daytime {
    /// The time of day, as nanoseconds since midnight.
    ///
    /// # Safety
    /// Only inside the system, with the context it was called with.
    pub unsafe fn time_of_day(&self, ctx: usize) -> Option<i64> {
        let desc = mem::try_read::<usize>(ctx).and_then(user_pointer)?;
        let clock = resource(desc, self.resources, self.clock)?;
        mem::try_read::<i64>(clock + self.time_of_day).filter(|t| (0..DAY_NANOS).contains(t))
    }
}

/// Where a column starts, once its rows have been looked at.
#[derive(Debug, Clone, Copy)]
enum Start {
    Unchecked,
    /// It doesn't read.
    Missing,
    /// All of its rows can be read from here.
    At(usize),
}

/// One call's rows.
pub struct QueryView<'a> {
    q: &'a SystemQuery,
    desc: usize,
    rows: usize,
    lookups: usize,
    columns: usize,
    written: usize,
    /// The record (counting read columns, then written ones) of each component, by its
    /// place in [`SystemQuery::components`].
    records: [u8; MAX_COLUMNS],
    /// The entity records, and each component's column, checked the first time they're
    /// read: whole, so that a row after that is only an addition.
    entities: Cell<Start>,
    cells: [Cell<Start>; MAX_COLUMNS],
}

impl QueryView<'_> {
    pub fn rows(&self) -> usize {
        self.rows
    }

    /// Where the column whose address is at `pointer` starts, if all its rows read: `len`
    /// bytes every `stride`.
    fn start(&self, known: &Cell<Start>, pointer: usize, stride: usize, len: usize) -> Option<usize> {
        if let Start::Unchecked = known.get() {
            let start = mem::try_read::<usize>(pointer).and_then(user_pointer).filter(|&p| mem::readable(p, self.rows.saturating_sub(1) * stride + len));
            known.set(start.map_or(Start::Missing, Start::At));
        }
        match known.get() {
            Start::At(start) => Some(start),
            _ => None,
        }
    }

    pub fn entity(&self, row: usize) -> Option<u32> {
        if row >= self.rows {
            return None;
        }
        let stride = self.q.entities.stride;
        let start = self.start(&self.entities, self.desc + self.q.entities.offset, stride, std::mem::size_of::<u32>())?;
        Some(unsafe { mem::read(start + row * stride) })
    }

    /// The address of component `index` (see [`SystemQuery::index`]) in `row`.
    pub fn component(&self, row: usize, index: usize) -> Option<usize> {
        let c = self.q.components.get(index)?;
        if row >= self.rows {
            return None;
        }
        let record = self.records[index];
        if record == NO_RECORD {
            return None;
        }
        let pointer = self.desc + self.q.desc.records + record as usize * RECORD;
        Some(self.start(&self.cells[index], pointer, c.size, c.size)? + row * c.size)
    }

    /// The `T` at `offset` in component `index` of `row`: with the column checked whole, no
    /// more than an addition and a read. `None` too for what isn't inside the component.
    pub fn read<T: Copy>(&self, row: usize, index: usize, offset: usize) -> Option<T> {
        let size = self.q.components.get(index)?.size;
        if offset.checked_add(std::mem::size_of::<T>())? > size {
            return None;
        }
        Some(unsafe { mem::read(self.component(row, index)? + offset) })
    }

    /// The address of component `index` in `row`, for writing: only a component the system
    /// itself writes, which the engine runs no reader of alongside it.
    pub fn written_component(&self, row: usize, index: usize) -> Option<usize> {
        self.q.components.get(index).filter(|c| c.written)?;
        self.component(row, index)
    }

    /// Resource `index` of the query: what the iterator copies whole after the columns.
    fn resource(&self, index: usize) -> Option<usize> {
        resource(self.desc, self.q.resources?, index)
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
        Column { name: name.into(), size, written: false, index, optional: false }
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
        fake_with_written(strides, &[])
    }

    /// [`fake`], with written columns of `written` strides after the read ones.
    fn fake_with_written(reads: &[u16], written: &[u16]) -> Fake {
        let strides: Vec<u16> = reads.iter().chain(written).copied().collect();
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
        f.desc[COLUMNS..COLUMNS + 2].copy_from_slice(&(reads.len() as u16).to_le_bytes());
        f.desc[WRITTEN..WRITTEN + 2].copy_from_slice(&(written.len() as u16).to_le_bytes());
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
    fn written_components_among_unnamed_ones_are_found_by_stride() {
        let written = |name: &str, size: usize, index: usize| Column { name: name.into(), size, written: true, index, optional: false };
        let q = query(vec![written("CurrentTransform", 56, 0), written("LastTransform", 72, 1), written("Teleport", 80, 2), written("TeleportCount", 16, 3)]);
        let f = fake_with_written(&[0], &[56, 72, 272, 84, 32, 80, 16, 12]);
        let view = unsafe { q.view(&*f.ctx as *const usize as usize) }.unwrap();
        // Column numbers count the read column first.
        assert_eq!((column_of(&view, 0), column_of(&view, 2), column_of(&view, 3)), (Some(1), Some(6), Some(7)));
        assert!(view.written_component(0, 2).is_some());
    }

    #[test]
    fn only_written_components_are_given_out_for_writing() {
        let q = query(vec![read("A", 40, 0), read("B", 176, 1)]);
        let f = fake(&[40, 176]);
        let view = unsafe { q.view(&*f.ctx as *const usize as usize) }.unwrap();
        assert_eq!(view.written_component(0, 0), None);
    }

    #[test]
    fn an_optional_component_without_a_column_reads_as_missing() {
        let mut visibility = read("MapMarkerVisibilityState", 24, 2);
        visibility.optional = true;
        let q = query(vec![read("MapMarker", 40, 0), read("RenderTransform", 176, 1), visibility]);
        let with = fake(&[2, 40, 24, 8, 176, 56]);
        let view = unsafe { q.view(&*with.ctx as *const usize as usize) }.unwrap();
        assert_eq!(column_of(&view, 2), Some(2));
        let without = fake(&[2, 40, 0, 8, 176, 56]);
        let view = unsafe { q.view(&*without.ctx as *const usize as usize) }.expect("the named components still read");
        assert_eq!((column_of(&view, 0), column_of(&view, 1), column_of(&view, 2)), (Some(1), Some(4), None));
    }

    #[test]
    fn every_row_is_at_its_stride() {
        let q = query(vec![read("A", 8, 0)]);
        let mut f = fake(&[8]);
        let cells: Vec<u64> = (10..13).collect();
        let entities: Vec<[u32; 4]> = (20..23).map(|id| [id, 0, 0, 0]).collect();
        f.desc[ROWS..ROWS + 8].copy_from_slice(&3u64.to_le_bytes());
        f.desc[RECORDS..RECORDS + 8].copy_from_slice(&(cells.as_ptr() as usize).to_le_bytes());
        f.desc[ENTITIES..ENTITIES + 8].copy_from_slice(&(entities.as_ptr() as usize).to_le_bytes());
        let view = unsafe { q.view(&*f.ctx as *const usize as usize) }.unwrap();
        let rows: Vec<_> = (0..4).map(|r| (view.entity(r), view.component(r, 0).map(|at| unsafe { *(at as *const u64) }))).collect();
        assert_eq!(rows, [(Some(20), Some(10)), (Some(21), Some(11)), (Some(22), Some(12)), (None, None)]);
    }

    #[test]
    fn a_field_is_read_in_its_row_and_only_inside_its_component() {
        let q = query(vec![read("A", 8, 0)]);
        let mut f = fake(&[8]);
        // Two rows, with another component's memory right after them.
        let cells: [u32; 6] = [1, 2, 3, 4, 5, 6];
        f.desc[ROWS..ROWS + 8].copy_from_slice(&2u64.to_le_bytes());
        f.desc[RECORDS..RECORDS + 8].copy_from_slice(&(cells.as_ptr() as usize).to_le_bytes());
        let view = unsafe { q.view(&*f.ctx as *const usize as usize) }.unwrap();
        assert_eq!((view.read::<u32>(0, 0, 4), view.read::<u32>(1, 0, 0), view.read::<[u32; 2]>(1, 0, 0)), (Some(2), Some(3), Some([3, 4])));
        assert_eq!((view.read::<u32>(1, 0, 8), view.read::<u32>(1, 0, 6), view.read::<[u32; 3]>(0, 0, 0)), (None, None, None), "past the component");
        assert_eq!(view.read::<u8>(0, 0, usize::MAX), None);
        assert_eq!((view.read::<u32>(2, 0, 0), view.read::<u32>(0, 1, 0)), (None, None), "no such row or component");
    }

    #[test]
    fn a_descriptor_that_is_not_there_reads_nothing() {
        let q = query(vec![read("A", 40, 0)]);
        // An address a pointer can have, with nothing mapped there.
        let ctx = Box::new(0x10_0000_0000_usize);
        assert!(unsafe { q.view(&*ctx as *const usize as usize) }.is_none());
    }

    #[test]
    fn a_column_that_is_not_there_reads_as_missing() {
        let q = query(vec![read("A", 40, 0), read("B", 176, 1)]);
        let mut f = fake(&[40, 176]);
        f.desc[RECORDS..RECORDS + 8].copy_from_slice(&0u64.to_le_bytes());
        let view = unsafe { q.view(&*f.ctx as *const usize as usize) }.unwrap();
        assert_eq!((view.component(0, 0), column_of(&view, 1)), (None, Some(1)));
    }

    #[test]
    fn a_stride_that_two_columns_share_reads_nothing() {
        let q = query(vec![read("A", 40, 0), read("B", 176, 1)]);
        let f = fake(&[2, 40, 40, 176]);
        assert!(unsafe { q.view(&*f.ctx as *const usize as usize) }.is_none());
    }
}
