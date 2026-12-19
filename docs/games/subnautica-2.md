# Subnautica 2

Unreal Engine 5.7.4 (the game's own build of it; early access 0.2.0.0 "Tar Trek", build
137997, Steam build 26494769), Steam app 1962700, process `Subnautica2-Win64-Shipping.exe`. The game's code is
the module `Subnautica2` and about sixty `UWE*` plugins (`UWEPingSystem`,
`UWESaveSystem`, …). No anti-cheat. Provider: `crates/agent/src/provider/subnautica2.rs`.

See [Testing](#testing) for what was seen in the game and what wasn't.

## Engine access

The second Unreal game, on the runtime Grounded 2 brought (`crates/unreal-runtime`, see
[Grounded 2](grounded-2.md#engine-access)). What it added:

- **North.** Unreal has no north of its own. Grounded 2's is +X; Subnautica 2's compass
  and every community map have north at -Y, with +X east. The agent turns positions to
  the game's north where it converts them (`crates/agent/src/unreal.rs`, `North`), set by
  the provider when it recognises the game, so the app's map and compass agree with the
  game's.
- **Texts.** The game's names are `FText`s, which have no layout to read by. The engine's
  own `KismetTextLibrary.Conv_TextToString` reads one, and `Conv_StringToText` makes one;
  `Args::set_bytes` passes the value as the game holds it. Each read makes the game
  allocate a string, so names are read once and kept.
- **Names.** `KismetStringLibrary.Conv_StringToName` turns a tag's text into the game's
  name for it, for calls that take a gameplay tag.

- **Starting up.** The game has a window up before the engine has made its class default
  objects, which the layout search needs: that's an engine still starting
  (`Error::NoEngine`), looked at again a moment later, not a layout that's wrong.

A development build of the agent writes `%TEMP%\game-maps-unreal-types.txt` and
`%TEMP%\game-maps-unreal.usmap` the first time it attaches (3 seconds here). Before the
game could be run, names came from the modding community's header dump of the same build
(the `Subnautica2Modding/Subnautica2-Project` repository); they matched.

The main menu is a scene of its own, with a camera pawn and fish swimming by. Only a world
whose game state is an `SN2GameState` is reported: the menu's would otherwise put a player
and creatures on the mini-map.

## World

Positions are Unreal centimetres; the sea's surface is Z = 0, so depth in metres is
-Z / 100 (`seaLevel` in `game.json`, which makes the app show depths). The world is a
single level, `L_Main`, with World Partition: 13,201 streaming cells.

The loaded save is `UWESaveGameSubsystem.SaveContext.ActiveSave` (a `UWESaveGame`): its
`MetaData.SaveId` is the world id and `MetaData.DisplayName` its name. The subsystem is
found once in the object table. A save is only loaded where the world runs, so a player
who joined someone has the session to go by instead: `SN2GameState.GameSessionId`, which
everyone in the session shares. It's also the play-together session id
(`session:<id>`). Single player, hosting or joining comes from
`KismetSystemLibrary.IsServer` / `IsStandalone` and the number of players.

The clock is `SN2GameState.TimeOfDayComponent` (`GetTimeOfDay`, an hour and a minute, and
`GetDayNumber`). The weather is the sky actor's `UWEWeatherSyncComponent`
(`GetIsWeatherEnabled`, `GetCurrentWeather`), a `UWEWeatherTypeBase` whose `Name` the agent
words: the game has `Clear`, `ClearGameStart`, `SparseClouds`, `CloudyA`, `CloudyB`, `Misty`,
`DistantStormy`, `StormA`, `StormB`, `StormQuick` and the menu's `LobbyWeather` (seen in
0.2.0.2). The component is found by a search of the game's objects, at most every 10 s.

## Map

The game has no map, so `tools/mapgen/subnautica2.py` draws one: a chart of the seabed
from above at 0.2 m per pixel, coloured by depth, lit by a low sun, with depth contours
every 25 m (every 100 m stronger).

What a diver sees as terrain is mostly not the seabed: the level's Landscape actors (618
pieces) are the sand, and on them stand 196,000 copies of 3,300 static meshes, of which
the rocks, plateaus, spires, caves, coral domes, wrecks and ruins are the terrain. Both
are drawn from straight above on the GPU (`tools/mapgen/topdown.py`, which draws a mesh's
copies as instances), which gives the height of the topmost surface per pixel. Meshes are
picked by name (`mesh_class`): rock is the seabed's colour, coral, structures and tar keep
a tint (the Tar Delta's lakes, rivers and falls are drawn nearly black, its Great Jaws'
shells as coral), plants are left out (a kelp forest isn't terrain), and so are the merged
stand-ins the engine shows for far-away scenery, which are the same rocks again.

The map's square is 3.4 km a side, around today's 2.7 km by 1.9 km world. The world's edge
is the game's own boundary line (`BP_EdgeOfWorld_C`'s spline): nothing outside it is drawn
or pinned, since the level already holds blocked-out parts of regions the game hasn't
opened. The Tar Delta (0.2.0.0) took 0.8 km of the room north of the first edge; what's
left around the edge is for the regions to come.

**Biomes.** The game shows no biome names. The zones it fills with life
(`UWEBoxWorldZone`, 206 boxes) each name a region asset (`DA_CGShallows`,
`DA_AR-PowerPlant`, `DA_Scorpius`, …), whose own names are the developers' ("OR - Power
Plant", "Scorpius"); the map names them as players do (`REGION_NAMES`) and outlines them.
A region with no name there stops making the map, which says the game's name for it:
that's a new region after an update, and it needs a name, a colour and a biome in
`game.json` (so an app release) before the map can go out. The Tar Delta is one region in
the data: the areas players tell apart in it (Great Jaw Farms, Tar Flats, Tar Trenches, …)
aren't zones of their own, so the map can't outline them.

**3D.** The ground is the Landscape alone, and the rocks, spires, coral and wrecks stand on it
as models in the game's own colours, with 30% of the chart's depth colour over them so
depth still reads. The shaders aren't in the game's files, so a material's colour is
worked out from what its parameters are called (`Paints`): most of the world is
`M_LayerStandard`, a colour texture or a grey one that a row of a colour curve atlas
colours, then a tint, saturation and hue; what people built is `M_Trimsheet_LayerStandard`,
coloured by its own curve atlas. Each material is one average colour: no textures, which
would cost texture coordinates in every vertex and a texture sheet. Glass, the shadow
casters and water volumes of bases aren't drawn. The same rock is often painted differently
from one biome to the next, and each paint job is a model of its own; one with fewer than
30 copies is drawn like the closest in colour with more, or the pack would place those
copies one by one and grow to two and a half times its size. The ground's pictures and the
far-away zooms keep the chart's colours.

The Landscape is several sheets laid over each
other, which one grid of heights would join with walls that aren't there. Where a sheet ends
(`sheet_ends`) and past the world's edge, the ground's pictures are see-through, and the app
leaves a hole.

## Pins

`tools/pins/subnautica2.py`, from `world.json` alone: every actor placed in the level, the
data assets its class carries, and the texts on it. About 18,200 pins. Names come from
the game's own data, not from a list:

| Category | From |
|---|---|
| Blueprint fragments | Classes whose scan data the scanner files as technology (`UWEScanData`, `ScanObjectType::Tech`) and that are scannables by name or pay a consolation prize once known, named by it, with how many scans unlock it |
| Databank scans | The rest of what the scanner files as technology: the Leviathan Harp, the Orrery, Axum barricades |
| Resource deposits, nodes, loose resources | `BP_ResourceDeposit_*`, `BP_ResourceNode_*`, `BP_WorldPopSpawned*` and loose items, named by what they drop or are (`UWEResonatableData`, `UWEItemType`); the ones carried by hand (`/Resources/MegaResources/`) by the scanner's name |
| Regrowing resources | Classes that grow something back (`SeedClass` on their parts): plants, coral pads, the Great Jaws' lithium, methane clathrate, named by what they grow |
| Black boxes, audio logs, story signals, terminals | Their own text (`VisibleText`, `SignalText`) |
| Great Jaws | `BP_Clamthulu_C` and its young |
| Data cards | What they unlock (`AssetToUnlock`) |
| Wrecks, bunkers, tech sites, anomalies, tailings sites | The Scanner Station's own signals (`BP_ScannerStationSignal_C`, by tag) |
| Abandoned bases | Their signs (`BP_AbandonedBaseSign_C`) |
| Oxygen sources | Oxygen plants, air sacs and air fissures, named as the scanner names them |
| Caves | The developers' list of named places (`SN2GotoLocation`): the game names no cave itself, so these are their working names |

Resources placed by the game's world population are in the level files as placed, so no
in-game export is needed.

A pin's id is made of its category, name and position, so marks on it stand as long as
those do. 0.2.0.0 renamed about 240 things ("Oxygen Tunic" to "Oxygen tunic", black boxes
to their owners' full names): those pins have new ids, and marks made on the old ones
aren't carried over.

## Teleport

`Actor.K2_TeleportTo` on the player's pawn: their body, or the vehicle they pilot, which
then goes with them. The game moves the player to the nearest free spot and refuses when
there's none, which right on the seabed is common, so a few heights above the spot are
tried.

A spot on the map has no depth of its own. The player goes to land that stands out of the
sea there, or else to the surface over the spot, where there's air, and the app says so.
A pin has its own depth and is teleported to exactly.

Joined to someone else's world, the teleport is the same local move; whether their game
lets it stand hasn't been seen (there's no server call for it: the cheat commands that
move a player are off in release builds).

The host moves another player with the same `K2_TeleportTo` on their pawn (`MovePlayer`).
The app waits to see them there for a second before it says so, as their own game could put
them back. A guest has no way to move anyone. Untested with a second player.

## Live

- **Other players**: `GameStateBase.PlayerArray` → `PawnPrivate` (their body or their
  vehicle), `PlayerNamePrivate`, and their colour (`UWEGameplayPlayerState.GetPlayerColor`).
- **Signals**: everything the game's HUD and PDA list is a "ping" in
  `SN2GameState.PingSystemComponent.ActivePings`: beacons, bases, the lifepod, vehicles,
  tracking tags, story signals, other players' pings. They come through as markers, by
  kind (`UWEPingData.IdentifierTag`: `Ping.Beacon`, `Ping.Vehicle`, …), except those the
  player hid in the PDA (`IsPingHiddenForPlayer`) and the ones that only flash up as the
  answer to a scan.
- **Death and the black box**: the player's body stays, dead, until they respawn
  (`UWEHealthSetComponent.IsAlive`); the black box with their things is the
  `Ping.PlayerDeath` ping they own. Health is read only from an `SN2PlayerCharacter`:
  when the body (`MainPlayerCharacter`) isn't known the pawn stands in for it, and while
  piloting that's a vehicle, which has no health component where the player's is.
- **Pings**: `UWEPingSystemCommandComponent.ServerAddPlayerPing` on the player's
  controller, with the `Ping.Player` data: the ping players make by pointing, which
  everyone in the world sees. The player's pins don't go on the HUD (`game_map` is off):
  every one would be a signal on everybody's screen, and saved with the world.
- **Routes**: none. Creatures find their way with Mercuna's 3D navigation; there's no
  navigation mesh for a player, and under water the way is a straight line, which the
  tracking compass already shows with how far up or down.

- **Creatures**: every creature the game simulates is registered with its range trackers
  (`UWERangeTracker`, world subsystems that tell things how far the players are), so
  `Peers.Objects` is the list of them, with no search through the game's objects. The
  trackers themselves are found once per world, all of them that belong to it: another
  world's (the menu's scene) can come first in the game's objects. A creature is a `UWEAIPawn`, named by its archetype's tag (`AI.Archetype.Houndgar`), within
  120 m, the nearest 48. One whose AI has decided to go after a player
  (`GetDecisionTarget`) is hostile, for the danger alert; that's only known where the
  world runs. Their pictures are the game's own
  (`IconBaker_Creatures`), matched in `CREATURES` in `tools/mapgen/subnautica2.py`.

