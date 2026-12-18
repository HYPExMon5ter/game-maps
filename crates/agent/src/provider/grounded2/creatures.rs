//! Creatures around the player, and their buggy (the tamed creature that follows them).

use std::collections::HashMap;
use std::sync::Arc;

use game_maps_protocol::{CompanionOrderOption, CompanionStat, CompanionStatus, Creature, CreatureKind, Vec3};
use unreal_runtime::{Args, FName, FString, FVector, Function, Obj, Property, TArray, TableRow, Unreal};

use crate::unreal::{to_proto, UeCx};

/// Creatures farther than this (meters) aren't reported. The game only keeps creatures
/// near players as full actors anyway.
const CREATURE_RANGE: f32 = 150.0;
/// The buggy's id in `CompanionStatus` and companion orders.
pub const BUGGY: &str = "buggy";

/// `ETeamAttitude`
const ATTITUDE_FRIENDLY: u8 = 0;
const ATTITUDE_HOSTILE: u8 = 2;
/// `EHealthState`
const HEALTH_INCAPACITATED: u8 = 1;
const HEALTH_DEAD: u8 = 2;
/// `EBehaviorType`
const BEHAVIOR_FLEE: u8 = 11;
/// `ELootBagType`
const PLAYER_BACKPACK: u8 = 1;
/// `EActivePetBehaviorType`
const BEHAVIOR_FOLLOW: u8 = 0;
const BEHAVIOR_ROAM: u8 = 1;

/// Where the game's own list of creatures (the one its Playgrounds editor offers) files each
/// of them, by how they treat players: `....Creatures.Friendly`, `.Neutral`, `.Hostile`,
/// `.Boss` and so on.
const CREATURE_CATEGORY: &str = "Category.ActorPlacement.BuildingGrid.Creatures.";

pub struct CreatureMembers {
    lod_manager: Property,
    full_actors: Property,
    all_actors: Property,
    loot_bag: Option<Obj>,
    bag_owner: Option<Property>,
    bag_type: Option<Property>,
    creature_lod: Obj,
    location: Arc<Function>,
    /// The real actor of a LOD actor near players, and where its root is: read from
    /// memory, so looking through the creatures around costs no calls into the game.
    full_actor: Option<Property>,
    root: Option<Property>,
    root_location: Option<Property>,
    categories: Option<Categories>,
    type_name: Arc<Function>,
    /// What a creature's AI is going after, or running from.
    target: Option<Arc<Function>>,
    behavior: Option<Behavior>,
    team_class: Obj,
    relationship: Arc<Function>,
    pet_master_class: Option<Obj>,
    current_pet: Option<Property>,
    pet_health_state: Option<Property>,
    pet_behavior: Option<Property>,
    pet_health: Option<Property>,
    current_health: Option<Arc<Function>>,
    max_health: Option<Arc<Function>>,
    instance_name: Option<Arc<Function>>,
    send_home: Option<Arc<Function>>,
    whistle: Option<Arc<Function>>,
    cycle_behavior: Option<Arc<Function>>,
}

