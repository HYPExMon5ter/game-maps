//! The game's signals: what its HUD and PDA list as beacons, bases, vehicles, the
//! lifepod, other players' pings and the black box left where someone died. The game
//! keeps them all in one list of "pings" on the game state, which every player has.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use game_maps_protocol::{Marker, MarkerKind, Vec3};
use unreal_runtime::{Args, FName, FVector, Function, Obj, Property, TArray, Type, Unreal};

use super::world::Guid;
use crate::unreal::{from_proto, to_proto, UeCx};

/// The kind of ping a player makes by pointing at something (`UWEPingData.IdentifierTag`).
const PLAYER_PING: &str = "Ping.Player";
/// The black box with a dead player's things.
const DEATH_PING: &str = "Ping.PlayerDeath";
/// Kinds that are only on screen for a moment, as the answer to a scan.
const PASSING_PINGS: &[&str] = &["Ping.EchoLocation", "Ping.Fauna", "Ping.Flora", "Ping.Resource", "Ping.ResourceFinder", "Ping.FindTechSites", "Ping.Hold", "Ping.Alert"];
/// How long a ping from the app stays in the game, seconds.
const PING_SECONDS: f32 = 30.0;
/// Names kept before those of signals that are gone are forgotten.
const MAX_NAMES: usize = 512;
/// More signals than a world has: a broken count never runs away.
const MAX_PINGS: usize = 8192;

pub struct SignalMembers {
    /// `SN2GameState.PingSystemComponent`
    ping_system: Property,
    /// `UWEPingSystemComponent.ActivePings`, and the size of one.
    active: Property,
    ping_size: usize,
    id: Property,
    location: Property,
    name: Property,
    data: Property,
    owner: Option<Property>,
    /// `UWEPingData.IdentifierTag`: what kind of ping it is.
    tag: Property,
    hidden_for: Option<Arc<Function>>,
    /// `SN2PlayerController.PingSystemCommandComponent`: how a player asks for a ping.
    command: Option<Property>,
    add_player_ping: Option<Arc<Function>>,
    data_by_type: Option<Arc<Function>>,
}

impl SignalMembers {
    pub fn resolve(ue: &Unreal) -> unreal_runtime::Result<Self> {
        let system = ue.find_struct("UWEPingSystemComponent")?;
        let ping = ue.find_struct("UWEPing")?;
        Ok(Self {
            ping_system: ue.property_of(ue.find_struct("SN2GameState")?, "PingSystemComponent", "Object<UWEPingSystemComponent>")?,
            active: ue.property_of(system, "ActivePings", "Array<Struct<UWEPing>>")?,
            ping_size: unsafe { ue.struct_size(ping) },
            id: ue.property_of(ping, "UniqueID", "Struct<Guid>")?,
            location: ue.property_of(ping, "Location", "Struct<Vector>")?,
            name: ue.property_of(ping, "DisplayName", "Text")?,
            data: ue.property_of(ping, "PingData", "Object<UWEPingData>")?,
            owner: ue.property_of(ping, "Owner", "Object<Actor>").ok(),
            tag: ue.property_of(ue.find_struct("UWEPingData")?, "IdentifierTag", "Struct<GameplayTag>")?,
            hidden_for: ue.function(system, "IsPingHiddenForPlayer").ok(),
            command: ue.find_struct("SN2PlayerController").ok().and_then(|c| ue.property_of(c, "PingSystemCommandComponent", "Object<UWEPingSystemCommandComponent>").ok()),
            add_player_ping: ue.find_struct("UWEPingSystemCommandComponent").ok().and_then(|c| ue.function(c, "ServerAddPlayerPing").ok()),
            data_by_type: ue.find_struct("UWEPingSystemStatics").ok().and_then(|c| ue.function(c, "GetPingDataByType").ok()),
        })
    }

    pub fn can_ping(&self) -> bool {
        self.command.is_some() && self.add_player_ping.is_some() && self.data_by_type.is_some()
    }
}

/// What the game's signals say this tick.
#[derive(Default)]
pub struct SignalRead {
    pub markers: Vec<Marker>,
    /// The black box with the local player's things.
    pub black_box: Option<Vec3>,
}

#[derive(Default)]
pub struct Signals {
    /// Each signal's name and the text it was read from, by its id: reading one makes the
    /// game allocate a string, so it's done once per name.
    names: HashMap<Guid, (usize, String)>,
    /// Each kind of ping, by its data asset: the kind's tag, and the asset's name, which
    /// the map pack has the kind's icon under.
    kinds: HashMap<Obj, (String, String)>,
    /// An empty text, for pings made from the app.
    no_name: Option<Vec<u8>>,
}

impl Signals {
    /// Forgets what was read in the last world: its objects are gone.
    pub fn forget(&mut self) {
        self.names.clear();
        self.kinds.clear();
    }

