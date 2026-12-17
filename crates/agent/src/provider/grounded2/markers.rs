//! The game's own map markers (other players' waypoints, signs players built, the
//! backpack left where someone died), the player's waypoint as a ping, and chat.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use game_maps_protocol::{Marker, MarkerAppearance, MarkerKind, Palette, Vec3};
use unreal_runtime::{Args, FName, FString, FVector, Function, Obj, Property, TArray, Unreal};

use crate::unreal::{from_proto, to_proto, UeCx};

/// `EHUDMarkerType`
const RESTING_SPOT: u8 = 2;
const MARKER_BUILDING: u8 = 3;
const MISSION_OBJECTIVE: u8 = 4;
const DROPPED_BACKPACK: u8 = 7;
const OPTICAL_DISK: u8 = 16;
const PLAYER_WAYPOINT: u8 = 20;
const TURBO_DISK: u8 = 25;
const UGC_MARKER: u8 = 34;
const MOUNT_DROPPED_BACKPACK: u8 = 37;
const AQUATIC_DISK: u8 = 40;

/// Entries the game can put on its map. Other players, mounts and the local bag
/// have dedicated layers. Ignore editor previews and unknown values on new builds.
fn marker_style(kind: u8) -> Option<(&'static str, &'static str, MarkerKind)> {
    use MarkerKind::{Locator, Objective};
    Some(match kind {
        1 => ("Construction", "hammer", Locator),
        2 => ("Resting spot", "bed", Locator),
        3 => ("Trail marker", "signpost", Locator),
        4 => ("Mission objective", "target", Objective),
        5 => ("Starting point", "tent", Locator),
        8 => ("Dropped item", "box", Locator),
        9 => ("Radar signal", "radar", Locator),
        10 => ("Storage", "chest", Locator),
        11 => ("Quest item", "key", Objective),
        12 => ("Theft in progress", "alert", Locator),
        14 => ("Needs repair", "wrench", Locator),
        15 => ("Tutorial", "book", Objective),
        OPTICAL_DISK => ("Optical disk", "disc", Locator),
        17 => ("Under attack", "sword", Locator),
        18 => ("Fragile", "fragile", Locator),
        PLAYER_WAYPOINT => ("Waypoint", "flag", Locator),
        21 => ("Power source", "zap", Locator),
        22 => ("Power receiver", "plug", Locator),
        23 => ("Base under attack", "shield-alert", Objective),
        24 => ("Resource waypoint", "pickaxe", Locator),
        TURBO_DISK => ("TURBO optical disk", "disc", Locator),
        26 => ("Party member", "person", Locator),
        27 => ("Conversation", "message", Objective),
        28 => ("Defense point", "shield", Objective),
        29 => ("Wave spawn", "skull", Locator),
        30 => ("Thrown item", "move-up-right", Locator),
        32 => ("Upgrade", "gem", Locator),
        33 => ("Paint", "palette", Locator),
        34 => ("Map marker", "pin", Locator),
        35 => ("BURG.L quest", "bot", Objective),
        37 => ("Buggy backpack", "backpack", Locator),
        38 => ("Haulable", "logs", Locator),
        39 => ("Surveyed resources", "scan", Locator),
        AQUATIC_DISK => ("AQUATIC optical disk", "disc", Locator),
        _ => return None,
    })
}

/// The `EHUDMarkerType` names of the markers that have symbols on the game's map: the map
/// pack lists the symbols under them, by variant.
fn symbol_group(kind: u8) -> Option<&'static str> {
    Some(match kind {
        RESTING_SPOT => "RestingSpot",
        MARKER_BUILDING => "MarkerBuilding",
        MISSION_OBJECTIVE => "MissionObjective",
        9 => "RadarLocation",
        11 => "ObjectiveItem",
        OPTICAL_DISK => "TechChip",
        17 => "UnderAttack",
        PLAYER_WAYPOINT => "PlayerWaypoint",
        23 => "BaseUnderAttack",
        TURBO_DISK => "SuperTechChip",
        28 => "DefensePoint",
        UGC_MARKER => "UGCMarker",
        35 => "BurgleQuestFlag",
        MOUNT_DROPPED_BACKPACK => "MountDroppedBackpack",
        38 => "MarkedHaulable",
        AQUATIC_DISK => "AquaticDisc",
        _ => return None,
    })
}

