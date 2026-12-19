//! The day and time, as the game's own HUD shows them: `Mainframe.code.GlobalData`, which the
//! host keeps up to date for everyone in the world. The weather is Enviro's
//! (`EnviroManager.Weather.targetWeatherType`), which the host's `RPC_ChangeWeather` sets
//! for everyone.

use unity_runtime::{Field, ManagedObject, Method, Runtime, Unity};

pub struct Clock {
    mainframe: Field,
    global_data: Method,
    /// The day being played, counted from 1.
    day: Method,
    hour: Method,
    minute: Method,
    weather: Option<Weather>,
}

struct Weather {
    /// `EnviroManager._instance`: its `instance` getter searches the scene when it's not set.
    manager: Field,
    module: Field,
    target: Field,
}

#[derive(Clone, Copy)]
pub struct Time {
    /// Days gone by: 0 on the first one.
    pub day: u32,
    pub hour: u8,
    pub minute: u8,
    pub weather: Option<&'static str>,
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
            weather: (|| {
                let manager = rt.class("Enviro", "EnviroManager").ok()?;
                Some(Weather {
                    manager: rt.field(manager, "_instance").ok().filter(|f| f.is_static)?,
                    module: rt.field(rt.class("Enviro", "EnviroManagerBase").ok()?, "Weather").ok()?,
                    target: rt.field(rt.class("Enviro", "EnviroWeatherModule").ok()?, "targetWeatherType").ok()?,
                })
            })(),
        })
    }

    /// Whether the weather can be read in this game version.
    pub fn has_weather(&self) -> bool {
        self.weather.is_some()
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
            weather: self.weather(rt, unity),
        })
    }

    unsafe fn weather(&self, rt: &Runtime, unity: &Unity) -> Option<&'static str> {
        let w = self.weather.as_ref()?;
        let manager: *mut ManagedObject = rt.static_value(w.manager);
        if !unity.is_alive(manager) {
            return None;
        }
        let module: *mut ManagedObject = w.module.get(manager);
        if module.is_null() {
            return None;
        }
        let target: *mut ManagedObject = w.target.get(module);
        unity.is_alive(target).then(|| unity.object_name(rt, target)).flatten().and_then(|name| weather_name(&name))
    }
}

/// What the app calls one of the game's weather types (assets named `Clear Sky`, `Cloudy 1`
/// to `Cloudy 3`, `Foggy`, `Rain`, `Snow` and `Storm`).
fn weather_name(asset: &str) -> Option<&'static str> {
    Some(match asset.trim_end_matches(|c: char| c.is_ascii_digit() || c == ' ') {
        "Clear Sky" => "Clear",
        "Cloudy" => "Cloudy",
        "Foggy" => "Fog",
        "Rain" => "Rain",
        "Snow" => "Snow",
        "Storm" => "Storm",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_weather_types() {
        assert_eq!(weather_name("Clear Sky"), Some("Clear"));
        assert_eq!(weather_name("Cloudy 2"), Some("Cloudy"));
        assert_eq!(weather_name("Foggy"), Some("Fog"));
        assert_eq!(weather_name("Storm"), Some("Storm"));
        assert_eq!(weather_name("Heat wave"), None);
    }
}