    /// The signals the player hasn't hidden, as map markers. `mine` are the local player's
    /// own actors (state, character, vehicle), to tell their black box from a friend's.
    ///
    /// # Safety
    /// Game thread only; `game_state` must be the world's `SN2GameState`.
    pub unsafe fn read(&mut self, cx: &UeCx, m: &SignalMembers, game_state: Obj, player_state: Option<Obj>, mine: &[Obj]) -> SignalRead {
        let ue = &cx.ue;
        let mut out = SignalRead::default();
        let Some(system) = ue.get_obj(game_state, &m.ping_system) else { return out };
        let pings: TArray<u8> = ue.get(system, &m.active);
        if pings.data.is_null() || pings.num <= 0 || pings.num > pings.max {
            return out;
        }
        let count = (pings.num as usize).min(MAX_PINGS);
        let at = |i: usize| pings.data as usize + i * m.ping_size;
        if self.names.len() > MAX_NAMES.max(2 * count) {
            let active: HashSet<Guid> = (0..count).map(|i| ue.get(at(i), &m.id)).collect();
            self.names.retain(|id, _| active.contains(id));
        }
        for ping in (0..count).map(at) {
            let Some(data) = ue.get_obj(ping, &m.data) else { continue };
            let (kind, icon) = &*self.kinds.entry(data).or_insert_with(|| (ue.fname(ue.get::<FName>(data, &m.tag)), ue.name(data)));
            if PASSING_PINGS.contains(&kind.as_str()) {
                continue;
            }
            let id: Guid = ue.get(ping, &m.id);
            let position = to_proto(ue.get::<FVector>(ping, &m.location));
            let owner = m.owner.as_ref().and_then(|p| ue.get_obj(ping, p));
            let own = owner.is_some_and(|o| mine.contains(&o));
            if kind == DEATH_PING && own {
                out.black_box = Some(position);
                continue;
            }
            if let (Some(f), Some(state)) = (&m.hidden_for, player_state) {
                let mut args = Args::new(f);
                let hidden = args.set("Guid", id).is_ok() && args.set("PlayerState", state).is_ok() && ue.call(system, &mut args).is_ok() && args.get_bool("ReturnValue").unwrap_or(false);
                if hidden {
                    continue;
                }
            }
            let text = ping + m.name.offset;
            // The text's data is its first pointer: another name is another text.
            let source = std::ptr::read_unaligned(text as *const usize);
            let (read_from, name) = self.names.entry(id).or_insert_with(|| (source, cx.text(text).unwrap_or_default()));
            if *read_from != source {
                (*read_from, *name) = (source, cx.text(text).unwrap_or_default());
            }
            out.markers.push(Marker { id: id.text(), kind: MarkerKind::Locator, appearance: None, translate_label: name.trim().is_empty() || matches!(kind.as_str(), PLAYER_PING | DEATH_PING), label: Some(label(kind, name, own)), icon: Some(icon.clone()), position });
        }
        out
    }

    /// Pings `position` as the player does by pointing at it: everyone in the world sees it.
    ///
    /// # Safety
    /// Game thread only; `controller` must be the local player controller.
    pub unsafe fn ping(&mut self, cx: &UeCx, m: &SignalMembers, controller: Obj, position: Vec3) -> Result<(), String> {
        let (Some(command), Some(add), Some(by_type)) = (&m.command, &m.add_player_ping, &m.data_by_type) else { return Err("the game's pings weren't found".into()) };
        let commands = cx.ue.get_obj(controller, command).ok_or("the player can't ping right now")?;
        let tag = cx.name(PLAYER_PING).ok_or("the game's ping kinds weren't found")?;
        let mut args = Args::new(by_type);
        args.set("PingTypeTag", tag).map_err(|e| e.to_string())?;
        cx.ue.call(0, &mut args).map_err(|e| e.to_string())?;
        let data: Obj = args.get("ReturnValue").map_err(|e| e.to_string())?;
        if data == 0 {
            return Err("the game has no player ping".into());
        }
        if self.no_name.is_none() {
            self.no_name = cx.make_text("");
        }
        let name = self.no_name.as_ref().ok_or("the game's texts weren't found")?;
        let mut args = Args::new(add);
        args.set("Location", from_proto(position)).map_err(|e| e.to_string())?;
        args.set_bytes("DisplayName", &Type::Text, name.as_ptr()).map_err(|e| e.to_string())?;
        args.set("Lifetime", PING_SECONDS).map_err(|e| e.to_string())?;
        args.set("PingData", data).map_err(|e| e.to_string())?;
        cx.ue.call(commands, &mut args).map_err(|e| e.to_string())
    }
}

/// What a signal is called on the map: its own name, or its kind when it has none. `own`:
/// the local player made it.
fn label(kind: &str, name: &str, own: bool) -> String {
    match (kind, name.trim()) {
        (PLAYER_PING, _) if own => "Your ping".to_owned(),
        (PLAYER_PING, "") => "Ping".to_owned(),
        (PLAYER_PING, who) => format!("{who}'s ping"),
        (DEATH_PING, "") => "Black box".to_owned(),
        (DEATH_PING, who) => format!("{who}'s black box"),
        (_, "") => kind_name(kind),
        (_, name) => name.to_owned(),
    }
}

/// A kind of ping in words: `Ping.Blight.Core` is "Blight Core".
fn kind_name(kind: &str) -> String {
    let words: Vec<&str> = kind.split('.').skip(1).collect();
    if words.is_empty() {
        return "Signal".to_owned();
    }
    // Words run together in the tags: "TrackingTag", "DownedPlayer".
    let mut out = String::new();
    for word in words {
        for (i, c) in word.chars().enumerate() {
            if c.is_uppercase() && (i > 0 || !out.is_empty()) && !out.ends_with(' ') {
                out.push(' ');
            }
            out.push(c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_signals_by_their_own_name_or_their_kind() {
        assert_eq!(label("Ping.Beacon", "Home", false), "Home");
        assert_eq!(label("Ping.Beacon", " ", true), "Beacon");
        assert_eq!(label("Ping.Blight.Core", "", false), "Blight Core");
        assert_eq!(label("Ping.TrackingTag", "", false), "Tracking Tag");
        assert_eq!(label("Ping.Player", "Blake", false), "Blake's ping");
        assert_eq!(label("Ping.Player", "", false), "Ping");
        assert_eq!(label("Ping.Player", "", true), "Your ping");
        assert_eq!(label("Ping.PlayerDeath", "Blake", false), "Blake's black box");
        assert_eq!(label("Ping", "", false), "Signal");
    }
}