/// The color of the player's SCA.B theme that the game's map draws a marker in when the
/// marker has none of its own.
fn theme_color(kind: u8) -> &'static str {
    match kind {
        RESTING_SPOT | MOUNT_DROPPED_BACKPACK => "SCABOSAccentThree",
        _ => "Augusta_MapColorMarker",
    }
}

/// The theme's colors that the SCA.B's screens are drawn in: what's highlighted, the panels,
/// and the text on them.
const PALETTE: [&str; 3] = ["SCABOSAccentThree", "Augusta_MapColorBg", "HeaderText"];

/// A color as the app takes them. One the theme doesn't have comes back black (the high
/// contrast theme leaves out most of the newer ones).
fn hex(color: Option<[u8; 3]>) -> Option<String> {
    color.filter(|c| *c != [0; 3]).map(|[r, g, b]| format!("#{r:02x}{g:02x}{b:02x}"))
}

/// An `FLinearColor` as the sRGB color it's shown as.
fn linear_rgb([r, g, b, _]: [f32; 4]) -> [u8; 3] {
    [r, g, b].map(|v| {
        let v = v.clamp(0.0, 1.0);
        let shown = if v <= 0.003_130_8 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 };
        (shown * 255.0).round() as u8
    })
}

/// Unreal stores FColor as BGRA. A transparent or untinted default leaves
/// the map palette in charge of the background.
pub(super) fn marker_rgb([b, g, r, a]: [u8; 4]) -> Option<[u8; 3]> {
    (a > 0 && [r, g, b] != [255; 3]).then_some([r, g, b])
}

type Guid = [u32; 4];

fn visible_to(mine: Option<Guid>, restricted: Guid, hidden: &[Guid]) -> bool {
    let mine = mine.filter(|g| *g != [0; 4]);
    (restricted == [0; 4] || Some(restricted) == mine)
        && (hidden.is_empty() || mine.is_some_and(|g| !hidden.contains(&g)))
}

/// Object slots looked through per tick for the chat box, which is made when the HUD is
/// (not at all in single player).
const CHAT_SEARCH_SLOTS: usize = 8 * 1024;
/// Pause between full searches that found nothing.
const CHAT_SEARCH_PAUSE: std::time::Duration = std::time::Duration::from_secs(10);
/// Time between the parts of a search: it's asked for every frame, and a part goes
/// through thousands of objects.
const CHAT_SEARCH_STEP: std::time::Duration = std::time::Duration::from_millis(50);

pub struct MarkerMembers {
    hud_markers: Property,
    replicated: Property,
    /// `HUDMarkerArray`s on the manager, each holding its markers' list.
    arrays: Vec<Property>,
    array_markers: Property,
    location: Property,
    kind: Property,
    variant: Option<Arc<Function>>,
    color_variant: Option<Arc<Function>>,
    color: Option<Arc<Function>>,
    global_color: Option<Arc<Function>>,
    name: Property,
    restricted_to: Property,
    hidden_by: Property,
    current_location: Option<Arc<Function>>,
    should_show: Option<Arc<Function>>,
    pub player_guid: Option<Property>,
    add_waypoint: Option<Arc<Function>>,
    chat_class: Option<Obj>,
    chat_open: Option<Arc<Function>>,
}

impl MarkerMembers {
    pub fn can_ping(&self) -> bool {
        self.add_waypoint.is_some()
    }