impl CreatureMembers {
    pub fn resolve(ue: &Unreal) -> unreal_runtime::Result<Self> {
        let class = |path: &str| ue.find_struct(path);
        let base = class("/Script/Maine.BaseLODActor")?;
        let character = class("/Script/Maine.CharacterLODActor")?;
        let team = class("/Script/Maine.TeamComponent")?;
        let pet_master = class("/Script/Maine.PetMasterComponent").ok();
        let pet_fn = |name: &str| pet_master.and_then(|p| ue.function(p, name).ok());
        let pet_prop = |name: &str, ty: &str| pet_master.and_then(|p| ue.property_of(p, name, ty).ok());
        let survival_character = class("/Script/Maine.SurvivalCharacter").ok();
        let health = class("/Script/Maine.HealthComponent").ok();
        Ok(Self {
            lod_manager: ue.property_of(class("/Script/Maine.SurvivalGameState")?, "LODActorManagerComponent", "Object<LODActorManagerComponent>")?,
            full_actors: ue.property_of(class("/Script/Maine.LODActorManagerComponent")?, "FullActors", "Array<Object<BaseLODActor>>")?,
            all_actors: ue.property_of(class("/Script/Maine.LODActorManagerComponent")?, "LODActors", "Array<Object<BaseLODActor>>")?,
            loot_bag: class("/Script/Maine.LootBagLODActor").ok(),
            bag_owner: class("/Script/Maine.LootBagLODActor").ok().and_then(|c| ue.property_of(c, "OwnerPlayerGuid", "Struct<Guid>").ok()),
            bag_type: class("/Script/Maine.LootBagLODActor").ok().and_then(|c| ue.property_of(c, "LootBagType", "Enum<ELootBagType>").ok()),
            creature_lod: class("/Script/Maine.CreatureLODActor")?,
            location: ue.function(base, "GetActorLocation")?,
            full_actor: ue.property_of(base, "FullActor", "Object<Actor>").ok(),
            root: class("/Script/Engine.Actor").ok().and_then(|a| ue.property_of(a, "RootComponent", "Object<SceneComponent>").ok()),
            root_location: class("/Script/Engine.SceneComponent").ok().and_then(|c| ue.property_of(c, "RelativeLocation", "Struct<Vector>").ok()),
            categories: Categories::resolve(ue).ok(),
            type_name: ue.function(character, "GetCharacterTypeName")?,
            target: ue.function(character, "GetBlackboardTargetActor").ok(),
            behavior: Behavior::resolve(ue).ok(),
            team_class: team,
            relationship: ue.function(team, "GetRelationshipToLODActor")?,
            pet_master_class: pet_master,
            current_pet: pet_prop("CurrentPetFull", "Object<SurvivalCreature>"),
            pet_health_state: pet_prop("CurrentPetHealthState", "Enum<EHealthState>"),
            pet_behavior: pet_prop("CurrentPetBehavior", "Enum<EActivePetBehaviorType>"),
            pet_health: survival_character.and_then(|c| ue.property_of(c, "HealthComponent", "Object<HealthComponent>").ok()),
            current_health: health.and_then(|h| ue.function(h, "GetCurrentHealth").ok()),
            max_health: health.and_then(|h| ue.function(h, "GetMaxHealth").ok()),
            instance_name: survival_character.and_then(|c| ue.function(c, "GetCharacterInstanceName").ok()),
            send_home: pet_fn("ServerTrySendPetHome"),
            whistle: pet_fn("ServerWhistle"),
            cycle_behavior: pet_fn("ServerCycleActivePetBehavior"),
        })
    }
}

/// Where a creature's AI says what it's doing.
struct Behavior {
    /// `Pawn.Controller`: only the host has the ones of creatures.
    controller: Property,
    class: Obj,
    desired: Arc<Function>,
}

impl Behavior {
    fn resolve(ue: &Unreal) -> unreal_runtime::Result<Self> {
        let class = ue.find_struct("/Script/Maine.SurvivalAIController")?;
        Ok(Self {
            controller: ue.property_of(ue.find_struct("/Script/Engine.Pawn")?, "Controller", "Object<Controller>")?,
            class,
            desired: ue.function(class, "GetDesiredBehavior")?,
        })
    }
}

/// What a creature does about players, by where the game files it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Temper {
    /// Attacks on sight.
    Aggressive,
    /// Runs from players, ignores them, or only fights back.
    Peaceful,
    /// Not filed anywhere: waves and summons. Its team decides.
    Unfiled,
}

impl Temper {
    fn of(category: &str) -> Self {
        match category.strip_prefix(CREATURE_CATEGORY) {
            // The last two are the creatures under control of a machine.
            Some("Hostile" | "Boss" | "ORC" | "OGRR") => Self::Aggressive,
            Some(_) => Self::Peaceful,
            None => Self::Unfiled,
        }
    }
}

/// How a creature's row in the game's character table is found, and what it says.
struct Categories {
    /// `SurvivalCharacter.CharacterData`
    row: Property,
    row_struct: Property,
    /// The category's tag, from the start of the row.
    tag: usize,
}

impl Categories {
    fn resolve(ue: &Unreal) -> unreal_runtime::Result<Self> {
        let class = |path: &str| ue.find_struct(path);
        let placement = ue.property_of(class("/Script/Maine.SurvivalCharacterData")?, "PlacementData", "Struct<PlacementData>")?;
        let category = ue.property_of(class("/Script/Maine.PlacementData")?, "UGCSubcategoryTag", "Struct<GameplayTag>")?;
        let name = ue.property_of(class("/Script/GameplayTags.GameplayTag")?, "TagName", "Name")?;
        Ok(Self {
            row: ue.property_of(class("/Script/Maine.SurvivalCharacter")?, "CharacterData", "Struct<DataTableRowHandle>")?,
            row_struct: ue.property_of(class("/Script/Engine.DataTable")?, "RowStruct", "Object<ScriptStruct>")?,
            tag: placement.offset + category.offset + name.offset,
        })
    }
}

