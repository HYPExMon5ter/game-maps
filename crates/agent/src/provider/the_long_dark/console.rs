//! The Console add-on: things done in the game the way its own developer console does them.
//!
//! The game registers every console command when it starts (`GameManager.Start` calls
//! `ConsoleManager.Initialize`, which calls `RegisterCommands`), whether or not the console's
//! window is there: only that window is missing from the released game, and the Developer
//! Console mod is what puts it back. So a command runs as a line of text through
//! `uConsole.RunCommandSilent(line)`, once `uConsole.CommandAlreadyRegistered(name)` says the
//! game has it. (Not `CommandIsRegistered`: it also says no when another command starts with
//! the name, `gear_add` because of `gear_add_type`.) The game's own handlers do the work: the
//! item's condition, a skill's points, a bar kept within what's allowed. Only the lines this
//! module writes have to match the game, and a command the game drops is no longer offered
//! rather than misused.
//!
//! What a command says goes to `uConsoleLog` (`GetNumLines()`, `GetLine(index)`), read back
//! after it. Bars are read with the console's own `get_<bar>` commands. Skills are read from
//! `GameManager.GetSkillsManager()`: `GetSkill(SkillType)`,
//! `Skill.GetCurrentTierNumber()` and `Skill.m_TierPoints` (one per level).
//!
//! Nothing here runs unless the app asks, and nothing per frame. Running a command marks
//! nothing in the save: `PlayerManager.OnPlayerCheat`, which would set the saved
//! `m_CheatsUsed`, isn't called anywhere in the game (checked in its code, build 2026-12).

use std::ffi::c_void;

use game_maps_protocol::{ConsoleAction, ConsoleOffers, ConsoleSkill, ConsoleStat, ConsoleStatValue, ConsoleStatus};
use unity_runtime::{read_string, read_value_array, Class, Field, ManagedObject, Method, Runtime};

use super::calls::{kinds, Arg, Call};

/// Skills: their id, the `SkillType` they are and the console command that sets one's level.
const SKILLS: &[(&str, &str, &str)] = &[
    ("archery", "Archery", "skill_archery_level"),
    ("carcass_harvesting", "CarcassHarvesting", "skill_carcassharvesting_level"),
    ("cooking", "Cooking", "skill_cooking_level"),
    ("fire_starting", "Firestarting", "skill_firestarting_level"),
    ("gunsmithing", "Gunsmithing", "skill_gunsmithing_level"),
    ("ice_fishing", "IceFishing", "skill_icefishing_level"),
    ("mending", "ClothingRepair", "skill_clothingrepair_level"),
    ("revolver", "Revolver", "skill_revolver_level"),
    ("rifle", "Rifle", "skill_rifle_level"),
    ("shotgun", "Shotgun", "skill_shotgun_level"),
    ("tool_repair", "ToolRepair", "skill_toolrepair_level"),
];

/// Bars: what sets one (0 to 100, how full it is) and what reads it.
const STATS: &[(ConsoleStat, &str, &str)] = &[
    (ConsoleStat::Condition, "set_condition", "get_condition"),
    (ConsoleStat::Hunger, "set_hunger", "get_hunger"),
    (ConsoleStat::Thirst, "set_thirst", "get_thirst"),
    (ConsoleStat::Fatigue, "set_fatigue", "get_fatigue"),
    (ConsoleStat::Cold, "set_cold", "get_cold"),
];

/// Afflictions and the command that cures each. Giving one isn't offered.
const CURES: &[(&str, &str)] = &[
    ("blood_loss", "blood_loss_cure"),
    ("broken_rib", "brokenrib_cure"),
    ("burns", "burns_cure"),
    ("electric_burns", "burns_electric_cure"),
    ("cabin_fever", "cabinfever_cure"),
    ("dysentery", "dysentery_cure"),
    ("food_poisoning", "food_poison_cure"),
    ("frostbite", "frostbite_cure"),
    ("hypothermia", "hypothermia_cure"),
    ("infection", "infection_cure"),
    ("infection_risk", "infection_risk_cure"),
    ("intestinal_parasites", "parasites_cure"),
    ("severe_lacerations", "severe_lacerations_cure"),
    ("sprained_ankle", "sprain_ankle_cure"),
    ("sprained_wrist", "sprain_wrist_cure"),
    ("chemical_poisoning", "chemhazard_cure_all"),
    // Misery mode's.
    ("broken_body", "brokenbody_cure"),
    ("diminished_state", "diminished_state_cure"),
    ("poor_circulation", "poorcirculation_cure"),
    ("sour_stomach", "sourstomach_cure"),
    ("unsettled_sleep", "unsettledsleep_cure"),
    ("weak_constitution", "weakconstitution_cure"),
    ("weak_joints", "weakjoints_cure"),
];
const CURE_ALL: &str = "afflictions_cure";

