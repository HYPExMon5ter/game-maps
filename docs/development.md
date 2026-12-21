# Development

## Requirements

- Windows 10/11, or Linux (see [On Linux](#on-linux))
- [Rust](https://rustup.rs) (stable; on Windows the MSVC toolchain)
- [Bun](https://bun.sh)
- Python 3.12+ (map and pin generation only)
- [GitHub CLI](https://cli.github.com), logged in (publishing only)

## Run the app

```sh
cd apps/overlay
bun install
bun run app:dev      # builds the agent DLL, then starts the app with hot reload
```

In development builds, map data is read from `games/<id>/` in the repository before
any downloaded map pack (a pack still fills in what the repository doesn't have, such as
tiles you haven't generated), the app never updates itself, and no usage counts are sent.

Two things to know before the first run:

- **The dev build uses the installed app's data.** Both keep pins, found items, explored
  areas and settings in the same folders (see [Install](install.md#where-your-things-are-kept)), and a newer build
  may save them in a form the installed version can't read. Copy
  `%APPDATA%\com.gamemaps.overlay` and `%LOCALAPPDATA%\com.gamemaps.overlay\fog`
  somewhere first if you play on the installed app too.
- **`tauri dev` doesn't rebuild the agent.** After changing `crates/agent`,
  `crates/protocol` or an engine runtime, run `bun run agent:build` and start the app
  again: it loads the newest agent DLL it finds once, when it starts, and replaces an
  older one in a running game.

To try playing together without a multiplayer game, set a room in the overlay's dev
tools console (focus the open map, **Ctrl+Shift+I**):
`localStorage.setItem('game-maps:sync-room', 'any-name')`, then reload. Another copy
of the app (or a page using Trystero with app id `game-maps-overlay`, password and
room `<game id>/any-name`) in the same room connects to it. Remove the item when
done.

### In a browser

The interface also runs in a normal browser, with a made-up game instead of the app around
it: `bun run dev`, then `http://localhost:5173/?game=grounded-2&people=12` for the map and
`/launcher.html` for the launcher. Tiles and icons come from `games/`; set `GAME_MAPS_DATA` to
another checkout's `games` folder if this one has none (several folders go in a list separated
as in `PATH`; the first that has a file wins). What the address can say (see
`src/dev/options.ts`):

| | |
|---|---|
| `game`, `people` | Which game, and how many are in it, you included (1 to 40) |
| `world`, `name` | `hosted`, `joined` or `single_player`; the world's name |
| `area` | Which of the map's areas you start in, by name: `Barn B` (see `GameMap.areas`) |
| `id` | The world's id: for Valheim and Stranded Deep, which world's map to show (see below) |
| `app`, `answers` | Who uses Game Maps (`some`, `all`, `none`), and what they say when asked (`mixed`, `yes`, `no`, `none`) |
| `requests` | How many of them ask you something |
| `pings` | How many of them have pinged a place |
| `creatures`, `markers` | How many creatures are around you; a companion who needs help and a locator |
| `track` | What's tracked: a `place`, the place with the `long`est name, a `player` or a `companion` |
| `back` | There's a place to teleport back to |
| `look`, `pitch` | Which way you face, and how far you look down (up when less than 0), in degrees |
| `behind` | A picture's address, to see what's over the game on top of it |
| `screen` | `desktop`, `handheld` or `tv` |
| `clock`, `palette` | `21:40`; `ff9d2e,2a1c12,f3e3c8` (accent, surface, ink), sent as the game's own colours over its look |
| `progress` | Milestones reached, by the keys of the game's checklist: `defeated_eikthyr,defeated_gdking` |
| `mode` | `open`, `pinned` (what's drawn over the game) or `hidden` |
| `link` | `connected`, `connecting`, `ready`, `error` or `waiting` (no game is running) |
| `packs`, `update` | `mixed` for maps in every state of download; `available`, `downloading` or `error` for an update of the app |
| `checks` | What's in the way of the game, such as `needs_admin,map_outdated` |
| `installed`, `found-note` | The games found installed: `all` (the default), `none`, `failed`, or ids such as `valheim,the-long-dark`; `found-note` shows the one-time note about them |
| `theme`, `lang`, `settings` | Saved settings; `settings` is JSON, as in `src/settings/model.ts` |
| `still` | Nobody moves, for screenshots |
| `dead` | You're dead: the game's death screen, where the mini-map hides and The Long Dark's console is refused |
| `controller` | A controller was used last: its hints and focus show until the mouse moves |
| `hz` | How many snapshots a second: 30 (the default) as on the map, 120 as while markers are over the game |

In the console, `fixture({ people: 40, clock: '23:00' })` changes it while it runs. Nothing is
kept after a reload.

Add-ons aren't installed there, as in the app; install them with the game's **Add-ons**
button in the launcher or with `settings`, e.g. `settings={"games":{"the-long-dark":{"addons":["tld-field-guide","tld-crafting","tld-survival","tld-notes"]}}}`
(URL-encoded; on means installed, so `installedAddons` is only needed for ones that are off). Their data part counts as downloaded, or as one to download with
`packs=mixed`. Where no `games` folder has a game's `guide/`, the small made-up one in
`src/dev/guide/` is served.

Valheim and Stranded Deep have no map of their own there: the app makes one for each world.
To see one, copy a world the app has made from its `worlds` folder
(`%LOCALAPPDATA%\com.gamemaps.overlay\worlds\<game>\<world>` on Windows) to a folder outside the
repository, keeping the `<game>\<world>` folders, set `GAME_MAPS_WORLDS` to that folder and give
the world's folder name as `id`. Copy it rather than point at the app's own folder, which the
app rewrites while a game runs.

`bun run check:bar` loads the full map there at every supported size, in each language and
input mode, with 1 to 40 people, and fails where the bar of people at the bottom is off centre
or text in it runs out of its box or over something else (`scripts/check-bar.ts`). It takes
about a quarter of an hour; `--only "1280x720 ru"` picks loads by the words in their names,
and `--shots <folder>` keeps a picture of each and of each failure.

### Pictures for the documentation

The pictures of the interface in `docs/images/` are taken this way, by a script:

```sh
cd apps/overlay
bun run screenshots                # all of them, about 5 minutes
bun run screenshots map settings   # those whose name starts with one of these
```

It starts the page itself, takes each picture in Playwright's Chromium (downloaded the first
time) and saves it as WebP. Map data comes from this repository's checkouts that have some,
this one first and the main checkout last, unless `GAME_MAPS_DATA` says otherwise. The list of
pictures and what's done before each is `SHOTS` in `scripts/screenshots.ts`. Those marked
`retake` stand in for pictures to take in the game itself; a real one goes under the same
name. The pictures of Valheim's and Stranded Deep's maps need `GAME_MAPS_WORLDS`, as above,
and show each game's most recently changed world in it; without it they're left out. Pictures
that only the game can show, like a waypoint over Valheim, are taken by hand.

Messages are translated in `src/i18n/<language>.json`. `bun run messages new.json` adds new ones
to every language and keeps the files sorted; `bun run messages` lists what's missing. Run it
after a merge too.

### Other screens

On a touch screen (a Steam Deck, for one) text and controls are larger and holding a
finger down does what a right click does. To see it on a PC, turn on the dev tools'
device toolbar at 1280x800 and reload. Style for it with `touch:` classes, and give
whatever only shows on hover another way in.

A controller moves between anything that can have the keyboard's focus, so use real buttons
and inputs, and give a new panel a `data-area` (`lib/focusNav.ts`) to make **LB** and **RB**
stop at it. `controller:` classes apply while a controller was used last, `tv:` ones on a
television and `large:` ones for either and for touch. On a television the page is zoomed to
720 CSS pixels high, so 1280x720 in the device toolbar shows how much fits.

### On Linux

The app needs WebKitGTK to build, and the games are Windows programs there too: the agent
and the helper that loads it are built for Windows, with MinGW. On Ubuntu 24.04:

```sh
sudo apt install build-essential curl file libssl-dev libwebkit2gtk-4.1-dev \
  libayatana-appindicator3-dev librsvg2-dev gcc-mingw-w64-x86-64
rustup target add x86_64-pc-windows-gnu

cd apps/overlay
bun install
bun run agent:build:linux    # both Windows files, into target/release/
bun run tauri dev
```

Releases use the files from the Windows build instead. `bun run app:build` makes an AppImage
of what's in `target/release/` (see [Releasing](releasing.md#the-linux-build)).

## Checks

These are the same checks [CI](https://github.com/HYPExMon5ter/game-maps/blob/master/.github/workflows/ci.yml) runs once on every pull request (and again before every release):

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
python -I -m unittest discover -s tools/pins
python -I -m unittest discover -s tools/mappack
.venv/Scripts/python -I -m unittest discover -s tools/mapgen   # see "Map data" for the venv
cd apps/overlay && bun run check                               # lint, type-check and build, tests
```

The Rust checks need `target/release/game_maps_agent.dll` to exist, because the app's
build script looks for every file it bundles: run `bun run agent:build` once on a fresh
clone (CI puts an empty file there instead).

On Linux, `bun run agent:build:linux` makes the files they need, and the Rust checks are only
for the app and the protocol (the other crates are Windows code):

```sh
cargo clippy -p game-maps-overlay -p game-maps-protocol --all-targets -- -D warnings
cargo test -p game-maps-overlay -p game-maps-protocol
```

The Rust code isn't formatted with `rustfmt` (its lines run longer than the default), so
turn off format-on-save for it: it would rewrite whole files.

## Repository layout

| Path | What |
|---|---|
| `apps/overlay/src-tauri` | Tauri backend: game detection, agent link, overlay window, map packs, updater, settings |
| `apps/overlay/src` | React UI: the map overlay (`App.tsx`, `map/`, `ui/`) and the launcher window (`launcher/`) |
| `crates/agent` | The agent loaded into the game: frame hook, pipe server, per-game providers |
| `crates/unity-runtime` | Name-based access to a Unity scripting runtime (IL2CPP or Mono) from inside the process |
| `crates/unreal-runtime` | Name-based access to an Unreal Engine 5 game's objects, properties and functions from inside the process |
| `crates/keen-runtime` | Name-based access to a Keen engine game's reflection and ECS queries from inside the process |
| `crates/injector` | Finds a running game and loads the agent into it |
| `crates/helper` | Does that beside a game in Wine, for the Linux app, and passes the agent's pipe on to it |
| `crates/protocol` | Messages between the app and the agent (versioned) |
| `games/<id>` | Per-game definition (`game.json`), pins, and generated tiles and icons |
| `tools/mapgen` | Builds map tiles and icons from game files (`grounded2-extract` and `subnautica2-extract` are .NET tools for Unreal games' files, `enshrouded-extract` a Rust tool for Keen's archive) |
| `tools/pins` | Builds `pins.json` from in-game world exports or the map tools' extracts |
| `tools/mappack` | Publishes a game's map data, and lists the maps a game update left behind |
| `tools/release.py`, `tools/version.py` | App releases (see [Releasing](releasing.md)) |

The [architecture notes](architecture.md) explain the main design decisions, and
`docs/games/<id>.md` documents each game's internals.

## Map data

Tiles, icons and pins are generated from your own game install, and published as map
packs (see [Releasing](releasing.md)). Commit `pins.json` for fixed worlds. The generated tiles, icons,
previews, navigation grids and 3D data stay out of git. For a separate staging
directory, copy each game's current `game.json` into its own subdirectory and use
that subdirectory as the output path for every step. See [publishing from a
staged folder](releasing.md#map-updates).

For Sunkenland, Enshrouded, Subnautica 2 and The Long Dark nobody needs to run these after a game update:
a scheduled job does it and publishes the map (see
[Releasing](releasing.md#updating-maps-automatically)). Its steps per game are
`RECIPES` in `tools/mappack/regenerate.py`: change them there when a game's commands below
change.

```sh
python -m venv .venv
.venv/Scripts/pip install -r tools/mapgen/requirements.txt

# Tiles and icons from the game files (drawn on the GPU, about 15 minutes)
.venv/Scripts/python -I tools/mapgen/sotf.py --game "D:/SteamLibrary/steamapps/common/Sons Of The Forest" --out games/sons-of-the-forest
# 3D view terrain, and the caves' collision, water, ropes and ziplines (build/, about 2 minutes)
.venv/Scripts/python -I tools/mapgen/sotf_3d.py --game "D:/SteamLibrary/steamapps/common/Sons Of The Forest" --out games/sons-of-the-forest
```

A game's 3D data lives in `games/<id>/3d/` (format in `tools/mapgen/mesh3d.py`). Any game
can add it: `tools/mappack/publish.py` publishes `3d/` as a separate pack, and the app
offers the 3D view (and downloads it when the player picks it) once one is published.

The 3D view draws a game's own models (trees, rocks, buildings) on bare ground:

- `tools/mapgen/models3d.py` collects them while a generator reads the level, and runs
  `apps/overlay/scripts/pack-models.ts`, which simplifies them into levels of detail and
  writes `3d/objects.bin` and their textures, `3d/objects.webp`. That needs Bun and the app's
  packages: run `bun install` in `apps/overlay` once before a map with models. It also reads
  how close the map zooms from `game.json` in the output folder.
- Leaves cut out of a picture are thinned to a few hundred triangles a tree, the rest grown
  to cover for what's dropped. A game whose trees are only a few dozen cards gives its own
  counts (`Models(leaves=...)`), or its trees turn to poles: The Long Dark does.
- `mesh3d.without_streaks` evens the ground picture's colours down steep slopes, where the
  3D view stretches it (Subnautica 2, The Long Dark). Its `spread` evens the ground just
  beside a slope too, where the picture's colours change a little off the slope itself.
- A ground picture of 1 m a pixel is still a smear up close. `models3d.write_ground(...,
  detail=...)` lays tiles over it that only load near the camera (`ground.detail` in the 3D
  index): one picture a zoom that all its tiles show, white and black with alpha, that lighten and darken the ground
  by a texture's grain. The Long Dark makes them from its two commonest snows
  (`tld.write_detail`); no other game has them.
- In a Unity game, `collect_renderers(..., shadow_casters=False)` leaves out what only casts
  a shadow (The Long Dark does): copies inside what's seen, and black proxies that can stand
  out of the ground.
- Two more files are for close up, and app versions before 0.12 don't know them: `3d/near.bin`
  has the models too small to see from further away, and `3d/sharp.webp` larger pictures of
  the textures that close views stretch the most.
- `src/lib/cull3d.ts` picks what to draw, by how many pixels a coarser model is off.
  `src/lib/pace3d.ts` coarsens that while the camera moves if frames take too long, and
  takes it back if they don't come sooner for it.
- The models leave the graphics card once the map has been out of sight for 5 minutes, and
  are loaded again when it opens (`src/map/modelsRest.ts`).
- Water is meshes of its own (`water` in the index), or a level sea (`look.water`).
  `src/map/water3d.ts` draws it over everything solid, so it ends where the ground rises out
  of it.
- `underground` in the index is a second set of models and water, for the places under the
  ground. The cave view (`src/map/cave3d.ts`) shows them with the same renderer
  (`src/map/models3d.ts`), or meshes of the caves alone as Sons of the Forest has. App
  versions up to 0.12 know neither `water` nor `underground`, and leave them out.
- The ground is `3d/ground-dem` (heights) and `3d/ground` (pictures). Where a picture is
  see-through, the 3D view has a hole (`src/map/terrainShaders.ts`).
- Pins and live markers on floor plans (areas with a `parent`) aren't in the 3D view of the
  land: the plans are laid out where that view has empty sea (`onFloorPlan`). The flat map
  and the Interiors view have them.
- `3d/dem`, the height of whatever is on top, is for teleporting, the cave view and app
  versions before 0.11. A map without models is drawn from it.

Pins and cave layouts come from an in-game export. Start a **new** game (so nothing
has been picked up yet), open **Settings → App → For developers → Export world data** (about 30 seconds; it scans every cave), then:

```sh
python -I tools/pins/sotf.py --out games/sons-of-the-forest "%LOCALAPPDATA%/com.gamemaps.overlay/exports/<export>.json"
# After sotf_3d.py: the cave grids, the cave layer and the caves' 3D models (about 2 minutes)
.venv/Scripts/python -I tools/mapgen/sotf_caves.py --out games/sons-of-the-forest "%LOCALAPPDATA%/com.gamemaps.overlay/exports/<export>.json"
```

Re-run these after a game update that moves things, then publish the map.

### Sunkenland

Everything comes from the game files; no in-game step. The map is drawn on the GPU
(moderngl, any OpenGL 4.3 GPU) and takes about 20 minutes.

```sh
.venv/Scripts/python -I tools/mapgen/sunkenland.py --game "D:/SteamLibrary/steamapps/common/Sunkenland" --export-world world.json
.venv/Scripts/python -I tools/mapgen/sunkenland.py --game "D:/SteamLibrary/steamapps/common/Sunkenland" --out games/sunkenland --locations world.json
python -I tools/pins/sunkenland.py --out games/sunkenland world.json
```

Use the same world export for `--locations` and the pins step so each overhead view
matches the pin ID. The full render writes the surface, location pictures, item icons
and optional terrain. Add `--preview-only` for a quick 2048 px `preview.png`.

### Grounded 2

Grounded 2's files are Unreal Engine 5.7 packages, read with
[CUE4Parse](https://github.com/FabianFG/CUE4Parse) (needs the .NET 10 SDK). They're saved
without property names, so reading them needs the game's type mappings. A development
build of the agent writes them to `%TEMP%\game-maps-unreal.usmap` when it loads into a game
newer than that file; `python -I tools/mappack/mappings.py grounded-2` does it for you
(starts the game, loads the agent at the main menu, closes the game) and prints where it
kept them, one file per Steam build. Take them again after each game update, even a
hotfix: Subnautica 2's December 3 hotfix added and resized types, and its files read with
the mappings from before gave the same pins but silently left out an actor of a class the
hotfix added. The packages are Oodle-compressed; point `--oodle` at any game's
`oo2core_*_win64.dll`.

```sh
dotnet run -c Release --project tools/mapgen/grounded2-extract -- --game "D:/SteamLibrary/steamapps/common/Grounded2" --mappings "%TEMP%/game-maps-unreal.usmap" --oodle <oo2core_9_win64.dll> --out <data dir>
.venv/Scripts/python -I tools/mapgen/grounded2.py --data <data dir> --out games/grounded-2 --upscaler <realesrgan-ncnn-vulkan.exe>
```

`--upscaler` is
[Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.5.0)
(`realesrgan-ncnn-vulkan-20220424-windows.zip`, runs on the GPU, about two minutes). Always
pass it for a map you publish: without it the park is blurred close up.

Most pins come from an in-game export: start a **new** game, wait for the first scene to
end, then **Settings → App → For developers → Export world data** (a couple of seconds with a release
build of the agent), and:

```sh
python -I tools/pins/grounded2.py --out games/grounded-2 --data <data dir>/data.json "%LOCALAPPDATA%/com.gamemaps.overlay/exports/<export>.json"
```

Keep the extract's `icons/` and `previews/` next to `data.json` through the pins step.
The level files supply the fixed harvest placements and stash rewards as well as
the park and Abyss terrain. Run the pins step against the same build's fresh world
export. When checking an update, compare stable pin IDs, positions and counts with
the last published pack before publishing. See [Grounded 2](games/grounded-2.md#pins).

### Enshrouded

Everything comes from the game's archive, read by a Rust tool (built on its own, not part of
the workspace) on kfc-parser; no in-game step.

```sh
cargo run --release --manifest-path tools/mapgen/enshrouded-extract/Cargo.toml -- --game "D:/SteamLibrary/steamapps/common/Enshrouded" export --out <data dir>
.venv/Scripts/python -I tools/mapgen/enshrouded.py --data <data dir> --out games/enshrouded
python -I tools/pins/enshrouded.py --out games/enshrouded <data dir>/world.json
```

See [Enshrouded](games/enshrouded.md#map-data).

### Subnautica 2

Everything comes from the game's files (Unreal Engine 5.7 packages, read with CUE4Parse
like Grounded 2's, with the same type mappings and Oodle library); no in-game step. The
game has no map of its own: the tools draw the seabed from above on the GPU (moderngl),
from its height fields and the meshes standing on it.

```sh
dotnet run -c Release --project tools/mapgen/subnautica2-extract -- --game "D:/SteamLibrary/steamapps/common/Subnautica2" --mappings "%TEMP%/game-maps-unreal.usmap" --oodle <oo2core_9_win64.dll> --out <data dir>
.venv/Scripts/python -I tools/mapgen/subnautica2.py --data <data dir> --out games/subnautica-2
python -I tools/pins/subnautica2.py --out games/subnautica-2 <data dir>/world.json
```

The extract takes about ten minutes. It exits with an error when levels couldn't be read:
what it wrote is there to look at, but a map built from it would have holes. Add `--preview-only` to the map step for a quick
`preview.png`. After a game update that changes the engine version, pass it to the extract
as `--engine` (see [Subnautica 2](games/subnautica-2.md#map-data)), and put the projection
and biomes the map step prints into `game.json` if they changed.

### The Long Dark

Everything comes from the game's files. The world export is what's in each scene; the map
step draws the island and the floor plans, and the 3D view's data, and keeps the layout of
`atlas.json` (see [One map of many scenes](games/the-long-dark.md#one-map-of-many-scenes)).
It draws one region at a time on the graphics card, about a minute each, and needs about
10 GB of memory.

```sh
.venv/Scripts/python -I tools/mapgen/tld.py --game "D:/SteamLibrary/steamapps/common/TheLongDark" --export-world <data dir>/world.json
.venv/Scripts/python -I tools/mapgen/tld.py --game "D:/SteamLibrary/steamapps/common/TheLongDark" --out games/the-long-dark
.venv/Scripts/python -I tools/pins/tld.py --out games/the-long-dark <data dir>/world.json
# The insides of buildings, caves and mines in 3D (about 6 minutes; Bun, like models3d.py)
.venv/Scripts/python -I tools/mapgen/tld_interiors.py --game "D:/SteamLibrary/steamapps/common/TheLongDark" --out games/the-long-dark
```

`tld_interiors.py` reads `atlas.json` as it is, so run it again after the map is laid out
anew. `--only <scene>` redoes a few interiors and keeps the rest.

When a game update adds or moves a scene, the map step stops: `--new-layout` lays the map
out anew, and the app and agent need a release with the new `atlas.json` and `game.json`
before the pack is published.

### Valheim

[Valheim](games/valheim.md#world) supplies the terrain and pins from the running game.
Only the resource pictures and their lookup table ship in the pack.

```sh
.venv/Scripts/python -I tools/mapgen/world_icons.py valheim --game "D:/SteamLibrary/steamapps/common/Valheim" --out games/valheim
```

### Stranded Deep

[Stranded Deep](games/stranded-deep.md#world) places islands from the world's seed.
Generate just the shared item pictures. Keep player maps, world exports and saves
out of both games' icon packs.

```sh
.venv/Scripts/python -I tools/mapgen/world_icons.py stranded-deep --game "D:/SteamLibrary/steamapps/common/Stranded Deep" --out games/stranded-deep
```

## Adding a game

1. Create `games/<id>/game.json`. Copy the Sons of the Forest one and adjust:
   `process` (the executable name), `steamAppId` (for the Play button),
   `defaultHotkeys`, map projection, categories and `groups`. Every category goes in a
   group; set `split` on one to list it by pin name. Set `liveFeatures` to `false` until the
   game has a provider (step 4), and `singlePlayer` for a game nobody plays together (it
   drops the friends settings).
2. Generate tiles, icons and `pins.json` into `games/<id>/`. For a game with generated
   worlds, set `worldMaps` in `game.json` and implement `Provider::read_world_map` instead.
3. Add the `game.json` to `bundle.resources` in `apps/overlay/src-tauri/tauri.conf.json`.
4. For live location and teleport, add a provider in `crates/agent/src/provider/` and
   register it in `provider::detect` (Unity), `provider::detect_unreal` (Unreal Engine 5) or
   `provider::detect_keen` (Keen's Holistic engine).
   IL2CPP and Mono games use the same runtime API; Unreal games get the engine-level parts
   (local player, camera, traces, navigation) from `crates/agent/src/unreal.rs`. A
   development build of the agent writes every type an Unreal game has to
   `%TEMP%\game-maps-unreal-types.txt`, which is where to look up names. Keen games get
   reflection lookups and system queries from `keen-runtime`, and read the game at the entry
   of systems watched with `KeenEngine::watch` (see [Enshrouded](games/enshrouded.md#engine)).
   Without a provider, the game works as a static map.
5. Give it a look (see [Game looks](architecture.md#game-looks)): an entry in
   `apps/overlay/src/lib/theme/looks.ts` with its colour seeds, pin frame and style sheet, and
   `lib/theme/looks/<id>/look.css` with its fonts (OFL or similar, woff2, with their licence
   beside them) and grain. `bun run test` checks that its text reads in both modes, that its
   sheet only styles its own game, and that it stays small.
6. Publish its map pack and release the app. The launcher lists the game automatically.
7. Add its page to `docs/supported-games/`, with screenshots in `docs/images/<id>/`, and
   add it to [Supported games](supported-games/index.md) and the GitHub topics. Don't
   put the page under `games/<id>/`: map packs include what's in there.