/// What a creature is to the player, whose team looks at it with this `attitude`. That one
/// is neutral towards nearly everything, enemies included: it tells who's tamed.
/// `after_player`: it's going after a player, whatever it's like otherwise.
fn kind_of(attitude: Option<u8>, temper: Temper, after_player: bool) -> CreatureKind {
    match (attitude, temper) {
        _ if after_player => CreatureKind::Hostile,
        (Some(ATTITUDE_FRIENDLY), _) => CreatureKind::Friendly,
        (_, Temper::Aggressive) | (Some(ATTITUDE_HOSTILE), Temper::Unfiled) => CreatureKind::Hostile,
        _ => CreatureKind::Animal,
    }
}

/// A creature as it was listed: its LOD actor, and the real actor with its root while it has
/// one, which [`Creatures::follow`] reads where it is from.
struct Listed {
    lod: Obj,
    root: Option<(Obj, Obj)>,
}

/// Reads creatures and the buggy, remembering what doesn't change.
#[derive(Default)]
pub struct Creatures {
    /// Each creature's type name and that name's string id, by LOD actor (looked up once each),
    /// with the actor's own name: another one can be made where a creature was.
    names: HashMap<Obj, (FName, String, Option<String>)>,
    /// The buggy's own name, by creature, with the object's name as well.
    pet_names: HashMap<Obj, (FName, String)>,
    /// Whether a LOD actor class is a creature's, so each class is looked up once.
    creature_classes: HashMap<Obj, bool>,
    /// What the game's character table says of each kind of creature, by its row.
    tempers: HashMap<TableRow, Temper>,
    /// The creatures last listed, in the same order.
    listed: Vec<Listed>,
    /// The player's `TeamComponent` and `PetMasterComponent`, with the character they're of.
    team: Option<(Obj, Obj)>,
    pet_master: Option<(Obj, Obj)>,
}

/// `pawn`'s component of `class`: the one in `known` while that's still it, as asking for it
/// is a call into the game.
unsafe fn component(cx: &UeCx, known: &mut Option<(Obj, Obj)>, pawn: Obj, class: Obj) -> Option<Obj> {
    if known.is_none_or(|(of, c)| of != pawn || !cx.ue.alive(c) || !cx.ue.is_a(c, class) || cx.ue.outer(c) != Some(pawn)) {
        *known = cx.component(pawn, class).map(|c| (pawn, c));
    }
    known.map(|(_, c)| c)
}

impl Creatures {
    /// Living creatures within range of `around`, as the player sees them, except `skip`
    /// (a creature's real actor). `players` are the players' characters.
    ///
    /// # Safety
    /// Game thread only; `game_state` must be the world's `SurvivalGameState`.
    #[allow(clippy::too_many_arguments)]
    pub unsafe fn nearby(&mut self, cx: &UeCx, m: &CreatureMembers, game_state: Obj, pawn: Obj, players: &[Obj], around: Vec3, skip: Option<Obj>) -> Vec<Creature> {
        let ue = &cx.ue;
        let Some(manager) = ue.get_obj(game_state, &m.lod_manager) else { return Vec::new() };
        let team = component(cx, &mut self.team, pawn, m.team_class);
        let actors: TArray<Obj> = ue.get(manager, &m.full_actors);
        // Picked out before anything's asked of the game, which may change its list.
        let creature_classes = &mut self.creature_classes;
        let mut is_creature = |class: Obj| *creature_classes.entry(class).or_insert_with(|| class != 0 && ue.derives(class, m.creature_lod));
        let creatures: Vec<Obj> = actors.as_slice().iter().copied().filter(|&lod| lod != 0 && is_creature(ue.class_of(lod)) && ue.alive(lod)).collect();
        let mut out = Vec::new();
        self.listed.clear();
        for lod in creatures {
            if skip.is_some() && full_actor(cx, m, lod) == skip {
                continue;
            }
            let root = root_of(cx, m, lod);
            let position = match root {
                Some((_, root)) => root_position(cx, m, root),
                None => cx.call_get::<FVector>(lod, &m.location).map(to_proto),
            };
            let Some(position) = position else { continue };
            let (dx, dz) = (position.x - around.x, position.z - around.z);
            if dx * dx + dz * dz > CREATURE_RANGE * CREATURE_RANGE {
                continue;
            }
            let target = m.target.as_ref().and_then(|f| cx.call_get::<Obj>(lod, f)).filter(|&t| t != 0);
            let after_player = target.is_some_and(|t| players.contains(&t)) && !is_fleeing(cx, m, lod);
            let attitude = team.and_then(|t| relationship(cx, &m.relationship, t, lod));
            let kind = kind_of(attitude, self.temper(cx, m, lod), after_player);
            let object = ue.object_name(lod);
            let (name, species) = match self.names.get(&lod).filter(|(of, ..)| *of == object) {
                Some((_, name, species)) => (name.clone(), species.clone()),
                None => {
                    let (name, species) = match cx.call_get::<[i32; 4]>(lod, &m.type_name) {
                        Some([table, id, ..]) => (cx.loc_text(table, id).unwrap_or_default(), Some(id.to_string())),
                        None => Default::default(),
                    };
                    self.names.insert(lod, (object, name.clone(), species.clone()));
                    (name, species)
                }
            };
            self.listed.push(Listed { lod, root });
            out.push(Creature { id: format!("{lod:x}"), kind, name, species, position });
        }
        // Creatures come and go; forget names of ones no longer around.
        if self.names.len() > 4096 {
            self.names.clear();
        }
        out
    }