    pub fn resolve(ue: &Unreal) -> unreal_runtime::Result<Self> {
        let class = |path: &str| ue.find_struct(path);
        let manager = class("/Script/Maine.HUDMarkerManagerComponent")?;
        let marker = class("/Script/Maine.HUDMarkerData")?;
        let arrays = [
            "RegisteredActorMarkerData",
            "RegisteredLODActorMarkerData",
            "RegisteredSpecificLocationMarkerData",
            "RegisteredPlayerWaypointMarkerData",
            "RegisteredItemObjectiveMarkerData",
            "RegisteredActorTagObjectiveMarkerData",
            "RegisteredResourcesMarkerData",
        ]
        .iter()
        .filter_map(|name| ue.property_of(manager, name, "Struct<HUDMarkerArray>").ok())
        .collect();
        let chat_class = class("/Script/Maine.ChatBoxWidget").ok();
        Ok(Self {
            hud_markers: ue.property_of(class("/Script/Maine.SurvivalGameState")?, "HUDMarkerManagerComponent", "Object<HUDMarkerManagerComponent>")?,
            replicated: ue.property_of(manager, "ReplicatedMarkerList", "Array<Object<HUDMarkerData>>")?,
            arrays,
            array_markers: ue.property_of(class("/Script/Maine.HUDMarkerArray")?, "MarkerArray", "Array<Object<HUDMarkerData>>")?,
            location: ue.property_of(marker, "Location", "Struct<Vector_NetQuantize>")?,
            kind: ue.property_of(marker, "MarkerType", "Enum<EHUDMarkerType>")?,
            // The getters the game's map uses: they look through to what a marker stands for.
            variant: ue.function(marker, "GetMarkerVariant").ok(),
            color_variant: ue.function(marker, "GetMarkerColorVariant").ok(),
            color: ue.function(marker, "GetColor").ok(),
            global_color: class("/Script/Maine.UserInterfaceStatics").ok().and_then(|c| ue.function(c, "GetGlobalColorLinear").ok()),
            name: ue.property_of(marker, "DisplayName", "Str")?,
            restricted_to: ue.property_of(marker, "RestrictedToPlayer", "Struct<Guid>")?,
            hidden_by: ue.property_of(marker, "HiddenByPlayers", "Array<Struct<Guid>>")?,
            current_location: ue.function(marker, "GetLocation").ok(),
            should_show: ue.function(marker, "GetShouldShow").ok(),
            player_guid: class("/Script/Maine.SurvivalPlayerState").ok().and_then(|s| ue.property_of(s, "PlayerGuid", "Struct<Guid>").ok()),
            add_waypoint: class("/Script/Maine.SurvivalPlayerController").ok().and_then(|c| ue.function(c, "ServerAddWaypoint").ok()),
            chat_open: chat_class.and_then(|c| ue.function(c, "IsChatBoxOpen").ok()),
            chat_class,
        })
    }
}

unsafe fn global_color(cx: &UeCx, m: &MarkerMembers, context: Obj, name: FName) -> Option<[u8; 3]> {
    let mut args = Args::new(m.global_color.as_ref()?);
    args.set("WorldContextObject", context).ok()?;
    args.set("EnumName", name).ok()?;
    cx.ue.call(0, &mut args).ok()?;
    args.get::<[f32; 4]>("ReturnValue").ok().map(linear_rgb)
}

/// Reads of the markers between two of the theme's colors, which the player can change.
const THEME_READS: u32 = 4;
/// Reads between two of a marker's look: short for what a player can give another one while
/// it stands there, long for the rest, where it may still be on its way from the host.
const EDITABLE_READS: u32 = 3;
const FIXED_READS: u32 = 20;

/// How a marker is drawn, as its getters say: each is a call into the game.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Look {
    variant: i8,
    color_variant: i8,
    /// A waypoint's: its player's.
    color: Option<[u8; 3]>,
}

struct KnownLook {
    /// What the look is of. Another marker can be where one was, but not with its name.
    name: FName,
    kind: u8,
    /// In which of the reads it's asked again, so that they don't all come up in the same one.
    turn: u32,
    look: Look,
}

/// The looks of the markers there are.
#[derive(Default)]
struct Looks {
    known: HashMap<Obj, KnownLook>,
    reads: u32,
    turns: u32,
}

impl Looks {
    fn get(&mut self, marker: Obj, name: FName, kind: u8, ask: impl FnOnce() -> Look) -> Look {
        let every = if matches!(kind, MARKER_BUILDING | PLAYER_WAYPOINT | UGC_MARKER) { EDITABLE_READS } else { FIXED_READS };
        let known = self.known.get(&marker).filter(|k| k.name == name && k.kind == kind);
        if let Some(k) = known.filter(|k| self.reads.wrapping_add(k.turn) % every != 0) {
            return k.look;
        }
        let turn = known.map(|k| k.turn).unwrap_or_else(|| {
            self.turns = self.turns.wrapping_add(1);
            self.turns
        });
        let look = ask();
        self.known.insert(marker, KnownLook { name, kind, turn, look });
        look
    }

