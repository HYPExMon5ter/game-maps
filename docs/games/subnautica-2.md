# Subnautica 2

Unreal Engine 5.6.1 (the game's own build of it; early access build 131439, Steam build
25400633), Steam app 1962700, process `Subnautica2-Win64-Shipping.exe`. The game's code is
the module `Subnautica2` and about sixty `UWE*` plugins (`UWEPingSystem`,
`UWESaveSystem`, …). No anti-cheat. Provider: `crates/agent/src/provider/subnautica2.rs`.

> **Status.** The map, the pins and the tools are made from the installed game's files and
> checked against them. The provider is written from the game's type names and compiles,
> but hasn't run in the game yet: the first launch stopped at Steam's EULA prompt, which
> is the owner's to accept. Everything under [Live](#live), [World](#world) and
> [Teleport](#teleport) is to be checked in the game, with the member names against a type
> dump from the running game (see [Engine access](#engine-access)).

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

Class and member names were taken from the modding community's header dump of this build
(the `Subnautica2Modding/Subnautica2-Project` repository) until the agent's own dump can
be made: a development build of the agent writes `%TEMP%\game-maps-unreal-types.txt` and
`%TEMP%\game-maps-unreal.usmap` the first time it attaches.

## World

Positions are Unreal centimetres; the sea's surface is Z = 0, so depth in metres is
-Z / 100 (`seaLevel` in `game.json`, which makes the app show depths). The world is a
single level, `L_Main`, with World Partition: 5,056 streaming cells.

The loaded save is `UWESaveGameSubsystem.SaveContext.ActiveSave` (a `UWESaveGame`): its
`MetaData.SaveId` is the world id and `MetaData.DisplayName` its name. The subsystem is
found once in the object table. A save is only loaded where the world runs, so a player
who joined someone has the session to go by instead: `SN2GameState.GameSessionId`, which
everyone in the session shares. It's also the play-together session id
(`session:<id>`). Single player, hosting or joining comes from
`KismetSystemLibrary.IsServer` / `IsStandalone` and the number of players.

The clock is `SN2GameState.TimeOfDayComponent` (`GetTimeOfDay`, an hour and a minute, and
`GetDayNumber`).

## Map

The game has no map, so `tools/mapgen/subnautica2.py` draws one: a chart of the seabed
from above, coloured by depth, shaded as relief, with depth contours every 25 m (every
100 m stronger).

What a diver sees as terrain is mostly not the seabed: the level's Landscape actors (624
pieces) are the sand, and on them stand 184,000 copies of 2,900 static meshes, of which
the rocks, plateaus, spires, caves, coral domes, wrecks and ruins are the terrain. Both
are drawn from straight above on the GPU (`tools/mapgen/topdown.py`, which draws a mesh's
copies as instances), which gives the height of the topmost surface per pixel. Meshes are
picked by name (`mesh_class`): rock is the seabed's colour, coral and structures keep a
tint, plants are left out (a kelp forest isn't terrain), and so are the merged stand-ins
the engine shows for far-away scenery, which are the same rocks again.

The map's square is 3.4 km a side, around today's 2.7 km by 1.1 km world. The world's edge
is the game's own boundary line (`BP_EdgeOfWorld_C`'s spline): nothing outside it is drawn
or pinned, since the level already holds blocked-out parts of regions the game hasn't
opened. The room north of the edge is where the next region is.

**Biomes.** The game shows no biome names. The zones it fills with life
(`UWEBoxWorldZone`, 206 boxes) each name a region asset (`DA_CGShallows`,
`DA_AR-PowerPlant`, …); the map names those as players do (`REGION_NAMES`) and outlines
them. Which zone is "Metal Farms" and which "Overgrown Ruins" follows the wiki's order,
not something the game says: worth checking against the game.

**3D.** The same heights are the 3D view's terrain (`3d/dem`, 2 m pixels).

## Pins

`tools/pins/subnautica2.py`, from `world.json` alone: every actor placed in the level, the
data assets its class carries, and the texts on it. About 10,400 pins. Names come from
the game's own data, not from a list:

| Category | From |
|---|---|
| Blueprint fragments | Classes whose scan data the scanner files as technology (`UWEScanData`, `ScanObjectType::Tech`), named by it, with how many scans unlock it |
| Resource deposits, nodes, loose resources | `BP_ResourceDeposit_*`, `BP_ResourceNode_*`, `BP_WorldPopSpawned*` and loose items, named by what they drop or are (`UWEResonatableData`, `UWEItemType`) |
| Black boxes, story signals, terminals | Their own text (`VisibleText`, `SignalText`) |
| Data cards | What they unlock (`AssetToUnlock`) |
| Wrecks, bunkers, tech sites, anomalies, tailings sites | The Scanner Station's own signals (`BP_ScannerStationSignal_C`, by tag) |
| Abandoned bases | Their signs (`BP_AbandonedBaseSign_C`) |
| Oxygen sources | Oxygen plants, air sacs and air fissures, named as the scanner names them |
| Caves | The developers' list of named places (`SN2GotoLocation`): the game names no cave itself, so these are their working names |

Resources placed by the game's world population are in the level files as placed, so no
in-game export is needed.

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
  `Ping.PlayerDeath` ping they own.
- **Pings**: `UWEPingSystemCommandComponent.ServerAddPlayerPing` on the player's
  controller, with the `Ping.Player` data: the ping players make by pointing, which
  everyone in the world sees. The player's pins don't go on the HUD (`game_map` is off):
  every one would be a signal on everybody's screen, and saved with the world.
- **Routes**: none. Creatures find their way with Mercuna's 3D navigation; there's no
  navigation mesh for a player, and under water the way is a straight line, which the
  tracking compass already shows with how far up or down.

Not built yet: creatures and the danger alert (`UWEAIPawn`s near the player; a
leviathan's attention would be worth a warning), vehicles' own state, and marking
blueprint fragments found from what the player has scanned (`UWEScannedActorsComponent`).

## Map data

```sh
dotnet run -c Release --project tools/mapgen/subnautica2-extract -- --game "D:/SteamLibrary/steamapps/common/Subnautica2" --mappings "%TEMP%/game-maps-unreal.usmap" --oodle <oo2core_9_win64.dll> --out <data dir>
.venv/Scripts/python -I tools/mapgen/subnautica2.py --data <data dir> --out games/subnautica-2
python -I tools/pins/subnautica2.py --out games/subnautica-2 <data dir>/world.json
```

The extract takes about ten minutes and the map a minute or two. `--engine` is the engine
version the files are read as (`GAME_UE5_6` by default). CUE4Parse's own
`GAME_Subnautica2` profile is for the newer engine of the game's experimental branch: with
it this build's meshes can't be read, which the tool says. After a game update that moves
to another engine version, pass that version.

The packages aren't encrypted. Reading them needs the type mappings of the running game
(see [Engine access](#engine-access)); the first map was made with the community's
mappings for the same build.
