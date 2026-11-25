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

### Ground

`ground.bin` is the ground's height where a teleport can land exactly: a little-endian u16
per 8 m cell in 16ths of a metre, row 0 south, from the base height map. Cells are 0 over
water and a cell next to it (the height there is the bed), outside the world, and where the
ground rises more than 12 m across a cell's neighbours (between cells it could be that far
off). That leaves about 40% of the dry land. The app takes the height between the four
nearest cells, plus half a metre, for a spot picked on the map or a surface pin, and leaves
the rest to the agent, which then fast travels to the nearest destination (see
[Teleport](#teleport)).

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
| Client input builder | The function the systems `pickup_item_setup` and `server_player_input_begin_frame` both call directly (helpers called by a quarter of all systems or more aside, least-called first); among its callers' calls, the one made with `mov dword [rsp+38h], 1` to a function whose prologue saves `r9`, `r8` and `rdx` | `lib.rs`, `input_builder` |

A query's read columns follow its reflected `reads` in order, then its `writes`. Each column
record holds the first row's address and the stride, which is checked against the component's
reflected size on **every** read: a build that orders them differently reads nothing. Some
queries carry optional columns their reflection record doesn't list, sorted in by the
engine's type index (`replicate_map_markers_for_ui` reads 8 columns for its 2 named
components); when the strides in reflected order don't match, each read component is the
one column with its stride, and two columns with that stride read nothing. If any lookup
fails, that feature is off and the log says which.

### Reads and threads

ECS systems run on worker threads. The agent detours the entry of reflected systems
(`hook::install_callback`, which passes on the system's context and the stack, and never
declares the system's signature) and copies values out before the system runs:

- `player_ui`: every player's `RenderTransform` (position and orientation, 32.32 fixed-point
  metres, Y up, east = +x, north = +z), the local player by the system's own check, and the
  camera's field of view from the local `ClientPlayerInput.data.camera.fovY`.
- `player_camera_transform`: the camera's `WorldTransform`.
- `replicate_map_markers_for_ui`: every map marker the client has, a few dozen rows per call
  and about 2 000 calls a second. Only the fast travel destinations are kept (see
  [Teleport](#teleport)), in one 250 ms pass every 5 s; in between the callback returns at once.
- Offline and hosting, two of the server's systems, which run in this process then
  (`server.rs`): `player_waypoint_selection` for every player's waypoint and pings, and
  `teleport` for exact teleports (see [Requests to the server](#requests-to-the-server)).

The engine fills a query's rows before calling the system and keeps them still while it
runs, and component readers don't run alongside writers, so these reads are consistent.
Nothing is kept past the call: the values are copied into the provider, and the agent's tick
(on the game window's thread, from its message pump) only looks at the copies, which count
as current for 0.75 s (so the player is reported in no world in menus and loading screens).

The client's systems read the same in single player, hosting, and joined to someone
else's server; the server's run only offline and while hosting.

### Session and world

The session id is the Steam lobby (`lobby:<id>`), from the flat API of the game's own
`steam_api64.dll` (`GetFriendGamePlayed` on the player's own id; versioned interface
accessors found by export-name prefix). Hosted and dedicated sessions both have a lobby;
offline worlds have none. Owning the lobby means hosting.

Nothing in the running game names the loaded save, but the game writes it while it's
played: `world<N>.ksd` in the Steam Cloud folder (`userdata/<account>/1203620/remote`, the
account from `ISteamUser::GetSteamID`, Steam's folder from the registry), and every save's
header holds the world's GUID (`SV2C`, GUID at bytes 0x0C to 0x1C, after enshwick's
`world_folders.rs`). So the loaded world is the one whose save was written after the player
entered it (the folder is looked at every 5 s until then; only headers are read):
`save:<guid>`, named "World in slot N". Until the game first writes it, it's
`unsaved:<pid>-<n>`, which the app moves to the save once it's known, as it does for
other games. The game wrote the loaded world on entering it and every 4.5 to 6 minutes
after. Someone else's world is `host:<owner steam id>`, named after the host's Steam name.

Other players' positions come from the same `player_ui` rows. Entities carry no name and no
reflected type holds one; a name is given only when the lobby has exactly one other member,
otherwise "Player".

### Cost

Each watched system logs what its read costs over its first 2000 calls. Measured in the
game with the release agent (one player, standing in the Cinder Vault):

| System | Median | 99th percentile | Worst |
|---|---|---|---|
| `player_ui` | 2.4 µs | 5.0 µs | 0.7 ms |
| `player_camera_transform` | 3.5 µs | 5.4 µs | 8 ms |
| `replicate_map_markers_for_ui` (per call, about 2 000 a second) | 0.4 µs | 9.7 µs | 0.1 ms |
| `player_waypoint_selection` (server, about 50 calls a second) | 2.8 µs | 6.1 µs | 9 ms |

The marker list's cost is mostly the passes: about 0.1 ms a second averaged out. The input
builder's callback does nothing but read the mode unless a request is waiting, and the
`teleport` system's only looks at its rows while an exact teleport waits.

Reads check that memory is there first, and asking the system (`VirtualQuery`) waits on the
address space lock while other threads stream: with every game thread asking every few
seconds, `player_waypoint_selection` (which moves between worker threads, missing each
one's cache) spent 4.3 ms at its 99th percentile. So the agent's own pipe thread
re-confirms every region in use once a second (`keen_runtime::mem::refresh`), and game
threads look regions up in that shared list, asking the system only about one that's new
to them; a region is trusted for at most 3 s after its last confirmation. The worst calls
left are in the first moments after injection, when every region is new (inferred, not
measured apart). The hook paths don't allocate. The reflection scan at injection takes about
0.3 s on the agent's own thread.

### After a game patch

1. Run a development build of the agent in the game; the app's log shows a line per
   system (`player_ui: 1 rows, entities [...], ... local player Some(1)`), or the lookup that
   failed.
2. For the map data, re-run the three commands under [Map data](#map-data) and publish.
3. If a system was renamed, list the systems with their components to find its successor:
   `keen_runtime::Reflection::scan` works on any copy of `.rdata`, and the agent's log names
   every lookup that failed.
4. The fast travel marker types are listed by id in `destinations.rs` (`TYPES`); the ids are
   hashes of the types' GUIDs in the archive, and `world.json`'s `markerTypes` lists them
   with `isFastTravelDestination`.

### Input

The game reads the keyboard through window messages, so the generic filters in
`crates/agent/src/focus.rs` are enough: with the app connected, M opens the app's map and
the game's own map stays closed, and while the full map is open the game doesn't move
(checked by holding W for two seconds). The overlay shows over the game's window as in other
games; the game ran windowed on the left monitor in testing.

## Requests to the server

The game's map asks the server for things through the input record the client sends every
step (`ClientPlayerInput.data`): `waypointAction` (position, `enable`, `isPing`, version) and
`teleportAction` (target entity, `TeleporterType`, version). The server acts on a request
when its version differs from the last it took (`player_waypoint_selection` compares
`PlayerInput.fromClient.waypointAction` with `ServerConsumedPlayerInput`). The agent writes
its requests the same way (`crates/agent/src/provider/enshrouded/input.rs`):

- It hooks the [client input builder](#what-is-found-how), which runs once a step (mode 0)
  and once a frame (mode 1) on the interface's thread, with the argument-agnostic callback
  thunk: the mode is read from the eighth argument's stack slot, and a request is written
  just before a step pass. The builder rewrites a request only when the map raises an
  event, so the request survives the pass and the step sends it as a change (seen live for
  the waypoint, pings and fast travel). The agent never calls the builder itself, so a patch
  that changed its arguments can't make the agent pass wrong ones. Written at `player_ui`'s
  entry instead, requests were never sent.
- The version is the old one plus one, with the high bit set (`1 << 31`, enshwick's scheme):
  a plain `+ 1` wasn't acted on.
- One request at a time, on the builder's thread, only while the player is in a world, only
  into a record that reads as one (all of it readable, a camera field of view a camera has),
  and dropped if no step came within 2 s. Offsets are from reflection, with their types
  checked.

### Waypoint and pings

`Capabilities::game_waypoint` and the protocol's `SetGameWaypoint` let the app set and clear
the game's own waypoint: it mirrors what the player tracks in the app (a pin, a place, a
friend), and clears only a waypoint it set. Seen in the game: the waypoint shows on the
compass with its distance and on the game's map, and clears.

A ping from the app is the same request with `isPing`. The server takes it and sends other
players the ping event; the game doesn't show a player their own ping, so with no second
player it was seen arriving at the server, not on another screen.

Offline and hosting, `player_waypoint_selection` also gives the app every player's
waypoint (`PlayerWaypoint`) and every ping, as live markers: a request it hasn't taken yet
(a version other than `ServerConsumedPlayerInput.consumedWaypointAction`) with `isPing` set
is a ping, counted once per version (the system sees a request on several calls before it
takes it). Pings show for 30 s with the app's ping icon (`builtin:radio`), so the app knows
its own when they come back; waypoints have a flag, and the player's own is left out when
the app set it. Seen live: the waypoint set earlier, and each ping from the app once. As a
joined client none of this is read (the server isn't here); see
[planned features](../planned-features.md#enshrouded).

### Teleport

There's no exact teleport a client can ask for: `AdminTeleportAction` is for admins and
isn't sent, and `keen::ecs::Teleport` is added by the server itself. A teleport always starts
as fast travel to the destination nearest the spot (across the ground): the map's own
request, with the game's loading screen. The app shows what happened in place of its usual
toast (the protocol's `TeleportResult.note`).

**Exactly, offline and hosting.** The server gives a player that fast travels a `Teleport`
component (`targetTransform`, `targetEntityId`, `applied`, `searchBestSpawnPosition`, which
it sets) until its `teleport` system applies it, a few frames later. When the server runs
here and the target has a height (a pin, a map spot on the pack's [ground](#ground), another
player), the agent waits in that system for the row whose `Teleport` names the destination
it asked for, still at that destination's position and not applied, within 10 s, and puts
the exact spot in its place. That's the first write through a query column: only into a
column the system declares as written, inside the system. The toast says "Teleporting by way
of the Ancient Spire 1027 m away; with no room at the spot, you stay there".

What the server did with the spot, in MapTest World (offline):

| Target | Height given | Where the player ended |
|---|---|---|
| Forest floor 180 m from a spire | ground + 1 m | On the ground, 1.8 m below the spot |
| Valley floor 1 km away, mountain top 1.5 km away, far east 5 km away | ground (pack) + 0.5 to 1 m | On the ground, within 1.2 m of the height |
| Ground just under the steepness limit | ground (pack) + 0.5 m | On the ground |
| Deep in the Shroud | ground (pack) + 0.5 m | On the ground; the Shroud killed the low-level character in seconds |
| A collectible in a cave, 45 m underground | the pin's + 0.5 m | On the cave floor; died within seconds, most likely to the enemies there |
| Any spot | 0 (inside rock) | Refused: at the spire instead |
| Any spot | 660 m above the ground | Accepted: fell to death |
| A lake | the bed + 1 m (before `ground.bin` left water out) | Under water: drowned |

So the game's spawn search makes room near the height given but doesn't search down: the
height has to be right. That's why map spots take the pack's ground and get none over water
or steep ground, why surface pins use the ground and not their own height, and why a spot
without a height is plain fast travel. Underground pins are plain fast travel too: the one
exact teleport into a cave killed the character within seconds and the cause wasn't
confirmed, so it stays off until cave and dungeon teleports have been tested enough to
trust. A joined client fast travels only: the server isn't here.

The destinations are the map markers whose type the game data marks as a fast travel
destination: Ancient Spires, fast travel points, flame altars (the player's, and visitors'
spawn altars) and the base marker. A marker's `markerType` is its type's GUID, and the FNV-1a
hash of the GUID is the id `world.json` lists (`destinations.rs`).

Seen in the game, offline as the host of MapTest World: fast travel to a spire 1.3 km away
and to a fast travel point inside the Shroud, both landing on the destination's pad, and
from the app's map with the toast. **The server doesn't check that the player has unlocked
the destination:** neither had been reached, and the game greeted the first with "new
location". Whether a dedicated server or another host checks it isn't known (no second
machine here). Fast travel points can be deep in the Shroud.

## Not done

- **Waypoints and pings as a joined client.** No client system's query has them:
  `PlayerWaypoint` is the server's (the client's copy wasn't found in any reflected query),
  pings reach the client only as `UiPingEvent`s, and the interface's marker list
  (`replicate_map_markers_for_ui`) holds the world's markers, not the waypoint, pings or the
  player's own markers (checked by setting and pinging while reading it). Reading them needs
  the engine's event queues or entity lookups, which aren't mapped.
- **The player's own map markers** (the game's custom markers): not in any query found.
- **Other players' names** beyond the one-other-player case: nothing found names a player
  entity.
- **Underground.** Nothing read says whether the player is in a cave or dungeon; the player
  is always on the surface layer, and the underground layer is for browsing.
- **Hosting.** The game hosts only Friends Only or Public (no invite-only mode). Hosting
  MapTest World as Friends Only with a password was set up and then not started (it would
  show the session to the owner's Steam friends), so the lobby, the Hosted world kind, sync
  with a friend and the server reads while hosting weren't seen live. Offline, the server
  runs in the same process as it would hosting, which is what was tested.

## Testing

- Saves are in `C:\Program Files (x86)\Steam\userdata\<id>\1203620\remote\`. The owner's
  real character and world are slot 1 (`character0.ksd`, `world0.ksd`): never load them.
  The throwaway character **MapTest** (`character1.ksd`) and world **MapTest World**
  (`world1.ksd`, Relaxed, started Offline) are for testing.
- Synthetic clicks and keys work in the game's menus, on the left 1080p monitor too. The
  main menu shows the last character: use **Change** to pick MapTest, and in **Start a
  session** the owner's world is slot 1: click slot 2 first. The session modes are Offline,
  Friends Only and Public.
- The game opens windowed at (-1900, 20), 1880 x 992, on the left monitor.
- A research harness that injects the agent and talks to it over its pipe (hello, snapshots,
  teleport, detach) is quicker than the app for agent work; the app holds the pipe while it
  runs.
- The game ignores keys posted to its window while another window is in front: input needs
  focus. `PrintWindow` captures the game's own window without capturing whatever is in
  front of it.
- Teleport tests kill a low-level character: in the air, under water, in the deadly Shroud
  and among enemies. Respawn holds E.
