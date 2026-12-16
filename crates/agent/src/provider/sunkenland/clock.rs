//! The day and time, as the game's own HUD shows them: `Mainframe.code.GlobalData`, which the
//! host keeps up to date for everyone in the world.

use unity_runtime::{Field, ManagedObject, Method, Runtime, Unity};

pub struct Clock {
    mainframe: Field,
    global_data: Method,
    /// The day being played, counted from 1.
    day: Method,
    hour: Method,
    minute: Method,
}

#[derive(Clone, Copy)]
pub struct Time {
    /// Days gone by: 0 on the first one.
    pub day: u32,
    pub hour: u8,
    pub minute: u8,
}

impl Clock {
    pub fn resolve(rt: &Runtime) -> Option<Self> {
        let mainframe = rt.class("", "Mainframe").ok()?;
        let data = rt.class("", "GlobalData").ok()?;
        Some(Self {
            mainframe: rt.field(mainframe, "code").ok().filter(|f| f.is_static)?,
            global_data: rt.method(mainframe, "get_GlobalData", 0).ok()?,
            day: rt.method(data, "get_GameTime", 0).ok()?,
            hour: rt.method(data, "get_GlobalHour", 0).ok()?,
            minute: rt.method(data, "get_GlobalMinute", 0).ok()?,
        })
    }

    /// `None` while the world's data isn't there yet.
    ///
    /// # Safety
    /// Must run on the game's main thread.
    pub unsafe fn read(&self, rt: &Runtime, unity: &Unity) -> Option<Time> {
        let mainframe: *mut ManagedObject = rt.static_value(self.mainframe);
        if !unity.is_alive(mainframe) {
            return None;
        }
        let data = rt.invoke(&self.global_data, mainframe, &mut []).ok().filter(|&d| unity.is_alive(d))?;
        let number = |m: &Method| rt.invoke(m, data, &mut []).and_then(|b| rt.unbox::<i32>(b)).ok();
        Some(Time {
            day: number(&self.day)?.saturating_sub(1).try_into().ok()?,
            hour: number(&self.hour)?.try_into().ok()?,
            minute: number(&self.minute)?.try_into().ok()?,
        })
    }
}
