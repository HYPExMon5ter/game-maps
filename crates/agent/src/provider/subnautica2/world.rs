//! Which save is loaded, the multiplayer session around it, and the time of day and weather.

use std::sync::Arc;
use std::time::{Duration, Instant};

use game_maps_protocol::{Environment, GameWorld, MultiplayerSession, WorldKind};
use unreal_runtime::{FString, Function, Obj, Property, Unreal};

use crate::unreal::UeCx;

/// Time between searches for the save system, when the last one found nothing: a search
/// goes through the game's objects.
const SAVE_SYSTEM_RETRY: Duration = Duration::from_secs(10);
/// The same for the weather, which only the sky actor has.
const WEATHER_RETRY: Duration = Duration::from_secs(10);

/// `FGuid`
#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct Guid(pub [u32; 4]);

impl Guid {
    pub fn is_zero(&self) -> bool {
        self.0 == [0; 4]
    }

    pub fn text(&self) -> String {
        let [a, b, c, d] = self.0;
        format!("{a:08x}{b:08x}{c:08x}{d:08x}")
    }
}

/// `FHourMinute`
#[repr(C)]
#[derive(Clone, Copy)]
struct HourMinute {
    hour: i32,
    minute: i32,
}

pub struct WorldMembers {
    /// `UWESaveGameSubsystem`: holds the save that's loaded, where the world runs.
    save_system: Obj,
    /// `SaveContext.ActiveSave`, from the subsystem.
    active_save: usize,
    /// `UWESaveGame.MetaData.SaveId` and `.DisplayName`, from the save.
    save_id: usize,
    save_name: usize,
    /// `SN2GameState.GameSessionId`: the same for everyone playing together.
    session_id: Option<Property>,
    time_of_day: Option<Property>,
    get_time: Option<Arc<Function>>,
    get_day: Option<Arc<Function>>,
    weather: Option<WeatherMembers>,
}

/// `UWEWeatherSyncComponent`, on the sky actor: the weather everyone in the world has.
struct WeatherMembers {
    class: Obj,
    enabled: Arc<Function>,
    current: Arc<Function>,
    /// `UWEWeatherTypeBase.Name`.
    name: Property,
}

impl WorldMembers {
    pub fn resolve(ue: &Unreal) -> unreal_runtime::Result<Self> {
        let save_system = ue.find_struct("UWESaveGameSubsystem")?;
        let context = ue.property_of(save_system, "SaveContext", "Struct<UWESaveGameContext>")?;
        let active = ue.property_of(ue.find_struct("UWESaveGameContext")?, "ActiveSave", "Object<UWESaveGame>")?;
        let meta = ue.property_of(ue.find_struct("UWESaveGame")?, "MetaData", "Struct<UWESaveSlotMetaData>")?;
        let meta_struct = ue.find_struct("UWESaveSlotMetaData")?;
        let game_state = ue.find_struct("SN2GameState").ok();
        let time = ue.find_struct("UWETimeOfDayComponent").ok();
        Ok(Self {
            save_system,
            active_save: context.offset + active.offset,
            save_id: meta.offset + ue.property_of(meta_struct, "SaveId", "Struct<Guid>")?.offset,
            save_name: meta.offset + ue.property_of(meta_struct, "DisplayName", "Str")?.offset,
            session_id: game_state.and_then(|s| ue.property_of(s, "GameSessionId", "Str").ok()),
            time_of_day: game_state.and_then(|s| ue.property_of(s, "TimeOfDayComponent", "Object<UWETimeOfDayComponent>").ok()),
            get_time: time.and_then(|t| ue.function(t, "GetTimeOfDay").ok()),
            get_day: time.and_then(|t| ue.function(t, "GetDayNumber").ok()),
            weather: (|| {
                let class = ue.find_struct("UWEWeatherSyncComponent").ok()?;
                Some(WeatherMembers {
                    class,
                    enabled: ue.function(class, "GetIsWeatherEnabled").ok()?,
                    current: ue.function(class, "GetCurrentWeather").ok()?,
                    name: ue.property_of(ue.find_struct("UWEWeatherTypeBase").ok()?, "Name", "Name").ok()?,
                })
            })(),
        })
    }
}

/// Reads the world, remembering where the save system is.
#[derive(Default)]
pub struct World {
    save_system: Option<Obj>,
    searched: Option<Instant>,
    weather: Option<Obj>,
    weather_searched: Option<Instant>,
}

impl World {
    /// The save system's object: there's one for as long as the game runs.
    unsafe fn save_system(&mut self, cx: &UeCx, m: &WorldMembers) -> Option<Obj> {
        // Something else can be where it was, once it's gone.
        if self.save_system.is_none_or(|s| !cx.ue.alive(s) || !cx.ue.is_a(s, m.save_system)) {
            if self.searched.is_some_and(|t| t.elapsed() < SAVE_SYSTEM_RETRY) {
                return None;
            }
            self.searched = Some(Instant::now());
            self.save_system = cx.ue.find_instance_from(m.save_system, 0, usize::MAX).0;
        }
        self.save_system
    }

