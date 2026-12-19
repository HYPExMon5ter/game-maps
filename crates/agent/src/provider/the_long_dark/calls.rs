//! Calls into methods whose parameter types are only known once the game runs: the names
//! of a method's parameters come from the game's metadata, their types only from the
//! runtime. Each argument says what it is, and is checked against what the game declares
//! when the method is looked up, so a changed signature costs the feature instead of
//! handing the game a value it would misread.

use std::ffi::c_void;

use unity_runtime::{Class, ManagedObject, Method, Result, Runtime, Vector3};

/// An argument by what it holds.
#[derive(Debug, Clone, Copy)]
pub enum Arg {
    /// A `System.String` (null for none).
    Text(*mut ManagedObject),
    Flag(bool),
    Point(Vector3),
    /// Whatever the parameter's type has as nothing: null, false, 0, all zeroes. Only for
    /// types known to be one or the other.
    Nothing,
}

/// The shape of an [`Arg`], to check a method against before it's called.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Text,
    Flag,
    Point,
    Nothing,
}

impl Arg {
    fn kind(&self) -> Kind {
        match self {
            Arg::Text(_) => Kind::Text,
            Arg::Flag(_) => Kind::Flag,
            Arg::Point(_) => Kind::Point,
            Arg::Nothing => Kind::Nothing,
        }
    }
}

/// Value types that fit an argument's storage (32 bytes), by full name.
const SMALL_VALUES: &[&str] = &[
    "System.Boolean",
    "System.Byte",
    "System.Int16",
    "System.Int32",
    "System.UInt32",
    "System.Int64",
    "System.UInt64",
    "System.Single",
    "System.Double",
    "System.Guid",
    "UnityEngine.Vector2",
    "UnityEngine.Vector3",
    "UnityEngine.Vector4",
    "UnityEngine.Quaternion",
    "UnityEngine.Color",
];

/// Whether an argument of `kind` can go where the game declares `ty`.
pub fn fits(kind: Kind, ty: &str) -> bool {
    match kind {
        Kind::Text => ty == "System.String",
        Kind::Flag => ty == "System.Boolean",
        Kind::Point => ty == "UnityEngine.Vector3",
        Kind::Nothing => ty == "System.String" || SMALL_VALUES.contains(&ty),
    }
}

/// A method checked against the arguments it will be called with.
pub struct Call {
    pub method: Method,
    /// Whether each parameter is passed by reference (null for nothing).
    reference: Vec<bool>,
}

impl Call {
    /// `class`'s method `name` if its parameters take `kinds`; what it takes instead otherwise.
    pub fn checked(rt: &Runtime, class: Class, name: &str, kinds: &[Kind]) -> std::result::Result<Self, String> {
        let method = rt.method(class, name, kinds.len() as i32).map_err(|e| e.to_string())?;
        let params = rt.method_params(&method);
        if !params.iter().zip(kinds).all(|(ty, &kind)| fits(kind, ty)) {
            return Err(format!("{name}({}) takes something else", params.join(", ")));
        }
        Ok(Self { reference: params.iter().map(|t| t == "System.String").collect(), method })
    }

    /// Calls it with `args`, which have the kinds it was checked with.
    ///
    /// # Safety
    /// `instance` must be null for a static method or a live object of the method's class.
    /// Main thread only.
    pub unsafe fn call(&self, rt: &Runtime, instance: *mut ManagedObject, args: &[Arg]) -> Result<*mut ManagedObject> {
        debug_assert_eq!(args.len(), self.reference.len());
        // Every value's storage first: the pointers to it are taken once it no longer moves.
        let mut values = vec![[0u64; 4]; args.len()];
        for (slot, arg) in values.iter_mut().zip(args) {
            let at = slot.as_mut_ptr() as *mut u8;
            match *arg {
                Arg::Flag(b) => *at = u8::from(b),
                Arg::Point(p) => std::ptr::write_unaligned(at as *mut Vector3, p),
                Arg::Text(_) | Arg::Nothing => {}
            }
        }
        let mut pointers: Vec<*mut c_void> = args
            .iter()
            .zip(values.iter_mut())
            .zip(&self.reference)
            .map(|((arg, slot), &reference)| match *arg {
                Arg::Text(s) => s as *mut c_void,
                Arg::Nothing if reference => std::ptr::null_mut(),
                _ => slot.as_mut_ptr() as *mut c_void,
            })
            .collect();
        rt.invoke(&self.method, instance, &mut pointers)
    }
}

/// The kinds of `args`, for checking a method against them.
pub fn kinds(args: &[Arg]) -> Vec<Kind> {
    args.iter().map(Arg::kind).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_go_only_where_the_game_takes_them() {
        assert!(fits(Kind::Text, "System.String"));
        assert!(fits(Kind::Point, "UnityEngine.Vector3"));
        assert!(!fits(Kind::Point, "UnityEngine.Vector2"));
        assert!(!fits(Kind::Flag, "System.Int32"));
        assert!(fits(Kind::Nothing, "UnityEngine.Vector2"));
        assert!(fits(Kind::Nothing, "System.String"));
        // A class other than a string, or a struct of unknown size, gets nothing made up.
        assert!(!fits(Kind::Nothing, "MapElementSaveData"));
        assert!(!fits(Kind::Nothing, "UnityEngine.Bounds"));
        assert!(!fits(Kind::Flag, "System.Boolean&"));
    }

    #[test]
    fn kinds_follow_the_arguments() {
        let args = [Arg::Text(std::ptr::null_mut()), Arg::Flag(true), Arg::Point(Vector3::default()), Arg::Nothing];
        assert_eq!(kinds(&args), [Kind::Text, Kind::Flag, Kind::Point, Kind::Nothing]);
    }
}