/// The weathers `set_weather` takes (`UniStormWeatherSystem.WeatherNameToEnum`). Toxic fog
/// and electrostatic fog belong to Tales from the Far Territory's places and aren't offered.
const WEATHERS: &[&str] = &["clear", "partly_cloudy", "cloudy", "light_fog", "dense_fog", "light_snow", "heavy_snow", "blizzard", "clear_aurora"];
const SET_WEATHER: &str = "set_weather";

/// Animals and the command that brings one in, at the game's own distance in front of the
/// player. The story's and challenges' animals (`spawn_bear_challenge`, `spawn_bear_old`)
/// aren't offered.
const ANIMALS: &[(&str, &str)] = &[
    ("wolf", "spawn_wolf"),
    ("timberwolf", "spawn_grey_wolf"),
    ("starving_wolf", "spawn_wolf_starving"),
    ("aurora_wolf", "spawn_aurorawolf"),
    ("aurora_timberwolf", "spawn_grey_wolf_aurora"),
    ("bear", "spawn_bear"),
    ("aurora_bear", "spawn_aurorabear"),
    ("cougar", "spawn_cougar"),
    ("aurora_cougar", "spawn_auroracougar"),
    ("moose", "spawn_moose"),
    ("stag", "spawn_stag"),
    ("doe", "spawn_doe"),
    ("rabbit", "spawn_rabbit"),
    ("ptarmigan", "spawn_ptarmigan"),
];

const ADD_ITEM: &str = "gear_add";
const SET_TIME: &str = "set_time";
const REVEAL_MAP: &str = "map_reveal";

/// The most of one item added at once: each one that doesn't stack is an object of its own.
pub const MAX_ITEMS: u32 = 100;

/// What a command said is read back up to this many lines.
const MAX_SAID: usize = 8;

/// `uConsoleLog`.
struct Log {
    count: Method,
    line: Method,
}

/// `SkillsManager` and `Skill`.
struct Skills {
    manager: Method,
    get: Method,
    tier: Method,
    tiers: Field,
    /// Each skill's `SkillType`, for those the game declares.
    types: Vec<(&'static str, i32)>,
}

pub struct Console {
    run: Call,
    registered: Call,
    log: Option<Log>,
    skills: Option<Skills>,
    /// `ConsoleManager.m_SearchStringToGearNames`: the items `gear_add` knows, by their
    /// lowercase name. It says nothing about one it doesn't, so that's checked first.
    gear_names: Option<Field>,
    /// Worked out on first use: the commands are registered once the game has started.
    offers: Option<ConsoleOffers>,
}

impl Console {
    pub fn resolve(rt: &Runtime, game_manager: Class) -> Result<Self, String> {
        let console = rt.class("", "uConsole").map_err(|e| e.to_string())?;
        let text = kinds(&[Arg::Text(std::ptr::null_mut())]);
        let run = Call::checked(rt, console, "RunCommandSilent", &text)?;
        let registered = Call::checked(rt, console, "CommandAlreadyRegistered", &text)?;
        if !run.method.is_static || !registered.method.is_static {
            return Err("uConsole's commands aren't static".into());
        }
        let log = (|| {
            let class = rt.class("", "uConsoleLog").ok()?;
            Some(Log {
                count: rt.method_with_params(class, "GetNumLines", &[]).ok().filter(|m| m.is_static)?,
                line: rt.method_with_params(class, "GetLine", &["System.Int32"]).ok().filter(|m| m.is_static)?,
            })
        })();
        let skills = (|| {
            let manager = rt.class("", "SkillsManager").ok()?;
            let skill = rt.class("", "Skill").ok()?;
            let skill_type = rt.class("", "SkillType").ok()?;
            // Each constant of the enum, read as the number it stands for.
            let types = SKILLS
                .iter()
                .filter_map(|&(id, name, _)| {
                    let field = rt.field(skill_type, name).ok().filter(|f| f.is_static)?;
                    Some((id, unsafe { rt.static_value::<i32>(field) }))
                })
                .collect();
            Some(Skills {
                manager: rt.method(game_manager, "GetSkillsManager", 0).ok().filter(|m| m.is_static)?,
                get: rt.method_with_params(manager, "GetSkill", &["SkillType"]).ok()?,
                tier: rt.method_with_params(skill, "GetCurrentTierNumber", &[]).ok()?,
                tiers: rt.field_of(skill, "m_TierPoints", "Int32[]").ok()?,
                types,
            })
        })();
        let gear_names = rt
            .class("", "ConsoleManager")
            .and_then(|c| rt.field_of(c, "m_SearchStringToGearNames", "Dictionary"))
            .ok()
            .filter(|f| f.is_static);
        Ok(Self { run, registered, log, skills, gear_names, offers: None })
    }