    /// Moves `creatures`, as [`Creatures::nearby`] last listed them, to where they are now:
    /// read from memory, so that it can be done for every sample.
    ///
    /// # Safety
    /// Game thread only.
    pub unsafe fn follow(&self, cx: &UeCx, m: &CreatureMembers, creatures: &mut [Creature]) {
        let (Some(full_actor), Some(root_of_actor)) = (&m.full_actor, &m.root) else { return };
        for (creature, listed) in creatures.iter_mut().zip(&self.listed) {
            let Some((actor, root)) = listed.root else { continue };
            // Still the real actor and root it was listed with: the LOD actor holds the real
            // one and that holds its root, so neither has been let go of. Otherwise, or once
            // it's gone, it stays where it was until the next list.
            let same = cx.ue.alive(listed.lod) && cx.ue.get::<Obj>(listed.lod, full_actor) == actor && cx.ue.get::<Obj>(actor, root_of_actor) == root;
            if let Some(position) = same.then(|| root_position(cx, m, root)).flatten() {
                creature.position = position;
            }
        }
    }

    /// What the game's character table says of this creature's kind.
    unsafe fn temper(&mut self, cx: &UeCx, m: &CreatureMembers, lod: Obj) -> Temper {
        let ue = &cx.ue;
        let Some((c, actor)) = m.categories.as_ref().zip(full_actor(cx, m, lod)) else { return Temper::Unfiled };
        let row: TableRow = ue.get(actor, &c.row);
        if let Some(&known) = self.tempers.get(&row) {
            return known;
        }
        let Some(data) = ue.table_row(row, &c.row_struct) else { return Temper::Unfiled };
        let temper = Temper::of(&ue.fname(((data + c.tag) as *const FName).read_unaligned()));
        self.tempers.insert(row, temper);
        temper
    }

    /// Forgets the names read so far: they're kept by object, and another world's objects
    /// can be where these were.
    pub fn forget(&mut self) {
        self.names.clear();
        self.pet_names.clear();
        self.tempers.clear();
        self.listed.clear();
        self.team = None;
        self.pet_master = None;
    }

