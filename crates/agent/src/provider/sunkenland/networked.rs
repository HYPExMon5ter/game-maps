//! Fusion's own lists of networked objects: `NetworkRunner.GetAllBehaviours(Type)` gives the
//! first of each class's list, linked through `SimulationBehaviour.Next`. For what no list of
//! the game's has: searching the scene takes 50 to 100 ms, which is a visible stutter.

use unity_runtime::{Class, Field, ManagedArray, ManagedObject, Method, Runtime, Unity};

const MAX_OBJECTS: usize = 4096;

pub struct Networked {
    runner: Field,
    first: Method,
    next: Field,
}

impl Networked {
    pub fn resolve(rt: &Runtime) -> Option<Self> {
        let behaviour = rt.class("Fusion", "SimulationBehaviour").ok()?;
        let runner = rt.class("Fusion", "NetworkRunner").ok()?;
        Some(Self {
            runner: rt.field(behaviour, "Runner").ok()?,
            first: rt.method_with_params(runner, "GetAllBehaviours", &["System.Type"]).ok()?,
            next: rt.field(behaviour, "Next").ok()?,
        })
    }

    /// Every live object of `class` in the world `player` is in.
    ///
    /// # Safety
    /// Must run on the game's main thread; `player` must be null or a networked object, and
    /// `class` a `SimulationBehaviour`.
    pub unsafe fn all(&self, rt: &Runtime, unity: &Unity, player: *mut ManagedObject, class: Class) -> Vec<*mut ManagedObject> {
        if !unity.is_alive(player) {
            return Vec::new();
        }
        let runner: *mut ManagedObject = self.runner.get(player);
        if !unity.is_alive(runner) {
            return Vec::new();
        }
        let Ok(lists) = rt.invoke(&self.first, runner, &mut [rt.type_object(class).cast()]) else { return Vec::new() };
        if lists.is_null() {
            return Vec::new();
        }
        let lists = ManagedArray::of(rt, lists, MAX_OBJECTS);
        let mut found = Vec::new();
        // Destroyed ones count too, so this ends whatever the links say.
        let mut looked_at = 0;
        for i in 0..lists.len {
            let mut object = *lists.element(i).cast::<*mut ManagedObject>();
            while !object.is_null() && looked_at < MAX_OBJECTS {
                looked_at += 1;
                if unity.is_alive(object) {
                    found.push(object);
                }
                object = self.next.get(object);
            }
        }
        found
    }
}