Not built yet: vehicles' own state, and marking blueprint fragments found from what the
player has scanned (`UWEScannedActorsComponent`).

## Cost

Measured with a release agent in a reef with 25 creatures in range: a read takes 0.05 ms
at the median, 0.5 ms at the 95th percentile (the twice-a-second read of creatures and
signals) and 0.6 ms at the 99th. The first read in a world takes about 0.2 s once: finding
the range trackers and the save system is a pass over the game's objects. The provider
logs these figures after its first thousand reads.

## Testing

Two throwaway single-player worlds made through the menus (synthetic clicks reach them):
`savegame_0`, Creative, kept; and a Survival one, not saved. Seen in the game:

- attaching at startup, the type dump, no panics over the session;
- live location and heading against the game's compass (north is -Y) and its depth gauge;
- the save as the world, with its name, and another save as another world;
- the clock; the game's signals as markers with their names and icons (the lifepod, an
  abandoned base);
- a ping from the app showing in the game as the player's own ping;
- teleport to a pin 560 m away at 144 m depth (it put the player in front of the Tadpole
  Fragment the pin stands for), to a pin nearby, and to a spot on the map (the surface);
- creatures by name around the player;
- on 0.2.0.0, with no change to the provider: attaching, location, the save, the clock,
  signals, a ping from the app, and teleports to the Leviathan Harp in the Tar Delta
  (570 m down), the Power Plant and the lifepod; the Tar Delta's map, biome and pins in
  the app;
