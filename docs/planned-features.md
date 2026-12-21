# Planned features

Ideas for Game Maps that aren't built yet, split into features for every game and
features for one game. Notes on effort and approach are rough; anything that runs in
the game is measured before it ships (each game's page under `docs/games/` records what
its features cost per frame).

Status: **Built** (in the next release), **Planned**, **Idea** (worth doing, not designed
yet), **Deferred** (wanted, waiting on something).

## Every game

### Map and navigation

| Feature | Status | Notes |
|---|---|---|
| Per-world data | Built | The agent reports which world or save is loaded (single player, hosting, or joining someone); found items, completion, fog of war, custom pins and the map state are kept per world. Games without detection use one world per game. A world the game hasn't named a save for yet is kept as a new one, and joins the save's data once the game names it. |
| Fog of war | Built | Only what you've explored is revealed: clouds cover unexplored land and game pins there are hidden (each can be turned off). Recorded from position updates; a bitmap per world. |
| First-run choice | Built | A one-time question sets up fog of war and teleport; both stay in the settings. A tip explains the clouds the first time the map opens. |
| Maps on demand | Built | A game's map downloads only when it's needed: Play, Connect, opening its map, a Download button, or the first run of a game set to connect automatically. |
| Completion tracker | Built | Progress per collectible category with what's left, per world. |
| Map on a second monitor | Built | An always-on, interactive map window on a chosen monitor that follows you live while you play on the main screen. |
| 3D map | Built | Optional. The ground of Grounded 2, Sunkenland, Sons of the Forest and Subnautica 2 with the game's own models on it, and Enshrouded's heights. Sons of the Forest also includes explorable cave and bunker models, and Grounded 2 its anthills, burrows and labs with everything in them. The mini-map stays 2D. |
| Path history | Built | A trail of where you walked since the app started, on the map and mini-map. |
| Death marker | Built | A pin where you last died, to recover your gear. In Sons of the Forest it moves to your dropped bag, and goes when you pick that up. In Valheim and Enshrouded it marks your grave, in Grounded 2 your backpack, in Subnautica 2 your black box (not seen in play yet). Death detection is per game (every game with live features has it; Sunkenland's is the newest and least tested); the pin is shared code. |
| Pin menu | Built | Right-click a pin, on the map or in a list, to track, edit or delete it, or mark it found. |
| Distinct badges | Built | Every category has its own shape, color and symbol. Symbols ship with the app; a game's `iconAliases` replaces icons from its map pack that don't read on a badge. |
| Nearest unfound | Built | A key that tracks the closest thing not found yet, in the categories shown on the map. |
| Map and mini-map layout | Built | The floating map moves and resizes like a window: drag its top bar, drag its edges and corners, double-click the bar to fill the screen. An edit mode does the same for the mini-map (click-through while playing), with sliders. Each game keeps its own mini-map placement. Over a game in a window, both are laid out in the game's window and follow it. |
| Grouped sidebar | Built | Categories sit in groups that open up, and big categories split into each kind of thing, going by pin names (iron ore, copper ore), so Valheim's runtime pins work too. Each line has its own eye, and "Only" shows nothing else; "Show all" puts back what was on. Open groups are remembered per game. |
| Saved filter sets | Built | Name the categories shown now and switch back in one click ("Looting run", "Story items"), per game. |
| Collection routes | Idea | Visit what's left in a category in an efficient order (nearest-neighbor tour over the route planner). |
| Measure tool | Idea | Right-click to measure straight-line and walking distance between points. |
| Map window follows the game's screen | Idea | Put the map window on whichever monitor the game isn't on, when the game moves. |

### Pins and progress

| Feature | Status | Notes |
|---|---|---|
| Notes on pins | Built | Your own note on any pin, game pins included ("needs the shovel"), kept per world. |
| Screenshots on pins | Idea | An image per pin. |
| Pin timers | Built | A countdown on a pin (resource respawns, crops), with a notice when it's up. |
| Import and export pins | Built | Save a world's pins to a file, or add pins from one, outside multiplayer. |
| Manage worlds | Idea | Rename, merge or delete a world's data from the world picker. |
| Copy pins between worlds | Planned | Comes with per-world data: copy a custom pin to every world, or to one. |
| Share pins by code | Idea | Paste a short code to a friend instead of sending a file. |

### Project

| Feature | Status | Notes |
|---|---|---|
| Languages | Built | English, Simplified Chinese, Russian, Spanish and Brazilian Portuguese. First launch uses the supported Windows language or offers a chooser. Import a partial or full [custom translation](languages.md). |
| Linux, Steam Deck and Steam Machine | Built (beta) | An AppImage for games that run through Proton, also in Steam's Game mode. Tested with a stand-in for a game, not on a real Steam Deck or with the games yet: see [the guide](linux.md). The Linux versions of Valheim and Stranded Deep aren't supported. |
| Pinned games | Built | Keep the games you play most at the top of the Game Maps window, in your own order. |
| Pin pictures | Built | Use a game photo, an overhead location view or matching inventory art when available. Players can disable previews and adjust pin emphasis. |
| Usage analytics | Built | Anonymous `app_started`, `game_connected`, `game_session_ended`, `hook_failed` and `app_problem` events to PostHog's free tier, sent from the backend (`src-tauri/src/analytics.rs`) with a random install ID. The launcher asks once, and nothing is sent until the player chooses Share; the [Privacy](privacy.md) page lists everything and Settings → App changes the answer. Downloads come from GitHub's release counts. |

### While playing

| Feature | Status | Notes |
|---|---|---|
| Danger alert | Built | Edge-of-screen indicators toward hostile creatures within a set distance (games with creature tracking). |
| Pings in the game | Built | Friends' map pings drawn over the game like the waypoint, for 30 seconds. |
| Quick-mark key | Built | A key that drops a pin where you stand without opening the map. |
| Mini-map only in a world | Built | The mini-map and compass stay off at menus and with no game running; friends' requests still show. |
| Overlay follows the game | Built | The mini-map and everything drawn over the game move with it to another monitor. |
| Streamer mode | Idea | Hide coordinates, session details and player names when capturing. |
| Controller support | Built | Open the map by holding both sticks in, and do everything on it with the buttons, also typing. The game doesn't get the controller meanwhile. Not tested with a real controller yet. |
| Touch screens and televisions | Built | Larger text and controls, and holding a finger down for what a right click does. |
| Session recap | Idea | Distance walked, items found and deaths when you quit. |

### Playing together

| Feature | Status | Notes |
|---|---|---|
| Shared fog of war and found items | Built | Optionally merge friends' explored areas and found collectibles in the same world. Not tested with a second player yet. |
| Who's connected | Built | The players list shows who is connected through Game Maps, and who needs to update. |
| Track requests over the game | Built | Requests and what friends share show over the game even with the mini-map off, and a key accepts them. |
| Teleport together | Built | Teleport everyone to a pin or spot, or bring players to you. Others are asked, or get a 5-second countdown from people they always accept. Not tested with a second player yet. |
| Moving players without the app | Built | Bring them to you or send them to a spot, without asking: anyone in Valheim, the host in Grounded 2 and Subnautica 2, or a guest through a host with Game Maps. Grounded 2 guests can also bring everyone at once. In Sons of the Forest, Sunkenland and Stranded Deep each game decides where its own player is, and Enshrouded's server gives no safe way. Not tested with a second player yet. |
| Always accept someone | Built | A switch next to each player's name, instead of parties with leaders. |
| Friends over the game | Built | Other players' names and distances over the game. Not tested with a second player yet. |
| Map window on a second monitor | Built | Mirrors the overlay's connection: friends' pins, requests, pings and Share all work there. |
| Connection check | Built | Tests the servers that find friends and your network type, says how each friend is connected, and who isn't and why. Connections stay direct: there's no relay, so two strict networks can't link. |
| Regroup key | Idea | One press asks everyone to track you. |
| In-game pins and pings | Built (Valheim, Sunkenland, Grounded 2, Enshrouded, Subnautica 2, The Long Dark) | Your pins go on the game's own map, so players without Game Maps see them too (`Capabilities.game_map`). Valheim also uses the game's ping and shows theirs in Game Maps; Sunkenland has marks but no ping. Grounded 2 takes pings as your waypoint, but has one per player, so pins stay in Game Maps. Enshrouded takes pings the game's way and what you track as its waypoint (`Capabilities.game_pings`, `game_waypoint`), and shows everyone's in Game Maps offline and hosting; nothing found there creates lasting map markers. Subnautica 2 takes pings as the ping players make by pointing; pins as beacons were skipped. The Long Dark takes your pins with their names on its map of the region you're in; it has no ping. Sons of the Forest has no player-placed map marks. |

### Safety and upkeep

| Feature | Status | Notes |
|---|---|---|
| Anti-cheat guard | Built | Won't connect to a game with Easy Anti-Cheat or BattlEye files beside it. |
| Game update check | Built | Map packs record the game build they came from, the launcher warns when the game has moved on, and `tools/mappack/outdated.py` lists what to regenerate. Starts working as packs are next published. |
| Publish gate | Built | A pack that lost a big share of a category's pins isn't published. |
| Checked lookups | Built | Fields read from memory have their types checked, and a missing member costs a feature, not the game. |
| Host-only locations | Built | Only the host of a world can send its locations, once per session, and they're checked against the map. |
| Signed map packs | Idea | Sign `maps.json` so a pack is known to be ours, and cap download sizes. |
| Feature report | Idea | Say in the app which features a game update broke. |
| Shared provider code | Idea | Static fields, lists and session notes are repeated across providers. Worth doing before the next game. |
| Enum values by name | Idea | Valheim and Sons of the Forest still hard-code a few. |

## Valheim

| Feature | Status | Notes |
|---|---|---|
| Map from the running game | Built | Worlds are generated, so each one's map, pins and explored areas are read from the game the first time it's loaded. |
| In-game pins and pings | Built | Pins go on the game's map and are shared through a cartography table; pings reach everyone in the world. |
| Resource filters | Built | Tar pits, dragon eggs, giant remains and so on each have their own category and icon. |
| Possible trader spots | Built | A trader's spots read "possible spot" until the game places one and drops the rest. |
| Remembered resources | Built | Ore, plants, ships and carts are remembered as they load near the player, one 64 m area every 200 ms (35 µs on average, measured). |
| Silver without the wishbone | Built | Off by default: silver only shows once found with a wishbone on. |
| Regrowth timers | Built | Off by default: a timer on picked berries and plants. |
| Cleared dungeons | Built | Marked found once the player has been inside. |
| Boss progress | Built | A checklist of bosses and what each unlocks. The Deep North boss isn't listed yet: its key isn't known. |
| Portals | Built | With their names; a host has every portal in the world. |
| Biome tools | Built | The biome under the cursor, and the way to the nearest of each. They respect fog of war. |
| Host's locations for friends | Built | A host's locations are sent to players who join. Not tested with a second player yet. |
| Teleport with ores | Built | Off by default: teleports refuse what portals would. |
| Wind on the mini-map | Built | An arrow where the wind blows, which replaces the game's mini-map. Also in Sunkenland, direction only: the game has no wind speed. |
| Game's mini-map hidden | Built | While the app's mini-map is on; back when it's off or the app disconnects. |
| Ships and carts from anywhere | Deferred | Left out for lag: they're only known where the player has been, and finding them all means reading every object in the world, millions on an old world, on the main thread. Portals don't need it because the game lists them apart. |
| Resources before you get there | Deferred | Left out: the game places them as an area generates. Predicting them from the seed would mean copying its placement rules, which would be slow and break with game updates. |
| 3D terrain | Built | The world's own heights at 12 m a sample, cut into 3D tiles by the app when it maps the world. The land only, without buildings or plants. |
| Connected portals | Built | A portal's pin says what it links to, from the tags: the game pairs up portals with the same tag. Costs the game nothing. |
| Rested and weather alerts | Deferred | Left out for little gain: the game already announces raids and shows the weather and rested status. Warning of a storm before it comes would mean copying its weather rules, which would break with updates. |

## Sons of the Forest

| Feature | Status | Notes |
|---|---|---|
| World detection | Built | `GameSetupManager.GetSelectedSaveId()` and `GetSaveGameType()` (single player, hosting, client). |
| Companions | Built | Kelvin's and Virginia's health and stats on their card; Kelvin takes every order from his notepad, from the map. |
| "Where's my stuff?" | Idea | Search the contents of your storage and get the container on the map. Needs research into how storage is saved and loaded. |
| Progress checklist | Built | Keycards, shovel, rebreather, armor and other key items, linked to their pins. |
| Time, day and weather | Built | Readout of the in-game time, day count, season and weather. |
| Your structures | Idea | Mark the bases and shelters you've built automatically. |
| Cave prep | Deferred | Left out for now: the gear each cave needs has to be checked in the game first, and whether you have it needs inventory reading. |
| Kelvin on the mini-map | Built | Companions show on the map and mini-map with the other players. |
| Low-stat alerts | Built | A notice when a companion's health, food or water gets low, they need helping up, or they die, in every game with companions. Uses what the app already has, so it costs the game nothing. |
| Seasonal hints | Deferred | Left out for now: needs a checked list of what grows in each season, and a wrong hint is worse than none. |
| In-game pins and pings | Deferred | Not possible for now: the game has no map marks a player can place, only the GPS locators it puts there itself. |

## Sunkenland

| Feature | Status | Notes |
|---|---|---|
| World detection | Built | `Mainframe.SaveManager.CurrentWorldGuid` / `CurrentWorldName`; clients use the world identifier from the session. |
| Creature tracking | Built | Nearby enemies, enemy ships, sharks, animals and bosses on the map, with the danger alert. Enemies are named by their kind (Marauder, Pirate, Slaver). |
| Playing together | Built | Sessions come from Photon Fusion; not tested with a second player yet. |
| Boat and base markers | Built | Your boats, helicopters and flags on the map. |
| Day, time and weather | Built | On the mini-map and the map's top bar, as the game's HUD shows them, with the weather. |
| Depth and oxygen | Deferred | Left out for little gain: the game already shows both while diving. |
| Cleared areas | Built | A location's pin shows how much of it is scavenged, and "Cleared" at 100%, from the game's own figure. |
| Fragment and research tracker | Built | The Progress tab counts the Research and Map Fragments pins. |
| Loot respawn timers | Deferred | Left out for little gain: the scavenged figure on a location's pin goes back down as loot returns, and the game restocks by share, not spot by spot. |
| Trader finder | Deferred | Left out for lag: the game keeps no list of traders, so finding them means searching every object in the world, and their stock is random. Reading it into the map pack would work for what they can stock. |
| Island details | Built | A location's pin shows its level, how much is scavenged, and its key finds, scarce loot, plants and minerals, as the game's map panel does. Read only when the pin is opened (under 50 ms, while the map is open), so it costs nothing while playing. |
| Fuel range ring | Deferred | Left out for now: the fuel level is easy to read, but range needs real burn rates measured on a boat, and a wrong ring could strand someone. |
| In-game pins and pings | Built | Your pins become map marks everyone in the world can see, up to the game's limit, with names cut to its 8 characters. The game has no ping. Not tested with a second player yet. |

## Stranded Deep

| Feature | Status | Notes |
|---|---|---|
| Map from the running game | Built | Every zone's terrain is in memory from the start, so the whole world is drawn on the first load (about 10 ms of reading). |
| Islands, arenas and the carrier | Built | All 49 zones pinned, islands by their names in the game. Islands landed on are marked found, from before Game Maps too. |
| Remembered things | Built | Wrecks, shelters, loot, salvage, plants, clay and stone, animal dens, and the player's rafts and buildings, read from loaded zones a few dozen objects at a time (60–170 µs a step). |
| Creatures and bosses | Built | From the game's own lists and the spawners the zones hold, about 45 µs a read; bosses are searched for only in their arenas. Passive wildlife counts as harmless. |
| Story checklist | Built | The three bosses and the carrier, ticked once visited. |
| Bosses beaten | Deferred | No record of a beaten boss was found: the arenas save only their position, so the checklist goes by visits. Worth another look by beating one in a test world. |
| Teleport out of a boss fight | Deferred | Refused: the game only ends a fight when it sees the player swim away inside the arena, so a teleport would leave it running. |
| Wind on the mini-map | Deferred | Left out: the game has a wind direction, but sails push the raft forward whatever it is, so an arrow would mislead. |
| Second player | Built | Players from `PlayerRegistry` and the session from Photon Bolt; tested with a fake friend, not a second player yet. |
| In-game pins and pings | Deferred | Not possible: the game has no map or ping of its own. |
| 3D terrain | Deferred | Left out: the islands rise about 5 m above the sea, so a 3D view shows little the flat map doesn't. The heights are already read for the map, so it could come back. |
| Loot left in containers | Idea | Hide crates and lockers that have been emptied. Needs their storage read. |

## Grounded 2

| Feature | Status | Notes |
|---|---|---|
| Map | Built | Native orientation with a north-up option, park and Abyss shortcuts, landmark photos, extra close-up tiles and optional 3D terrain. |
| Pins | Built | 10,809 locations from the level data and a world export, including bismuth, pinecones and the Masked Stranger’s gear. |
| Native resource tracking | Implemented | A free PEEP.R survey slot can follow a tracked resource. A live unlocked survey still needs confirmation. |
| HUD markers | Built | Live mission markers, discs, chips, waypoints and trail markers with flag and color variants when available. |
| World detection | Built | The save's playthrough id, which is also the session for playing together. |
| Teleport | Built | Single-player and host travel can wait for terrain. A guest can use a resolved destination through the game without the host app. Arrival checks have simulated coverage. A second player is still needed for a live guest check. |
| Creatures and danger alert | Built | Bugs within 150 m, by name. Hostile when the bug is going after a player. |
| Buggy | Built | Health and orders: call over, follow me, roam and send home. The game has no other behaviors (no passive or stay). |
| Death and backpack | Built | Where you died, and your dropped backpack until you pick it up. |
| Pings | Built | Become your waypoint in the game. |
| Routes | Built | The game's navigation mesh. |
| Chat | Built | Hotkeys pause while chat is open. Single player has no chat. |
| Underground layer | 3D only | Anthills, burrows and labs are in the 3D view. On the 2D map they share the park's painting, as the game has no other. |
| Time on the mini-map | Built | The game's clock and day. The game has no weather. |

## Enshrouded

Built: the map (height, relief, contours, water, Shroud), biomes, about 2 200 pins, the 3D
terrain, live location, facing and camera, the map key, the Steam session, which world and
save are loaded, the underground layer (from the pack's ground), places the game charts
marked found, a spires-and-vaults checklist, the time of day on the mini-map, the player's grave, altars and other markers
made in play, the app's tracked target as the game's waypoint, pings the game's way,
everyone's waypoints and pings in the app offline and hosting, and teleport (exact to 98% of
the pins offline and hosting, above and below ground, with a warning for the Shroud; fast
travel otherwise, to unlocked destinations only in someone else's world). Left:

| Feature | Status | Why |
|---|---|---|
| Waypoints, pings and custom markers as a joined client | Not found | `player_waypoints_ui` and `custom_map_markers_ui` name no components; the reflection scan keeps such systems apart (`Reflection::bare_system`), and reading what their entries iterate is the next step. Pings otherwise arrive as `UiPingEvent`s, in none of the client's queries. |
| Nearby creatures | Not found | `fill_ui_healthbar` has two 8-byte columns, so `NetworkHealth` can't be told by stride; mapping a column record's type index to component names would. None of the client's components says what a creature is, though (the enemy systems are the server's, and name no kind either), so there would only be unnamed dots. Looked at again in December 2026. |
| The Shroud timer | Idea | `NetworkPlayerAttributes` (read by `player_ui`) has `fogResistance` and `fogResistanceMax` at +0xAC and +0xAE (u16 seconds, seen 300/300) and `oxygen`/`oxygenMax` at +0xB2/+0xB4. The game already shows the timer at the top of the screen whenever the player is in the Shroud, so an app copy would only repeat it; where it would add something is planning (how far into the Shroud a route can go). It needs a protocol field and a place on the map or mini-map. |
| Other players' and bases' names | Not found | `ui_custom_name` (with `ClientLineOfSightState`, `RenderTransform`) and `ui_base_name` (with `ClientBaseIdComponent`, `NetworkLevel`) read `CustomPlayerString.stringId`, an opaque 8-byte `CustomStringId`; no reflected type holds the strings. With no other player and no base, `ui_custom_name` had no rows to look at. |
| Telling the player a fast travel never came | Not possible yet | The protocol has no notice from the agent to the player after a teleport's result; the journey's give-up goes to the agent's log. |
| Bases and quest markers | Implemented | Visible quest markers get priority. Hidden objectives stay hidden. A populated quest list needs a live check. |
| The grave going away | Not seen | Neither grave seen offered a prompt to collect it (one on a spire's lift pad, one behind a chest). |
| Exact teleport as a joined client | Idea | Only the server places a player exactly. The host's app could do it on request (a host-assisted teleport over the sync channel), which needs both to run Game Maps. |
| Exact teleport over water | Idea | The pack has the bed, not the surface. The water chunks have the surface height. |
| The Shroud underground | Not in the data | Cave and dungeon teleports can land in it without a warning. |
| Hosting and joined play | Not seen live | The lobby, Hosted kind, sync and the server reads while hosting were built, but only offline play was tested: the game has no invite-only mode, hosting as Friends Only was held back (it shows the session to Steam friends), and a joined client needs a second machine. |
| Pins on the game's map | Skipped | Nothing found creates persistent custom markers. |
| Other players' names | Partly | Entities carry no name; with one other player in the Steam lobby, it's their Steam name. |
| Pin descriptions and chest variants | Idea | The extractor has the marker text and the chest templates (locked, Shroud, sarcophagus); adding them would let search find them. |
| 3D structures and dungeons | Idea | The voxel and model data of buildings and dungeons is in the archive but its format isn't documented. |

## Subnautica 2

Made for the build before the Tar Trek update (1 December 2026), which brings a new
region and may move to another engine version: the map data is regenerated after it (see
[Subnautica 2](games/subnautica-2.md#map-data)).

| Feature | Status | Notes |
|---|---|---|
| Map | Built | The game has none: a chart of the seabed drawn from its height fields and rock, coral and wreck meshes, coloured by depth, with contours. |
| Biomes | Built | Outlined and named from the zones the game fills with life. The game shows no biome names, so they're the names players use. |
| 3D seabed | Built | The 3D view's terrain, from the same heights. |
| Pins | Built | About 18,200, from the level's files alone: blueprint fragments by what they unlock, data cards, black boxes, story signals, wrecks, bunkers, bases, oxygen sources, supply crates, and every resource deposit, node and loose resource by what it gives. |
| Depth | Built | The HUD and the map's top bar show how deep you are, pins how deep they are, and the tracking compass how far up or down. |
| Live location and signals | Built | The game's signals (the lifepod, bases, beacons, vehicles, friends' pings) come through as markers with their own icons. Other players are not seen with a second player yet. |
| Teleport | Built | To a pin at its depth; to a spot on the map, the surface over it. Joined to someone else's world it's untested. |
| Pings | Built | A ping from the app shows in the game as the ping players make by pointing, which everyone sees. |
| Creatures | Built | Creatures near you by name. One going after a player counts as hostile, for the danger alert; that hasn't been seen in play yet. |
| Black box | Not seen live | Where your things are after you die, from the game's own signal. The Survival opening keeps the player from harm, and it wasn't played through. |
| Fragments marked as scanned | Planned | From what the game records as scanned, so the Progress tab counts what's left without clicking. |
| Vehicles | Idea | A Tadpole's battery and hull beside its marker. |
| Pins as beacons | Skipped | Every pin would be a signal on every player's screen, and saved with the world. |
| Routes | Skipped | Under water the way is a straight line, which the compass shows; the game has no navigation for players. |

## The Long Dark

| Feature | Status | Notes |
|---|---|---|
| Map | Built | All 17 regions drawn from above from their own scenes, as one island: each turned and moved so its exits meet the places they lead to. A floor plan of every building, cave and mine Survival reaches, drawn from its meshes, below the island. The map follows the player into each. |
| 3D | Built | The island's ground and the models on it, with their own textures. Caves and mines in 3D are a part of their own (`underground` in `3d/index.json`), written separately. |
| Pins | Built | About 17,600 from the game's files: landmarks, buildings, caves, exits, prepper caches, vistas, rope climbs, beds, stoves, workbenches, fishing huts, notes, cairns, gear spawns, containers, bodies, plants, wildlife areas, dens and carcasses. Found from the game's own map. |
| Live location, wildlife, time, weather and wind | Built | |
| Pins on the game's map | Built | Named, in the region you're in; left over ones are taken off by their id. |
| Teleport | Built | Anywhere in the scene you're in, and through a door or exit of it into the next. Tested between five regions and into three buildings. |
| Teleport further than the next scene | Skipped | Loading a scene with no door skips where the game puts you and what it saves of the scene you left (`travel::DIRECT_SCENE_LOADS`). Going door by door would chain loading screens and saves without the player seeing why. |
| What's inside | Built | A building's card lists what's inside it, and opens its floor plan. |
| Guide add-ons | Built | Field guide, Crafting & cooking, Survival reference and Notes reader, off until turned on, from the `guide` data part. Tried in a browser with made-up data; the real data, its download and the app's windows are still to try. |
| Console add-on | Built | Adds items, sets skills and the status bars, cures afflictions, sets the time and weather, brings animals and reveals the region's map, through the game's own console commands, after a warning. Tested in a throwaway game. |
| Giving afflictions and feats from the console | Skipped | They change a save's progress for good, and the game's own play gives them. |
| Routes through doors | Idea | Routes stop at a scene's edge; a route could lead to the door that goes towards the target. |
| Interiors in 3D | Built | Every building, cave and mine Survival reaches, with every floor, from the game's models (`tld_interiors.py`). Each is its own file, loaded when shown. Needs an app release that knows `underground.apart` before the 3D pack is published. Caves are cut along their floors (`floors`) and the ice caves' fungus glows (`glow`); an older app ignores both and still shows them. Not checked in the game yet: the colours most of all. |
| Upper floors | Idea | Floor plans show the floor the doors are on; pins upstairs show on it. A floor picker would need each floor's height. The 3D view shows every floor. |
| Cougar and ptarmigan pictures | Idea | The other animals' pictures are drawn from their models; these two have none yet. |
| Survival DLCs | Built | The regions of Tales from the Far Territory and Iron Road, with their interiors, 3D, pins and dishes. The boat door in Iron Road hasn't been tried in a fresh game yet. |
| Wintermute | Idea | Each episode is a separate game in `tld_dlc`, with scenes of its own. |

## Other games

Ranked by players, how much of Game Maps already applies, and whether the owner has
played them. Player numbers are 30-day averages on Steam from November 2026. Anything with
anti-cheat stays out: injecting into it and teleporting could get players banned.

| Game | Average players | Engine | Status | Notes |
|---|---|---|---|---|
| Schedule I | 10k | Unity IL2CPP | Idea | One handmade map on a runtime that's already supported. Quick to add. |
| Palworld | 37k | Unreal | Idea | 1.0 launched July 2026. The Unreal agent is in place now (Grounded 2); Wand already has live location and teleport here. |
| Satisfactory | 16k | Unreal | Idea | Comes much cheaper now the Unreal agent exists. |
| 7 Days to Die | 21k | Unity | Idea | Wand has a map with no live features. It ships with Easy Anti-Cheat, which has to be off for this to work: check that first. |
| Core Keeper | 8k | Unity Mono | Idea | Generated worlds, so it can use the same runtime map as Valheim. |
| Subnautica 2 | 2k, 467k at launch | Unreal | Built | The second Unreal game: see above. |
| Grounded 2 | 4k | Unreal | Built | The first Unreal game: see above. |
| The Forest | 5k | Unity | Idea | Same audience as Sons of the Forest, and caves make a map useful. |
| Raft | 7k | Unity | Idea | |
| Project Zomboid | 46k | Java | Deferred | Needs a third agent type, and its servers may reject teleports. A strong candidate later. |
| Enshrouded | 41k | Keen (Holistic) | Built | The executable carries the engine's reflection, so a third runtime reads it by name: see above. |
| The Long Dark | Not checked | Unity IL2CPP | Built | Single player; one map of many scenes: see above. |
