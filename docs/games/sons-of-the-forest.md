# Sons of the Forest

Unity 2022.2, IL2CPP (metadata v29), no anti-cheat. Steam app 1326470.

## Map

- Surface terrain: `TerrainData` "Site2Terrain" in `sharedassets7.assets`, used by
  "Site02Terrain Tess" in scene `level7`. Heightmap 4097², 0.9765625 m/sample;
  height scale 752.94; terrain origin (-2000, -19, -2000), so it covers
  x, z ∈ [-2000, 2000].
- Validated against two independent reference points (game position → terrain
  height): errors under 0.1 m.
- Splat maps (3 × RGBA, 2048²) live in `resources.assets`. There are 12 terrain
  layers (sand, dirt, rock, grass, forest ground, …), some only named `Layer8` and so
  on, so colors go by each layer's diffuse texture name. UnityPy returns images top row
  first while the heightmap's row 0 is min z, so splat maps are flipped to match.
- The ocean surface is at y = 14 (`Atmosphere/CrestOcean` in `level7`), not 0. Ground
  below that only counts as sea if it connects to the map's edge.
- Rivers and lakes are meshes under `Streams` and `Lakes` in `Site02StreamsAndLakes`
  (build scene 13, `level13`). Their terrain is carved, so they don't show in the
  heightmap. Materials containing `TerrainBlend` are moss on the banks, not water.
- Validated against data the render doesn't use: all 80 `WorldUnderWater` spawns are in
  water, 99% of the 2,181 `WaterStimuli_*` markers are within 4 m of it, and there's
  next to no ocean inside the `SonsOceanOccluder` boxes.