    /// Ends a read that found the markers in `there`: the others are gone.
    fn read(&mut self, there: &HashSet<Obj>) {
        self.known.retain(|marker, _| there.contains(marker));
        self.reads = self.reads.wrapping_add(1);
    }
}

/// What the game's markers say this tick.
#[derive(Default)]
pub struct MarkerRead {
    pub markers: Vec<Marker>,
    /// The local player's dropped backpack.
    pub backpack: Option<Vec3>,
}

#[derive(Default)]
pub struct Markers {
    chat: Option<Obj>,
    /// Where the search for the chat box goes on next tick.
    chat_cursor: usize,
    /// When the last full search found nothing.
    chat_pause: Option<std::time::Instant>,
    /// When part of the table was last searched.
    chat_searched: Option<std::time::Instant>,
    looks: Looks,
    /// The theme's colors asked for lately, and their names in the game's own form.
    theme: HashMap<&'static str, Option<[u8; 3]>>,
    theme_names: HashMap<&'static str, FName>,
}

impl Markers {
    /// A color of the player's current SCA.B theme, as shown.
    unsafe fn theme_color(&mut self, cx: &UeCx, m: &MarkerMembers, context: Obj, name: &'static str) -> Option<[u8; 3]> {
        if let Some(color) = self.theme.get(name) {
            return *color;
        }
        if !self.theme_names.contains_key(name) {
            self.theme_names.insert(name, cx.name(name)?);
        }
        let color = global_color(cx, m, context, self.theme_names[name]);
        self.theme.insert(name, color);
        color
    }

    /// The colors of the player's current SCA.B theme, as fresh as the markers': `context`
    /// is anything in the world.
    ///
    /// # Safety
    /// Game thread only.
    pub unsafe fn palette(&mut self, cx: &UeCx, m: &MarkerMembers, context: Obj) -> Option<Palette> {
        let [accent, surface, ink] = PALETTE.map(|name| hex(self.theme_color(cx, m, context, name)));
        Some(Palette { accent: accent?, surface, ink })
    }

