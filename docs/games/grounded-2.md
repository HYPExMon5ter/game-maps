# Grounded 2

Unreal Engine 5.7 (game version 0.6.0.5), Steam app 2661300, process
`Grounded2Steam-Win64-Shipping.exe`. The game's code module is `Maine`, as in Grounded 1.
No anti-cheat. Provider: `crates/agent/src/provider/grounded2.rs`.

## Engine access

The first Unreal game, so it brought `crates/unreal-runtime`: name-based access to the
engine's reflection data, found without signatures (see the crate docs). Things that differ
from older UE versions and that the runtime handles:

- Object table entries keep the object 8 bytes in (a 64-bit flags and reference count
  comes first), and chunks are allocated ahead of use.
- Enums keep their names and values in two arrays (`UEnum::Names` split).
- Array properties keep their flags before the element property.

The agent ticks from the message pump on the game thread (`hook::enable_pump_ticks`),
which runs once per frame before the world ticks. Positions are converted to the agent's
convention in `crates/agent/src/unreal.rs` (meters, Y up: east = Unreal Y, north = Unreal X).

A development build of the agent writes `%TEMP%\game-maps-unreal-types.txt` (every class,
struct and enum, with members) and `%TEMP%\game-maps-unreal.usmap` (type mappings), when
the mappings are older than the game. Both take a few minutes; they're what names here
were looked up in.

## World

`InGameGameState.PlaythroughGuid` is the save, and the same for everyone playing in it, so
it's both the world id and the play-together session id (`playthrough:<guid>`).
`PlaythroughName` is the save's name. Single player, hosting or joining comes from
`KismetSystemLibrary.IsServer` / `IsStandalone` and the number of players.