- Icons (white glyphs on transparent backgrounds, trimmed to the glyph): the GPS icon
  set (`items_assets_gpslocatoritem_*.bundle`), the cave icon (`uishared_assets_all_*`),
  and every inventory item icon (`<Item>Icon` textures in `resources.assets`, named by
  each item's `ItemUiData._icon`).
- The island is drawn from above on the GPU with the game's own ground textures and every
  tree, plant, rock and building it places (`tools/mapgen/sotf_scene.py`). The plants are
  the `WorldObjectGroupCache` in `sharedassets7.assets`; the buildings and camps are in
  scenes `level11` and `level12`.
- Generator: `tools/mapgen/sotf.py` (`--icons-only` for icons, `--preview-only` for a quick
  look). The picture is 16384 px (0.24 m per pixel), in XYZ tiles
  z3–9, with the island on tile (3,3) at z3 (see `projection` in `game.json`). An
  eighth of the world wide, so 32:9 screens can still center the island.
- `biomes.bin` (`tools/mapgen/biomes.py`, `--biomes-only` for it alone): land, fresh water
  (where the rivers and lakes are over the ground), snow (where the map is mostly white,
  15 m over `SNOW_LINE`) and the sea the ocean reaches, 1024 cells a side.

## Agent members (looked up by name at runtime)

| Use | Member |
|---|---|
| Player position | `TheForest.Utils.LocalPlayer` `<Transform>k__BackingField` / `_transform` |
| Camera direction | `LocalPlayer` `<MainCamTr>k__BackingField` / `_mainCamTr` |
| Cave state | `LocalPlayer.get_IsInCaves()` |
| Teleport | `LocalPlayer.TeleportTo(UnityEngine.Vector3)` |
| Other players | `PlayerTracker._instance` → `AllPlayers` (List) |
| Player name/color | `Sons.Multiplayer.Client.CoopPlayerRemoteSetup` `_cachedPlayerName`, `_cachedPlayerColor` |
| Chat open (suppress hotkey) | `TheForest.UI.Multiplayer.ChatBox` `<IsChatOpen>k__BackingField` |
| Ground height for teleports | `UnityEngine.Terrain.activeTerrain.SampleHeight(Vector3)` |
| Cave systems (teleports, export) | `Sons.Areas.CaveSystem`: `IsInsideExtents(Vector3)`, `DoForcedEnter`, `DoForcedExit`, `GetAreaMask`, `_areaId`; `CaveEntranceManager.get_CurrentAreaMask` |
| Live GPS markers, Kelvin | `Sons.Gameplay.GPS.GPSLocator._activeLocators` (static `List`), `Position()`, `get_IconData()._icon`; Kelvin's tracker has the `RobbyLogo` icon |
| Nearby creatures | `Sons.Ai.Vail.VailActorManager._instance._activeActors` (`List<VailActor>`), `get_TypeId()` / `get_ClassId()` (enum names: Cannibal and Creepy are hostile, Animal is wildlife), `IsDead()`. Kelvin (`Robby`) is left out: his GPS tracker already shows him. Friendly ones (Virginia) are companions in the app: listed with the players, selectable, trackable, and teleport targets. Pictures are drawn from the models (`CREATURES` in `tools/mapgen/sotf.py`) |
| Loaded save | `Sons.Gameplay.GameSetup.GameSetupManager.GetSelectedSaveId()` (a `UInt32`, 0 for a new game until it's saved) and `GetSaveGameType()` (`SinglePlayer`, `Multiplayer` when hosting, `MultiplayerClient`; `Default` for an unsaved new game) |
| Multiplayer session | `Sons.Multiplayer.CoopLobbyManager.GetActiveInstance()` → `CoopLobby.get_LobbyId()` (a `CSteamID`), else `GameServerManager.ServerId` on dedicated servers; the player's name from `Steamworks.SteamFriends.GetPersonaName()` |
| Kelvin's condition and orders | `VailActor.GetRobbyCallbacks()` is his `Sons.Gameplay.Robby`: `IsAlive()`, `_injuredState`, `_activeOrder`, `_followTransform`, and the order lists in `_orderData`. Orders go through `ServerGiveOrders(OrderType, Int32, Int32, Transform)` on the host and `ClientSendOrders(OrderType, Int32, Int32)` on clients; the first number is the index in the order's list, the second the `DropLocationType` for fetching. `LocalPlayerHelpUp()` helps him up (it walks the player to him) |
| Companion stats | `VailActor.GetHealth()`, `GetMaxHealth()`; `GetStatsManager()` → `VailStatsManager.GetStatsManager()` → `StatsManager.get_Stats()`, each `Stat` with `GetName()`, `Sample()`, `GetMax()` |
| Time, season, weather | `Sons.Environment.TimeOfDayHolder.GetTimeOfDay()` (`_timeSpan`), `GPSTrackerSystem.GetDaysSurvived()`, `SeasonsManager.get_ActiveSeason()`, `TheForest.World.WeatherSystem.Instance` |
| Player dying | `LocalPlayer.Stats` → `PlayerStats.IsDying()`, `IsDead()` |
| Dropped bag | `TheForest.Player.Actions.PlayerRetrieveDroppedInventoryAction`: `_isInventoryDropped`, `_droppedInventoryPosition`. The game picks the spot, which can be tens of meters from where you died. Found by searching objects, once per world and after a death |
| Route checks, breadcrumbs | `UnityEngine.Physics` rays and sphere sweeps against the world layers (`Default`, `TreeWS`, `Culling*`, `Prop`, `BasicCollider`, `Blocker`, and `Terrain` above ground); player, character, item and trigger layers are left out |
| Item names (export) | `ItemDatabaseManager.ItemById`, `ItemData.get_Name/get_Type/get_UiData`, `ItemUiData.GetTitleLocalized()` |
| Frame hooks | `RenderPipelineManager.DoRenderLoop_Internal`, `EventSystem.Update` (menus only in this game), `Sons.Input.InputSystem.LateUpdate`, `FirstPersonCharacter.Update` |

If a game update renames something, the agent logs which members failed to resolve
(Settings → App → Connection to the game) and turns off only the affected feature.

## Verified in game (2026-11-02, main menu + new Peaceful game, single player)

- Injection at game start, resolution of all members above, and every frame hook installed.
- Hot-swapping an outdated agent while the game runs, and reconnecting after app restarts.
- M opens and closes the overlay, and focus returns to the game. The overlay draws
  over the borderless game.
- Live position: player Y 385.39 matched the terrain height of 385.39 at the same x/z.
- Teleport with ground snapping, and teleport back to an exact position.
- HUD mini-map over gameplay.

Verified again on 2026-11-05: the agent loads with every system found, and teleporting into
Cave GA reported the player indoors and marked the cave found.

## Pins and points of interest

- Once a world is loaded, every pickup on the island exists as a (mostly inactive)
  `PickUp` component, so a single in-game export right after starting a new game
  captures them all (~2,900, with every unique item). Wild plants are the exception:
  they're spawned procedurally around the player, so they're left out of the pins.
- Most of them are in the built scenes too (checked 2026-12-04): 2,212 `PickUp`
  components, 1,460 in `level11` and the rest in the cave and bunker scenes (levels 15 to
  38), with 870 `ContainerItemSpawner`s that fill containers when the game runs and 13
  `VirtualPickupSwitcher`s. Reading them from the files would take the item id
  (`_itemId`, a script field: player builds carry no type trees, so its layout has to come
  from `global-metadata.dat`), the items containers spawn, and everything else the export
  records (item names and icons, GPS locators, cave triggers, the cave scans). Not done:
  the export is still how the pins are made. Only the Addressables have a few more (7,
  in prefabs).
- Export: Settings → App → For developers → Export world data (`AppMessage::ExportWorld`).
  It records pickups (item id, name, type flags, title, icon), GPS locators, cave
  triggers, terrain height, and the cave system containing each object.
- `tools/pins/sotf.py` turns exports into `pins.json`: categories from item type flags
  and names, readable names from the localized titles, `caves` layer for anything
  inside a cave system or more than 4 m below the terrain, cave/bunker names from the
  GPS entrance markers (cave triggers share an area id per cave), and each entrance
  lists the notable loot inside.

## Caves and bunkers

- Caves and bunkers are marked found once the player has been inside (`visitInside` in
  `game.json`), from the caves layer the agent reports as `indoors`.
- The game has no map marks a player can place, only GPS locators it places itself, so
  in-game pins aren't possible here.
- Cave layouts: the world export also scans every `CaveSystem` (`cave_scan.rs`). It
  force-enters the cave (its colliders only exist while "inside"), waits 30 frames, then
  casts rays down from just below the terrain on a 1 m grid with terrain, water and
  triggers excluded. Mesh colliders are one-sided, so the rays pass through cave
  ceilings and stop on floors. An upward ray measures each floor's headroom: at least
  1.6 m is a walkable floor, less is the top of solid rock. The scan runs within an
  8 ms per-frame budget (about 30 s for all 14 caves and bunkers), then restores the
  player's cave state. `tools/mapgen/sotf_caves.py` renders the floors (relief-shaded,
  with dark walls) into the transparent `tiles/caves` layer shown in the Underground view.
- Cave bounds come from the cave's extent colliders, or from the objects known to be
  inside it (±40 m).
- Cave interiors only get collision and lighting once the game puts the player in that
  cave (normally via entrance triggers). Teleports to a cave call `DoForcedEnter` on the
  cave system containing the destination, and `DoForcedExit` on any other the player is
  in, before `TeleportTo`. Without it the player falls through and the game rescues them
  to the surface.
- A cave's extents reach past its entrances and up through the ground above it, so being
  within them doesn't mean underground. The app says which layer a teleport is for;
  entering the cave at a surface spot leaves the game in cave mode outside: dark, black
  walls, and the map on Underground.
- Which caves the player is in comes from `CaveEntranceManager.get_CurrentAreaMask` and
  `CaveSystem.GetAreaMask`. `_isActive` on the cave system stays false either way.
  `DoForcedExit` also clears the deep cave state (`IsInDeepCaves`).
- The map follows the player underground using `IsInCaves` or a position more than
  4 m below the terrain.

## Cave water

- Water in caves and bunkers is on the Water layer (4) of their scenes: flat surface
  meshes (`Lake Polygon`, `_LakeCave<x>LOD0_`, Cave D's `LakeAGroupNoFreeze`, stream
  surfaces; lower levels of detail are `...LOD1_`, `...LOD2_`) and volumes
  (`_LakeCave<x>Zone_`, `WaterZone`, `SwimVolume`). `sotf_3d.py` keeps the surfaces'
  upward faces within each cave's collision bounds as `build/water-<id>.bin`.
- The cave scan's floor rays skip the Water layer, so lake beds are scanned. `sotf_caves.py`
  rasterizes the surfaces onto each cave grid: a floor up to 40 m under a surface with
  open water above it becomes a swim node at the surface's height (wading depth, under
  0.4 m, is walked as it is), marked in `nav/cave-<area>-water.bin` (a bit per node).
  Routes cross water at the surface and may drop into it from any height.