    /// The game's markers worth showing on the map.
    ///
    /// # Safety
    /// Game thread only; `game_state` must be the world's `SurvivalGameState`, and
    /// `player_state` the local player's. `player_color`: the local player's on the map.
    pub unsafe fn read(&mut self, cx: &UeCx, m: &MarkerMembers, game_state: Obj, player_state: Option<Obj>, player_name: Option<&str>, player_color: Option<[u8; 3]>) -> MarkerRead {
        let ue = &cx.ue;
        let mut out = MarkerRead::default();
        let Some(manager) = ue.get_obj(game_state, &m.hud_markers) else { return out };
        let mine: Option<[u32; 4]> = player_state.zip(m.player_guid.as_ref()).map(|(s, p)| ue.get(s, p));
        let mut all: Vec<Obj> = ue.get::<TArray<Obj>>(manager, &m.replicated).to_vec();
        for array in &m.arrays {
            all.extend_from_slice(ue.get::<TArray<Obj>>(manager + array.offset, &m.array_markers).as_slice());
        }
        if self.looks.reads.is_multiple_of(THEME_READS) {
            self.theme.clear();
        }
        let mut seen = HashSet::new();
        for marker in all {
            if marker == 0 || !seen.insert(marker) || !ue.alive(marker) {
                continue;
            }
            let kind: u8 = ue.get(marker, &m.kind);
            let style = marker_style(kind);
            if style.is_none() && kind != DROPPED_BACKPACK {
                continue;
            }
            let restricted: Guid = ue.get(marker, &m.restricted_to);
            let hidden = ue.get::<TArray<Guid>>(marker, &m.hidden_by);
            if !visible_to(mine, restricted, hidden.as_slice())
                || m.should_show.as_ref().is_some_and(|f| cx.call_bool(marker, f) == Some(false))
            {
                continue;
            }
            // A marker attached to an actor can move without updating its stored position.
            let at = m.current_location.as_ref().and_then(|f| cx.call_get::<FVector>(marker, f))
                .unwrap_or_else(|| ue.get::<FVector>(marker, &m.location));
            let position = to_proto(at);
            if !position.is_finite() || (position.x == 0.0 && position.y == 0.0 && position.z == 0.0) {
                continue;
            }
            let Some((fallback, icon, marker_kind)) = style else {
                if restricted != [0; 4] && mine == Some(restricted) {
                    out.backpack = Some(position);
                }
                continue;
            };
            let name = ue.get::<FString>(marker, &m.name).to_string_lossy();
            let translate_label = kind == PLAYER_WAYPOINT || name.is_empty();
            let label = match kind {
                PLAYER_WAYPOINT if name.is_empty() => "Waypoint".to_owned(),
                PLAYER_WAYPOINT if Some(name.as_str()) == player_name => "Your waypoint".to_owned(),
                PLAYER_WAYPOINT => format!("{name}'s waypoint"),
                _ if name.is_empty() => fallback.to_owned(),
                _ => name,
            };
            let appearance = symbol_group(kind).map(|group| {
                let Look { variant, color_variant, color } = self.looks.get(marker, ue.object_name(marker), kind, || {
                    let index = |f: &Option<Arc<Function>>| f.as_ref().and_then(|f| cx.call_get::<i32>(marker, f)).and_then(|v| i8::try_from(v).ok()).unwrap_or(-1);
                    let own_color = m.color.as_ref().filter(|_| kind == PLAYER_WAYPOINT);
                    Look { variant: index(&m.variant), color_variant: index(&m.color_variant), color: own_color.and_then(|f| cx.call_get(marker, f)).and_then(marker_rgb) }
                });
                let color = match kind {
                    PLAYER_WAYPOINT => color,
                    MISSION_OBJECTIVE => player_color,
                    // One picked for it, from the map's palette.
                    _ if color_variant >= 0 => None,
                    _ => self.theme_color(cx, m, manager, theme_color(kind)),
                };
                MarkerAppearance { group: group.into(), variant, color_variant, color }
            });
            out.markers.push(Marker {
                id: format!("hud:{marker:x}"),
                kind: marker_kind,
                label: Some(label),
                translate_label,
                appearance,
                icon: Some(format!("builtin:{icon}")),
                position,
            });
        }
        self.looks.read(&seen);
        out
    }

    /// Puts the player's waypoint at `position`, which everyone in the world sees.
    ///
    /// # Safety
    /// Game thread only; `controller` must be the local player controller.
    pub unsafe fn ping(cx: &UeCx, m: &MarkerMembers, controller: Obj, position: Vec3) -> Result<(), String> {
        let f = m.add_waypoint.as_ref().ok_or("the game's waypoints weren't found")?;
        let mut args = Args::new(f);
        args.set("Location", from_proto(position)).map_err(|e| e.to_string())?;
        args.set_bool("ShouldPointToGround", true).map_err(|e| e.to_string())?;
        cx.ue.call(controller, &mut args).map_err(|e| e.to_string())
    }

    /// Forgets the chat box and the markers of the last world: something else can be where
    /// they were, and the next one gets its own.
    pub fn forget(&mut self) {
        *self = Self::default();
    }

