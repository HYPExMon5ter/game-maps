//! Time, weather and wind: `GameManager.GetTimeOfDayComponent()` (`GetDayNumber()`,
//! `GetHour()`, `GetMinutes()`), `GetWeatherComponent()` (`GetWeatherStage()`,
//! `IsIndoorEnvironment()`) and `GetWindComponent()` (`m_CurrentDirection`,
//! `m_CurrentMPH`, `m_MaxWindMPH`). Each part is optional.

use game_maps_protocol::{Environment, Vec3, Wind};
use unity_runtime::{Class, Field, ManagedObject, Method, Runtime, Unity, Vector3};

use crate::provider::{to_proto, MapFrame};

struct Clock {
    instance: Method,
    hour: Method,
    minutes: Method,
    day: Option<Method>,
}

struct Weather {
    instance: Method,
    stage: Method,
    indoors: Option<Method>,
}

struct WindMembers {
    instance: Method,
    direction: Field,
    mph: Field,
    max_mph: Field,
}

pub struct EnvironmentMembers {
    clock: Option<Clock>,
    weather: Option<Weather>,
    wind: Option<WindMembers>,
}

/// What the environment is like where the player is.
pub struct Reading {
    pub environment: Option<Environment>,
    /// The game counts where the player is as indoors (a building inside a region too).
    pub indoors: bool,
}

/// A static getter on `GameManager` returning one of its components.
fn component(rt: &Runtime, game_manager: Class, name: &str) -> Option<Method> {
    rt.method(game_manager, name, 0).ok().filter(|m| m.is_static)
}

impl EnvironmentMembers {
    pub fn resolve(rt: &Runtime, game_manager: Class) -> (Self, String) {
        let clock = (|| {
            let c = rt.class("", "TimeOfDay").ok()?;
            Some(Clock {
                instance: component(rt, game_manager, "GetTimeOfDayComponent")?,
                hour: rt.method(c, "GetHour", 0).ok()?,
                minutes: rt.method(c, "GetMinutes", 0).ok()?,
                day: rt.method(c, "GetDayNumber", 0).ok(),
            })
        })();
        let weather = (|| {
            let c = rt.class("", "Weather").ok()?;
            Some(Weather {
                instance: component(rt, game_manager, "GetWeatherComponent")?,
                stage: rt.method(c, "GetWeatherStage", 0).ok()?,
                indoors: rt.method(c, "IsIndoorEnvironment", 0).ok(),
            })
        })();
        let wind = (|| {
            let c = rt.class("", "Wind").ok()?;
            Some(WindMembers {
                instance: component(rt, game_manager, "GetWindComponent")?,
                direction: rt.field_of(c, "m_CurrentDirection", "Vector3").ok()?,
                mph: rt.field_of(c, "m_CurrentMPH", "Single").ok()?,
                max_mph: rt.field_of(c, "m_MaxWindMPH", "Single").ok()?,
            })
        })();
        let note = format!(
            "Time: {}, weather: {}, indoors: {}, wind: {}",
            clock.is_some(),
            weather.is_some(),
            weather.as_ref().is_some_and(|w| w.indoors.is_some()),
            wind.is_some()
        );
        (Self { clock, weather, wind }, note)
    }