- Jumping into water added about 11% more reachable floor to Cave B, little elsewhere.
  What cut caves into parts was ropes and underwater passages (below).

## Ropes, ziplines and dives

- Climbing ropes are `ClimbingRopeRock` objects (numbered copies: `ClimbingRopeRock (3)`)
  in the cave scenes and some in the Addressables cave bundles, with `TriggerTop` and
  `TriggerBottom` grab points. Ziplines are `ZipLineController` with `AnchorA` and
  `AnchorB`. Off ones are left out, except under a part the game turns on once a cave
  is opened (`CaveHExternalOpened`). 19 ropes and 2 ziplines in all (2026-11-10).
- `sotf_3d.py` writes them, and the water volumes as triangles, to `build/` (by cave;
  not in the map pack). `sotf_caves.py` snaps each rope end to the nearest floor within
  5 m across and 3 m up or down (a ledge's edge often has no floor in the scan), and
  lists the node pairs as `links` in `caves.json`. All 19 ropes link.
- Verified in game (2026-11-10): hold E at a rope's bottom to grab it (a tap doesn't),
  then W climbs about 1.2 m/s; it lets go on the ledge at the top. A zipline only offers
  its prompt (a tap of E) at the high end: there's none at the low end, and the rope is
  out of reach from the floor there. The ride stops about 1.5 m short of the low anchor
  and drops the rider onto the floor under that spot, which is where the link lands
  (Cave B's: the game put the player within 0.1 m of it).
- Dives: floors inside a water volume, with the water at least 1.7 m over them and rock
  in between (else they're open water, swum at the top), marked in
  `nav/cave-<area>-dive.bin`. A volume whose column has only its top face reaches down to
  its lowest point. Underwater, routes swim up and down freely; a meter under water
  costs the same as one walked, plus 2 m for going under (so routes don't bob in and
  out). Teleporting to a dive node in Cave F put the player under water.
- On 150 random trips per cave, ropes, ziplines and dives made 24 more routable in
  Cave B, 34 in Cave F and 19 in Cave G. Searches average under 10 ms, 76 ms at worst,
  in the worker.
- The in-game walk check skips climbed, ridden and swum legs: it walks the floor and
  would call them blocked.

## Cave collision

- `sotf_3d.py` reads each cave's collision from the game files. Caves A–G each have a
  collision prefab in Addressables, `caves_assets_cave<x>_*.bundle`, with parts named
  `CaveCollision<Kind><Letter>` (Floor, Walls, Ceiling, Rocks, Flowstone, Cliffs) already
  in world coordinates. Cave D nests
  its halves twice (`CaveDCollisionAddressable/CaveDCollisionAAddressable` and
  `CaveDCollisionAAddressable` at the root), so parts are deduplicated by mesh and matrix.
- The cave and bunker scenes add their static colliders on layer 22 (`BasicCollider`),
  minus their `*External*` roots (set dressing around the entrances). Bunkers are mostly
  box colliders, Cave H has no prefab and is only scene colliders, and the Luxury
  bunker's scene (`BunkerLuxury`, level 26) also holds Cave E. Their meshes live in
  sharedassets 7, 11, 15 and 20 and resources.assets.

## Filling the cave scans from collision

- The in-game scan caps a cave at 1200 cells a side (Cave D is 1642 m across: its east
  end was cut off) and found almost nothing in parts of `CaveD_Expansion`. `sotf_3d.py`
  scans each cave's full collision offline the same way (`mesh3d.floor_scan`: surfaces
  facing up are floors; headroom up to the first surface above facing down, or the
  terrain; ceilings included; nothing above the terrain), to `build/floors-<id>.npz`.
- `sotf_caves.py` grows each scan to that collision's extent and adds the floors it has
  that the game's scan doesn't.
- Both scans kept three floors per cell (four now, below). Keeping the highest three cut caves apart
  (found 2026-11-10): where tunnels stack, the outer tops of rocks buried in the ground
  (one-sided collision: nothing inside solid ground stops a ray, so they look like
  floors open to the sky) and the tops of rock between tunnels took the slots, and
  dropped the tunnel under them. Cave D was eight big pieces routes couldn't join,
  Cave G three, Cave H four. Now the offline scan looks at eight surfaces per cell and
  keeps (`mesh3d.pick_floors`) floors with room to stand and a ceiling first, then
  floors open above, then the rest; the room over a floor stops at the next floor above
  it too. The in-game scan still keeps its highest three; the merge applies the same
  rule to both.
- Collision is made of pieces, and rays fall through the slits where two meet, which a
  player walks over. The offline scan bridges gaps of up to 2 cells between floors with
  room to stand at the same height (within 0.5 m), where the gap has a ceiling over it
  at about their headroom: solid rock between two tunnels has none (collision faces
  into the tunnels), so it isn't bridged.
- Bunker stairs are box colliders with a negative height (`7.5 x -0.2 x 2.6`). Unity
  takes a box's size as its absolute value; read as is, the box came out inside out, its
  top facing down, and no flight of stairs was a floor (fixed 2026-11-12).
- The cave grids keep four floors per cell (`NAV_LAYERS`; the in-game scan keeps three).
  Bunker Residential's stairwells stack four flights, and Cave D's main entrance joins
  the rest of the cave by two ropes, one above the other at (206, 164..212, -676): with
  three floors, a rope end's floor fell out and the rope linked nothing. Where a cell
  has more floors than it keeps, those with room to stand (2 m) come before those with
  only crouching room (the slab under the next flight up has 1.6 m).
- Checked in game (2026-11-12): a route from Cave D's main cave to Artifact Piece D
  climbs both ropes, and the walk check passes it. The two tunnels that cross near
  (201, 160, -675) don't join there: between them is a 2 m hole down to the tunnel at
  142 m (a teleport onto the narrow ledge at 159 m dropped the player through it).
- Pieces routes still can't join (2026-11-12), none with a pin in it except one: Cave
  D's straight tube from (-28, 341, -648) down to (272, 232, -504), deep under the
  mountain and unlit, which a player slides down (it's steeper than they can stand on),
  and a few small pieces near it; Bunker Residential's entrance and exit rooms, whose
  tunnels to the bunker aren't in its collision files (they're in the game, the
  in-game scan has part of them); Bunker C's buried roof; and Bunker Entertainment's
  32 m² ledge with the Hang Glider Launcher blueprint.
- Cave routes that can't reach their target (it's under water, or up a climb) go to the
  nearest walkable spot instead, marked incomplete; the map draws the rest of the way as
  a faint dotted line.