    /// The player's buggy, while one is out, and its character.
    ///
    /// # Safety
    /// Game thread only; `pawn` must be the local player's character.
    pub unsafe fn buggy(&mut self, cx: &UeCx, m: &CreatureMembers, pawn: Obj) -> Option<(CompanionStatus, Obj)> {
        let ue = &cx.ue;
        let master = component(cx, &mut self.pet_master, pawn, m.pet_master_class?)?;
        let pet = ue.get_obj(master, m.current_pet.as_ref()?)?;
        let state = m.pet_health_state.as_ref().map(|p| ue.get::<u8>(master, p)).unwrap_or(0);
        let behavior = m.pet_behavior.as_ref().map(|p| ue.get::<u8>(master, p));
        let object = ue.object_name(pet);
        let name = match self.pet_names.get(&pet).filter(|(of, _)| *of == object) {
            Some((_, n)) => n.clone(),
            None => {
                let n = m.instance_name.as_ref().and_then(|f| {
                    let mut args = Args::new(f);
                    args.set_bool("bFilter", true).ok()?;
                    ue.call(pet, &mut args).ok()?;
                    Some(args.get::<FString>("ReturnValue").ok()?.to_string_lossy())
                });
                let n = n.filter(|n| !n.is_empty()).unwrap_or_else(|| "Buggy".into());
                self.pet_names.insert(pet, (object, n.clone()));
                n
            }
        };
        let health = (|| {
            let component = ue.get_obj(pet, m.pet_health.as_ref()?)?;
            let value: f32 = cx.call_get(component, m.current_health.as_ref()?)?;
            let max: f32 = cx.call_get(component, m.max_health.as_ref()?)?;
            Some(CompanionStat { name: "Health".into(), value, max })
        })();
        let status = CompanionStatus {
            id: BUGGY.into(),
            name,
            position: cx.location(pet).map(to_proto),
            alive: state != HEALTH_DEAD,
            injured: state == HEALTH_INCAPACITATED,
            activity: behavior.map(|b| if b == BEHAVIOR_FOLLOW { "Following you" } else { "Roaming" }.to_owned()),
            stats: health.into_iter().collect(),
        };
        Some((status, pet))
    }

    /// The backpack `owner` (a player's `PlayerGuid`) dropped when they died, from all the
    /// things there are in the world: tens of thousands.
    ///
    /// # Safety
    /// Game thread only; `game_state` must be the world's `SurvivalGameState`.
    pub unsafe fn find_backpack(cx: &UeCx, m: &CreatureMembers, game_state: Obj, owner: [u32; 4]) -> Option<Obj> {
        let manager = cx.ue.get_obj(game_state, &m.lod_manager)?;
        let actors: TArray<Obj> = cx.ue.get(manager, &m.all_actors);
        actors.as_slice().iter().copied().find(|&a| a != 0 && is_backpack(&cx.ue, m, a, owner))
    }

    /// Where the backpack found before is, while it's still there and `owner`'s.
    ///
    /// # Safety
    /// Game thread only.
    pub unsafe fn backpack_at(cx: &UeCx, m: &CreatureMembers, bag: Obj, owner: [u32; 4]) -> Option<Vec3> {
        if !is_backpack(&cx.ue, m, bag, owner) {
            return None;
        }
        cx.call_get::<FVector>(bag, &m.location).map(to_proto)
    }

    /// What the buggy can be told to do.
    pub fn orders(m: &CreatureMembers) -> Vec<CompanionOrderOption> {
        let mut orders = Vec::new();
        let mut add = |available: bool, id: &str, label: &str| {
            if available {
                orders.push(CompanionOrderOption { id: id.into(), group: "Buggy".into(), label: label.into() });
            }
        };
        let behaviors = m.cycle_behavior.is_some() && m.pet_behavior.is_some();
        add(m.whistle.is_some(), "whistle", "Call over");
        add(behaviors, "follow", "Follow me");
        add(behaviors, "roam", "Roam");
        add(m.send_home.is_some(), "home", "Send home");
        orders
    }

    /// Gives the buggy an order from [`Creatures::orders`].
    ///
    /// # Safety
    /// Game thread only; `pawn` must be the local player's character.
    pub unsafe fn order(cx: &UeCx, m: &CreatureMembers, pawn: Obj, order: &str) -> Result<(), String> {
        let ue = &cx.ue;
        let master = m.pet_master_class.and_then(|c| cx.component(pawn, c)).ok_or("you have no buggy out")?;
        let f = match order {
            "whistle" => m.whistle.as_ref(),
            "follow" | "roam" => {
                let pet = m.current_pet.as_ref().and_then(|p| ue.get_obj(master, p));
                if pet.is_none() {
                    return Err("you have no buggy out".into());
                }
                // The game only cycles behaviors, as its own button does. It has two, so
                // one cycle reaches the other.
                let current = m.pet_behavior.as_ref().map(|p| ue.get::<u8>(master, p));
                let wanted = if order == "follow" { BEHAVIOR_FOLLOW } else { BEHAVIOR_ROAM };
                if current == Some(wanted) {
                    return Ok(());
                }
                m.cycle_behavior.as_ref()
            }
            "home" => m.send_home.as_ref(),
            _ => return Err(format!("unknown order {order}")),
        }
        .ok_or("the game doesn't have that order")?;
        let mut args = Args::new(f);
        cx.ue.call(master, &mut args).map_err(|e| e.to_string())
    }
}