    /// `frame`: where the scene is on the map, which turns the wind with it.
    ///
    /// # Safety
    /// Main thread only.
    pub unsafe fn read(&self, rt: &Runtime, unity: &Unity, frame: MapFrame) -> Reading {
        let get = |m: &Method| -> *mut ManagedObject { rt.invoke(m, std::ptr::null_mut(), &mut []).ok().filter(|o| unity.is_alive(*o)).unwrap_or(std::ptr::null_mut()) };
        let number = |m: &Method, on: *mut ManagedObject| rt.invoke(m, on, &mut []).ok().and_then(|b| rt.unbox_integer(b));

        let weather = self.weather.as_ref().map(|w| (w, get(&w.instance))).filter(|(_, o)| !o.is_null());
        let indoors = weather.is_some_and(|(w, o)| w.indoors.as_ref().is_some_and(|m| rt.invoke(m, o, &mut []).and_then(|b| rt.unbox::<bool>(b)).unwrap_or(false)));

        let environment = self.clock.as_ref().and_then(|c| {
            let clock = get(&c.instance);
            if clock.is_null() {
                return None;
            }
            let hour = number(&c.hour, clock)?;
            let minute = number(&c.minutes, clock)?;
            // The game counts the first day as 1; the protocol counts days survived.
            let day = c.day.as_ref().and_then(|m| number(m, clock)).and_then(|d| u32::try_from(d - 1).ok());
            // Indoors there's no weather to speak of, whatever it's doing outside.
            let stage = if indoors { None } else { weather.and_then(|(w, o)| rt.enum_name(rt.invoke(&w.stage, o, &mut []).ok()?)) };
            let wind = if indoors { None } else { self.wind(rt, unity, frame) };
            Some(Environment {
                day,
                hour: hour.clamp(0, 23) as u8,
                minute: minute.clamp(0, 59) as u8,
                season: None,
                weather: stage.and_then(|s| weather_name(&s)).map(str::to_owned),
                wind,
            })
        });
        Reading { environment, indoors }
    }

    unsafe fn wind(&self, rt: &Runtime, unity: &Unity, frame: MapFrame) -> Option<Wind> {
        let w = self.wind.as_ref()?;
        let wind = rt.invoke(&w.instance, std::ptr::null_mut(), &mut []).ok().filter(|o| unity.is_alive(*o))?;
        let direction = frame.direction_to_map(to_proto(w.direction.get::<Vector3>(wind)));
        wind_on_map(direction, w.mph.get::<f32>(wind), w.max_mph.get::<f32>(wind))
    }
}

/// The wind blowing along `direction` (on the map) at `mph` out of the game's `max_mph`.
fn wind_on_map(direction: Vec3, mph: f32, max_mph: f32) -> Option<Wind> {
    if !(direction.is_finite() && mph.is_finite() && max_mph.is_finite()) || max_mph <= 0.0 {
        return None;
    }
    let degrees = if direction.x == 0.0 && direction.z == 0.0 { 0.0 } else { direction.x.atan2(direction.z).to_degrees().rem_euclid(360.0) };
    Some(Wind { degrees: degrees.round() as u16 % 360, strength: (mph / max_mph * 100.0).clamp(0.0, 100.0).round() as u8 })
}

/// What the app calls the game's `WeatherStage`.
fn weather_name(stage: &str) -> Option<&'static str> {
    Some(match stage {
        "Clear" => "Clear",
        "PartlyCloudy" => "Partly cloudy",
        "Cloudy" => "Cloudy",
        "LightFog" => "Light fog",
        "DenseFog" => "Dense fog",
        "LightSnow" => "Light snow",
        "HeavySnow" => "Heavy snow",
        "Blizzard" => "Blizzard",
        "ClearAurora" => "Aurora",
        "ToxicFog" => "Toxic fog",
        "ElectrostaticFog" => "Electrostatic fog",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wind_says_where_it_blows_to_on_the_map() {
        let east = wind_on_map(Vec3::new(1.0, 0.0, 0.0), 10.0, 40.0).unwrap();
        assert_eq!((east.degrees, east.strength), (90, 25));
        let south = wind_on_map(Vec3::new(0.0, 0.0, -2.0), 80.0, 40.0).unwrap();
        assert_eq!((south.degrees, south.strength), (180, 100));
        // A region turned on the map turns its wind too.
        let turned = MapFrame::new(-90.0, [0.0, 0.0]).direction_to_map(Vec3::new(0.0, 0.0, 1.0));
        assert_eq!(wind_on_map(turned, 0.0, 40.0).unwrap().degrees, 90);
        assert!(wind_on_map(Vec3::new(0.0, 0.0, 1.0), 5.0, 0.0).is_none());
        assert!(wind_on_map(Vec3::new(f32::NAN, 0.0, 1.0), 5.0, 40.0).is_none());
    }

    #[test]
    fn weather_stages_have_names_and_undefined_has_none() {
        assert_eq!(weather_name("LightSnow"), Some("Light snow"));
        assert_eq!(weather_name("ClearAurora"), Some("Aurora"));
        assert_eq!(weather_name("Undefined"), None);
    }
}