## Teleports into caves

- A cave's collision streams in a few frames after the game switches it on, so a
  teleport straight into one could land before its floor and fall through (it killed
  the player once, from the surface into Cave F). The agent now holds the player at the
  spot each frame until there's floor within 4 m under it (up to 5 s), then sets them
  down once more.

## 3D view

- The surface is the terrain's own heights, up to zoom 7 (about 0.98 m per pixel), with the
  game's trees, rocks and buildings on it as models. What's shorter than 3 m stays painted
  on the ground: undergrowth as models (down to 1.5 m, over a million) took 30 MB more and
  only showed at the very closest.
- A plant's outline is in its material's `_Alpha` picture. The alpha of its colour picture is
  how shiny it is.
- Leaves are drawn greener than their pictures (`LEAF_TINT`): the game lights them through
  as well as from above. Its ready-made pictures of far trees (`...CustomBillboard`) have the
  same plain colours as the leaves, to compare with.
- The cave, bunker, snow cave and cellar models are the game's own (`sotf_underground.py`,
  replaced the floors drawn from the routing grids 2026-12-17). A cave's rock isn't in its
  scene: it's modular pieces (`CaveFloor*`, `CaveWall*`, `CaveCeiling*`, `CaveFlowStone*`,
  `IceCave*`) the game places from the island-wide `WorldObjectGroupCache`, the list
  `sotf_scene.py` reads for plants and rocks. The `Cave*PlacedAssets` objects in the cave
  scenes are editor leftovers (`AutoConvertSceneToHoudiniData`: a path to a Houdini json and
  zeroed records). Bunkers are their scenes' rooms and furniture; the cellars are the
  `Cellar*` roots in the buildings scene (level 11), the snow caves the `IceCave*` roots of
  level 19 (their letters aren't the pins': `IceCaveA` is Snow Cave A, `C` is B, `B` is C).
