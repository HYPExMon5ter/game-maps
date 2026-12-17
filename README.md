<div align="center">

<img src="assets/icon.svg" width="88" height="88" alt="Game Maps logo">

# Game Maps

**An in-game map overlay for PC games: searchable locations, your live position,
other players, and teleport. Press a key and it's there.**

[![Latest release](https://img.shields.io/github/v/release/HYPExMon5ter/game-maps?label=download&color=ffd166)](https://github.com/HYPExMon5ter/game-maps/releases/latest)
[![CI](https://github.com/HYPExMon5ter/game-maps/actions/workflows/ci.yml/badge.svg)](https://github.com/HYPExMon5ter/game-maps/actions/workflows/ci.yml)
![Windows 10/11, and Linux as a beta](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011%20%7C%20Linux%20(beta)-0078d4)
[![License: GPL-3.0](https://img.shields.io/github/license/HYPExMon5ter/game-maps)](LICENSE)

<a href="https://youtu.be/pidK20TMtgQ"><img src="docs/images/showcase.png" alt="Watch the showcase on YouTube: the Game Maps overlay in Sons of the Forest" width="900"></a>

<sub>Real gameplay in Sons of the Forest. Click to watch the 44-second showcase on YouTube.</sub>

**See it in your game:** [Sons of the Forest](docs/supported-games/sons-of-the-forest.md) · [Sunkenland](docs/supported-games/sunkenland.md) · [Valheim](docs/supported-games/valheim.md) · [Stranded Deep](docs/supported-games/stranded-deep.md) · [Grounded 2](docs/supported-games/grounded-2.md) · [Enshrouded](docs/supported-games/enshrouded.md) · [Subnautica 2](docs/supported-games/subnautica-2.md)

</div>

## Features

- **Interactive map** of the whole world, built from the game's own files, with every
  cave, bunker, weapon, tool, key item and collectible pinned. Search, mark pins as found,
  and save the filters you use as a named view.
- **Pictures on pins** show landmarks, items and resources when the game has a matching
  image. Click the picture to enlarge it. Location photos load only when you open a pin.
- **Five languages** for the launcher, maps, settings and notifications. Read
  [Languages and custom translations](docs/languages.md) to add your own wording.
- **Filter down to one thing**: categories sit in groups that open up into each kind of
  thing, like iron ore or copper ore. Hide any of them, or click **Only** to see nothing
  else, and **Show all** to get your filters back.
- **Live location** of you, other players in multiplayer, and what the game itself puts
  on its map: companions, placed GPS locators and flags, moved vehicles. Hide these with
  the **In-game markers** category.
- **Teleport** to a map point, a pin or a live marker where the game allows it. Use
  **Backspace** to return. In co-op the game still decides where you can travel.
- **Track** a pin, player, companion or vehicle with an on-screen compass and a
  **waypoint drawn over the game**, follow them on the map, and keep a click-through
  **mini-map** in a corner while you play.
- **Walking routes** to what you track, on the surface and through caves, checked
  against the world as it is (blocked passages are avoided).
- **Nearby creatures**: enemies, companions and animals around you on the map and
  mini-map, each with its own picture from the game, and enemy ships in Sunkenland.
- **Play together**: everyone on your server running Game Maps can ask each other to
  track something, teleport together, ping spots on the map, and share custom pins. Choose
  whose requests are always accepted. See friends' names and
  distances over the game, and optionally share found items and explored areas. Peer to
  peer, no account or server.
- **Order companions from the map**: see how Kelvin is doing in Sons of the Forest, send
  him for logs or anything else he can fetch, and help him up. In Sunkenland, give your
  crew their jobs and send them to a spot. You get a notice when one is hurt or going
  hungry.
- **What's on an island** in Sunkenland: click a location for its level, how much of it
  you've scavenged, and the loot, plants and minerals the game lists for it.
- **Places you've been, marked**: caves and bunkers in Sons of the Forest, dungeons in
  Valheim, discovered locations in Sunkenland, the islands you've landed on in Stranded
  Deep and the places Enshrouded charts as you reach them are marked found by themselves.
- **Your pins on the game's own map** in Valheim and Sunkenland, so friends without Game
  Maps see them too. In Valheim, Grounded 2, Enshrouded and Subnautica 2 your pings go
  out the game's own way. In Enshrouded what you track becomes the game's waypoint.
  In Grounded 2, tracking a resource can use a free PEEP.R survey slot.
- **Your bag, marked**: when you die in Sons of the Forest, a pin goes where your gear
  dropped, and it's gone once you pick it up. In Valheim and Enshrouded it marks your
  grave, in Grounded 2 your backpack, and in Subnautica 2 your black box.
- **Nearest biome** in Valheim, Enshrouded and Subnautica 2: click a biome to track the
  closest one, and hover the map to see what's under the cursor. In Stranded Deep, the
  nearest land or shallows when you're lost at sea.
- **Depth** in Subnautica 2: how deep you are, how deep each pin is, and how far up or
  down what you're tracking is.
- **Collectibles are marked found** as you walk up to them.
- **Custom pins** with your own names, colors and icons. Right-click any pin to track,
  edit or delete it.
- **Notes and timers on any pin**: leave yourself a note, or start a countdown for a
  respawn or a crop. Save your pins to a file, or add pins someone sent you.
- **Keys for while you play**: drop a pin where you stand, or track the nearest thing you
  haven't found, without opening the map.
- **Path history**: a trail of where you've walked since the app started.
- **Picks up where you left off**: what you track, your selection and the map view
  are remembered.
- **Per world**: each save, hosted world and joined world keeps its own found items,
  pins, map state and explored areas.
- **Fog of war**: clouds cover the map and clear where you've been, so nothing gets
  spoiled. Hiding land and hiding pins are separate options, and the reveal distance is
  yours to set.
- **Progress**: how much of each category you've found, and what's left, nearest first.
  Sons of the Forest also has a checklist of keycards, key gear and artifact pieces,
  Valheim and Stranded Deep one of their bosses, and Enshrouded one of its spires and
  vaults.
- **Put it where you want it**: drag and resize the map and mini-map over your game. Each
  game keeps its own mini-map layout.
- **Map on a second monitor**: keep the full map open on another screen while you play.
- **Danger alert and pings over the game**: hostiles close by are marked with their
  picture, from the screen edge when out of sight, and friends' map pings show in the game.
- **Recovers on its own**: if a connection or window fails it retries, and the map
  keeps working without live features. If something still goes wrong, one button saves a
  report for [an issue](https://github.com/HYPExMon5ter/game-maps/issues/new/choose).
- **Use it with a controller**, or with your fingers on a touch screen: hold both sticks in
  to open the map. Text and controls are larger on a television.
- **Steam Deck, Steam Machine and Linux** as a [beta](#steam-deck-steam-machine-and-linux-beta),
  for games that run through Proton.
- **No mod loader and no game files changed.** Works whether you host or join.
- **Always current.** The app and its maps update themselves.

<table>
<tr>
<td width="50%"><img src="docs/images/sons-of-the-forest/map.png" alt="The whole Sons of the Forest map over the game"><br><sub>The whole island, every location pinned</sub></td>
<td width="50%"><img src="docs/images/sons-of-the-forest/fog-of-war.png" alt="Clouds clearing where the player has been"><br><sub>Fog of war: clouds clear where you've been</sub></td>
</tr>
<tr>
<td><img src="docs/images/sons-of-the-forest/cave-3d.png" alt="Cave D in 3D, with a route that climbs two ropes to the tunnel above"><br><sub>Caves in 3D; routes swim, dive, climb ropes and ride ziplines</sub></td>
<td><img src="docs/images/sons-of-the-forest/surface-3d.jpg" alt="The island in 3D"><br><sub>Tilt the island to see its hills and valleys</sub></td>
</tr>
<tr>
<td><img src="docs/images/sons-of-the-forest/hud.png" alt="An in-world marker, mini-map and walking route over the game"><br><sub>A marker in the world, and the route on your mini-map</sub></td>
<td><img src="docs/images/sons-of-the-forest/pin-details.png" alt="The Rebreather's details with Tracking, Teleport and Mark found"><br><sub>Every pin says what's there; track it, teleport to it or mark it found</sub></td>
</tr>
<tr>
<td><img src="docs/images/sons-of-the-forest/kelvin.png" alt="Kelvin's panel with his stats and orders"><br><sub>Kelvin's condition and orders, right on the map</sub></td>
<td><img src="docs/images/sons-of-the-forest/bag.png" alt="The right-click menu on the Your bag pin"><br><sub>Your bag marked after you die; right-click any pin</sub></td>
</tr>
<tr>
<td><img src="docs/images/edit-mode.png" alt="Moving and resizing the map and mini-map"><br><sub>Move and resize the map and mini-map</sub></td>
<td><img src="docs/images/sunkenland/map.png" alt="The Sunkenland map showing only iron ore"><br><sub>Sunkenland, filtered down to iron ore</sub></td>
</tr>
<tr>
<td><img src="docs/images/valheim/bosses.png" alt="A Valheim world map showing only bosses"><br><sub>Valheim: each world's map comes from the game itself</sub></td>
<td><img src="docs/images/sunkenland/companion.png" alt="Freya's card in Sunkenland with her health and orders"><br><sub>A Sunkenland companion's condition and orders</sub></td>
</tr>
</table>

## Supported games

Each game has its own page with everything it can do, and screenshots.

<table>
<tr>
<td width="50%" align="center"><a href="docs/supported-games/sons-of-the-forest.md"><img src="docs/images/sons-of-the-forest/map.png" alt="Sons of the Forest in Game Maps"></a><br><b><a href="docs/supported-games/sons-of-the-forest.md">Sons of the Forest</a></b><br><sub>Caves and bunkers, walking routes, Kelvin's orders</sub></td>
<td width="50%" align="center"><a href="docs/supported-games/sunkenland.md"><img src="docs/images/sunkenland/map.png" alt="Sunkenland in Game Maps"></a><br><b><a href="docs/supported-games/sunkenland.md">Sunkenland</a></b><br><sub>Island details, crew orders, shared map marks</sub></td>
</tr>
<tr>
<td width="50%" align="center"><a href="docs/supported-games/valheim.md"><img src="docs/images/valheim/map.png" alt="Valheim in Game Maps"></a><br><b><a href="docs/supported-games/valheim.md">Valheim</a></b><br><sub>A map of your own world, boss progress, nearest biome</sub></td>
<td width="50%" align="center"><a href="docs/supported-games/stranded-deep.md"><img src="docs/images/stranded-deep/map.png" alt="Stranded Deep in Game Maps"></a><br><b><a href="docs/supported-games/stranded-deep.md">Stranded Deep</a></b><br><sub>Every island of your world, wrecks and loot as you find them, the bosses</sub></td>
</tr>
<tr>
<td width="50%" align="center"><a href="docs/supported-games/grounded-2.md"><img src="docs/images/grounded-2/map.png" alt="Grounded 2 in Game Maps"></a><br><b><a href="docs/supported-games/grounded-2.md">Grounded 2</a></b><br><sub>The park and the Abyss, with landmark photos and resource tracking</sub></td>
<td width="50%" align="center"><a href="docs/supported-games/enshrouded.md"><img src="docs/images/enshrouded/map.png" alt="Enshrouded in Game Maps"></a><br><b><a href="docs/supported-games/enshrouded.md">Enshrouded</a></b><br><sub>Embervale shaded by height, its biomes, every spire and shrine</sub></td>
</tr>
<tr>
<td width="50%" align="center"><a href="docs/supported-games/subnautica-2.md"><img src="docs/images/subnautica-2/map.png" alt="Subnautica 2 in Game Maps"></a><br><b><a href="docs/supported-games/subnautica-2.md">Subnautica 2</a></b><br><sub>The seabed charted by depth, every blueprint fragment and deposit</sub></td>
<td width="50%"></td>
</tr>
</table>

Every game has the map, search and filters, live location, teleport, other players, nearby
creatures, tracking, the mini-map, fog of war, progress, and separate data for each world,
except where the table says otherwise. What's different:

| | Sons of the Forest | Sunkenland | Valheim | Stranded Deep | Grounded 2 | Enshrouded | Subnautica 2 |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| Map comes from | Download | Download | Your world, as you load it | Your world, as you load it | Download | Download | Download |
| Underground map | ✓ | | | | The Abyss | Loot in caves and dungeons | |
| Optional 3D terrain | ✓ | ✓ | | | ✓ | ✓ | ✓ |
| Pin previews | Items | Locations and items | Resources | Resources | Landmarks and items | Items | Resources and items |
| Walking routes through caves | ✓ | | | | | | |
| Companion stats and orders | ✓ | ✓ | | | Your buggy | | |
| Your bag or grave marked | ✓ | | ✓ | | ✓ | ✓ | Your black box |
| Progress checklist | Key items | | Bosses | Bosses and the carrier | | Spires and vaults | |
| Details for each location | | ✓ | | | | | |
| Biomes on the map | | | | | | ✓ | ✓ |
| Nearest biome | | | ✓ | Land, shallows, open and deep sea | | ✓ | ✓ |
| Resource nodes | | Ores and plants | Remembered as you pass | Remembered as you pass | By resource, with PEEP.R support | | Deposits and nodes by resource |
| Depth on the mini-map and pins | | | | | | | ✓ |
| Your pins on the game's own map | | ✓ | ✓ | | | | |
| Your pings on the game's own map | | | ✓ | | ✓ | ✓ | ✓ |
| What you track as the game's waypoint | | | | | | ✓ | |
| Wind arrow on the mini-map | | ✓ | ✓ | | | | |
| Time and weather on the mini-map | ✓ | Time | ✓ | ✓ | Time | | Time |
| Teleport | ✓ | ✓ | ✓ | ✓ | ✓ | Exact in your own world, unlocked fast travel as a guest | To a pin or the surface over a spot |
| Nearby creatures | ✓ | ✓ | ✓ | ✓ | ✓ | Not yet | ✓ |

Games with anti-cheat aren't supported. If Game Maps finds Easy Anti-Cheat or BattlEye in
a game's folder, it won't connect to that game, since doing so could get you banned.

More games can be added; see [Adding a game](docs/development.md#adding-a-game).

## Install

Game Maps runs on Windows 10 and 11, and as a beta on the
[Steam Deck, the Steam Machine and Linux](#steam-deck-steam-machine-and-linux-beta).

### Windows

1. Download **`Game.Maps_x.y.z_x64-setup.exe`** from the
   [latest release](https://github.com/HYPExMon5ter/game-maps/releases/latest) and run it.
   No administrator rights are needed.
2. If Windows shows *"Windows protected your PC"*, click **More info**, then
   **Run anyway**. The installer isn't code-signed yet.

That's it. Game Maps downloads a game's map the first time you need it and keeps both
the app and your maps up to date. To run it from source instead, see
[Development](docs/development.md#run-the-app).

### Steam Deck, Steam Machine and Linux (beta)

> This is a beta. It has been tested in Proton with a stand-in for a game, not yet with the
> games themselves or on a real Steam Deck or Steam Machine.
> [Tell us](https://github.com/HYPExMon5ter/game-maps/issues/new/choose) how it goes.

**On a Steam Deck or Steam Machine** (SteamOS 3.6 or newer):

1. Press the **STEAM** button, then choose **Power → Switch to Desktop**.
2. Download **`Game.Maps_x.y.z_amd64.AppImage`** from the
   [latest release](https://github.com/HYPExMon5ter/game-maps/releases/latest) and put it in a
   folder where it can stay, such as `Applications` in your home folder.
3. Right-click it, then **Properties → Permissions**, and make it executable.
4. Start it and choose your settings.
5. Click the arrow next to a game, copy the line under **Game mode**, and paste it into the
   launch options in the game's **Properties** in Steam. Do this for each game:

   ```
   ~/.local/share/com.gamemaps.overlay/with-game & %command%
   ```
6. Choose **Return to Gaming Mode** on the desktop and start the game. **Hold both sticks in**
   for a moment to open the map.

The [guide](docs/linux.md) has every step in detail, how to use the map with the controller,
the touchscreen and a television, how to update and remove it, and help.

**On another Linux PC** you need Ubuntu 24.04 or something at least as new (glibc 2.39). Do
steps 2 to 4, then start the game and press **M**.

The game has to run through Proton. Valheim and Stranded Deep also have Linux versions, which
Game Maps can't connect to. Here's
[how to switch](docs/linux.md#switching-valheim-or-stranded-deep-to-proton) and keep your
saves.

## Quick start

1. In the game's display settings, set the display mode to **Fullscreen Window**
   (borderless) or a regular window. The map is drawn over the game and can't appear
   over exclusive fullscreen.
2. Open **Game Maps**. On first launch it uses your system's language when supported.
   Otherwise choose a language from the list. You can change it in **Settings → App**.
3. Choose how you want to play. **Discover as I play** keeps unexplored locations hidden.
   You can also reveal the whole map, with or without teleport.
4. Choose whether to share [anonymous usage counts](#privacy). Nothing is sent unless
   you choose **Share**.
5. Click **Play**, or start the game as usual.
6. In game, press **M** to open or close the map.

<img src="docs/images/launcher.png" alt="The Game Maps window" width="420" align="right">

The **Game Maps window** shows the game that's running, or the one you played last, at
the top with its status, world and who's playing with you. Below it are your other games,
the last played first. On each game:

- **Play:** start the game through Steam. **Connect** attaches to it when it's running.
- **Map:** open that game's map without the game, to plan or look something up. While a
  game is running, its own map is the one that opens. **Get map** downloads a map that
  isn't there yet, and the line under the name says whether it's up to date.

Updates, setup problems and errors show above the games.

The **settings** button opens the settings (the same as the map's) on five pages: **Map**,
**Playing**, **Friends**, **Keys** and **App**, with a search box. Choose a game under
**For** to see the settings that are kept per game, such as how Game Maps connects to it,
the key that opens its map, and nearby creatures; the rest apply to every game.

Closing the window keeps Game Maps running in the system tray. Quit it from the tray
icon. Not every Linux desktop has a tray, so there the window has a **Quit** button too, and
starting Game Maps again brings the window back.

<br clear="right">

## Using the map

| Action | How |
|---|---|
| Open / close the map | **M** (or your key) in game; **Esc** also closes it |
| Zoom | Mouse wheel, or **Num +** / **Num -** (also **=** / **-**). The keys zoom the mini-map while you play too |
| Search | **/** or **Ctrl+F** |
| Add a pin, teleport, ping, copy coordinates | Right-click the map |
| Track, share, teleport to, or mark a pin found | Click the pin |
| Track, edit or delete a pin, or mark it found | Right-click the pin, on the map or in a list |
| Drop a pin where you stand | **F6** while playing |
| Track the nearest thing you haven't found | **F7** while playing |
| Accept a friend's request, or teleport now | **F8** while playing |
| Turn down a friend's request, or cancel their teleport | **F9** while playing |
| Switch between surface and caves | **Surface / Underground** in the top bar (follows you automatically) |
| Find other players and companions | **Players** in the top bar |
| Mini-map while playing | **Picture-in-picture** in the top bar |
| Move and resize the map | Drag its top bar; drag its edges and corners; double-click the bar to fill the screen |
| Move and resize the mini-map | **Four arrows** in the top bar |
| Switch world | World name in the top bar |
| See what's left to find | **Progress** tab in the sidebar |
| Show or hide a category | The **eye** next to it, or next to a group for all of it |
| See one thing and nothing else | Open its group and click **Only**; **Show all** puts your filters back |
| Send a Sunkenland companion somewhere | Right-click the map, then **Send them here** |
| Keep a set of categories | **Save view** in the sidebar, then click it to switch back |
| Keys, map and mini-map look, what the map shows | **Settings** (gear icon; type to search) |

While Game Maps is connected, the game doesn't see the map key, so only this map
opens (the in-game map works as usual when Game Maps isn't running). The zoom keys and
the F6 to F8 keys can be changed or turned off in **Settings**.

### Controller

Hold both sticks in for a moment to open the map while playing, on Windows and Linux. While
it's open, the controller moves the map and not your character. The bottom of the map shows
what each button does.

| Action | Button |
|---|---|
| Open / close the map | Hold both sticks in. **B** also goes back, and closes the map from there |
| Move and zoom the map | Left stick, **LT** and **RT** |
| Turn and tilt in 3D | Right stick |
| Go to the next pin | D-pad |
| Open the pin in the middle | **A** |
| Track, teleport, mark found, add a pin | **X**, also for a pin in a list |
| Search | **Y** |
| Go to the sidebar, the top bar or another panel | **LB** and **RB** |
| Go to where you are | **View** |
| Settings | **Menu** |

This needs Game Maps to be connected to the game. You can turn off opening it with the sticks
under **Settings → Keys**, for games that use both at once.

### Zoom and 3D

Zoom out to see the main landmarks. Nearby resources that overlap turn into dots.
Zoom in for individual icons and names. A selected pin, a tracked target and visible
quest objectives get priority. In **Settings → Map** you can change **Size of open and
tracked pins**, **Names when zoomed in**, **Dots where pins overlap** and **Pictures on cards**.

Choose **3D** on a supported map to see the download size before installing the terrain.
You can return to **2D** at any time. Sons of the Forest also has 3D cave and bunker
models, and Grounded 2 its anthills, burrows and labs: pick **Underground** below the map, or
walk into one. Surface terrain shows the shape of the land and can omit buildings and plants.
The mini-map stays in 2D.

### Pins and tracking

Click a pin to see what's there. Click its picture for a larger view and press **Esc**
to close it. **Track** the pin, **Teleport** if enabled, or **Mark found**. Players,
companions and vehicles work the same way, with **Follow** to keep them centered. While
tracking, a compass and a waypoint show over the game, and a walking route shows on the
map (Settings → Playing turns either off). Use **Show found** to leave out what you've
collected. Collectibles are marked found when you walk up to them.

<img src="docs/images/sidebar.png" alt="The sidebar with groups open" width="220" align="right">

The sidebar groups the categories, and big ones open up into each kind of thing: Ores &
Mining into iron, copper and so on. Each line has its own eye, and hovering one shows
**Only**, for when you just want the iron. Groups you leave open stay open for that game.
A search also lists matching categories above the pins it finds.

<br clear="right">

Any pin, including the game's, can hold your own note and a countdown of 5 to 60 minutes;
both are in its details. To back up this world's pins or add some from a friend, use
**Your pins as a file** under Settings → Map.

### Companions and your bag

In Sons of the Forest, click Kelvin on the map or under **Players** to see his health,
energy and mood and give him orders: follow you, take a break, fetch things, clear an
area or build. If he's hurt, **Help him up** walks you over to him.

In Sunkenland, click a companion you've recruited for their health, what they're doing
and the same orders as in the game: follow, stand by, rest, the jobs they can do, charge
enemies (they need a weapon) and hold fire. Right-click the map to send them there.

<img src="docs/images/sunkenland/island.png" alt="A Sunkenland location's details" width="200" align="right">

### Islands in Sunkenland

Click a location's pin while connected for its level, how much of it you've scavenged, and
what the game lists there. Key finds are crossed off as they're taken.

<br clear="right">

### Your bag

When you die, a pin marks the spot. It moves to your bag once the game drops it, so
tracking it leads you to your gear, and it goes away when you pick the bag up. In Valheim
and Enshrouded the pin is your grave, in Grounded 2 your backpack, and in Subnautica 2 your
black box. Turn this off with **Pin where I die** under Settings → Playing.

### Worlds

Game Maps sees which save or world you're in, hosted or joined, and keeps found items,
custom pins, fog of war and the map view separate for each. The world name in the top bar
lists the others, so you can look at them without loading them. A new game that hasn't
been saved yet shows as *New game*, and its data moves to the save the first time you
save. Enshrouded only tells its worlds apart once the game saves, so a world you load
shows as new for the first minutes, and what you do meanwhile joins it after that.

<img src="docs/images/progress.png" alt="The Progress tab" width="220" align="right">

### Progress

The **Progress** tab shows the share of this world's pins you've found and a bar for each
category. Open a category to see what's left, nearest first, and click a row to go to it.
In Sons of the Forest, a checklist above them follows the keycards, key gear and artifact
pieces. In Valheim, it follows the bosses you've beaten; in Stranded Deep, the bosses and
the carrier; in Enshrouded, the Ancient Spires and the craftspeople's vaults.

### Fog of war

Your choice on first start, and under Settings → Map → **Places you haven't been to**
after that. Clouds cover the map and clear around you as you explore.

- Show places you haven't been to, shade them, or cover them with clouds. Shaded and
  covered, you can also hide their pins, on the map, in search and in progress. Your own,
  found and tracked pins always show.
- **How far you see** sets how far around you the map is revealed.
- **Forget places** under **Start over** starts this world over.

<br clear="right">

<img src="docs/images/settings.png" alt="Settings, on the Map page" width="380" align="right">

### Mini-map and alerts

The mini-map sits over the game while you're in a world and ignores the mouse. Pick its
corner, size, opacity and rotation under Settings → **Playing**, or place it by hand with
the **four arrows** in the top bar; each game keeps its own layout. **Fade when danger is
behind it** fades it out while danger markers or pings are on or next to it, so nothing is
hidden behind it. The overlay goes away when you switch to another app or minimize the
game, and comes back with the game. In games that report them, **Time and weather** adds
the day, time, season and weather.

**Warn me about enemies** (Settings → Playing) marks hostiles within the alert distance.
The nearest one carries its name, and arrows at the screen edge point toward those out of
sight.

### Second monitor

Turn on **Map window on another monitor** under Settings → App, and pick the screen.
It's an ordinary window that follows you live and works like the full map while you keep
playing. Closing the window turns it off.

### Playing together

**Play together** is on by default (Settings → Friends). Everyone in the same
multiplayer session running Game Maps finds each other automatically, with no account or
server. It works between Windows and Linux.
Host and guest travel work independently of **Play together**. You don't need Game Maps
on the host's PC to try a move as a guest. In Grounded 2 and Subnautica 2, the app checks
for arrival before adding a guest's Return entry. If it can't confirm the move, check
your position. Enshrouded guests use unlocked fast travel. Other game restrictions still
apply.

Right-click to ping a spot, share custom pins (they appear under **Friends' pins**), and
ask each other to track something.

To move as a group, **Teleport everyone** (on a pin, or right-click the map) takes you and
asks the others to come along. **Bring to me**, next to a player's name, asks them to come
to you. Going to someone yourself is instant. They're asked first, unless they turned on
**Always accept requests** next to your name: then they get a 5-second countdown, with
**Teleport now** and **Cancel**. Places the map warns about, like the Abyss, are always
asked about. Everyone needs a version of Game Maps that has this and a game that supports
teleport. Settings → Friends lists who you always accept.

Players who don't have Game Maps, on a console or a friend's PC for example, can't be asked,
so they're moved right away, where the game allows it. Going to them always works. Bringing
them to you, or sending them to a spot, depends on the game:

| Game | Who can move players without Game Maps |
|---|---|
| Valheim | Anyone |
| Grounded 2 | The host, or anyone while the host runs Game Maps. Other guests can bring everyone at once |
| Subnautica 2 | The host, or anyone while the host runs Game Maps |
| Sons of the Forest, Enshrouded, Sunkenland, Stranded Deep | Nobody: these games have no way to do it |

This hasn't been tried with a second player yet.

**Friends over the game** shows other players' names
and distances, and **Share progress** merges found items and explored areas with friends
who also turned it on. In Valheim your pins also go on the game's own map, where a
cartography table can share them, and your pings use the game's ping, so players without
Game Maps see them too. Pings also go out the game's way in Grounded 2, Enshrouded and
Subnautica 2. In Sunkenland your pins become map marks everyone in the world can see. If you can't reach a friend, **Connection to friends** under
Settings → Friends tests your connection and says what's in the way.

<br clear="right">

## Updates

Game Maps checks for new versions and new map data every 30 minutes and whenever a
game starts.

- **Maps** update on their own. A map that's open on screen switches over when you
  close it.
- **The app** installs new versions on its own as soon as no game is running. If you
  turn off *Install updates automatically*, it asks first instead. While Linux is a beta, a
  version can come out for Windows alone. Linux then stays on the one before.

To check right now, use **Check for updates** under Settings → App. Each game in the
Game Maps window says whether its map is up to date, with a button to download it if it
doesn't arrive on its own.

Your pins, found items, explored areas and settings stay through updates. Pins, found
items and settings are in `%APPDATA%\com.gamemaps.overlay`, with a backup of each file
from the last start. Explored areas (the `fog` folder, a file per world), map data, logs
and exports are in `%LOCALAPPDATA%\com.gamemaps.overlay`. To back up or move everything,
copy both folders. On Linux it's all in `~/.local/share/com.gamemaps.overlay`.

Publishing new map data, after a game update moves things, is covered in
[Map data](docs/development.md#map-data) and [Releasing](docs/releasing.md#map-updates).

## Troubleshooting

<details>
<summary><b>It says Easy Anti-Cheat or BattlEye was found</b></summary>

Game Maps won't connect to a game with anti-cheat, because that could get you banned. The
map still opens by itself. This can also happen if a game adds anti-cheat in an update. On
Linux it also stays out of a game whose folder it can't read, since it can't check it.

</details>

<details>
<summary><b>The map doesn't appear when I press M</b></summary>

- Check that the game uses **Fullscreen Window** (borderless) or a regular window. The
  Game Maps window warns you if it detects exclusive fullscreen.
- Check the game's status in the Game Maps window. It should say **Connected**. If
  hooking is set to *Manually*, click **Connect**.
- If you changed the key, use the one under Settings → Keys → *Open and close the map*.
</details>

<details>
<summary><b>"Game Maps can't connect" or it says the game runs as administrator</b></summary>

Game Maps can't attach to a game that runs with more rights than it has. Quit Game
Maps from the tray, then right-click it and choose **Run as administrator**, or stop
running the game as administrator.
</details>

<details>
<summary><b>The map is empty</b></summary>

The map downloads the first time it's needed. Check the **Map data** line in the
Game Maps window, which shows progress or any error. You need to be online for the
first download.
</details>

<details>
<summary><b>The map opens but my position doesn't show</b></summary>

Live features can stop after a game update or a failed connection. Game Maps keeps
retrying, and meanwhile the map key still opens a plain map. Settings → App →
*Connection to the game* shows what's happening. If a game update changed something Game
Maps relies on, [open an issue](https://github.com/HYPExMon5ter/game-maps/issues/new/choose).
</details>

<details>
<summary><b>The window went black or my pins look wrong</b></summary>

A crashed window reloads, and Game Maps restarts itself if its web view stops, up to 3
times in 10 minutes. After that, quit it from the tray and start it again. A damaged save
file is moved aside at startup (`.corrupt-<time>`) and its last good copy restored.
</details>

<details>
<summary><b>My antivirus flagged Game Maps</b></summary>

Game Maps attaches to the running game to read your position, the same way other
map and trainer tools do, and some antivirus products flag that behavior. The full
source code is in this repository, and every release is built from it by
[GitHub Actions](https://github.com/HYPExMon5ter/game-maps/actions/workflows/release.yml).
</details>

<details>
<summary><b>Reporting a problem</b></summary>

Go to Settings → App → **Report a problem** and save a report: your logs and setup
in one file, with your home folder and account name removed. Read it through, since it
has player names from your sessions, then attach it to
[a new issue](https://github.com/HYPExMon5ter/game-maps/issues/new/choose).
</details>

## How it works

Game Maps is a [Tauri](https://tauri.app) app (Rust + React +
[MapLibre](https://maplibre.org)). When a supported game starts, it loads a small
Rust agent into the game process. The agent reads the player's position through
Unity's scripting runtime (IL2CPP or Mono), Unreal Engine's reflection data, or the
reflection Keen's engine carries in Enshrouded, and streams it to the app over a local
named pipe. The map is a separate transparent window drawn over the game, so it costs the
game almost nothing to render.

Map tiles, icons and pins are generated from the game's own files, so they line up
exactly with live positions. They're published separately from the app, so map
fixes reach everyone without an app update. A game with generated worlds, like Valheim,
has no download: each world's map is read from the running game.

More detail: [Architecture](docs/architecture.md) ·
[Development](docs/development.md) · [Releasing](docs/releasing.md)

## Privacy

Game Maps asks the first time you open it whether to send anonymous usage counts to
[PostHog](https://posthog.com), so we know how many people use it, what they use and what
breaks. Nothing is sent unless you choose **Share**. To change your answer, use **Share
anonymous usage counts** under Settings → App.

- **When the app starts:** whether this is its first run, whether it started on its own
  (with your system or a game), your Windows build number (nothing on Linux), your language
  (`en`, without the country), and whether automatic updates and the second-monitor map are
  on.
- **When a game connects:** which game, the map data version, and whether it connects
  automatically.
- **When the game closes:** how many minutes you played, how many times you opened the
  map and teleported, and whether you tracked something or played with friends.
- **When something fails:** a fixed category, such as `injection` or `map_download`, with
  the game if there is one. Error messages aren't sent.

Each comes with the app version and a random ID made on your computer. Your name, your
in-game location, your pins, your worlds and your multiplayer sessions are never sent.
Location lookup is off and IP addresses aren't kept. The code is in
[`analytics.rs`](apps/overlay/src-tauri/src/analytics.rs).

## License

Copyright HYPExMon5ter. Game Maps is open source under the
[GNU General Public License v3.0](LICENSE). You can use, change and share it, as long as
anything you distribute based on it is also under the GPL with its source available.
This covers the app's code, not the games' names and assets.

## Disclaimer

Game Maps is a fan project. It isn't affiliated with or endorsed by the developers
or publishers of the supported games, and all game names and assets belong to their
owners. Use it in single player or with friends who are fine with it. Teleporting in
someone else's multiplayer session changes their game too.

Music in the showcase: "Epic Trailer" by Soundrider/Dope,
[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), from
[Jamendo](https://www.jamendo.com/track/1670474).
