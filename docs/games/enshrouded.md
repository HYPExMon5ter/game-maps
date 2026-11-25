# Enshrouded

Steam app 1203620, process `enshrouded.exe`, Keen Games' own Holistic engine (Vulkan).
Built against Steam build 26430625 (game build 1287369, version 1.0, November 2026).

Embervale is one fixed world, 10 240 m square, so the map ships as a map pack
(`games/enshrouded/`, see [Map data](#map-data)). Live features come from an agent provider
on a third engine runtime, `crates/keen-runtime` (see [Engine](#engine)).

## Map data

Everything comes from the game's archive (`enshrouded.kfc` and its `.dat` files), read by
`tools/mapgen/enshrouded-extract`, a small Rust tool on Brabb3l's
[kfc-parser](https://github.com/Brabb3l/kfc-parser) (GPL-3.0-or-later, pinned by commit). The
archive's resources are decoded by the reflection data in the executable, so the tool holds
no byte offsets: it names the types and fields it wants.

```sh
cargo run --release --manifest-path tools/mapgen/enshrouded-extract/Cargo.toml -- --game "D:/SteamLibrary/steamapps/common/Enshrouded" export --out <data dir>
.venv/Scripts/python -I tools/mapgen/enshrouded.py --data <data dir> --out games/enshrouded
python -I tools/pins/enshrouded.py --out games/enshrouded <data dir>/world.json
```

About 20 s for the export, 2 minutes for the tiles. `--preview-only` writes a 2048 px
`preview.png` in seconds. The tool's `types`, `texts` and `dump <type> [limit]` commands
list the archive's resource types, print the English text table, and print any resource as
JSON, which is how everything below was found.

### The map

The game draws its own map with a shader from a few textures that share the GUID of the
archive's one `keen::UiMapResource` (`tileCount` 10 x 10):

| Texture | What it is |
|---|---|
| `_map_shader_parameters_baseHeight` | The world's height, 1280 x 1280 (8 m cells), `R16_unorm`; metres = value / 16, checked against 1.6 million placed entities (median error under 1 m) |
| `DetailHeight(x,y)` | 1024 x 1024 per 1024 m tile, `BC4`: not a height but the game's own relief shading at 1 m |
| `FogZone(x,y)` | The Shroud, `BC5`: G is the zone (16 outside the world), R how deep inside it a texel is |
| `_map_shader_parameters_baseGradient`, `isolineGradient` | The game's colour ramps |

Tile `(x, y)` counts y from the south, and each tile's row 0 is its north edge; the height
map has row 0 at the north (z = 10 240). The biome grid (`keen::BiomeMapResource` of the
world scene, 8 m cells, values of the `keen::Biome` enum) and the water grid (a bit per
8 m tile in each `keen::WaterChunkResource`'s `waterTileNotEmptyMask`, 40 x 40 chunks of
32 x 32) have row 0 at the south.

`enshrouded.py` doesn't copy the game's colouring (dark, and it only reads with the game's
own fog and labels on top). It draws, at 1.25 m per pixel:

- a hypsometric tint from the height (valley greens, highland tans, rock, snow);
- the game's relief shading multiplied in;
- contour lines every 20 m, stronger every 100 m, antialiased by the slope;
- water from the water grid, softened so shores aren't 8 m stairs;
- the Shroud as a purple tint, stronger deeper in;
- the void around the island (fog zone 16) in one dark colour.

So ridges, cliffs and valleys read at every zoom, and the absolute height reads from the
colour and the contours.

### Biomes

`biomes.bin` is the biome grid, a byte per 8 m cell, row 0 south, with the void set to 0, as
generated worlds have it, so the existing biome tools (under the cursor, nearest of each)
work. `biomes.json` holds each biome's outline, traced with contourpy over the grid smoothed
by 1.5 cells, pieces under 400 cells dropped, and a label spot in the widest part of its
largest piece (the distance transform's peak). The app draws them as their own layer (a
light tint, a dashed border and the name) under the fog and the pins, on by default with
**Settings → Full map → Biomes** to turn them off.

The names are the game's own text. The enum's names are internal (`Grassland`,
`Deepforest`...), so each biome takes the region name (from a short list of the game's region
names, `REGION_NAMES`) that most of the labelled map markers standing in it carry: Springlands,
Kindlewastes, Veilwater Basin, Nomad Highlands, Revelwood, Albaneve Summits, Blackmire and
Cinder's Cradle. The generator stops if a biome gets no name, which is what a renamed region
looks like.

### Pins

`world.json` lists the 49 map marker types of `keen::MapMarkerRegistryResource` (with their
icons, exported to `icons/`), the 753 templates (`keen::ecs::TemplateResource`) with a
`keen::ecs::MapMarker` component and their labels, the item each pickup template gives, and
where the world scene's 1601 entity chunks place every template (positions are 16.16 fixed
point per axis in the chunk records).

- Map markers become pins by their type's icon (`MARKER_CATEGORIES` in
  `tools/pins/enshrouded.py`), named by their label without its markup. Ancient Spires have
  two markers (before and after climbing); they become one pin at the fast travel point.
- Collectibles are the placed `LootPickup_Collections_*` pickups, named by their item;
  golden and silver chests by their template name.
- The Hollow Halls interiors live in an area of their own outside the map
  (`resetPlayersOutOfBounds.playableAreas` with the `BigDungeon` flag); nothing there gets a pin.
- Chests and collectibles more than 8 m under the ground are on the underground layer. Map
  markers stay on the surface, where the game's own map shows them.

About 2 200 pins: 8 spires, 2 fast travel points, 63 flame shrines and sanctums, 14
obelisks, 21 gem forges, 67 locations, 44 camps, 37 farms, 21 mines, 55 caves, 92 enemy
camps, 9 Balefire garrisons, 76 Shroud roots and elixir wells, 15 Shroud lairs, 37 dungeons,
26 vaults, 30 night sanctums, 4 hidden tombs, 6 Hollow Halls, 74 collectibles, 394 golden and
991 silver chests (hidden by default), and 111 quest search areas (hidden by default).

Framed game icons (a solid diamond behind the symbol) turn into a white diamond on the app's
one-colour badges, so those categories use the app's own symbols; the others use the game's.

### 3D view

`3d/dem` holds Terrain-RGB tiles of the height map (10 m pixels, zoom 3 to 5, about 1 MB),
in the format `tools/mapgen/mesh3d.py` describes, so the existing 3D toggle and its separate
download work for Enshrouded. Structures and dungeons in 3D aren't made (see
[planned features](../planned-features.md#enshrouded)).

## Engine

The executable embeds the engine's reflection data: about 12 700 types with their fields and
offsets, and about 790 ECS systems, each with its entry function and the components its query
triggers on, reads and writes. `crates/keen-runtime` finds all of it by name in the running
process (code may be encrypted on disk by Steam's DRM, so nothing is read from the file).

### What is found how

| What | How | Where |
|---|---|---|
| Types and fields | A descriptor is a name slice in `.rdata` whose hash field equals FNV-1a of its full name (layout from enshwick-reflect, MIT) | `keen-runtime/src/reflect.rs` |
| Systems | A lowercase name slice followed by an entry in `.text` and component name lists | `reflect.rs` |
| A system's query iterator | In its entry: two calls each preceded by `mov r8d, size; lea rdx, [frame + disp]` (init, then next) | `code.rs`, `iterator_calls` |
| Row count, column records, counts | In `next`: `cmp rax, [desc + rows]`, the pair of `movzx word [desc + n]` counts, the `lea` of the 16-byte column records | `descriptor_layout` |
| Resources | In `init`: `mov rax, [desc + array]` then `movzx byte [rax + count]`; written columns take `3 << shl` bytes | `resource_layout` |
| Row entities | A called function `mov rcx, [rax + records]; mov eax, [rcx + rdx*8]` after `add rdx, rdx` | `entity_records` |
| Local player | The called check `cmp [rdx + x], ecx; sete al; ret`, and the iterator word passed in `rdx` | `local_player_check`, `local_check_word` |
| Camera | The resource `player_camera_transform` copies whole as a `WorldTransform` (three 16-byte and one 8-byte move from one register) | `copied_transform_words` |

A query's read columns follow its reflected `reads` in order, then its `writes`. Each column
record holds the first row's address and the stride, which is checked against the component's
reflected size on **every** read: a build that orders them differently reads nothing. If any
lookup fails, that feature is off and the log says which.

### Reads and threads

ECS systems run on worker threads. The agent detours the entry of two client systems
(`hook::install_callback`, which passes on the system's context) and copies values out
before the system runs:

- `player_ui`: every player's `RenderTransform` (position and orientation, 32.32 fixed-point
  metres, Y up, east = +x, north = +z), the local player by the system's own check, and the
  camera's field of view from the local `ClientPlayerInput.data.camera.fovY`.
- `player_camera_transform`: the camera's `WorldTransform`.

The engine fills a query's rows before calling the system and keeps them still while it
runs, and component readers don't run alongside writers, so these reads are consistent.
Nothing is kept past the call: the values are copied into the provider, and the agent's tick
(on the game window's thread, from its message pump) only looks at the copies, which count
as current for 0.75 s (so the player is reported in no world in menus and loading screens).

This is all the client's own world, so it reads the same in single player, hosting, and
joined to someone else's server.

### Session and world

The session id is the Steam lobby (`lobby:<id>`), from the flat API of the game's own
`steam_api64.dll` (`GetFriendGamePlayed` on the player's own id; versioned interface
accessors found by export-name prefix). Hosted and dedicated sessions both have a lobby;
offline worlds have none. Owning the lobby means hosting.

Which save is loaded isn't known yet: no reflected type names it. The world is reported as
`own` for the player's own worlds and `host:<owner steam id>` for someone else's, so found
items and pins are kept per host but shared between the player's own saves.

Other players' positions come from the same `player_ui` rows. Entities carry no name and no
reflected type holds one; a name is given only when the lobby has exactly one other member,
otherwise "Player".

### Cost

Each watched system logs what its read costs over its first 2000 frames. Measured in the
game with the release agent (one player, standing in the Cinder Vault):

| System | Median | 99th percentile | Worst |
|---|---|---|---|
| `player_ui` | 2.4 µs | 5.0 µs | 0.7 ms |
| `player_camera_transform` | 3.5 µs | 5.4 µs | 8 ms |

The worst calls are a readable-memory check (`VirtualQuery`) that waits on the address
space lock while other threads stream. With regions re-checked every 250 ms (as in
`unreal-runtime`) one call in a hundred took about 7 ms, so `keen-runtime` trusts a region
for 5 s; an occasional re-check can still take milliseconds (see
[planned features](../planned-features.md#enshrouded)). The hook paths don't allocate. The
reflection scan at injection takes about 0.3 s on the agent's own thread.

### After a game patch

1. Run a development build of the agent in the game; the app's log shows a line per
   system (`player_ui: 1 rows, entities [...], ... local player Some(1)`), or the lookup that
   failed.
2. For the map data, re-run the three commands under [Map data](#map-data) and publish.
3. If a system was renamed, list the systems with their components to find its successor:
   `keen_runtime::Reflection::scan` works on any copy of `.rdata`, and the agent's log names
   every lookup that failed.

### Input

The game reads the keyboard through window messages, so the generic filters in
`crates/agent/src/focus.rs` are enough: with the app connected, M opens the app's map and
the game's own map stays closed, and while the full map is open the game doesn't move
(checked by holding W for two seconds). The overlay shows over the game's window as in other
games; the game ran windowed on the left monitor in testing.

## Not working yet

- **Waypoint and pings.** The client asks the server for a waypoint or ping through
  `ClientPlayerInput.data.waypointAction` (position, `enable`, `isPing` and a version the
  server compares). Writing it at `player_ui`'s entry sticks (the version moves on) but the
  server never acts on it: the input is probably sent from a copy the client input builder
  makes elsewhere, or only when the component is marked changed. Reading the game's markers
  and pings (the UI's marker list, `UiPingEvent`) isn't done either.
- **Teleport.** Not started. Leads: `keen::ecs::TeleportAction` in the client input (target
  entity, `TeleporterType`, version) is what the game's own fast travel sends, so it should
  work from a joined client to unlocked fast travel points; `keen::ecs::Teleport` added on the
  server world for anywhere while hosting.
- **Which save.** See [Session and world](#session-and-world).

## Testing

- Saves are in `C:\Program Files (x86)\Steam\userdata\<id>\1203620\remote\`. The owner's
  real character and world are slot 1 (`character0.ksd`, `world0.ksd`): never load them.
  The throwaway character **MapTest** (`character1.ksd`) and world **MapTest World**
  (`world1.ksd`, Relaxed, started Offline) are for testing.
- Synthetic clicks and keys work in the game's menus, on the left 1080p monitor too. The
  main menu shows the last character: use **Change** to pick MapTest, and in **Start a
  session** the owner's world is slot 1: click slot 2 first.
- The game opens windowed at (-1900, 20), 1880 x 992, on the left monitor.
- A research harness that injects the agent and talks to it over its pipe (hello, snapshots,
  detach) is quicker than the app for agent work; the app holds the pipe while it runs.