    /// The loaded save and the session around it. `players` is how many are in the world.
    ///
    /// # Safety
    /// Game thread only; `game_state` must be the world's game state and `context` a live
    /// object in the world.
    pub unsafe fn read(&mut self, cx: &UeCx, m: &WorldMembers, game_state: Obj, context: Obj, players: usize, player_name: Option<String>) -> (Option<GameWorld>, Option<MultiplayerSession>) {
        let ue = &cx.ue;
        let server = cx.is_server(context).unwrap_or(true);
        let standalone = cx.is_standalone(context).unwrap_or(false);
        let kind = world_kind(server, standalone, players);
        let session_id = m.session_id.as_ref().map(|p| ue.get::<FString>(game_state, p).to_string_lossy()).filter(|s| !s.is_empty());
        // The save is only loaded where the world runs. Someone who joined has the session
        // to go by, which is new every time the host starts the world.
        let save_system = if kind == WorldKind::Joined { None } else { self.save_system(cx, m) };
        let save = save_system.map(|s| std::ptr::read_unaligned((s + m.active_save) as *const Obj)).filter(|&s| s != 0 && ue.alive(s));
        let world = match save {
            Some(save) => {
                let id: Guid = std::ptr::read_unaligned((save + m.save_id) as *const Guid);
                let name = std::ptr::read_unaligned((save + m.save_name) as *const FString).to_string_lossy();
                (!id.is_zero()).then(|| GameWorld { id: id.text(), name: Some(name).filter(|n| !n.is_empty()), kind })
            }
            None if kind == WorldKind::Joined => session_id.as_ref().map(|s| GameWorld { id: format!("session:{s}"), name: None, kind }),
            None => None,
        };
        let session = match (kind, session_id) {
            (WorldKind::SinglePlayer, _) | (_, None) => None,
            (_, Some(id)) => Some(MultiplayerSession { id: format!("session:{id}"), player_name }),
        };
        (world, session)
    }

    /// The weather, in the app's words; none while it's turned off.
    unsafe fn weather(&mut self, cx: &UeCx, m: &WorldMembers) -> Option<String> {
        let w = m.weather.as_ref()?;
        if self.weather.is_none_or(|o| !cx.ue.alive(o) || !cx.ue.is_a(o, w.class)) {
            if self.weather_searched.is_some_and(|t| t.elapsed() < WEATHER_RETRY) {
                return None;
            }
            self.weather_searched = Some(Instant::now());
            self.weather = cx.ue.find_instance_from(w.class, 0, usize::MAX).0;
        }
        let component = self.weather?;
        if !cx.call_bool(component, &w.enabled)? {
            return None;
        }
        let kind: Obj = cx.call_get(component, &w.current).filter(|&k| k != 0 && cx.ue.alive(k))?;
        weather_name(&cx.ue.fname(cx.ue.get(kind, &w.name)))
    }

    /// The game's clock and weather.
    ///
    /// # Safety
    /// Game thread only; `game_state` must be the world's `SN2GameState`.
    pub unsafe fn environment(&mut self, cx: &UeCx, m: &WorldMembers, game_state: Obj) -> Option<Environment> {
        let clock = cx.ue.get_obj(game_state, m.time_of_day.as_ref()?)?;
        let time: HourMinute = cx.call_get(clock, m.get_time.as_ref()?)?;
        let day: Option<i32> = m.get_day.as_ref().and_then(|f| cx.call_get(clock, f));
        Some(Environment {
            // The game counts days from 1; the app shows one more than it's given.
            day: day.map(|d| (d - 1).max(0) as u32),
            hour: time.hour.clamp(0, 23) as u8,
            minute: time.minute.clamp(0, 59) as u8,
            season: None,
            weather: self.weather(cx, m),
            wind: None,
        })
    }
}

/// What the app calls a weather type (`/UWEWeather/WeatherTypes/DA_<Name>`). Variants of one
/// (`CloudyA`, `StormQuick`) are one weather; one that's new is worded from its name.
fn weather_name(name: &str) -> Option<String> {
    Some(match name {
        "" | "None" | "LobbyWeather" => return None,
        "Clear" | "ClearGameStart" => "Clear".into(),
        "SparseClouds" => "Partly cloudy".into(),
        "CloudyA" | "CloudyB" => "Cloudy".into(),
        "Misty" => "Light fog".into(),
        "DistantStormy" => "Distant storm".into(),
        "StormA" | "StormB" | "StormQuick" => "Storm".into(),
        other => {
            let mut words = String::new();
            for (i, c) in other.chars().enumerate() {
                if i > 0 && c.is_ascii_uppercase() {
                    words.push(' ');
                }
                words.push(if i > 0 { c.to_ascii_lowercase() } else { c });
            }
            words
        }
    })
}

fn world_kind(server: bool, standalone: bool, players: usize) -> WorldKind {
    match (server, standalone || players <= 1) {
        (false, _) => WorldKind::Joined,
        (true, true) => WorldKind::SinglePlayer,
        (true, false) => WorldKind::Hosted,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_the_weather_types() {
        assert_eq!(weather_name("CloudyB").as_deref(), Some("Cloudy"));
        assert_eq!(weather_name("StormQuick").as_deref(), Some("Storm"));
        assert_eq!(weather_name("ClearGameStart").as_deref(), Some("Clear"));
        assert_eq!(weather_name("LobbyWeather"), None);
        assert_eq!(weather_name("HeavyRain").as_deref(), Some("Heavy rain"));
    }

    #[test]
    fn tells_hosting_from_joining() {
        assert_eq!(world_kind(true, true, 1), WorldKind::SinglePlayer);
        assert_eq!(world_kind(true, false, 1), WorldKind::SinglePlayer);
        assert_eq!(world_kind(true, false, 3), WorldKind::Hosted);
        assert_eq!(world_kind(false, false, 3), WorldKind::Joined);
    }

    #[test]
    fn writes_guids_as_hex() {
        assert_eq!(Guid([1, 0xabcdef, 0, 0xffffffff]).text(), "0000000100abcdef00000000ffffffff");
        assert!(Guid::default().is_zero());
    }
}