    pub fn describe(&self) -> String {
        format!("log={} skills={} items={}", self.log.is_some(), self.skills.as_ref().map_or(0, |s| s.types.len()), self.gear_names.is_some())
    }

    /// Whether the game has the console command `name`.
    unsafe fn has(&self, rt: &Runtime, name: &str) -> bool {
        let name = rt.new_string(name);
        self.registered.call(rt, std::ptr::null_mut(), &[Arg::Text(name)]).and_then(|b| rt.unbox::<bool>(b)).unwrap_or(false)
    }

    /// Whether `gear_add` knows the item, if that can be told.
    unsafe fn knows_item(&self, rt: &Runtime, item: &str) -> Option<bool> {
        let names = rt.static_value::<*mut ManagedObject>(self.gear_names?);
        let class = rt.class_of(names)?;
        let contains = rt.method_with_params(class, "ContainsKey", &["System.String"]).ok()?;
        let key = rt.new_string(&item.to_lowercase());
        let mut args = [key as *mut c_void];
        rt.invoke(&contains, names, &mut args).and_then(|b| rt.unbox::<bool>(b)).ok()
    }

    /// Runs one console line; what the command returned, if anything.
    unsafe fn run(&self, rt: &Runtime, line: &str) -> Result<*mut ManagedObject, String> {
        let text = rt.new_string(line);
        self.run.call(rt, std::ptr::null_mut(), &[Arg::Text(text)]).map_err(|e| format!("the game failed to run it ({e})"))
    }

    unsafe fn log_lines(&self, rt: &Runtime) -> Option<i32> {
        let log = self.log.as_ref()?;
        rt.invoke(&log.count, std::ptr::null_mut(), &mut []).and_then(|b| rt.unbox::<i32>(b)).ok()
    }

    /// The console's lines from `from` on (at most the last few).
    unsafe fn said_since(&self, rt: &Runtime, from: Option<i32>) -> Vec<String> {
        let (Some(log), Some(from), Some(to)) = (self.log.as_ref(), from, self.log_lines(rt)) else { return Vec::new() };
        // A full log drops its first lines: then what's new can't be told apart.
        (from.max(to - MAX_SAID as i32)..to)
            .filter_map(|mut i| {
                let mut args = [&mut i as *mut i32 as *mut c_void];
                read_string(rt.invoke(&log.line, std::ptr::null_mut(), &mut args).ok()?)
            })
            .map(|l| l.trim().to_owned())
            .filter(|l| !l.is_empty())
            .collect()
    }

