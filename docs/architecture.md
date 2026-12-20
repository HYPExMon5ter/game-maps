# Architecture

Game Maps is an in-game map overlay for several games: an interactive map with pins
and search, plus live player location and teleport where a game provider supports
them. This page records the main design decisions and how the pieces fit together.

## Components

```
 Game process                          Game Maps app (Tauri)
 ┌──────────────────────────┐          ┌──────────────────────────────────────┐
 │ agent DLL (crates/agent) │  named   │ Rust backend (apps/overlay/src-tauri)│
 │  frame hook → provider   │◄────────►│  detect game, inject, agent link     │
 │  (Unity, Unreal or Keen, │  pipe    │  map packs, updater, settings        │
 │   by name)               │          │                                      │
 └──────────────────────────┘          │ Web UI (apps/overlay/src)            │
                                       │  overlay window: MapLibre map, HUD   │
                                       │  launcher window                     │
                                       └──────────────────────────────────────┘
                     GitHub Releases: app installers + latest.json, `maps` (map packs)

 Other players' apps ◄── WebRTC data channels (direct) ──► this app
                     (found through public Nostr relays; see "Playing together")
```

On Linux, where the game runs in Wine, there's a helper between the agent and the app (see
[Windows and Linux](#windows-and-linux)).

## Decisions

| Topic | Decision | Why |
|---|---|---|
| Overlay | Tauri v2 transparent, always-on-top window over the game. The game runs in borderless / "Fullscreen Window" mode or in a window, which the overlay follows. | Simplest way to get a full web UI (MapLibre). It costs the game almost nothing to render, unlike hooking the game's swap chain. |
| Game integration | Native agent DLL (Rust), injected by the app at runtime. It talks to the game by **name**: to Unity's scripting runtime through IL2CPP's or Mono's exported API (`crates/unity-runtime`), to Unreal Engine through its reflection data, whose tables it finds by their shape (`crates/unreal-runtime`), or to Keen's Holistic engine through the reflection in its executable (`crates/keen-runtime`). | No mod loader, and the game folder is never modified. Works as a non-host client. Name-based lookups survive most game updates. The same agent core and provider style work for any Unity or Unreal Engine 5 game, and for Keen's engine. |
| Main-thread work | Unity: detours on a few per-frame methods (engine render loop, uGUI, plus game-specific ones). Unreal: the game thread's message pump, which runs once at the start of every frame, before the world ticks. Keen: the window's message pump, which only looks at copies made at the entry of a few ECS systems on the engine's worker threads (see [Engines](#engines)). Work runs once per frame and does almost nothing. | Engine APIs must be called on the main thread. One cheap call per frame keeps lag minimal. |
| IPC | Named pipe `\\.\pipe\game-maps-agent-<pid>`, newline-delimited JSON, versioned protocol. Position is pushed only when it changes, capped at 30 Hz, or 2 Hz with nothing on screen. A whole `WorldSnapshot` goes out on entering a world or session; after that `SnapshotUpdate`s carry what moved, with the lists that can be long (markers, creatures, progress, discovered places) only when they changed. The app passes each on to the windows that show it: a window that's out of sight (the overlay hidden, the map window minimized) gets one every half second. | Local only, no firewall prompt, trivial cost at this message size. |
| Map renderer | MapLibre GL JS. Raster tile pyramid. Game ↔ map conversion via a fitted affine transform in Web-Mercator space. | Proven, GPU-accelerated, handles 10k+ pins with clustering. |
| Map data | Generated from the game's own files: tiles are rendered from the terrain data or, for worlds built from meshes, drawn top-down on the GPU (`tools/mapgen`); pins come from an in-game world export or straight from the scene files (`tools/pins`). User pins are stored locally. | Uses the game's own data, so live positions and pins share one coordinate system by construction. |
| Distribution | Map data ships as per-game map packs on a `maps` GitHub release, separate from the app. The app ships only `game.json`. A pack downloads only when the player needs it (Play, Connect, opening the map, a download button, or a game set to connect automatically starting); packs they have stay up to date. Optional parts of a map (the 3D view's data, `3d/`, and an add-on's data, `guide/`) are packs of their own, downloaded only when the player turns them on. Inside one, a map of many separate places (The Long Dark's interiors) has a model file per place, read from disk only while it's shown. | Map fixes reach users without an app release, the installer stays small, and nobody downloads maps for games they don't play. |
| Updates | Tauri updater against signed GitHub releases. Installs only while no game is running. | Never interrupts a session; signed updates can't be tampered with in transit. |
| Routes | Surface routes come from the game's own pathfinding (Unity NavMesh, or a game's own, e.g. the A* Pathfinding Project in Sons of the Forest). Caves the game can't route in use grids from the map pack (`nav/`), searched in a web worker, and each route is then walked against the game's colliders as they are now (`crates/agent/src/walk.rs`); blocked spots are routed around for a while. | Precomputed data can't know that a rock blocks a passage, or that it's been cleared. The check costs about 1–2 ms per route. |
| Settings | One settings panel (`apps/overlay/src/settings/`) in both windows. Each setting is an entry in `registry.tsx` (page, group, search words, per game or for all games, control), so the panel's five pages and search cover new settings without more UI work. A setting that stands for several saved values (such as how unexplored places look) reads and writes those values, so nothing saved is converted. UI settings are saved with the user data and sent to the other window when they change; the backend owns keys, connection modes and updates (`app-settings.json`) and announces changes itself. | Settings stay findable as they grow, and either window shows the same values. |
| Worlds | The agent reports which world or save is loaded (`WorldSnapshot.world`), and found items, custom pins, map state and fog of war are kept per world (`apps/overlay/src/state/worlds.ts`). Games that don't report one use a default world, which is where everything lived before; the first world detected takes its data over. A world the game hasn't named a save for yet (`unsaved:`) is a provisional world. When the game goes straight from it to a save, they're the same world, and what was recorded joins what the save has: a new game's first save, or a world Enshrouded can only name once the game has written it. When another save is loaded after a new game was left, the new game's data goes, unless that save has none of its own. The map follows the world the game reports only for the game it shows (`reportedWorld`), and nothing found, explored or discovered is recorded while the map is still switching to it (`selectInShownWorld`). | Saves, hosted and joined worlds don't mix up each other's progress, and games without detection keep working as before. |
| Failure handling | Failures degrade instead of stopping the app. A crashed page reloads; if WebView2's browser process (Windows) dies, the app restarts (at most 3 times in 10 minutes). UI errors retry in place, then reload the page (at most 3 times in 10 minutes). Connection failures retry with backoff (5 s up to a minute), injecting again if the agent is gone. The agent is injected only once the game's window has been up for 3 seconds: earlier can hang the game's startup. An agent silent for 20 seconds (a hung game) clears the live data and reconnects, and everything comes back by itself. With nobody connected and friends around, the play-together room is joined again (30 s up to 5 minutes), and when the network returns. Failed map downloads retry after 2 minutes. While the agent isn't working, the app polls the map key itself, so the map still opens over the game as a plain map. Save files are checked at startup: a corrupt one is moved aside and its last good backup restored. Panics, UI errors and map errors go to the log, repeats counted rather than written, and the last few log files are kept. Settings → App → Report a problem saves logs and setup to one file, without the home folder, account name or session ids (a session id is its room's password, so it's never logged); agent tick panics are caught and ticks go on, until 10 of them turn live features off. Frame hooks fall back to ticking from the message pump. | The map is useful even when live features aren't, and nothing needs a manual restart. |
| Installed games | The launcher lists the games installed, plus the running one (`launcherGames` in `launcher/view.ts`); the backend finds them (`src-tauri/src/installs/`) in what the stores keep: Steam's `libraryfolders.vdf` and `appmanifest_<id>.acf` through the `steamlocate` crate (registry on Windows; native, Flatpak and Snap folders on Linux), the Epic launcher's `.item` manifests by name or exe, the Xbox app's folders from each drive's `.GamingRoot` and the games' `MicrosoftGame.config`, and folders the player adds, searched 6 folders deep for `process`. A Steam library on a missing drive still counts what `libraryfolders.vdf` says is in it. It runs on its own thread at start, when the launcher opens and when folders change, takes about 7 ms (release build, 8 games in two Steam libraries), keeps the last result in memory, and writes nothing. When it fails or finds none, every game is listed. | Most players own a few of the games: the rest is clutter. Reading the stores' own records is instant and needs no rights; scanning drives would be slow and guess. |
| Usage analytics | The backend posts a few anonymous events straight to PostHog's capture API (`src-tauri/src/analytics.rs`), with no SDK. Nothing is sent until the player chooses Share in the launcher, and development builds never send. What happens during play adds up into one event per game run, failures count once and only as fixed categories, and the random install ID lives in its own `analytics.json`, outside the settings that go into problem reports. | Enough to see what's used and what breaks while staying within the free plan, with nothing identifying and no error text that could hold a file path. |
| Map state | Tracking, selection, search, layer and view are saved per world with the user data and restored whenever that world's map loads. | The map is as it was left across restarts, reconnects and game sessions. |
| Fog of war | A bitmap per world over the map's rectangle (8 m cells, ~31 KB for Sons of the Forest), revealed within a set distance of the player on the surface (100 m by default, 25–300 m), saved every 5 seconds to a file of its own per world (`src-tauri/src/fog.rs`, compressed (`GMFZ`; the uncompressed files of 0.8.0 and before still load, but those versions can't read these) and written whole or not at all, so pins and found items aren't rewritten with it; a save that failed is tried again for the world it was for, even after the map has moved on to another), drawn as one image layer of generated clouds that thin into wisps at the edge of what's explored (`lib/clouds.ts`, `lib/fogCanvas.ts`). The clouds are still: moving them would mean redrawing the whole image every frame, including on the mini-map while the game runs. By default it covers unexplored land and hides game pins there (on the map, in search and in progress lists; the pin filter refreshes every 2 s while exploring). Own, found and tracked pins and live markers always show. | No spoilers by default, each part can be turned off, and nothing runs per frame in the game. |
| Map window | An ordinary window (`src-tauri/src/map_window.rs`) running the same UI in its "window" view on a monitor of the user's choice. The overlay stays in charge of recording (worlds, fog, found items) and multiplayer; the windows keep pins, found items, tracking and fog in step through events. | A second screen shows the map while playing without a second copy of anything that writes. |
| Playing together | Copies of the app in the same multiplayer session connect peer to peer over WebRTC ([Trystero](https://github.com/dmotz/trystero)), finding each other through public Nostr relays. On Linux the backend makes the connections, because WebKitGTK comes without WebRTC. The room and its password come from the game session (e.g. the Steam lobby), so only players in it can join, and the relays see an opaque topic and encrypted offers. | Nothing to host or pay for, works for any game whose session can be read, and on by default without exposing anything outside the session. |
| Hotkeys | The agent watches for the configured keys (map: default **M**; zoom: **Num +/-** and **=/-**) only while the game is focused. While the app is connected, the game doesn't see the map hotkey through Unity's legacy `Input` API, so a game map on the same key stays closed; without the app it works as usual. While the full map is open it has focus and handles the same keys itself, and the game sees no keyboard or mouse input (`crates/agent/src/focus.rs`). | No global hook, no conflict when typing outside the game, and only one map opens. |

| Controller | The agent detours the functions the game reads its controller with (XInput and Windows.Gaming.Input, `crates/agent/src/controller.rs`). With the map closed it only looks at what the game reads, for both sticks held in. While the map is open the game reads a controller at rest, and the agent reads the real one and sends what changes; the page turns it into moves, zooms and presses (`lib/controller.ts`, `ui/useControllerInput.ts`). What's still held as the map closes stays hidden from the game until it's let go. | The game's controller is the one Steam Input makes, so the map has the same buttons, on Windows and in Proton. The web's Gamepad API and reading `/dev/input` would also see the real one behind it, and neither keeps the input from the game. Nothing is read with the map closed. |

## Game model

Each game is a folder `games/<id>/`. `game.json` ships with the app; everything else
in the folder is generated and published as a map pack.

`game.json` declares:

- `id`, `name`, `process` (executable name used for detection), `steamAppId`
  (optional, for the launcher's Play button). The three also tell which games are installed
  (see below).
- `defaultHotkeys`: the key that opens the map, until the user picks another.
- `liveFeatures`: whether the game has a provider (live location, teleport).
- `maps[]`: each map has its `tiles` (and optional per-layer `layerTiles`, e.g. caves)
  and a `projection` that maps world coordinates onto the tile grid. A part of the map drawn
  deeper than the rest is one of the tiles' `parts` (a rectangle and its `maxNativeZoom`):
  the map gets a tile source for it, from the level after the whole map's deepest, so the
  rest is enlarged from its own deepest level, never asked for tiles it hasn't got. The
  Long Dark's floor plans are one. `areas` are the
  separate places on a map (Grounded 2's park and the Abyss, The Long Dark's regions and
  buildings): a rectangle each, a `parent` for one inside another, and an `outline` where
  the area isn't the whole rectangle, as for The Long Dark's regions, which make one island.
- `categories[]`: id, name, icon, color, default visibility. `split` lists a category by kind, going by pin names, with `mergeNames` for names that count as another kind.
- `groups[]`: id, name and the categories the sidebar lists under it. Anything left out goes under My Pins.
- `unitsPerMeter`: world units in a meter, for distances.
- Optional, each for what one game does: `checklist` and `checklistName` (milestones the
  agent reports, shown as a list), `bagName` (what the game drops where you die),
  `sendCompanions` (companions can be sent to a spot), `gameMap` (pins and pings can go
  on the game's own map), `iconAliases` (icons from the map pack swapped for ones that
  read on a badge), `seaLevel` (the game is played under the sea: the HUD and pins show
  depths), `biomes` (the names and colors of the biomes in the pack's `biomes.bin`),
  `layerFromGround` (the agent can't tell when the player is underground, so the app does,
  from the pack's `ground.bin`). On a category: `entrance` (a way between the surface and
  underground), `linksByName` (portals that pair up by name), `placeInfo` (the game has
  details on the place), `autoFound` (marked found by walking up to it), `visitInside`
  (marked found by going inside, or when the game counts the place as discovered),
  `remembered` (pins the agent adds as the player passes them), `shape` (its badge),
  `size` (`small`, `normal` or `large`: how big its badge is, and which stays where badges
  overlap), `kindGroups` (headings for a `split` category's kinds in the sidebar), `note`
  (a line on the card of each of its pins, said once here rather than in thousands of pins'
  descriptions, where the search would find them all).
- `engine`: the game's engine, for whoever reads the file. The agent works that out from
  the process itself.

A game with generated worlds sets `worldMaps`. Its pack can provide inventory art
and `icons/kinds.json` for remembered resources. These icons can arrive after the
map opens. The app updates symbols without replacing the world's terrain, pins or
camera, using built-in icons until the pack arrives. Each world's map comes from
the running game. The first time a world loads the agent draws it
(`Provider::read_world_map`, on a thread of its own after one read on the main thread) into
`<data>/worlds/<game>/<world>/`, where `src-tauri/src/worldmaps.rs` cuts it into tiles
and saves its pins. They're served under `worlds/...`, so the world's map stays available
with the game closed. Pins and explored areas are read again as the map opens.

### Localization and pin pictures

The UI translates built-in strings and pack labels at display time. Search indexes
both languages. Stable IDs, filter keys, notes, shared names and saved positions
stay independent of the display language. A validated custom JSON dictionary
overrides its selected base language. See [Languages](languages.md).

`icons/creatures.json` names the picture of each creature the agent reports, by
`Creature.species` or, without one, `Creature.name`. It works the same in every game and
arrives with the rest of the pack's art. A creature that isn't in it shows as a dot.
`tools/mapgen/icons.py` writes it (`write_creature_icons`). Games with their own art for
creatures (bestiary cards, trophies, scans) use that; for the others
`tools/mapgen/portraits.py` draws the game's model.

Pins may reference a location photo in `previews/` or reuse a matching item picture
from the pack. The detail card loads a location photo on selection. The map's icon
atlas uses only the small badges. Grounded 2 also provides a flag palette, named
areas and the survey row for eligible resources. Live player labels stay literal.

### Map packs or maps from the game

The rule for a new game: **a generated world reads its map at runtime, a fixed world ships a
map pack.** Reading a fixed world at runtime was looked at and doesn't pay: Sunkenland's
buildings are unloaded Addressables, and Sons of the Forest's pickups have to be read
before anything is taken, so a player's map would depend on what they've already done. A
pack is also complete before the player has seen anything, and costs the game nothing.

What a pack can't do is notice a game update, so each one records the Steam build it was
made from (`gameBuild`), and the launcher warns when the installed game has moved on.
`tools/mappack/outdated.py` lists the games that need regenerating, and `publish.py` refuses
a pack that lost a big share of a category's pins, which is what a generator broken by an
update looks like, one missing a part the published pack has, and one using categories the
released app doesn't know. For games whose maps come only from their files,
`tools/mappack/regenerate.py` does all of it on a schedule: it regenerates a map in a folder
of its own when the game updates, and publishes it if those checks pass. A map the update
didn't change goes out again under a new version, which is how installed apps learn it
matches the new build and stop warning.

### Surviving game updates

Everything is looked up by name, and a provider treats most of it as optional: a game
update should cost a feature, not the game. Only what everything hangs on is required (the
player and the world in Valheim).

- `Runtime::field_of` checks a field's type before it's read straight from memory, so a
  field that changed type is lost instead of misread.
- `Runtime::new_object` refuses a class with no parameterless constructor, because the
  runtime would abort the game. Structs have none: `Runtime::new_value` makes those.
- A managed object kept from one frame to the next is a `WeakRef` (a weak GC handle), not
  a raw pointer: once the garbage collector frees an object, a raw pointer to it reads
  reused memory and can crash the game, where a weak reference reads as null.
- Method signatures that matter are checked (`Minimap.AddPin` by its parameters), and
  anything that can only fail while the game is loading says so (`WORLD_MAP_NOT_READY`), so
  only that gets retried.

### Sidebar filters

`lib/filters.ts` holds what's shown. A filter is a category id, or `<category>/<kind>` for
one kind in a category with `split`, where kinds come from pin names, so they work for
pins that only exist at runtime. A kind follows its category until it's set by itself.
"Only" replaces the filters and keeps the old ones in `user.only`; changing anything goes
back to them first.

### Reading things on demand

Anything only a player looking at it needs is read when they ask, not every frame.
Sunkenland's island details (`Provider::place_info`) go through a place's loot, which takes
up to 50 ms, so they're read when the pin opens. Valheim's portal links need no read at
all: the game pairs portals by tag, and the pins already have their tags.

### Anti-cheat

`games::anti_cheat_in` looks for Easy Anti-Cheat and BattlEye next to the game's executable
every time it starts, since a game can gain one in an update, and `link.rs` doesn't inject
if it finds one. This goes for Linux too.

A game that sets `gameMap` and whose provider reports `Capabilities::game_map` also gets the
player's pins and pings on its own map (`Provider::set_game_pins`, `Provider::game_ping`),
so players without Game Maps see them, and those players' pings come back as markers.

### Engines

`crates/agent/src/engine.rs` is what the agent needs from an engine: the context
providers work in, frames, the camera, the engine's own pathfinding, and physics for route
checks. `UnityEngine`, `UnrealEngine` (`crates/agent/src/unreal.rs`) and `KeenEngine`
(`crates/agent/src/keen.rs`) implement it, and a provider implements `Provider<E>` for its
engine. Positions are in Unity's convention
everywhere (meters, Y up); Unreal positions are converted where they're read, so the app,
the protocol and the route checks don't know which engine a game runs on.

Unreal's reflection tables move between engine versions, so `unreal-runtime` finds each
layout by reading engine types whose contents are known (the `Vector` struct has `X`, `Y`
and `Z`; `Actor` has `RootComponent`) rather than writing them down per version, and finds
`ProcessEvent` by what its code checks. Every read of memory that could have been freed is
checked first, against a small per-thread cache of readable regions.

Keen Games' Holistic engine (Enshrouded) carries its reflection in the executable: types
with their fields, and every ECS system with its entry and the components it reads and
writes. `keen-runtime` reads it by name and finds what the engine's code knows about a
system's query (its rows, columns and resources) by the shape of the system's instructions.
ECS systems run on worker threads, so the agent detours a few systems' entries and copies
values out while they run, when the engine guarantees the rows are still; the agent's tick
(from the window's message pump) only looks at the copies. See
[Enshrouded](games/enshrouded.md#engine).

A game with only `game.json`, tiles and pins works as a static map. A provider in
`crates/agent/src/provider/` adds live location, teleport, other players and the
in-game hotkey. The agent reports which of these it supports when it connects.
Providers can also report creatures around the player and the multiplayer session
(which turns on playing together).

## Game looks

Each game has a look: the same layout everywhere, dressed as the game (`apps/overlay/src/lib/theme`).

- **Colours** are seeds, `{ surface, ink, accent, ornament }` for dark and for light, in
  `lib/theme/looks.ts`. `themeColors` makes the whole set from them as it does from the palette
  a game reports, so every look meets WCAG AA, which `theme.test.ts` checks for each game and
  mode. `chooseTheme` picks the dark or light seed by the player's choice (or the game's clock),
  and with **Match the game** puts what the game sends over it: the look keeps what the game
  doesn't send. `ornament` is for decoration only, never text.
- **Everything else** is a style sheet per game, `lib/theme/looks/<id>/look.css`, whose rules
  are all under `html[data-look='<id>']` (a test checks it). It sets the shared tokens of
  `index.css`: `--font-display` and `--font-sans`, `--title-case` and `--title-tracking`, the
  `--radius-*` (the full map's sheet and tabs follow `--radius-panel`), `--texture` (the grain of
  every piece of paper), `--ornament` (backgrounds drawn on cards and popovers: corners,
  brackets, rivets), `--surface-rule` (a second rule inside the edge), `--shadow-surface`,
  `--shadow-sheet` and `--art-strength` (how much of the game's banner glows behind the
  launcher).
- **Showing one** costs no React render: `watchTheme` sets `data-look`, `data-theme` and the
  colours on `<html>`, for the map's game or, in the launcher, the one `showLook` is given (the
  running or last played game). A look's sheet, fonts and grain load the first time that game
  is shown, and nothing of another game's loads at all.
- **Weight**: fonts are woff2 subsets by script (Latin, Latin Extended, Cyrillic where the font
  has it; Chinese and missing scripts fall back to the app's letters), up to 39 KB a file; a
  grain is 12–39 KB (Grounded 2 and Subnautica 2 have none). A look is under 160 KB in all
  (checked), loaded from the app itself. The only game art a look uses is the launcher's
  banner, which is already in the app, so map packs carry nothing for it. Fonts are OFL or
  public domain, their licences beside them; The Long Dark's fonts and paper are
  TLD-Companion's, used with its author's permission.

### Pin frames

A look frames its map's pins: `MarkerFrame` in `looks.ts`, drawn by `renderBadge` in
`map/badges.ts`, which gets it with `frameOf(gameId)`. The frame is what's around the picture:
the outer `edge`, the `rim` inside it, the `fill`, how round a shape's corners are, a shadow or
glow, a bevel, and the colour that marks the open pin (`focus`). The category's colour shows as
the fill or as the rim (`'category'`); the symbol in it takes the category's colour, made to
stand out on the fill by 3:1, or black or white (`glyph`). The badge's shape stays the
category's, and the picture inside is drawn as before: which picture and how it's tinted belong
to the markers, not the look. The game's own map symbols (`symbol`, `tinted`, waypoints) keep
their own frames.

## Add-ons

An add-on is an optional part of a game's map that a player installs: The Long Dark's field
guide, recipes, survival reference, notes reader and console so far. They ship with the app;
there's no third-party code. `apps/overlay/src/addons/` holds them.

- **Registry** (`registry.ts`): each add-on is data (`AddonDef`): its id, the games it's for,
  its name and description, an icon, the map pack part its data comes in (`dataPart`), a
  warning to agree to before it's installed, which pins it has a card section for (`pins`, a
  cheap test run before any of its code is loaded), whether it adds to search, and `load`, a
  dynamic import of its module.
- **Setting**: an add-on is not installed, installed and off, or installed and on.
  `GameSettings.installedAddons` lists the installed ones and `GameSettings.addons` the ones
  on; one that's on counts as installed whatever `installedAddons` says, so 0.15.0's settings
  (only `addons`) read as installed and on with no conversion, and going back to 0.15.0 keeps
  what was on. Installing means its warning was agreed to, so turning installed add-ons on
  never asks. Both lists are saved and sent to the other window like the other UI settings,
  and nothing is installed by default. `addons/manage.ts` holds the rules as pure functions
  (install, remove, turn on or off, a game's summary, which data parts to remove).
- **Manager**: `AddonsManager.tsx` is one dialog for a game's add-ons, made from the
  registry: what each does and downloads, install, remove, on and off, and install all or
  turn all on or off. `openAddonsManager(gameId)` opens it in either window: from the
  game's **Add-ons** button in the launcher, the **Add-ons** row of the map's settings, the
  guide's header, or the map's puzzle button (shown only while none is installed).
  `hasAddons(gameId)` decides where those show: a game with no add-on in the registry gets no
  button, row or dialog, and a game gets them as soon as the registry has one for it.
- **Data**: an add-on's data comes in an optional map pack part (`guide` for The Long Dark,
  `games/<id>/guide/`), downloaded once when the first add-on that needs it is installed, as
  the 3D view's part is. `addons/state.ts` (`usePartOf`, `fetchPart`) reads it from the pack.
  Removing the last installed add-on that needs a part deletes it with `remove_map_extra`
  (the part's folder is renamed aside, then deleted, so a crash leaves only a leftover that
  the next start cleans up).
- **Loading**: nothing of an add-on is loaded until it's on and something asks for it: the
  guide panel opening, a card of a pin it's for, or a search. With every add-on off, no add-on
  module, data or font is requested, and the `J` key and guide button aren't there. Each
  add-on is a chunk of its own; what add-ons of a game share (The Long Dark's journal look,
  its fonts and paper) is one more chunk, and its fonts and textures load only with its CSS.
  The panel's own code (5 KB) loads 2 seconds after an add-on is on, and isn't a `lazy`
  component: React waits 300 ms before showing what suspended, which made the panel slow to
  open. Nothing runs per frame.

### The guide panel

`GuidePanel.tsx` is a panel over the map, in both the overlay and the map window, opened
with the book button in the map's top bar or **J** (only while an add-on is on). It sits
under the top bar inside the map's interface layer, so it follows the interface size, and is
at most 1680 px wide: on an ultrawide it stays in the middle, and The Long Dark's journal
turns into one page below 860 px. While it's open, **J** and **Esc** close it and the map's
other keys do nothing.

It shows the pages of every add-on that's on, as tabs. Anything a page shows is an entry,
`<kind>:<id>` (`item:GEAR_Hatchet`, `recipe:...`): opening one picks the page that lists its
kind, keeps it in the panel's history (**Back**) and in the game's recent list
(`GameSettings.guideRecent`); `GameSettings.guideFavorites` holds the starred ones. Each page
is inside an error boundary, so a broken page shows an error and leaves the map alone.

### What an add-on module can add

An add-on's `load` gives an `AddonModule` (`types.ts`), all of it optional:

| | |
|---|---|
| `data({ gameId, language })` | Loads its data. Add-ons on one data part share what's loaded: the module keeps it |
| `pages` | Pages of the guide panel (`GuidePage`: `id`, `title` (a message), `icon`, the entry `kinds` it opens, `Component`). Pages with the same `id` are one page several add-ons share, shown while any of them is on |
| `PinSection` | A section of a pin's card, for the pins `AddonDef.pins` lets through |
| `search(data, query, on)` | Entries for the map's search box, best first, shown under "In the guide" |
| `About` | Credits and licences, behind the panel's About button; shown once for add-ons that share one |

A page gets `GuidePageProps`:

| | |
|---|---|
| `game` | The game's definition |
| `data` | What `data` loaded |
| `entry` | The entry open on the page, or null for its start |
| `on` | The ids of the add-ons that are on, so a shared page leaves out what's of the others |
| `nav` | `open(entry)`, `page(id)`, `back()`, `close()`, and `showOnMap(label, match)`: shows only the pins `match` lets through, under `label` in the legend, and closes the panel |
| `backend` | `call(command, args)`, a backend command, and `connected`: whether the agent is in the game |

A page that acts on the game, like The Long Dark's console, uses `backend`: a request in the
agent protocol, a capability the provider reports, and nothing while the add-on is off. To add
one, put an `AddonDef` in the registry with a `warning` if it changes the game, give its
module a page, and add its messages to the catalogs.

The console is the one there is:

- **Protocol.** `Command::Console { action }` asks; the agent replies with a `ConsoleStatus`
  (what the game offers, the bars and skill levels) or a refusal. `Capabilities.console` says a
  provider has one.
- **Backend.** The `console` plugin's `run` command (`src-tauri/src/console.rs`) sends the
  request and waits up to 5 seconds. Its capability (`capabilities/console.json`) lets only the
  overlay and map windows call it.
- **Agent.** The request waits for the game's thread, like a teleport, and runs in the agent's
  tick (`Provider::console`). It's refused at a menu, while loading or moving the player, and
  once the player is dead. There's no per-frame work: nothing runs until a request comes.
- **Why commands.** The Long Dark's provider runs the game's own console commands by name,
  each checked first, instead of calling the methods behind them: the names change less, and
  the game's handlers keep what they set valid (see
  [The Long Dark](games/the-long-dark.md#console-add-on)).
- **Page.** It asks for the game's state when it opens and after each command, never on a
  timer, and keeps the last commands in `GameSettings.consoleRecent`.

## Windows and Linux

Everything the app needs from the operating system is in `src-tauri/src/platform/`:
`windows/` and `linux/` have the same functions under the same names, and nothing else in
the app asks which one it runs on, except for a few settings that only exist on one of them
and the texts that go with them.

### Reaching the game on Linux

The games are Windows programs, also on Linux, where Proton (Steam's Wine) runs them. So the
agent is the same DLL. Only a program in the same Wine can load it and open its pipe, so the
app starts one there, the helper (`crates/helper`), which uses the same injector as the app
on Windows (`crates/injector`):

```
 Game Maps (Linux)            in the game's Wine
 ┌──────────────┐  stdin   ┌────────┐  named pipe  ┌──────────────┐
 │ agent_host.rs│◄────────►│ helper │◄────────────►│ agent in the │
 └──────────────┘  stdout  └────────┘              │ game         │
                                                   └──────────────┘
```

- **Finding it:** a running game is a process whose program is Wine's and whose first
  argument is the game's exe (`process.rs`). Its environment and its `/proc` entry say which
  prefix, which Proton and which container it's in, whatever started it, so there's no
  looking through Steam's folders.
- **Starting the helper:** with the very loader the game runs on and the game's environment,
  which makes it join the game's wineserver. If the game is in a container (Steam's runtime
  or Flatpak), `nsenter` goes into it first (`wine.rs`).
- **Nothing to attack:** the helper listens nowhere. It only obeys its standard input, which
  only the app holds. It ends when that closes or the game exits, so Steam doesn't go on
  counting the game as running.
- **Anti-cheat:** the same check as on Windows, before anything goes into the game's Wine.
  When the app can't read the game's folder, it doesn't connect.

### Drawing over the game on Linux

The overlay is an X11 window, also on Wayland, where XWayland shows it: Wayland lets no
program place a window over another one's, and Wine's windows are in XWayland too.

- **On a desktop** it's a window the window manager leaves alone, as a menu is. That's what
  stays above a fullscreen game. While the map is open, the app also says that its window is
  the active one (`_NET_ACTIVE_WINDOW`), and takes that back afterwards: Wine goes by it, and
  keeps the mouse for a fullscreen game that it thinks is in front.
- **Where a desktop gives such a window no keyboard**, the open map is one the window manager
  does look after (`Kind` in `window.rs`): on Sway a dialog of the game's window, which leaves
  the game fullscreen, and on KWin a fullscreen window when the game itself is on Wayland.
- **A game on Wayland** (Proton can be told to) is out of sight for X. On KDE Plasma 6 a
  small script in KWin says over D-Bus which process's window is in front and where it is
  (`kwin.rs`, `kwin.js`). It sends no titles, and goes when the app quits.
- **In Steam's Game mode** gamescope puts everything on screen. Properties on a window make it
  an overlay: `GAMESCOPE_EXTERNAL_OVERLAY` for the mini-map, which only shows, and
  `STEAM_OVERLAY` with `STEAM_INPUT_FOCUS` for the open map, which also gets the input. They
  have to go when the window is hidden, or gamescope draws its last picture on. It only looks
  for them on the first of its displays, Steam's, while games get another, so the app moves
  there when it starts. The overlay always covers the whole screen, as gamescope puts anything
  smaller in the middle. The open map carries the game's Steam number (`STEAM_GAME`), because
  Steam picks the controller layout by the app that has the input.
- **In a gamescope without Steam** there's one display for everything, and windows instead of
  apps, so the app goes by those and gives the game the keyboard back itself.
- **On a television or a handheld** things need another size than on a desk, and the
  resolution doesn't say which it is. In Game mode the app asks the kernel whether the
  device's own screen is on (`screen_kind`), as it starts, when its window changes size and
  when the map opens (`lib/screen.ts`).
- **Who's in front** comes from the X server's focus, and in Game mode from what gamescope
  says on its root window. When one of Steam's menus wants the input, the map closes, because
  gamescope gives it to either of the two.

### Starting with the game on Linux

In Game mode the app has to come from the game's launch options. At each start it writes a
shell script, `with-game`, with where the AppImage is now (`startup.rs`). The launch option
runs the script and not the app, so the game starts whatever has become of the app, and in
the environment Steam gave it: an AppImage changes that for what it starts. The app gets the
game's process id (`--until-exit`) and quits with it.

On Linux each page has a process of its own, with about 180 MB of memory. So the launcher's
window is made when it's shown and goes when it's closed (`KEEPS_LAUNCHER`).

### Why the Linux versions of games aren't supported

Valheim and Stranded Deep have one. The agent is Windows code: its hooks, its pipe, how it
keeps input from the game and how it gets in would all have to be written a second time, for
a Unity that's built differently there, and tested in those games. Two of seven games have a
Linux version, and both also have a Windows version that runs in Proton. The launcher helps
switch instead.

What has been tested and what hasn't is in [the Linux guide](linux.md#what-has-been-tested).

## Playing together

`apps/overlay/src/lib/sync/` connects the app to others in the same multiplayer
session. The agent reports the session in each snapshot (`WorldSnapshot.session`);
while **Play together** is on, the app joins the room for `<game>/<session>`.
Messages (`messages.ts`, validated on arrival) are:

- `hello`: version, player name, an id the app made up for this person, whether it knows
  `teleport`, and whether their game lets them move other players. Peers on another version
  are ignored.
- `track`: "track this with me". The receiver gets a card to accept; it tracks the
  map pin when their map has it, else the spot.
- `teleport`: "come here", to one player or everyone: to a spot, or (`toSender`) to the
  sender. The receiver's own app does the teleport, so their settings and limits apply.
- `move`: "have your game move these players", to a spot or to the sender, for a friend
  whose own game can't. Only players who don't use the app: the others get `teleport`. The
  receiver is told, not asked.
- `ping`: a spot shown on everyone's map for 30 seconds.
- `pins`: the sender's shared custom pins, shown under **Friends' pins** while they're
  connected.

A player can always accept someone's requests (`lib/sync/trust.ts`, kept by that person's id:
names aren't unique). Track requests then go ahead at once, and teleports after 5 seconds
the receiver can skip or cancel. Teleports into an area with a `travelWarning` are always
asked about. The id only tells friends apart and isn't proof: someone in the same session
could copy it, which is why a teleport can always be cancelled.

On Windows the web view makes the connections. On Linux it can't, because distributions
build WebKitGTK without WebRTC, so the backend makes them with
[webrtc-rs](https://github.com/webrtc-rs/webrtc) (`src-tauri/src/rtc.rs`), and
`nativePeer.ts` gives Trystero the part of the browser's `RTCPeerConnection` it uses on
top. Everything else is the same code, and the two connect to each other. Only the overlay
window may call those commands (`capabilities/rtc.json`), the connections close with its
page, and the library's own log is left out because it has other players' addresses in it.
Messages wait at both ends: the backend takes more from the page only as the peer gets
what it has, and reads on only while the page keeps up.

A player who doesn't use the app can't be asked, so the game moves them right away where it
can (`lib/moving.ts` picks the way). `Capabilities.move_players` says who may: `nobody`,
`host` or `anyone`. `gather_players` is for games that let a guest bring everyone at once and
nobody in particular.

Peers behind strict NATs may fail to connect directly; there's no relay server for
that case. The connection check (`lib/sync/connectionCheck.ts`) tells players which side
to look at.
