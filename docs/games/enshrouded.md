# Enshrouded

Steam app 1203620, process `enshrouded.exe`, Keen Games' own Holistic engine (Vulkan).
Built against Steam build 27093864 (game build 1317040, December 2026); first made for 26430625.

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

About 20 s for the export, 3 minutes for the tiles. `--preview-only` writes a 2048 px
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
own fog and labels on top). It draws, at 0.625 m per pixel (finer than the relief, for the
outlines: shores, contours and the Shroud's edge):

- a tint from the height, lighter higher up, in the colour of the region's ground;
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
by 1.5 cells, pieces under 400 cells dropped, and a label spot at the widest point of any
of its kept pieces (the distance transform's peak). The app draws them as their own layer (a
light tint, a dashed border and the name) under the fog and the pins, on by default with
**Settings → Map → Biomes and their names** to turn them off.

The names are the game's own text. The enum's names are internal (`Grassland`,
`Deepforest`...), so each biome takes the region name (from a short list of the game's region
names, `REGION_COLORS`) that most of the labelled map markers standing in it carry: Springlands,
Kindlewastes, Veilwater Basin, Nomad Highlands, Revelwood, Albaneve Summits, Blackmire and
Cinder's Cradle. The generator stops if a biome that got an outline gets no name, which is
what a renamed region looks like.

### Ground

`ground.bin` is where a teleport to a spot on the map aims: for each 8 m cell, the lowest
ground of it and its eight neighbours (from the base height map), a little-endian u16 in
16ths of a metre, row 0 south. It's 0 over water and a cell next to it (the height there is
the bed) and outside the world, so a teleport there fast travels instead (see
[Teleport](#teleport)). 97% of the land has a height.

The app aims 5 m under the lowest of the four cells nearest the spot (or under a map
marker's own height where that's lower, as at a cliff's foot). The game lifts a player put
up to 10 m under the ground onto it, and a fall of 14 m kills (measured with the default
player health), so aiming low is what lands safely on uneven ground. With `layerFromGround`
in `game.json`, the app also uses it to tell when the player is underground: more than 8 m
under that lowest ground.

### Pins

`world.json` lists the 49 map marker types of `keen::MapMarkerRegistryResource` (with their
icons, exported to `icons/`), the 753 templates (`keen::ecs::TemplateResource`) with a
`keen::ecs::MapMarker` component and their labels, the item each pickup template gives
(its `keen::ecs::RuntimePickupItem` item id, matched to `keen::ItemInfo.itemId`; before
client 27063612 a `PickupItem` named the item's GUID), and where the world scene's 1601 entity chunks place every template (positions are 16.16 fixed
point per axis in the chunk records).

- Map markers become pins by their type's icon (`MARKER_CATEGORIES` in
  `tools/pins/enshrouded.py`), named by their label without its markup. Ancient Spires have
  two markers (before and after climbing); they become one pin at the fast travel point.
- Collectibles are the placed `LootPickup_Collections_*` pickups, named by their item;
  golden and silver chests by their template name.
- The Hollow Halls interiors live in an area of their own outside the map
  (`resetPlayersOutOfBounds.playableAreas` with the `BigDungeon` flag); nothing there gets a pin.
- Chests and collectibles more than 8 m under the lowest ground around them (as the app
  reads `ground.bin`) are on the underground layer: 521 pins. The lowest ground, not the
  chest's own 8 m cell, so a chest at a cliff's foot isn't underground because its cell is
  the cliff top. Map markers stay on the surface, where the game's own map shows them.
- Map markers are `snapToGround`: their height is where the icon floats, so a teleport uses
  the pack's ground. Fast travel points and climbed spires keep theirs: the platform is
  where the player stands. Chests and collectibles stand on the ground or a floor and keep
  their own height.

About 2 200 pins: 8 spires, 2 fast travel points, 63 flame shrines and sanctums, 14
obelisks, 21 gem forges, 67 locations, 44 camps, 37 farms, 21 mines, 55 caves, 92 enemy
camps, 9 Balefire garrisons, 76 Shroud roots and elixir wells, 15 Shroud lairs, 37 dungeons,
26 vaults, 30 night sanctums, 4 hidden tombs, 6 Hollow Halls, 74 collectibles, and, hidden
by default, 394 golden chests, 991 silver chests and 111 quest search areas. Dungeons are
split by name in the filters (17 kinds); collectibles and search areas aren't, as most of
their names occur once. Eight pins (two Sky Ports, five chests, a Lost Villager Soul) stand
where the land mask counts as outside the world: no biome or ground, so a teleport there
fast travels.

### Shroud

`shroud.bin` is the Shroud's zone (1 to 10) per 8 m cell, 0 outside it, row 0 south: from
the `FogZone` texture's zone channel, and its depth channel at the edges, where the zone is
0 but a character died to the deadly Shroud. Whether a zone kills depends on the player's
Flame level, which the map doesn't know, so the app only warns: a teleport aimed into the
Shroud says so in its toast. The Shroud in caves and dungeons isn't in the map data.

Framed game icons (a solid diamond behind the symbol) turn into a white diamond on the app's
one-colour badges, so those categories use the app's own symbols; the others use the game's.

### 3D view

`3d/dem` holds Terrain-RGB tiles of the height map (up to 5 m resolution, zoom 3 to 6),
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
| Systems naming no components | A system record whose three lists are all `{null, 0}`, with its entry in code; kept apart from the others | `reflect.rs`, `bare_system` |
| Time of day | `client_update_daytime` has only resources: after its iterator's `init`, the function it calls with `mov rcx, [buffer + 8 * word]` that stores a call's result and compares it (`mov [rdi + x], rax; cmp rax, [...]`) gives the clock (resource `word - 1`) and where its time of day is | `lib.rs`, `daytime` |
| Client input builder | The function the systems `pickup_item_setup` and `server_player_input_begin_frame` both call directly (helpers called by 40% of all systems or more aside, least-called first); among its callers' calls, the one made with `mov dword [rsp+38h], 1` to a function whose prologue saves `r9`, `r8` and `rdx` | `lib.rs`, `input_builder` |

A query's read columns follow its reflected `reads` in order, then its `writes`. Each column
record holds the first row's address and the stride, which is checked against the component's
reflected size on **every** read: a build that orders them differently reads nothing. Some
queries carry optional columns their reflection record doesn't list, sorted in by the
engine's type index (`replicate_map_markers_for_ui` reads 8 columns for its 2 named
components); when the strides in reflected order don't match, each read component is the
one column with its stride, and two columns with that stride read nothing. If any lookup
fails, that feature is off and the log says which.

After a game update, the lookups can be run outside the game on a copy of its image:
`crates/keen-runtime/examples/offline.rs` maps a dump of the running executable (taken
before Game Maps attaches, as the agent's hooks patch system entries) at its base and runs
them. That's how client 27063612 was fixed: the item info function had gone from under a
quarter of the systems calling it to 26%, over the helper line then in place.

### Reads and threads

ECS systems run on worker threads. The agent detours the entry of reflected systems
(`hook::install_callback`, which passes on the system's context and the stack, and never
declares the system's signature) and copies values out before the system runs:

- `player_ui`: every player's `RenderTransform` (position and orientation, 32.32 fixed-point
  metres, Y up, east = +x, north = +z), the local player by the system's own check, its
  simulation tick (`interpolationNewestTick`, see [Session and world](#session-and-world)),
  and the camera's field of view from the local `ClientPlayerInput.data.camera.fovY`.
- `player_camera_transform`: the camera's `WorldTransform`.
- `client_update_daytime`: the time of day, for the mini-map. Its iterator holds the
  context and two resources: the world's settings, whose object at +0x90 has the day's and
  the night's real lengths (getters read +0x78 and +0x80), and the client's clock, which
  turns the time the frame started into the time of day, in nanoseconds since midnight
  (`keen::Time`; at +0x48 in client 1326332), and compares it with the day's start and end
  (+0x28, +0x30). On MapTest World's default day it ran 32 game minutes a real minute in
  daylight. The game has no day count and no weather.
- `replicate_map_markers_for_ui`: every map marker the client has, with its visibility (an
  optional `MapMarkerVisibilityState` column its reflection record doesn't name, found by
  stride), a few dozen rows per call and about 2 000 calls a second. Read in one 250 ms pass
  every 2 s; between passes the callback returns before building a view. A pass whose calls
  stop for 200 ms (a loading screen) starts over, and a new world drops the list, so a pass
  never mixes two worlds.
- Offline and hosting, two of the server's systems, which run in this process then
  (`server.rs`): `player_waypoint_selection` for every player's waypoint and pings, and
  `teleport` for exact teleports (see [Requests to the server](#requests-to-the-server)).
  The `teleport` callback returns at once unless an exact teleport is waiting.

The engine fills a query's rows before calling the system and keeps them still while it
runs, and component readers don't run alongside writers, so these reads are consistent.
A system may be entered several times a frame with part of its rows, so players and
waypoints are kept per entity with when they were seen, never replaced wholesale by one
call (offline, every system above saw its rows in one call). Nothing is kept past the call:
the values are copied into the provider, and the agent's tick (on the game window's thread,
from its message pump) only looks at the copies. The local player counts as present for
0.75 s after it was last seen. The game's own fast travel loading screen doesn't stop
`player_ui`, so the player stays in the world through it.

The client's systems read the same in single player, hosting, and joined to someone
else's server; the server's run only offline and while hosting.

### Session and world

The session id is the Steam lobby (`lobby:<id>`), from the flat API of the game's own
`steam_api64.dll` (`GetFriendGamePlayed` on the player's own id; versioned interface
accessors found by export-name prefix). Hosted and dedicated sessions both have a lobby;
offline worlds have none. Owning the lobby means hosting. If the agent is injected before
the game has started Steamworks, it looks again every 5 s.

**Which world.** The local player's simulation tick counts on through fast travel, death,
respawn and a pause, and starts again near zero in a world just loaded (seen: 34 938, then
976 after quitting to the menu and loading MapTest World again). While the player is out of
the world it stands still offline (a 12 s pause moved it by 1); hosting or joined, menus
and loading screens don't stop the simulation. The tick runs at 60 a second (measured). So
`player_ui`'s callback, which runs whenever the player is in a world, counts a new world
only when the tick can't be the same world's: when it goes back by more than 30 (two calls
on different threads can come in the other order), or moves on further than the simulation
can run in the time since it was last seen (60 a second, a quarter more and a second's
worth of slack). The agent then forgets the old world's save, map markers,
server reads, waiting requests and fast travel. Measured offline, none of these stop
`player_ui` at all: the backpack, crafting and map screens, a fast travel, dying and
respawning, the window unfocused, and minimised for 15 s (a 0.35 s gap on restoring, the
tick on by 21). Seen: pauses, a minimise and an app reconnecting kept the world; quits and
reloads were new worlds, matched back to the save within 25 s. Left uncovered: a world quit
within its first seconds for one that loaded more slowly reads as the same world; the save
folder (looked at all along) moves the id to the new world's save on its first save.

**Which save.** Nothing in the running game names the loaded save, but the game writes it
while it's played: `world<N>.ksd` in the Steam Cloud folder (`userdata/<account>/1203620/
remote`, the account from `ISteamUser::GetSteamID`, Steam's folder from the registry), and
every save's header holds the world's GUID (`SV2C`, GUID at bytes 0x0C to 0x1C, after
enshwick's `world_folders.rs`). The loaded world is the one whose save was last written
since the player entered it (the folder is looked at every 5 s while the world is played;
only headers are read): `save:<guid>`, named "World in slot N". Until the game first writes
it, it's `unsaved:<pid>-<n>`, a world played for months as much as a new one. When the id
then turns into the save's without the player leaving, the app joins what it recorded
meanwhile (pins, finds, explored areas) with what that save already has, and keeps
"teleport back" across the change. Offline, the game wrote the world on pausing, on fast
travel, on quitting, and every 4.5 to 6 minutes. Someone else's world is
`host:<owner steam id>`, named after the host's Steam name.

Other players' positions come from the same `player_ui` rows. Entities carry no name and no
reflected type holds one; a name is given only when the lobby has exactly one other member,
otherwise "Player". Room is kept for 16 at a time (and 32 waypoints on the server's side),
so the callbacks never allocate; players who left give theirs up, and a new world starts
with none.

### Cost

Each watched system logs what its read costs over its first 2000 calls, then stops timing.
Measured in the game with the release agent (one player, offline):

| System | Calls | Median | 99th percentile | Worst |
|---|---|---|---|---|
| `player_ui` | ~70 a second | 3.6 µs | 6.8 µs | 0.1 ms |
| `player_camera_transform` | a frame | 3.4 µs | 6.3 µs | 10 ms |
| `replicate_map_markers_for_ui` | ~2 000 a second | 0.1 µs | 17 to 22 µs | 0.4 ms |
| `player_waypoint_selection` (server) | ~50 a second | 3.5 µs | 10.6 µs | 10 ms |
| `teleport` (server) | a frame | returns at once unless a teleport waits | | |
| The input builder | twice a step | returns at once unless a request waits | | |

The marker list's 99th percentile is its pass calls, about one call in eight while a pass
runs; a pass skips repeats through a hash set with its room reserved (it was a scan of
everything found so far, 58 µs). Discovered places and markers made in play are rebuilt
only after a pass, and the snapshot update carries the places only when they changed
(with 400 places that's about 30 KB of JSON an update saved).

Reads check that memory is there first, and asking the system (`VirtualQuery`) waits on the
address space lock while other threads stream. The agent's own pipe thread re-confirms every
region in use once a second (`keen_runtime::mem::refresh`), and game threads look regions up
in that shared, sorted list, asking the system only about one new to them; a region is
trusted for at most 3 s after its last confirmation. The worst calls left (milliseconds,
one in thousands) are most likely those first questions about a new region; they weren't
measured apart. The hook paths don't allocate or wait. The reflection scan at injection
takes about 0.04 s on the agent's own thread.

### After a game patch

1. Run a development build of the agent in the game; the app's log shows a line per
   system (`player_ui: 1 rows, entities [...], ... local player Some(1)`), or the lookup that
   failed.
2. For the map data, re-run the three commands under [Map data](#map-data) and publish.
3. If a system was renamed, list the systems with their components to find its successor:
   `keen_runtime::Reflection::scan` works on any copy of `.rdata`, and the agent's log names
   every lookup that failed.
4. The fast travel marker types are listed by id in `markers.rs` (`TYPES`); the ids are
   hashes of the types' GUIDs in the archive. The pin generator stops when the archive's
   `isFastTravelDestination` types aren't that list.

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
  thunk: the mode is read from the eighth argument's stack slot, and requests are written
  just before a step pass. The builder rewrites a request only when the map raises an
  event, so the request survives the pass and the step sends it (seen for the waypoint,
  pings and fast travel). The agent never calls the builder itself, so a patch that changed
  its arguments can't make the agent pass wrong ones.
- The version is the old one plus one, with the high bit set (`1 << 31`, enshwick's scheme):
  a plain `+ 1` wasn't acted on.
- A fast travel and a waypoint or ping wait in slots of their own (they're separate fields),
  so a waypoint sent right after a teleport doesn't drop it; pings and the waypoint share a
  field and go one a step. Requests are written only on the builder's thread, while the
  player is in a world, into a record that reads as one (all of it readable and writable, a
  camera field of view a camera has), and dropped if no step came within 2 s. Offsets,
  sizes and `TeleporterType::Normal` come from reflection, with their types checked.

### Waypoint and pings

`Capabilities::game_waypoint` and the protocol's `SetGameWaypoint` let the app set and clear
the game's own waypoint: it mirrors what the player tracks in the app (a pin, a place, a
friend) while the shown world is the game's, follows the target as it moves, clears only a
waypoint it set and only in the world it set it in, clears it when the setting goes off,
and leaves the game's waypoint alone while that's what's tracked (`lib/gameWaypoint.ts`).
Seen in the game: the waypoint shows on the compass with its distance and on the game's
map, and clears.

A ping from the app is the same request with `isPing`. The server takes it and sends other
players the ping event; the game doesn't show a player their own ping.

Offline and hosting, `player_waypoint_selection` also gives the app every player's
waypoint (`PlayerWaypoint`) and every ping, as live markers: a request it hasn't taken yet
(a version other than `ServerConsumedPlayerInput.consumedWaypointAction`) with `isPing` set
is a ping, counted once per version and player. Pings show for 30 s with the app's ping
icon (`builtin:radio`), so the app knows its own when they come back; waypoints have a flag.
Seen live: the waypoint, and each ping from the app once. As a joined client none of this
is read (the server isn't here); see [planned features](../planned-features.md#enshrouded).

### Discovered places

Each map marker's visibility is Hidden, Hint (seen from afar), Visible or Completed. A
place turns Visible when the player reaches it and the game says "new location charted"
(seen at a vault and a temple). The agent sends the Visible and Completed markers as the
snapshot's `visited` places, and the app marks their pins found: the categories with
`visitInside` in `game.json`, the places a player reaches (locations, camps, farms, mines,
caves, dungeons, vaults, tombs, night sanctums, spires, fast travel points, the Hollow
Halls). Seen: after the teleport tests, exactly the 15 places MapTest had been to. Enemy
camps, Shroud roots and the like aren't marked: seen isn't done. The progress checklist
(eight spires, five craftspeople's vaults) ticks from these.

### Markers made in play

The same marker list has the player's grave (`mapmarker_player_corpse`), which goes out as
`dropped_bag`, and flame altars, bases, quest markers, other players' pings and the custom
marker types, which go out as live markers with the game's icons. The game keeps a grave for each death that dropped
something, at the last safe spot before the death (seen: a drowning's at the spire above
the lake, a fall's in the vault the player had stood in); the newest, with the highest
entity id, is the one reported. Seen: both graves, and the Cinder Vault's flame altar. Not
seen: a grave going away once collected (neither showed a prompt to collect it: one on a
spire's lift pad, one behind a chest), a base or quest marker (MapTest has neither), and
the player's own custom markers, which don't come through this list (two placed on the
game's map, none in it).

`dying` comes from the local player's `NetworkPlayerAttributes.health` (a u16), which
`player_ui` reads: seen true while dead and false after respawning; the app drops its
"where you died" pin from it. The same component has the Shroud timer
(`fogResistance`/`fogResistanceMax`, seen 300/300 s) and `oxygen`/`oxygenMax` (30/30).

### Teleport

There's no exact teleport a client can ask for: `AdminTeleportAction` is for admins and
isn't sent, and `keen::ecs::Teleport` is added by the server itself. A teleport always starts
as fast travel to the destination nearest the spot (across the ground): the map's own
request, with the game's loading screen. The app shows what happened in place of its usual
toast (the protocol's `TeleportResult.note`).

**Exactly, offline and hosting.** The server gives a player that fast travels a `Teleport`
component (`targetTransform`, `targetEntityId`, `applied`, `searchBestSpawnPosition`, which
it sets) until its `teleport` system applies it, a few frames later. When the server runs
here and the target has a height, the agent waits in that system for the local player's row
(the server entity whose fast travel request carries the version the agent wrote), whose
`Teleport` still names the destination asked for, at its position and not applied, and puts
the exact spot in its place. The row is the one whose fast travel request carries the
version and destination written; two players with the app on one host who write the same
version to the same destination leave it ambiguous, and the teleport stays a fast travel:
a second player's request matching at any time, in the same call of the system or a later
one (it's entered with part of its rows each time), settles that for that fast travel.
(Requiring the request not yet taken missed it: the server sometimes takes it
before this system sees it.) It stops waiting after 10 s, or after 2 s if its fast travel
was never written (dropped or replaced), so a fast travel from the game's own map isn't
redirected. Only a column the system declares as written is written, inside the system.

Which targets go exactly, for the pack's 2 197 pins:

- Chests and collectibles (on the surface and underground), climbed spires and fast travel
  points, and pins the player made where they stood: at their own height, 1 469 pins.
- Map markers (locations, caves, camps...) and spots picked on the map: aimed under the
  pack's ground (see [Ground](#ground)), 683 pins and 97% of the land.
- Over water and outside the land mask: fast travel to the nearest destination, 45 pins.
- Everything as a joined client: fast travel (the server isn't here).

What the server did, in MapTest World (offline, enemies pacified for the underground series
so a death would be about the landing):

| Target | Height given | Where the player ended |
|---|---|---|
| Valley floor, 2.5 m / 5 m / 10 m above the ground | as given | Fell; unhurt at 5 and 10 m with the default health. 14 m and 20 m killed |
| Valley floor, 1.5 m / 4 m / 10 m under the ground | as given | Lifted onto the ground, unhurt |
| Valley floor, 20 m under the ground | as given | Fell into the void under the ground, then the game put them back at the spire |
| Inside rock | 0 | Refused: at the destination instead |
| A golden chest on a slope, another by a river | the chest's | At the chest |
| Ruins, a vault entrance and a cave passage at the foot of cliffs (the steepest pins in the pack), a crater in the far north-east | the pack's ground, 5 m under | On the ground, unhurt. The cave passage, aimed under the grid's lowest ground (1 070 m), fell 30 m and died; aimed under the marker's own height (892 m), it landed: why a marker's height counts where it's lower |
| Inside the Shroud | the pack's ground | On the ground; the deadly Shroud then kills an unprotected character |
| 11 chests and collectibles underground: 3 caves, 3 mines, 3 dungeons, a vault, a tomb | the pin's + 0.5 m | All on the floor at the spot. The 4 deaths after were the deadly Shroud |
| A lake | the bed + 1 m (before water was left out) | Under water: drowned |

A fast travel the game never took ends with a line in the agent's log only: the protocol
has no way to tell the player later, so the app's last word stays "Teleporting".

**Ignored fast travels.** The server takes every request (its consumed version moves on)
but ignores a fast travel asked for within about 10 s of the last (seen at 5 s; taken at
13 s), and once ignored one six minutes after; nothing readable says which. So the agent
watches the player: until they're within 50 m of the destination or the exact spot, it
asks again every 6 s, for up to 30 s, and logs it if the game never moved them. Seen: a
fast travel 5 s after another, ignored, asked again 6 s later and taken.

**Someone else's world.** There, the agent fast travels only to destinations the game's
map shows as unlocked (Visible or Completed markers): the nearest of those, saying so when
the nearest overall was locked. A climbed spire's marker is Visible; altars weren't
checked (MapTest has none).

The destinations are the map markers whose type the game data marks as a fast travel
destination: Ancient Spires, fast travel points, flame altars (the player's, and visitors'
spawn altars) and the base marker. **The server doesn't check that the player has unlocked
the destination** (seen offline), which is why joined worlds are limited as above. Fast
travel works from inside the Shroud.

## Not done

- **Waypoints and pings as a joined client.** No client system's query has them:
  `PlayerWaypoint` is the server's, pings reach the client only as `UiPingEvent`s, and the
  interface's marker list holds the world's markers, not the waypoint or pings.
  `player_waypoints_ui` and `custom_map_markers_ui` name no components, so the reflection
  scan (which takes only systems that name some) doesn't register them; what they iterate
  wasn't looked at. A next attempt starts by registering systems without components and
  reading their entries, as below.
- **The player's own custom markers.** Not in the marker list; likely what
  `custom_map_markers_ui` reads.
- **Nearby creatures.** `fill_ui_healthbar` goes through everything with a health bar, but
  its query has 11 read columns for its two named components, two of them 8 bytes wide, so
  `NetworkHealth` can't be told apart by stride; and none names what the creature is. The
  record's type index (the u16 after the stride) would tell the columns apart once mapped to
  component names. The enemy systems (`enemy01`, `enemy_combat_targets` and the rest) are
  the server's and name no kind of creature either. Unnamed creatures without hostile or
  not would add dots with no meaning, so they aren't shown.
- **Dungeon zones (`indoors`).** `PlayerState.dungeonZoneMapMarkerId` stayed 0 inside a
  hidden temple, a tomb and a vault. The layer from the ground covers caves and dungeons.
- **Other players' names** beyond the one-other-player case: nothing found names a player
  entity.
- **Hosting.** Hosting MapTest World as Friends Only (even with a password) shows the
  session to the owner's Steam friends, so it wasn't started: the lobby, the Hosted world
  kind, sync with a friend and the server reads while hosting weren't seen live. Offline,
  the server runs in the same process as it would hosting, which is what was tested.

## Testing

- Saves are in `C:\Program Files (x86)\Steam\userdata\<id>\1203620\remote\`. The owner's
  real character and world are slot 1 (`character0.ksd`, `world0.ksd`): never load them.
  The throwaway character **MapTest** (`character1.ksd`) and world **MapTest World**
  (`world1.ksd`, started Offline) are for testing. Its difficulty is Custom: the Default
  values with **Pacify Enemies** on (set from the world list's Edit, slot 2).
- Synthetic clicks and keys work in the game's menus, on the left 1080p monitor too. The
  main menu shows the last character: use **Change** to pick MapTest, and in **Start a
  session** the owner's world is slot 1: click slot 2 first. The session modes are Offline,
  Friends Only and Public.
- The game opened windowed at (-1900, 20), 1880 x 992, on the left monitor, and later
  full screen on the main one: check before clicking.
- The session mode screen opens on whatever was used last (the owner hosts Friends Only):
  move to **Offline** before **Start**.
- A research harness that injects the agent and talks to it over its pipe (hello, snapshots,
  teleport, detach) is quicker than the app for agent work; the app holds the pipe while it
  runs.
- The game ignores keys posted to its window while another window is in front: input needs
  focus. `PrintWindow` captures the game's own window without capturing whatever is in
  front of it.
- Teleport tests kill a low-level character: in the air, under water, in the deadly Shroud
  and among enemies. Respawn holds E. Leave 30 s between fast travels.