    /// What the game has of what this module can do.
    unsafe fn offers(&mut self, rt: &Runtime) -> ConsoleOffers {
        if let Some(offers) = &self.offers {
            return offers.clone();
        }
        let has = |name: &str| self.has(rt, name);
        let skill_level = |id: &str| self.skills.as_ref().is_some_and(|s| s.types.iter().any(|(t, _)| *t == id));
        let offers = ConsoleOffers {
            items: has(ADD_ITEM),
            skills: SKILLS.iter().filter(|(id, _, command)| skill_level(id) && has(command)).map(|(id, ..)| (*id).to_owned()).collect(),
            stats: STATS.iter().filter(|(_, set, _)| has(set)).map(|(stat, ..)| *stat).collect(),
            cures: CURES.iter().filter(|(_, command)| has(command)).map(|(id, _)| (*id).to_owned()).collect(),
            cure_all: has(CURE_ALL),
            time: has(SET_TIME),
            weathers: if has(SET_WEATHER) { WEATHERS.iter().map(|w| (*w).to_owned()).collect() } else { Vec::new() },
            animals: ANIMALS.iter().filter(|(_, command)| has(command)).map(|(id, _)| (*id).to_owned()).collect(),
            reveal_map: has(REVEAL_MAP),
        };
        // None registered yet: the game hasn't started. Asked again next time.
        if offers != ConsoleOffers::default() {
            self.offers = Some(offers.clone());
        }
        offers
    }

    /// The player's bars, as the console reads them.
    unsafe fn stats(&self, rt: &Runtime, offers: &ConsoleOffers) -> Vec<ConsoleStatValue> {
        STATS
            .iter()
            .filter(|(stat, ..)| offers.stats.contains(stat))
            .filter_map(|&(stat, _, get)| {
                let value = self.run(rt, get).ok().filter(|b| !b.is_null()).and_then(|b| rt.unbox::<f32>(b).ok())?;
                value.is_finite().then_some(ConsoleStatValue { stat, percent: value.clamp(0.0, 100.0) })
            })
            .collect()
    }

    /// Each skill's level.
    unsafe fn skills(&self, rt: &Runtime, offers: &ConsoleOffers) -> Vec<ConsoleSkill> {
        let Some(s) = self.skills.as_ref() else { return Vec::new() };
        let Some(manager) = rt.invoke(&s.manager, std::ptr::null_mut(), &mut []).ok().filter(|m| !m.is_null()) else { return Vec::new() };
        s.types
            .iter()
            .filter(|(id, _)| offers.skills.iter().any(|o| o == id))
            .filter_map(|&(id, mut ty)| {
                let mut args = [&mut ty as *mut i32 as *mut c_void];
                let skill = rt.invoke(&s.get, manager, &mut args).ok().filter(|k| !k.is_null())?;
                let tier = rt.invoke(&s.tier, skill, &mut []).and_then(|b| rt.unbox::<i32>(b)).ok()?;
                let levels = read_value_array::<i32>(s.tiers.get(skill), 32).len();
                Some(ConsoleSkill { skill: id.to_owned(), level: u8::try_from(tier + 1).ok()?, max: u8::try_from(levels).ok()? })
            })
            .collect()
    }

