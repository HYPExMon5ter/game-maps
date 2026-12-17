//! The engine's object table (`GUObjectArray`): every live `UObject`, by index.
//!
//! Like the name pool, it's found by shape rather than by signature: a chunked array in
//! the executable's data whose counts agree with each other, and whose objects know their
//! own index.

use std::sync::atomic::{AtomicUsize, Ordering};

use crate::mem::{self, Image};

/// Objects per chunk (`NumElementsPerChunk`).
const CHUNK: usize = 64 * 1024;
/// `UObjectBase::InternalIndex`.
pub const OBJECT_INDEX: usize = 0xC;
/// Chunks whose place is remembered: 4 million objects, a few times what a big game has.
const KNOWN_CHUNKS: usize = 64;

pub struct Objects {
    /// Address of `FChunkedFixedUObjectArray` (`GUObjectArray.ObjObjects`).
    array: usize,
    /// Size of an `FUObjectItem`.
    stride: usize,
    /// Where an item keeps its object: first, or after a 64-bit flags and reference
    /// count (UE 5.5 and later).
    object_at: usize,
    /// Chunks found readable, by number: the engine keeps a chunk for as long as it runs,
    /// so it's checked once instead of on every look at a slot in it.
    known_chunks: [AtomicUsize; KNOWN_CHUNKS],
}

fn ceil_div(a: usize, b: usize) -> usize {
    a.div_ceil(b)
}

impl Objects {
    pub fn find(image: &Image) -> Option<Self> {
        for section in image.data_sections() {
            let mut at = section.start;
            while at + 0x20 <= section.start + section.len {
                if let Some(objects) = Self::at(at) {
                    return Some(objects);
                }
                at += 8;
            }
        }
        None
    }

    fn at(array: usize) -> Option<Self> {
        let chunks = mem::try_read::<usize>(array)?;
        let [max, num, max_chunks, num_chunks] = mem::try_read::<[i32; 4]>(array + 0x10)?;
        if num < 0x1000 || num > max || max > 0x1000_0000 || max_chunks <= 0 || num_chunks <= 0 {
            return None;
        }
        let (max, num, max_chunks, num_chunks) = (max as usize, num as usize, max_chunks as usize, num_chunks as usize);
        // Chunks may be allocated ahead of use.
        if num_chunks < ceil_div(num, CHUNK) || num_chunks > max_chunks || !(max_chunks == ceil_div(max, CHUNK) || max_chunks == max / CHUNK + 1) {
            return None;
        }
        if !mem::readable(chunks, num_chunks * 8) {
            return None;
        }
        let first = mem::try_ptr(chunks)?;
        [(24, 0), (24, 8), (16, 0), (32, 0), (32, 8)]
            .into_iter()
            .find(|&(stride, object_at)| items_know_their_index(first, stride, object_at))
            .map(|(stride, object_at)| Self { array, stride, object_at, known_chunks: [const { AtomicUsize::new(0) }; KNOWN_CHUNKS] })
    }

    /// How many slots are in use (some may be empty).
    pub fn len(&self) -> usize {
        // The table is a static in the executable's data: always there once it's been found.
        unsafe { mem::read::<i32>(self.array + 0x14) }.max(0) as usize
    }

    /// The list of chunks.
    fn chunks(&self) -> usize {
        unsafe { mem::read::<usize>(self.array) }
    }

    /// The `FUObjectItem` for slot `index`.
    fn item(&self, index: usize) -> Option<usize> {
        if index >= self.len() {
            return None;
        }
        let c = index / CHUNK;
        let known = self.known_chunks.get(c).map_or(0, |k| k.load(Ordering::Relaxed));
        let chunk = if known != 0 {
            known
        } else {
            let chunk = mem::try_read::<usize>(self.chunks() + c * 8).filter(|&chunk| chunk != 0 && mem::readable(chunk, CHUNK * self.stride))?;
            if let Some(k) = self.known_chunks.get(c) {
                k.store(chunk, Ordering::Relaxed);
            }
            chunk
        };
        Some(chunk + index % CHUNK * self.stride)
    }

    /// The object in slot `index`, if any.
    pub fn get(&self, index: usize) -> Option<usize> {
        let item = self.item(index)?;
        // In a chunk checked as a whole.
        Some(unsafe { mem::read::<usize>(item + self.object_at) }).filter(|&o| o != 0)
    }