The clock is `SurvivalGameState.CalendarComponent` (`GetHourFloat`, `GetMinute`, and
`GetTotalGameHoursPassed` / `GetHoursPerDay` for the day). The game has no weather to read:
no class among the 18,611 loaded in a world names one (only the player's `RainTimer`).

## Map

The paintings the game's own map uses: `T_UI_AugustaMainMap` for the park, and
`T_UI_AugustaAbyss` for the Abyss, the region under it, which the game shows as a map of
its own. Their world rectangles are in the level list: `UI_MapPanel`'s entry for
`Augusta_Main`, and the game instance's entry tagged `Level.Abyss`. Positions map linearly
onto them: u from Unreal X, v from Unreal Y. (`MapComponent.WorldMapXMin` and friends are
left over from Grounded 1 and don't match.) The two don't overlap, so
`tools/mapgen/grounded2.py` puts both on one canvas at their real places, turned north-up.

The view defaults to the game's 180° orientation. The projection and saved
coordinates stay north-up. Named bounds let a player fit the park or the
Abyss without changing layers. The last zoom level samples the source paintings
again at higher resolution. In particular, the smaller Abyss has more real
image detail than a scaled copy of the overview.

The park's painting has 1.2 pixels a metre, fewer than the closest zoom shows.
`tools/mapgen/upscale.py` enlarges it with Real-ESRGAN, and keeps the painting's own colours
and part of its texture, which that changes. The Abyss stays as it is: its painting has 3.3
pixels a metre, and its fine-grained rock comes out smeared.

The park's painting covers a bit more than the rectangle the game gives it, off centre, so
pins used to be up to 70 m from what they mark. `PARK_PAINTED` is where it really lies,
measured by laying the level's models over the painting.

The ground of the optional 3D view comes from Unreal landscape height maps. Match each
section's sampled heights to its own bounding box. The largest connected park
and Abyss grids form the surface. Leave overlapping underground grids out.
Keep this visual terrain separate from collision, travel and resource surveying.

On it stand the level's own models, read by `grounded2-extract/Models.cs`
(`--models-only yes` writes just those):

- What's shorter than 4 m stays painted on the ground (a blade of grass is ten metres tall
  here), and so does what's under the ground or hangs from the Abyss's roof. What's shorter
  than 8 m is only there close up.
- The painting is blurred where a model stands on what it shows, and as painted elsewhere.
- Cables, roots and lily stems are `SplineMeshComponent`s: one mesh, bent along a curve.
  Each stretch of them is its own model.
- Some textures cover several repeats of their coordinates, with a picture for each (UDIM).
  A mesh is split by which one its triangles are in.
- A texture's alpha is often not how opaque it is. It's 0 all over in the park's metal, so
  nothing may weigh colours by it. Where a gap begins is up to the material
  (`OpacityMaskClipValue`): 0.8 for dandelion puffs, a third for most.
- Many materials are layers of other materials mixed by masks. `LayeredPaint.cs` paints
  them per pixel, going by the shader's parameters; one colour for all of it was far off.
- A material's `TwoSided` flag says which surfaces have a back (leaves, paper, tarps). The
  app leaves the backs of all others out, so a camera inside a rock sees past it.
- What glows is many times brighter than white, like the pools of Raw Science in the Abyss.
  `lit` washes it out towards white, as the game's painting of them does.

Water is the level's water materials, drawn as see-through surfaces at their own height: the
ponds (`BP_WaterSurfaceMesh_C`, which make their mesh when the level loads), puddles, spills
and tanks. Most run on far under the ground around them, or past the edge of the map.

Places under the park (anthills, burrows, labs) share the park's painting on the 2D map. The
3D view has an underground of its own, with the level's models:

- The game names its places with convex boxes (`GameZoneVolume`, named by `Table_Zones`).
  Those whose middle is more than 3 m under the ground are the rooms, and so are a few labs
  inside of things above it (`INDOORS`). The large zones named `_Area` are parts of the park.
  Some zones are sheets a few millimetres thick. They're made 0.2 m thick, so that they don't
  come out flat at the 0.1 m the app gets rooms in (a flat room made the app's area picker
  name the wrong place).
- A model belongs to a room with its middle in it, or within 8 m of it. Of the rooms under
  the ground, only what's under the ground there is kept, and the kits of floors and walls
  the rooms are built from. That leaves out the grass and stones around a way in.
- Players are in the rooms. A model other than a kit's is kept only when at least half its
  surface (as points 1.5 m apart) is within 8 m of a room. The rest, like the rock a tunnel
  is dug into, a boulder beside one or a strip of ground hanging in the dark, only hides
  them. The kits stay whole, so the square floors of the anthills and labs don't lose pieces.
- A kit is a model (by name, since one mesh comes under several entries) with at least half
  of its copies in rooms, of at least three places. Tunnels run on past the zones: a kit's
  copies buried at least 2 m under the ground are kept as far as they touch what's kept.
- The labs inside things above the ground (BURG.L's statue, the ice cream cart, the cooler)
  are in their walls. What's seen of a lab from outside, from above and around, is that
  thing, and the underground leaves it out: a model in one of its rooms, not of a kit, with
  at least a quarter of its surface in sight from outside. Otherwise a broken-off piece of
  the statue stood over the lab.
- What's shorter than 3 m is left out, which keeps the download small. The app draws the
  underground's models down to 3 px on screen, rather than the surface's 9 px: there's no
  painting under them to stand in, and floors and walls would come apart.
- The game doesn't say that a player is underground. The app goes by the same rooms.

The park's areas (the zones named `_Area`, such as "Pine Hill Area" and "The Abyss") are
the biomes, in `biomes.bin` with the 3D view: each cell is the area whose box the ground
there is in, the smallest where they overlap. A box reaches 1 km up and down, since the
ground can be above or below one (a raised bed in the garden). The ids are `game.json`'s
`biomes`, by name; an area the game adds stops the build until it's there with a new id.
- "Above me" cuts away what's 3.5 m above the player while they're underground, and else
  what's 3.5 m above where the camera looks, so that ceilings don't hide the rooms.

## Pins

Points of interest and a few landmark actors come from the level files
(`tools/mapgen/grounded2-extract`): `BP_POI_Actor` actors with their
`PointOfInterestDataAsset` (name and category: Wonder, FieldStation, Lab, MIXR),
teleporters, BURG.L stations, resource analyzers and comm arrays. Names are Obsidian
`LocString`s; the string table ids are assigned in the game's code, and the few the tools
need were read from the running game (`OEITextLibrary.GetLocStringText`) and are written
in `Program.cs`.

A fresh world export supplies loose items, collectibles, harvested node
descriptions, creatures and bags. The agent reads the lightweight actors that
exist before approaching them. For a harvest it checks the actor's lite data
and the loot marked for the game's resource finder.

| LOD class | What | How it's told apart |
|---|---|---|
| `SpawnedItemLODActor` | Items lying in the world | `GetItem()` → `Item.ItemDataRowHandle` |
| `HarvestNodeLODActor` | Resource nodes, dig spots, milk nuggets | Lite data (below) |
| `ScienceCollectableLODActor` | Raw science | |
| `LootBagLODActor` | Loot bags, dead scientists, player backpacks | Lite data, `LootBagType`, `OwnerPlayerGuid` |
| `ColorCollectibleLODActor` | Paint | |
| `CreatureLODActor` | Creatures | `GetCharacterTypeName()` |

What a LOD actor stands for is its lite data asset (`ActorLiteData`), which it doesn't
expose. `IsFullActorTypeLite(asset)` says whether it's a given one, so the export tests
the assets made for the actor's LOD class (`ActorLiteData.LODActorClass`). The asset's
`LootComponentLiteData.LootData` lists what a node drops, the same data the game's
resource finder uses (`bShowLootInResourceFinder`).

An export alone misses many harvest placements. The level extract supplies
placed foliage, its resource rows and what fixed containers hold. Merge in that
order after the original pins. The first ID for a name and position stays stable
so earlier found marks and notes still apply. The pack includes bismuth,
pinecones and the Masked Stranger's gear.

Some keys, disks, notes and gear are never lying around: they're on a dead scientist, in an
Ominent chest, in a chest you dig up or in a chunk of gum, and the export only knows the
container. The level places those once (`SG_Augusta_Once` in `BP_ItemSpawnManager`), each
with a spawn template (`SD_Augusta_*`) that names its blueprint. The extractor follows that
blueprint's `LootComponent`, through the chest that digging spawns. What's sure to be there
(a drop chance of 1, no condition, and in every blueprint the template may pick) is `loot`;
the rest is `chance`, with the most there can be of each. `tools/pins/grounded2.py` writes
them on the container's pin ("Contains: …", "May hold: …") and gives each sure find its own
pin that says where it is and what else is there. Chance loot never gets a pin of its own.
The export has the outside of the Ominent chests as loot bags and of the buried chests as
buried items, at the same spots: the chest's own pin takes their place.

The other buried items come from spawn groups whose names start with `SG_Augusta_Buried`.
Each group spreads one template over many more points than it fills, so the extractor lists
the points by template (`buried`), and each buried item the export has gets what its point's
template may hold. Seeds and buried science have no loot of their own there, so their pins
say nothing.

The app shows those lines as rows of the items' inventory icons. The pack names the icon of
each item a pin lists, by its English name, in `icons/items.json`.

Follow each point of interest's reward into the matching inspection picture and
marker brush. Pack photos in `previews/` and small game icons in `icons/game/`.
Multiple locations can share a picture. Where the game supplies no picture,
leave it absent. The pack also names the game's own art for things the agent reports:
`icons/creatures.json` (bestiary cards by the creature's name id, which is the same in
every language), and in `pins.json` `playerIcons` (portraits by character) and `markerArt`
(marker brushes, the marker palette, and `frame`, the gray teardrop the HUD draws a
marker's icon in: `ArrowIcon` of `UI_HUDMarker`, `/Game/UI/Images/T_UI_LoserWeeper`,
tinted by the game). The HUD's own icons are `HUDMarkerBrushes[].BrushList` in
`GlobalUIData_Augusta` (the map's are `MapBrushList`); a creature's are on its
`Table_CharacterData` row (`HudIcon`, set for a few, and `Icon`). The optical disks' brushes are materials that make
the symbol pulse; the texture in them is the symbol. Which one a disk has is on its item row
(`MarkerType`, `MarkerVariation`), so its pin looks as it does on the game's map. The three kinds of Milk Molar are told apart by the level extract, since an
export can know them all as the first one. See the [contributor's reference
materials](https://github.com/HYPExMon5ter/game-maps/issues/28#issuecomment-7729916150).

## Teleport

`Actor.K2_TeleportTo` on the player's character, single player or hosting. A spot whose
ground isn't loaded yet (World Partition streams around the player) can't be traced: the
player is moved there in flying movement mode, held until a line trace finds the ground
(10 s at most), then set on it, or sent back if it never loads.

The whole world has a floor under it, 887 m down, which is always loaded. The trace stops at
500 m down so it isn't taken for the ground (the deepest pin is 265 m down). A character's
position is its middle, a meter over its feet: the game refuses a spot that has them in the
ground.

Loading or dropping part of the world has the engine collect garbage, and actors ignore every
call meanwhile, with no error and the return value left as it was. The agent does nothing for
those frames (`Engine::answers`).

A guest sends one native `ServerRequestTeleport` for a resolved destination.
For a map point the client first needs a ground trace or the game's survey
elevation. The map reports when neither is available. It never puts a guest
into the host's temporary flying state. The desktop waits for movement and
two fresh nearby snapshots before recording the guest's Return location.
The same confirmation applies to Subnautica 2 guests. This is evidence of
observed movement. A later server correction can still move the character.

A host moves another player with the same `K2_TeleportTo`, on that player's character
(`MovePlayer` in the protocol): the server sends the new place to their game as a
correction, so they don't need the app. Only where the host's game has ground loaded: the
server would let them fall, and it can't hold them in the air. The app looks for them at
the destination for a second before it says they've been moved.

A guest's game can't move one other player, but `SurvivalPlayerCharacter.ServerTeleportPartyNear()`,
which the released game still has, asks the server to move every other party member to a
free spot near the caller (`GatherPlayers`). Its neighbor
`ServerTeleportToPlayer(PlayerName)` only moves the caller. Both read from the machine code;
neither move has been tested with a second player.

## Live

- **Other players**: `GameStateBase.PlayerArray` → `PawnPrivate`, `PlayerNamePrivate`.
- **Creatures**: `SurvivalGameState.LODActorManagerComponent.FullActors` (the LOD actors
  that are real actors, around players), within 150 m. Positions are read from the real
  actor's root component, not asked for: there can be a thousand of them, and those near
  are followed between the half-second reads of the list (see Cost). What a creature is
  comes from the game's own filing of it: its `Table_CharacterData` row (`CharacterName.Row`)
  has a `PlacementData.UGCSubcategoryTag`, `Creature.Category.` Friendly (aphids, weevils,
  grubs, gnats, snails, tadpoles), Neutral (bees, ladybugs, crickets, fireflies, toe biters,
  which fight back), Hostile, Boss, ORC or OGRR. Waves, summons and buggies have none. The
  team relationship doesn't tell: the player's team is neutral to nearly every bug, wolf
  spiders included, and only says which are tamed. Nor does the AI's target alone: a
  fleeing aphid has the player as its blackboard target too, which 0.12.0 took for an
  attack. So: tamed is friendly; Hostile, Boss, ORC and OGRR are hostile; Friendly and
  Neutral are animals until their AI goes after a player
  (`CharacterLODActor.GetBlackboardTargetActor`) without running from it
  (`SurvivalAIController.GetDesiredBehavior`, 11 is Flee); anything unfiled counts as
  hostile when it does that or its team relationship
  (`TeamComponent.GetRelationshipToLODActor`) is hostile. A guest's game has no AI controllers, so there the
  filing alone decides. Checked in a live world against about 45 species.
- **Interface colors**: the SCA.B theme in use, through
  `UserInterfaceStatics.GetGlobalColorLinear` by color name (under a microsecond each,
  read every 2 s with the markers): `SCABOSAccentThree` as the accent, `Augusta_MapColorBg`
  as the surface and `HeaderText` as the text, reported as `WorldSnapshot.palette`. These
  three keep their roles in every theme the game offers (`GlobalColorTheme_*`, one default
  per character), and match the game's own screens to the pixel (Max's theme: `#fbec85`,
  `#382e17`, `#ffe7b2`). A name a theme lacks reads as black and is left out.
- **Buggy**: the player's `PetMasterComponent` (`CurrentPetFull`, health state, behavior).
  Orders: call over (`ServerWhistle`), follow me and roam, and send home
  (`ServerTrySendPetHome`). Follow me and roam are the game's only two behaviors
  (`EActivePetBehaviorType`); it can only cycle them (`ServerCycleActivePetBehavior`), so
  an order cycles once unless the buggy already does it.
- **Death and backpack**: dead players have no character until they respawn, so the last
  snapshot is kept with `dying`. The backpack is the `DroppedBackpack` HUD marker for the
  player, or a `LootBagLODActor` of type `PlayerBackpack` with their `PlayerGuid`.
- `HUDMarkerManagerComponent` supplies replicated and local markers. Deduplicate
  entries by object. The map handles objectives, storage, trail flags, waypoints,
  discs and chips. Player labels stay literal. Flag and color variants resolve
  against the pack's game brushes and palette. A marker without a color of its own takes
  one from the active SCA.B theme, as the game's map does; a waypoint takes its player's.
  Each of these is a call into the game, so they're kept by marker: signs, map markers and
  waypoints are asked again every 1.5 s, the theme every 2 s and the rest every 10 s.
- **Characters**: `CharacterIdentity` gives the portrait, and the game instance's
  `PlayerColors` the color.
- A tracked resource can use one free native survey slot. Resolve its row
  from the game's surveyable items. Keep a claim only after observing the
  requested row and give it up when the player removes it. A manual selection
  of the same resource belongs to the player. A locked, disabled or full
  survey leaves tracking active on the overlay.
- **Pings**: `SurvivalPlayerController.ServerAddWaypoint`: the player's own waypoint, which
  everyone in the world sees. The game has one waypoint per player, so the player's pins
  can't all go on its map (`game_map` is off).
- **Chat**: `ChatBoxWidget.IsChatBoxOpen` keeps hotkeys from firing while typing. The
  widget is looked for a slice of the object table per tick. A world hosted for
  multiplayer has one even with nobody else in it; single player has none.

## Routes

Unreal's navigation system (`NavigationSystemV1.FindPathToLocationSynchronously`), retried
from the ground when a pin or map click is off the navigation mesh. Route checks and ground
probes use `KismetSystemLibrary` line and sphere traces against world static and dynamic
objects.

## Cost

Measured walking in the park with a release agent: a tick takes 0.04 ms at the median,
0.6 ms at the 95th percentile and about 1.6 ms at the 99th (snapshots at 30 Hz, the slow
reads every half second). Since then the slow reads are made in two halves, creatures and
markers, which never share a frame except on arriving in a world.

While something moves with the game's camera over it (waypoint, pings, danger alert,
friends), the app asks for a sample every game frame instead of 30 a second, and nearby
creatures' positions are read from memory on each. Measured in a cave with about 15
creatures around, at 75 to 83 frames a second: a sample takes about 70 µs of the game thread
at the median and 220 µs at the 95th percentile, 13 to 16 ms a second in all. Most of what's
left is the slow reads and the calls into the game (`K2_GetActorLocation` and the like). The
same took 550 to 790 µs a sample and 54 to 71 ms a second while `unreal-runtime` remembered
only 32 readable regions: nearly all of it went to `VirtualQuery`, about 13 µs a call in this
process. With the agent loaded and no app connected it takes about 0.13 ms a second.

Measured again at the same spot with about 17 creatures, 60 to 97 frames a second, after
creatures were followed from the root they were listed with, readable memory was remembered
by 64 KB block, and the game was asked whether it answers only on ticks with something to
read: following the creatures takes 8 to 13 µs a sample instead of 19 to 35; a tick with
nothing to do takes about 5 µs at the median instead of 13 to 19 (at 30 and 2 samples a
second); in all the agent takes 131 µs a frame at 120 samples a second (was about 155), 86
at 30 (108 to 122) and 56 at 2 (74 to 78). `VirtualQuery` is still the largest part: 170 to
250 calls a second at about 22 µs each, 3.5 to 6 ms a second (was 210 to 730).

## Testing

On Steam build 26399478, a fresh solo world verified optical discs, aquatic
discs and chip markers, moving the native waypoint, travel to a pinecone and
a bismuth deposit, the pressure hazard in the Abyss, death and respawn. The
locked survey produced the unlock notice. An unlocked slot, a second player's
view and guest travel need live multiplayer or a progressed world. Tests
simulate survey acknowledgements, manual removal, timeouts and guest corrections.

A throwaway save, `testworld` (Mild, then Medium), made through the menus; synthetic clicks
reach them. Tested in the game: live location, camera, teleport (including into unloaded
ground), map alignment, world detection, clock, creatures (hostile ones too, for the
danger alert), the buggy and its orders, waypoint pings, routes, route checks, death state,
the dropped backpack, chat (hosting alone) and the world export. Not tested: anything that
needs a second player, such as a client's teleport.