    /// Does `action` (nothing for `Status`) and reads how the player is after it, if
    /// `player` (there's one to read). The caller has checked that the player is in the
    /// game, alive and not on the move for anything but `Status`.
    ///
    /// # Safety
    /// Main thread only.
    pub unsafe fn act(&mut self, rt: &Runtime, action: &ConsoleAction, player: bool) -> Result<ConsoleStatus, String> {
        let mut offers = self.offers(rt);
        if player {
            // The game has commands for skills it doesn't keep (`skill_shotgun_level`): only
            // the ones the player has are offered.
            let held = self.skills(rt, &offers);
            offers.skills.retain(|id| held.iter().any(|s| s.skill == *id));
        }
        if let ConsoleAction::AddItem { item, .. } = action {
            if self.knows_item(rt, item) == Some(false) {
                return Err(format!("the game has no item {item}"));
            }
        }
        let said_from = self.log_lines(rt);
        if let Some((line, times)) = command(action, &offers)? {
            for _ in 0..times {
                self.run(rt, &line)?;
            }
        }
        let said = self.said_since(rt, said_from);
        if !player {
            return Ok(ConsoleStatus { said, offers, ..Default::default() });
        }
        Ok(ConsoleStatus { said, stats: self.stats(rt, &offers), skills: self.skills(rt, &offers), offers })
    }
}

/// The console line for `action`, checked against what the game offers, and how many times to
/// run it. `None` for `Status`.
fn command(action: &ConsoleAction, offers: &ConsoleOffers) -> Result<Option<(String, u32)>, String> {
    let unavailable = || Err::<Option<(String, u32)>, String>("the game doesn't have that".into());
    let offered = |list: &[String], id: &str| list.iter().any(|o| o == id);
    Ok(Some((match action {
        ConsoleAction::Status => return Ok(None),
        ConsoleAction::AddItem { item, count, condition } => {
            if !offers.items {
                return unavailable();
            }
            // One word of the game's own: the console splits a line at spaces.
            if item.is_empty() || item.len() > 64 || !item.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
                return Err("that isn't an item".into());
            }
            if !(1..=MAX_ITEMS).contains(count) {
                return Err(format!("from 1 to {MAX_ITEMS} at a time"));
            }
            // One at a time: the game's count only fills a stack (sticks, cartridges), and
            // anything else would come as one.
            let line = match condition {
                Some(c) => format!("{ADD_ITEM} {item} 1 {}", (*c).min(100)),
                None => format!("{ADD_ITEM} {item} 1"),
            };
            return Ok(Some((line, *count)));
        }
        ConsoleAction::SetSkill { skill, level } => {
            let Some((_, _, command)) = SKILLS.iter().find(|(id, ..)| id == skill).filter(|_| offered(&offers.skills, skill)) else { return unavailable() };
            if !(1..=5).contains(level) {
                return Err("levels go from 1 to 5".into());
            }
            format!("{command} {level}")
        }
        ConsoleAction::SetStat { stat, percent } => {
            let Some((_, set, _)) = STATS.iter().find(|(s, ..)| s == stat).filter(|_| offers.stats.contains(stat)) else { return unavailable() };
            if !percent.is_finite() {
                return Err("that isn't a number".into());
            }
            format!("{set} {:.1}", percent.clamp(0.0, 100.0))
        }
        ConsoleAction::Cure { affliction: None } if offers.cure_all => CURE_ALL.to_owned(),
        ConsoleAction::Cure { affliction: None } => return unavailable(),
        ConsoleAction::Cure { affliction: Some(id) } => {
            let Some((_, command)) = CURES.iter().find(|(c, _)| c == id).filter(|_| offered(&offers.cures, id)) else { return unavailable() };
            (*command).to_owned()
        }
        ConsoleAction::SetTime { hour } if offers.time => {
            if *hour > 23 {
                return Err("hours go from 0 to 23".into());
            }
            format!("{SET_TIME} {hour}")
        }
        ConsoleAction::SetTime { .. } => return unavailable(),
        ConsoleAction::SetWeather { weather } => {
            if !offered(&offers.weathers, weather) {
                return unavailable();
            }
            format!("{SET_WEATHER} {weather}")
        }
        ConsoleAction::Spawn { animal } => {
            let Some((_, command)) = ANIMALS.iter().find(|(a, _)| a == animal).filter(|_| offered(&offers.animals, animal)) else { return unavailable() };
            (*command).to_owned()
        }
        ConsoleAction::RevealMap if offers.reveal_map => REVEAL_MAP.to_owned(),
        ConsoleAction::RevealMap => return unavailable(),
    }, 1)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn everything() -> ConsoleOffers {
        ConsoleOffers {
            items: true,
            skills: SKILLS.iter().map(|(id, ..)| (*id).to_owned()).collect(),
            stats: STATS.iter().map(|(s, ..)| *s).collect(),
            cures: CURES.iter().map(|(id, _)| (*id).to_owned()).collect(),
            cure_all: true,
            time: true,
            weathers: WEATHERS.iter().map(|w| (*w).to_owned()).collect(),
            animals: ANIMALS.iter().map(|(id, _)| (*id).to_owned()).collect(),
            reveal_map: true,
        }
    }

    fn line(action: ConsoleAction) -> Result<Option<String>, String> {
        command(&action, &everything()).map(|c| c.map(|(line, _)| line))
    }

    #[test]
    fn actions_become_the_games_console_lines() {
        assert_eq!(line(ConsoleAction::Status), Ok(None));
        let two = ConsoleAction::AddItem { item: "GEAR_Hatchet".into(), count: 2, condition: Some(40) };
        assert_eq!(command(&two, &everything()), Ok(Some(("gear_add GEAR_Hatchet 1 40".into(), 2))));
        assert_eq!(command(&ConsoleAction::RevealMap, &everything()), Ok(Some(("map_reveal".into(), 1))));
        assert_eq!(line(ConsoleAction::AddItem { item: "GEAR_Hatchet".into(), count: 1, condition: None }).unwrap().unwrap(), "gear_add GEAR_Hatchet 1");
        assert_eq!(line(ConsoleAction::SetSkill { skill: "mending".into(), level: 3 }).unwrap().unwrap(), "skill_clothingrepair_level 3");
        assert_eq!(line(ConsoleAction::SetStat { stat: ConsoleStat::Cold, percent: 150.0 }).unwrap().unwrap(), "set_cold 100.0");
        assert_eq!(line(ConsoleAction::Cure { affliction: None }).unwrap().unwrap(), "afflictions_cure");
        assert_eq!(line(ConsoleAction::Cure { affliction: Some("sprained_ankle".into()) }).unwrap().unwrap(), "sprain_ankle_cure");
        assert_eq!(line(ConsoleAction::SetTime { hour: 7 }).unwrap().unwrap(), "set_time 7");
        assert_eq!(line(ConsoleAction::SetWeather { weather: "blizzard".into() }).unwrap().unwrap(), "set_weather blizzard");
        assert_eq!(line(ConsoleAction::Spawn { animal: "timberwolf".into() }).unwrap().unwrap(), "spawn_grey_wolf");
        assert_eq!(line(ConsoleAction::RevealMap).unwrap().unwrap(), "map_reveal");
    }

    #[test]
    fn nothing_else_reaches_the_console() {
        // A space or anything but a name would be another argument, or another command.
        for item in ["GEAR_Hatchet 5", "GEAR_Hatchet;god", "", "GEAR_Ä"] {
            assert!(line(ConsoleAction::AddItem { item: item.into(), count: 1, condition: None }).is_err(), "{item}");
        }
        assert!(line(ConsoleAction::AddItem { item: "GEAR_Hatchet".into(), count: 0, condition: None }).is_err());
        assert!(line(ConsoleAction::AddItem { item: "GEAR_Hatchet".into(), count: MAX_ITEMS + 1, condition: None }).is_err());
        assert!(line(ConsoleAction::SetSkill { skill: "archery".into(), level: 6 }).is_err());
        assert!(line(ConsoleAction::SetSkill { skill: "juggling".into(), level: 2 }).is_err());
        assert!(line(ConsoleAction::SetStat { stat: ConsoleStat::Hunger, percent: f32::NAN }).is_err());
        assert!(line(ConsoleAction::SetTime { hour: 24 }).is_err());
        assert!(line(ConsoleAction::SetWeather { weather: "toxic_fog".into() }).is_err());
        assert!(line(ConsoleAction::Spawn { animal: "bear_challenge".into() }).is_err());
        assert!(line(ConsoleAction::Cure { affliction: Some("god".into()) }).is_err());
    }

    #[test]
    fn only_what_the_game_has_is_done() {
        let offers = ConsoleOffers { skills: vec!["archery".into()], ..Default::default() };
        assert!(command(&ConsoleAction::SetSkill { skill: "archery".into(), level: 2 }, &offers).is_ok());
        assert!(command(&ConsoleAction::SetSkill { skill: "tool_repair".into(), level: 2 }, &offers).is_err());
        assert!(command(&ConsoleAction::AddItem { item: "GEAR_Hatchet".into(), count: 1, condition: None }, &offers).is_err());
        assert!(command(&ConsoleAction::Cure { affliction: None }, &offers).is_err());
        assert!(command(&ConsoleAction::RevealMap, &offers).is_err());
    }
}