- Some of the pieces' meshes and materials are in files only the scenes or the cache refer
  to (`sharedassets1.assets` for `CaveFloorA`, each bunker's own `sharedassets`): those are
  loaded too, or the floors are missing. Many bunker walls and floors are Unity's own
  cubes, in `Resources/unity default resources`: without it Bunker A was a corridor with
  its furniture floating beside it.
- The small bunkers' corridors are in their `Bunker<X>External` roots, so every root of a
  bunker's scene is read; what's outside is cut away as unseen.
- Left out: what hangs from ceilings, what's see-through or cut out, anything under 1.5 m,
  the `CaveCozy` hulls, rough black shells around the bunkers and snow caves that hide
  the empty space behind the walls, and the black boxes (`PureBlackUnlit`,
  `LightBlockers/Blocker*`) that keep daylight out of the bunkers. Seen from above they'd
  cover what's inside.
- Placed pieces over 40 m are left out too: they're the island's mountain and coastal
  cliffs (`MountainCliff*`, `CoastalCliff*`, up to 360 m), half buried with their middle
  under the ground, that Caves D and F run through. Seen through the gaps between the cave's
  pieces, they lay over Cave D as pale sheets 200 m across. The longest cave piece is 28 m.
- So are the surface's rocks, cliffs and plants whose middle is under the ground near a cave
  (`RockKNoCollide`, `GrayRockRemix*`, `BeachCliffTop*`, …): with no ground drawn over the
  caves, Cave F's entrance had a heap of dark boulders beside it, seen from its mouth. They're
  told apart by how much of them is above the ground: a fifth to a third for the surface's,
  none for a cave's own (`Cave*`) except where its mouth opens, which is kept.
- The rock is buried, and its outsides would cover the caves from above. Only what a player
  can see is kept: eyes 1.6 m over the floors under the caves' pins and the routing grids'
  floors look all around (six 256-pixel views of the full-detail rock), then from every
  other spot over a floor they see, on and on. Walking from floor to floor instead leaked
  through thin walls into the pockets between rooms and hull.
- Triangles face the side Unity's normal is on, (b - a) x (c - a): with Unity's axes as they
  are, that's OpenGL's counterclockwise. Turning z around for OpenGL's handedness also
  turns every triangle inside out; it looked right only with culling off.
- The bunkers and the big caves' rock are simplified as a whole with the surface colours as
  attributes (meshoptimizer, `apps/overlay/scripts/simplify-mesh.ts`), moving by up to
  0.5 m, then cut to what's seen. Cut first, they'd keep every edge the cut leaves (Cave A:
  478k triangles).
- The snow caves, the cellars and the caves' props are cut to what's seen at full detail
  first, then simplified to 0.1 m with meshoptimizer's `Regularize` (even triangles, about
  twice as many). Simplified whole, triangles reached from a seen wall far into the unseen
  rock and were kept whole: the snow caves' ice was all spikes and splinters, the cellars'
  floors lay under rock facets. Telling the simplifier which vertices were seen only made
  them fewer. The cut leaves pinholes (triangles too small or edge on for any eye) that
  would hold every edge around them, so unseen triangles between two or three seen ones are
  kept, twice over, and the models come out much smaller.