/// Whether `actor` is the backpack `owner` left where they died.
unsafe fn is_backpack(ue: &Unreal, m: &CreatureMembers, actor: Obj, owner: [u32; 4]) -> bool {
    let (Some(class), Some(owner_prop), Some(type_prop)) = (m.loot_bag, &m.bag_owner, &m.bag_type) else { return false };
    ue.class_of(actor) == class && ue.alive(actor) && ue.get::<u8>(actor, type_prop) == PLAYER_BACKPACK && ue.get::<[u32; 4]>(actor, owner_prop) == owner
}

/// The real actor of a LOD actor, near players.
unsafe fn full_actor(cx: &UeCx, m: &CreatureMembers, lod: Obj) -> Option<Obj> {
    cx.ue.get_obj(lod, m.full_actor.as_ref()?)
}

/// Whether a creature with a target is running from it: one that flees keeps who it flees
/// from as its target, the way one that attacks does.
unsafe fn is_fleeing(cx: &UeCx, m: &CreatureMembers, lod: Obj) -> bool {
    let Some(b) = &m.behavior else { return false };
    let controller = full_actor(cx, m, lod).and_then(|actor| cx.ue.get_obj(actor, &b.controller)).filter(|&c| cx.ue.is_a(c, b.class));
    controller.and_then(|c| cx.call_get::<u8>(c, &b.desired)) == Some(BEHAVIOR_FLEE)
}

/// A LOD actor's real actor, near players, and that one's root.
unsafe fn root_of(cx: &UeCx, m: &CreatureMembers, lod: Obj) -> Option<(Obj, Obj)> {
    let actor = full_actor(cx, m, lod)?;
    Some((actor, cx.ue.get_obj(actor, m.root.as_ref()?)?))
}

/// Where a creature's root is (a character's isn't attached to anything, so its relative
/// location is where it is).
unsafe fn root_position(cx: &UeCx, m: &CreatureMembers, root: Obj) -> Option<Vec3> {
    Some(to_proto(cx.ue.get::<FVector>(root, m.root_location.as_ref()?)))
}

unsafe fn relationship(cx: &UeCx, f: &Function, team: Obj, lod: Obj) -> Option<u8> {
    let mut args = Args::new(f);
    args.set("Other", lod).ok()?;
    cx.ue.call(team, &mut args).ok()?;
    args.get::<u8>("ReturnValue").ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creatures_are_enemies_by_what_they_do() {
        let filed = |category: &str| Temper::of(&format!("{CREATURE_CATEGORY}{category}"));
        for aggressive in ["Hostile", "Boss", "ORC", "OGRR"] {
            assert_eq!(filed(aggressive), Temper::Aggressive);
        }
        for peaceful in ["Friendly", "Neutral", "Buggy"] {
            assert_eq!(filed(peaceful), Temper::Peaceful);
        }
        assert_eq!(Temper::of("None"), Temper::Unfiled);

        const NEUTRAL: Option<u8> = Some(1);
        // A wolf spider the player hasn't met yet, and a ladybug before and after it was hit.
        assert_eq!(kind_of(NEUTRAL, Temper::Aggressive, false), CreatureKind::Hostile);
        assert_eq!(kind_of(NEUTRAL, Temper::Peaceful, false), CreatureKind::Animal);
        assert_eq!(kind_of(NEUTRAL, Temper::Peaceful, true), CreatureKind::Hostile);
        // A tamed one, whatever its kind is like in the wild.
        assert_eq!(kind_of(Some(ATTITUDE_FRIENDLY), Temper::Aggressive, false), CreatureKind::Friendly);
        // A wave goes for the player's base: it's an enemy once it or its team is.
        assert_eq!(kind_of(NEUTRAL, Temper::Unfiled, false), CreatureKind::Animal);
        assert_eq!(kind_of(Some(ATTITUDE_HOSTILE), Temper::Unfiled, false), CreatureKind::Hostile);
        // An aphid's team would have everyone as its enemy.
        assert_eq!(kind_of(Some(ATTITUDE_HOSTILE), Temper::Peaceful, false), CreatureKind::Animal);
    }
}