    /// Whether the chat box is open, so typing doesn't trigger hotkeys. `alone`: the world
    /// is one player's, where there's no box to look for.
    ///
    /// # Safety
    /// Game thread only.
    pub unsafe fn chat_open(&mut self, cx: &UeCx, m: &MarkerMembers, alone: bool) -> bool {
        let (Some(class), Some(f)) = (m.chat_class, m.chat_open.as_ref()) else { return false };
        if self.chat.is_none_or(|c| !cx.ue.alive(c) || !cx.ue.is_a(c, class)) {
            self.chat = None;
            if alone {
                return false;
            }
            // Only the search for it is paced, never the question once it's found: that
            // has to be answered for the very frame a key is pressed in.
            let now = std::time::Instant::now();
            if self.chat_pause.is_some_and(|t| now - t < CHAT_SEARCH_PAUSE) || self.chat_searched.is_some_and(|t| now - t < CHAT_SEARCH_STEP) {
                return false;
            }
            self.chat_searched = Some(now);
            let (found, next) = cx.ue.find_instance_from(class, self.chat_cursor, CHAT_SEARCH_SLOTS);
            self.chat = found;
            self.chat_cursor = next;
            self.chat_pause = (found.is_none() && next == 0).then(std::time::Instant::now);
        }
        self.chat.is_some_and(|c| cx.call_bool(c, f).unwrap_or(false))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn personal_and_hidden_markers_follow_the_local_guid() {
        let me = [42; 4];
        let other = [17; 4];
        assert!(visible_to(None, [0; 4], &[]));
        assert!(visible_to(Some(me), me, &[other]));
        assert!(!visible_to(None, me, &[]));
        assert!(!visible_to(Some(other), me, &[]));
        assert!(!visible_to(Some(me), [0; 4], &[me]));
        assert!(!visible_to(Some([0; 4]), [0; 4], &[other]));
    }

    #[test]
    fn symbols_are_listed_by_marker_type_and_keep_their_colors() {
        assert_eq!(symbol_group(3), Some("MarkerBuilding"));
        assert_eq!(symbol_group(34), Some("UGCMarker"));
        assert_eq!(symbol_group(PLAYER_WAYPOINT), Some("PlayerWaypoint"));
        assert_eq!([OPTICAL_DISK, TURBO_DISK, AQUATIC_DISK].map(symbol_group), [Some("TechChip"), Some("SuperTechChip"), Some("AquaticDisc")]);
        assert_eq!(symbol_group(8), None);
        // The map's own purple for ranger outposts.
        assert_eq!(linear_rgb([0.428691, 0.205079, 0.783538, 1.0]), [0xaf, 0x7d, 0xe5]);
        assert_eq!(marker_rgb([71, 69, 174, 255]), Some([174, 69, 71]));
        assert_eq!(marker_rgb([255; 4]), None);
        assert_eq!(marker_rgb([0; 4]), None);
    }

    #[test]
    fn looks_are_asked_for_seldom_and_never_passed_on() {
        let look = |variant| Look { variant, color_variant: -1, color: None };
        let name = |number| FName { index: 7, number };
        let there: HashSet<Obj> = (1..=60).collect();
        let mut looks = Looks::default();
        // For each read, how many of 30 signs and 30 radar signals were asked.
        let asked: Vec<usize> = (0..21)
            .map(|_| {
                let mut asked = 0;
                // In the same order each time, as the game lists them.
                for marker in 1..=60 {
                    let kind = if marker <= 30 { MARKER_BUILDING } else { 9 };
                    looks.get(marker, name(marker as u32), kind, || {
                        asked += 1;
                        look(0)
                    });
                }
                looks.read(&there);
                asked
            })
            .collect();
        assert_eq!(asked[0], 60);
        // A third of the signs and a twentieth of the signals.
        assert!(asked[1..].iter().all(|&n| n == 11 || n == 12), "{asked:?}");
        assert_eq!(asked[1..].iter().sum::<usize>(), 30 * 20 / 3 + 30, "each is asked again in its time: {asked:?}");

        // A sign that's been repainted says so within the reads it may take.
        let seen = (0..EDITABLE_READS).map(|_| {
            let l = looks.get(1, name(1), MARKER_BUILDING, || look(5));
            looks.read(&there);
            l.variant
        });
        assert_eq!(seen.last(), Some(5));

        // Another marker where one was: by its name at once, and for good once it's gone.
        assert_eq!(looks.get(31, name(99), 9, || look(2)).variant, 2);
        looks.read(&HashSet::new());
        assert!(looks.known.is_empty());
    }

    #[test]
    fn real_map_markers_have_icons_and_objectives_are_distinct() {
        for kind in [2, 3, 10, 20, 24, 37, 39] {
            let (_, icon, category) = marker_style(kind).unwrap();
            assert!(!icon.is_empty());
            assert_eq!(category, MarkerKind::Locator);
        }
        for kind in [4, 11, 15, 35] {
            assert_eq!(marker_style(kind).unwrap().2, MarkerKind::Objective);
        }
        for kind in [0, 6, 7, 13, 19, 31, 36, 255] {
            assert!(marker_style(kind).is_none());
        }
    }
}