- Props are what's not of a rock or ground material (`ROCK`: `HellCaveChunk*`, `CaveRock*`,
  `GrayRockRemix*`, `RockPile*`, …); what's placed is all rock. At 0.5 m the planks,
  ladders and scaffolds were pruned (Cave H's scaffold was gone). Telling props by scene
  instead (what's in a cave's scene, not placed) doesn't do: Cave D's scene holds most of
  its rock (9.6M of its 21M triangles), and finely it came to 39 MB.
- In the snow caves and cellars, groups of pieces under 12 m² all told and more than about
  half a metre from everything else are dropped: debris by Cellar O's ladder and Cellar B's
  floor, rock backs floating about Cellar F. Nearness is measured over points half a metre
  apart on every triangle, or a crate on one big floor triangle would be dropped. The
  bunkers and big caves keep theirs: a bunker's lockers stand apart like that.
- Decals are left out (`DECALS`: materials `Blood*`, `Leak*`, `Trace`, `Crack*`,
  `Puddle*`): the game blends them over the floor; drawn solid they were the dark red strip
  across Bunker A and patches in the Residential and Food bunkers. The cellars' bloody bone
  piles, thoraxes and gibs are models and stay red.
- Floors players can stand on (facing up, with 1.8 m clear above or nothing) are drawn 20%
  lighter, other upward faces (tops of rocks under a low ceiling) 20% darker, so where one
  walks stands out from above (`shade_floors`).
- Cave H's shaft is a tall chamber of rock fins: it's as jumbled from above at full detail.
- Each vertex has the colour of its material's picture there (sampled from a 16x16 copy).
  Meshes carry the colours after their indices (see `mesh3d.py`); apps before 0.13.0 don't
  read them and tint by height as before.
- The water is still drawn from the routing grids (`3d/<id>-water.bin`, `cave_water.py`,
  written by `sotf_caves.py`): where routes swim, at the surface. The game's own lake
  surfaces reach far into the rock.
- Sizes (2026-12-18): 31 areas, 1.53M triangles, 27.0 MB with colours (15.2 MB zipped),
  from 1.18M, 22.0 MB (12.3 MB zipped) before the fine detail, decals and floor shading.
  Cave D is the largest, 9.9 MB (4.8 MB zipped); the snow caves are 75 to 125 KB zipped
  each and the cellars 57 to 469 KB (3.0 MB together). Drawing costs the same as before:
  0.2 to 0.9 ms CPU a frame, the GPU 0.05 to 0.4 ms (1600x1000). A full run takes about
  65 minutes, Cave D 35 of them.
- The models stay one per cave or bunker as before (`cave-a`, `bunker-food`, …), with the
  bounds from `build/groups.json`; the Luxury bunker's includes Cave E. The snow caves and
  cellars are new ones, bounded by their scenes' renderers.
- Terrain elevation tiles are the island heightmap at 4 m per pixel (zoom 3 to 5), about
  0.8 MB. MapLibre scales heights by the latitude in the middle of the view, and the map's
  tile spans about 0° to 41°, so the app recomputes the true-scale exaggeration whenever
  the view settles (when it changes by more than 2%).
- The 3D view draws the rest of an incomplete route as a thinner, fainter line.

## Stability (verified 2026-11-02)

- Alt-tab with the map open closes it, leaving focus in the other app. The pinned
  mini-map hides while another app is in front and comes back with the game.
- Hotkey after refocusing works, including quick taps. Keys typed in other apps are
  discarded, so they never trigger the map later.
- Quit to the main menu, start a new world again, then quit with Alt+F4 from the world,
  Exit from the main menu, or by closing the window: all clean (Unity's normal shutdown
  log, exit in 0–6 s). The agent stops main-thread work in
  `Application.Internal_ApplicationQuit`, and its pipe thread isn't attached to the
  runtime, so shutdown never waits on it.
- Closing the game while the map is open hides the overlay.
- Cave systems are looked up per operation, never cached across frames, because
  objects from unloaded scenes may be reclaimed.

## Also verified in game (same session)

- World export and pins (1,813 pins, 14 categories, 638 underground).
- Teleport into Cave C (Shovel) and the Residential bunker (Katana) and back out; the
  map switched to Underground and back on its own, and the game's GPS switched to the
  cave view.
- Kelvin and live GPS markers on the map; Kelvin in the players menu.
- Overlay placement on a 1920x1080 secondary monitor; layout at 1280x720 to 5120x1440.
- Not yet verified: remote players (needs a second player), Virginia (her GPS icon is
  unknown; she'd show as a generic live marker).