- nothing reported at the main menu;
- the map, pins, biome names, depth line and mini-map in the app while playing.

Not seen: a creature counted as hostile, dying and the black box (in Survival the opening
sequence keeps the player from harm, and playing through it wasn't done), beacons, bases
and vehicles as signals (they're the same list as the ones seen), and anything that needs
a second player: other players, hosting, a joined player's world id, ping and teleport.

## Map data

```sh
dotnet run -c Release --project tools/mapgen/subnautica2-extract -- --game "D:/SteamLibrary/steamapps/common/Subnautica2" --mappings "%TEMP%/game-maps-unreal.usmap" --oodle <oo2core_9_win64.dll> --out <data dir>
.venv/Scripts/python -I tools/mapgen/subnautica2.py --data <data dir> --out games/subnautica-2
python -I tools/pins/subnautica2.py --out games/subnautica-2 <data dir>/world.json
```

The extract takes about seven minutes and the map ten more. `--engine` is the engine
version the files are read as: CUE4Parse's own `GAME_Subnautica2` profile by default,
which reads 0.2.0.0 (UE 5.7). The game's first builds (UE 5.6) read as `GAME_UE5_6`, and
with the wrong version meshes can't be read, which the tool says and fails on. After a
game update that moves to another engine version, pass that version, or update CUE4Parse
if its profile has moved on.

After any game update: take the type mappings from the running game again, then run the
three commands. Making the map stops at a region it has no name for, and
`git diff --stat games/subnautica-2/pins.json` with the pin tool's counts shows what came
and went.

The packages aren't encrypted. Reading them needs the type mappings of the running game
(see [Engine access](#engine-access)); the first map was made with the community's
mappings for the same build.