    /// The objects in slots `from..to`, in order. For walks over many slots, on the game's
    /// thread: the table is checked a chunk at a time, where [`Self::get`] asks about the
    /// count, the chunk list, the chunk and the item again for every slot.
    pub fn range(&self, from: usize, to: usize) -> impl Iterator<Item = usize> + '_ {
        let to = to.min(self.len());
        let chunks = self.chunks();
        (from / CHUNK..ceil_div(to, CHUNK)).flat_map(move |c| {
            let first = (c * CHUNK).max(from);
            let last = ((c + 1) * CHUNK).min(to);
            let chunk = (first < last)
                .then(|| mem::try_read::<usize>(chunks + c * 8))
                .flatten()
                .filter(|&chunk| chunk != 0 && mem::readable(chunk + first % CHUNK * self.stride, (last - first) * self.stride));
            chunk.into_iter().flat_map(move |chunk| {
                // Checked as a whole just above.
                (first..last).map(move |i| unsafe { mem::read::<usize>(chunk + i % CHUNK * self.stride + self.object_at) }).filter(|&o| o != 0)
            })
        })
    }
}

/// Whether the objects in the first slots of `chunk` report those slots as their index.
fn items_know_their_index(chunk: usize, stride: usize, object_at: usize) -> bool {
    let mut seen = 0;
    for i in 0..64 {
        let Some(obj) = mem::try_read::<usize>(chunk + i * stride + object_at) else { return false };
        if obj == 0 {
            continue;
        }
        if mem::try_read::<i32>(obj + OBJECT_INDEX) != Some(i as i32) {
            return false;
        }
        seen += 1;
    }
    seen >= 32
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fake objects that know their index, in one chunk of `stride`-byte items.
    fn table(count: usize, stride: usize, object_at: usize) -> (Vec<[u8; 0x28]>, Vec<u8>, Vec<usize>, Vec<usize>) {
        let mut objects = vec![[0u8; 0x28]; count];
        for (i, o) in objects.iter_mut().enumerate() {
            o[OBJECT_INDEX..OBJECT_INDEX + 4].copy_from_slice(&(i as i32).to_le_bytes());
        }
        // A whole chunk, as the engine allocates them.
        let mut items = vec![0u8; CHUNK * stride];
        for (i, o) in objects.iter().enumerate() {
            let at = i * stride + object_at;
            items[at..at + 8].copy_from_slice(&(o.as_ptr() as usize).to_le_bytes());
        }
        let chunks = vec![items.as_ptr() as usize];
        let max = 0x20000usize;
        // Two chunks allocated, though one is in use.
        let header = vec![chunks.as_ptr() as usize, 0, max | (count << 32), (max / CHUNK + 1) | (2 << 32)];
        (objects, items, chunks, header)
    }

    #[test]
    fn finds_the_table_and_its_item_size() {
        for (stride, object_at) in [(16, 0), (24, 0), (24, 8), (32, 8)] {
            let (objects, items, chunks, header) = table(0x1200, stride, object_at);
            let found = Objects::at(header.as_ptr() as usize).expect("table");
            assert_eq!((found.stride, found.object_at), (stride, object_at));
            assert_eq!(found.len(), 0x1200);
            assert_eq!(found.get(0x11FF), Some(objects[0x11FF].as_ptr() as usize));
            assert_eq!(found.get(0x1200), None);
            drop((items, chunks));
        }
    }

    #[test]
    fn walks_a_range_of_slots_like_asking_for_each() {
        let (objects, mut items, chunks, header) = table(0x1200, 24, 8);
        // An empty slot in the middle.
        items[0x800 * 24 + 8..0x800 * 24 + 16].fill(0);
        let found = Objects::at(header.as_ptr() as usize).expect("table");
        for (from, to) in [(0, 0x1200), (0x7F0, 0x810), (0x1100, 0x5000), (0x1200, 0x1300), (0x900, 0x800)] {
            let one_by_one: Vec<usize> = (from..to).filter_map(|i| found.get(i)).collect();
            assert_eq!(found.range(from, to).collect::<Vec<_>>(), one_by_one, "slots {from:#x}..{to:#x}");
        }
        assert_eq!(found.range(0x7FF, 0x802).collect::<Vec<_>>(), [objects[0x7FF].as_ptr() as usize, objects[0x801].as_ptr() as usize]);
        drop(chunks);
    }

    #[test]
    fn rejects_counts_that_disagree() {
        let (_objects, _items, _chunks, mut header) = table(0x1200, 24, 0);
        header[3] = 7 | (1 << 32);
        assert!(Objects::at(header.as_ptr() as usize).is_none());
    }
}
