//! Engine value types as they're laid out in memory (UE5, large world coordinates).

use crate::{mem, FName, Obj};

/// `FVector`: centimeters, Z up.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct FVector {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

/// `FRotator`: degrees.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct FRotator {
    pub pitch: f64,
    pub yaw: f64,
    pub roll: f64,
}

impl FRotator {
    /// The unit vector this rotation faces (`FRotator::Vector`).
    pub fn forward(self) -> FVector {
        let (sp, cp) = self.pitch.to_radians().sin_cos();
        let (sy, cy) = self.yaw.to_radians().sin_cos();
        FVector { x: cp * cy, y: cp * sy, z: sp }
    }

    /// The rotation's up vector (`FRotationMatrix(R).GetScaledAxis(EAxis::Z)`).
    pub fn up(self) -> FVector {
        let (sp, cp) = self.pitch.to_radians().sin_cos();
        let (sy, cy) = self.yaw.to_radians().sin_cos();
        let (sr, cr) = self.roll.to_radians().sin_cos();
        FVector { x: -(cr * sp * cy + sr * sy), y: cy * sr - cr * sp * sy, z: cr * cp }
    }
}

/// `TArray<T>`: data, count, capacity.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct TArray<T> {
    pub data: *const T,
    pub num: i32,
    pub max: i32,
}

impl<T> Default for TArray<T> {
    fn default() -> Self {
        Self { data: std::ptr::null(), num: 0, max: 0 }
    }
}

/// Most elements an array is believed to have. Far more than any the agent reads: a count
/// over this is something that isn't an array, or isn't one anymore.
const MAX_ELEMENTS: i32 = 1 << 20;

impl<T: Copy> TArray<T> {
    /// The elements where they are, or none if this can't be an array.
    ///
    /// # Safety
    /// The array must be live (owned by a live object, or just returned), and not change
    /// while the slice is used.
    pub unsafe fn as_slice(&self) -> &[T] {
        let bytes = || self.num as usize * std::mem::size_of::<T>();
        if self.data.is_null() || !self.data.is_aligned() || self.num <= 0 || self.num > self.max || self.num > MAX_ELEMENTS || !mem::readable(self.data as usize, bytes()) {
            return &[];
        }
        std::slice::from_raw_parts(self.data, self.num as usize)
    }

    /// A copy of the elements.
    ///
    /// # Safety
    /// As [`Self::as_slice`].
    pub unsafe fn to_vec(&self) -> Vec<T> {
        self.as_slice().to_vec()
    }
}

/// `FString`: UTF-16 with a terminating zero counted in `num`.
pub type FString = TArray<u16>;

impl FString {
    pub fn to_string_lossy(&self) -> String {
        let units = unsafe { self.as_slice() };
        let end = units.iter().position(|&u| u == 0).unwrap_or(units.len());
        String::from_utf16_lossy(&units[..end])
    }
}

/// An `FString` argument whose characters live in Rust: keep it alive for the call.
pub struct OwnedFString(Vec<u16>);

impl OwnedFString {
    pub fn new(text: &str) -> Self {
        Self(text.encode_utf16().chain(std::iter::once(0)).collect())
    }

    /// The `FString` to pass. The game must only read it.
    pub fn as_fstring(&self) -> FString {
        FString { data: self.0.as_ptr(), num: self.0.len() as i32, max: self.0.len() as i32 }
    }
}

/// `FDataTableRowHandle`: a row of a data table, by name.
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct TableRow {
    pub table: Obj,
    pub name: FName,
}

/// An entry of a table's `TMap<FName, uint8*>` of rows: its set keeps them in an array, each
/// with the two hash ids it's found by.
#[repr(C)]
#[derive(Clone, Copy)]
pub(crate) struct RowEntry {
    name: FName,
    data: usize,
    hash: [i32; 2],
}

/// Where the row `name` is among `rows`. An entry that was taken out has no name of its own,
/// so nothing it's believed to hold is followed without looking.
pub(crate) unsafe fn find_row(rows: &TArray<RowEntry>, name: FName) -> Option<usize> {
    rows.as_slice().iter().find(|e| e.name == name).map(|e| e.data).filter(|&data| mem::readable(data, 8))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_rows_are_found_by_name() {
        let name = |index| FName { index, number: 0 };
        let row = [7u64; 4];
        let entries = [(1, 0x10), (2, row.as_ptr() as usize)].map(|(i, data)| RowEntry { name: name(i), data, hash: [-1, 0] });
        let rows = TArray { data: entries.as_ptr(), num: 2, max: 2 };
        unsafe {
            assert_eq!(find_row(&rows, name(2)), Some(row.as_ptr() as usize));
            assert_eq!(find_row(&rows, name(1)), None, "nothing is mapped there");
            assert_eq!(find_row(&rows, name(3)), None);
        }
    }

    fn close(a: FVector, b: FVector) -> bool {
        (a.x - b.x).abs() < 1e-9 && (a.y - b.y).abs() < 1e-9 && (a.z - b.z).abs() < 1e-9
    }

    #[test]
    fn rotators_face_where_unreal_says() {
        assert!(close(FRotator::default().forward(), FVector { x: 1.0, y: 0.0, z: 0.0 }));
        assert!(close(FRotator { yaw: 90.0, ..Default::default() }.forward(), FVector { x: 0.0, y: 1.0, z: 0.0 }));
        assert!(close(FRotator { pitch: 90.0, ..Default::default() }.forward(), FVector { x: 0.0, y: 0.0, z: 1.0 }));
        assert!(close(FRotator::default().up(), FVector { x: 0.0, y: 0.0, z: 1.0 }));
        assert!(close(FRotator { pitch: 90.0, ..Default::default() }.up(), FVector { x: -1.0, y: 0.0, z: 0.0 }));
    }

    #[test]
    fn what_cant_be_an_array_has_no_elements() {
        let values = [1i32, 2, 3];
        let array = |data: *const i32, num, max| unsafe { TArray { data, num, max }.to_vec() };
        assert_eq!(array(values.as_ptr(), 3, 4), [1, 2, 3]);
        assert!(array(values.as_ptr(), 4, 3).is_empty());
        assert!(array(values.as_ptr(), -1, 3).is_empty());
        assert!(array(values.as_ptr(), MAX_ELEMENTS + 1, i32::MAX).is_empty());
        assert!(array(std::ptr::null(), 3, 4).is_empty());
        // Nothing is mapped there.
        assert!(array(0x10 as *const i32, 3, 4).is_empty());
    }

    #[test]
    fn strings_round_trip() {
        let owned = OwnedFString::new("Grounded");
        assert_eq!(owned.as_fstring().to_string_lossy(), "Grounded");
        assert_eq!(FString::default().to_string_lossy(), "");
    }
}
