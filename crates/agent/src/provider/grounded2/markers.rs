//! The game's own map markers (other players' waypoints, signs players built, the
//! backpack left where someone died), the player's waypoint as a ping, and chat.

use std::collections::HashSet;
use std::sync::Arc;

use game_maps_protocol::{Marker, MarkerAppearance, MarkerKind, Vec3};
use unreal_runtime::{Args, FString, FVector, Function, Obj, Property, TArray, Unreal};

use crate::unreal::{from_proto, to_proto, UeCx};

/// `EHUDMarkerType`
const DROPPED_BACKPACK: u8 = 7;
const PLAYER_WAYPOINT: u8 = 20;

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
        16 => ("Optical disk", "disc", Locator),
        17 => ("Under attack", "sword", Locator),
        18 => ("Fragile", "fragile", Locator),
        PLAYER_WAYPOINT => ("Waypoint", "flag", Locator),
        21 => ("Power source", "zap", Locator),
        22 => ("Power receiver", "plug", Locator),
        23 => ("Base under attack", "shield-alert", Objective),
        24 => ("Resource waypoint", "pickaxe", Locator),
        25 => ("Super chip", "cpu", Locator),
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
        40 => ("Aquatic disc", "waves", Locator),
        _ => return None,
    })
}

fn flag_group(kind: u8) -> Option<&'static str> {
    match kind {
        3 => Some("MarkerBuilding"),
        34 => Some("UGCMarker"),
        _ => None,
    }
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
    variant: Option<Property>,
    color_variant: Option<Property>,
    color: Option<Property>,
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
            variant: ue.property_of(marker, "MarkerTypeVariant", "Int8").ok(),
            color_variant: ue.property_of(marker, "MarkerTypeColorVariant", "Int8").ok(),
            color: ue.property_of(marker, "Color", "Struct<Color>").ok(),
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
}

impl Markers {
    /// The game's markers worth showing on the map.
    ///
    /// # Safety
    /// Game thread only; `game_state` must be the world's `SurvivalGameState`, and
    /// `player_state` the local player's.
    pub unsafe fn read(&self, cx: &UeCx, m: &MarkerMembers, game_state: Obj, player_state: Option<Obj>, player_name: Option<&str>) -> MarkerRead {
        let ue = &cx.ue;
        let mut out = MarkerRead::default();
        let Some(manager) = ue.get_obj(game_state, &m.hud_markers) else { return out };
        let mine: Option<[u32; 4]> = player_state.zip(m.player_guid.as_ref()).map(|(s, p)| ue.get(s, p));
        let mut all: Vec<Obj> = ue.get::<TArray<Obj>>(manager, &m.replicated).to_vec();
        for array in &m.arrays {
            all.extend_from_slice(ue.get::<TArray<Obj>>(manager + array.offset, &m.array_markers).as_slice());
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
            let appearance = flag_group(kind).map(|group| MarkerAppearance {
                group: group.into(),
                variant: m.variant.as_ref().map_or(-1, |p| ue.get(marker, p)),
                color_variant: m.color_variant.as_ref().map_or(-1, |p| ue.get(marker, p)),
                color: m.color.as_ref().and_then(|p| marker_rgb(ue.get(marker, p))),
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

    /// Forgets the chat box of the last world: something else can be where it was, and the
    /// next one gets a box of its own.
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
    fn trail_variants_are_separate_from_waypoints_and_preserve_real_colors() {
        assert_eq!(flag_group(3), Some("MarkerBuilding"));
        assert_eq!(flag_group(34), Some("UGCMarker"));
        assert_eq!(flag_group(PLAYER_WAYPOINT), None);
        assert_eq!(marker_rgb([71, 69, 174, 255]), Some([174, 69, 71]));
        assert_eq!(marker_rgb([255; 4]), None);
        assert_eq!(marker_rgb([0; 4]), None);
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
