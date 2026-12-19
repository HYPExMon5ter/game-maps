<div align="center">

<img src="assets/icon.svg" width="88" height="88" alt="Game Maps logo">

# Game Maps

**An in-game map overlay for PC games: searchable locations, your live position,
your friends, and teleport. Press a key and it's there.**

### [Read the guide](https://hypexmon5ter.github.io/game-maps/)

[![Latest release](https://img.shields.io/github/v/release/HYPExMon5ter/game-maps?label=download&color=1c733e)](https://github.com/HYPExMon5ter/game-maps/releases/latest)
[![CI](https://github.com/HYPExMon5ter/game-maps/actions/workflows/ci.yml/badge.svg)](https://github.com/HYPExMon5ter/game-maps/actions/workflows/ci.yml)
![Windows 10/11, and Linux as a beta](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011%20%7C%20Linux%20(beta)-0078d4)
[![License: GPL-3.0](https://img.shields.io/github/license/HYPExMon5ter/game-maps)](LICENSE)

<img src="docs/images/map.webp" alt="The Grounded 2 map open over the game, with three friends in the row at the bottom" width="900">

[Download](https://github.com/HYPExMon5ter/game-maps/releases/latest) ·
[Watch the showcase](https://youtu.be/pidK20TMtgQ)

[Sons of the Forest](https://hypexmon5ter.github.io/game-maps/supported-games/sons-of-the-forest) · [Grounded 2](https://hypexmon5ter.github.io/game-maps/supported-games/grounded-2) · [Sunkenland](https://hypexmon5ter.github.io/game-maps/supported-games/sunkenland) · [Valheim](https://hypexmon5ter.github.io/game-maps/supported-games/valheim) · [Stranded Deep](https://hypexmon5ter.github.io/game-maps/supported-games/stranded-deep) · [Enshrouded](https://hypexmon5ter.github.io/game-maps/supported-games/enshrouded) · [Subnautica 2](https://hypexmon5ter.github.io/game-maps/supported-games/subnautica-2) · [The Long Dark](https://hypexmon5ter.github.io/game-maps/supported-games/the-long-dark)

</div>

## What it does

- **The whole map** of each game, built from its own files, with every cave, bunker, weapon,
  key item and collectible pinned. Search, filter down to one thing, and mark what you've found.
- **Your friends on the map.** Bring them to you, send them to a pin, or take everyone along,
  where the game allows it. Friends with Game Maps are asked first.
- **Over the game**: a mini-map, a marker and route to what you track, creatures and danger
  around you, and friends' pings.
- **3D** land, caves and the Abyss, and fly through it with WASD.
- **Fog of war, progress and per-world data**: clouds clear where you've been, checklists of
  bosses and key items, and each save keeps its own pins and finds.
- **Matches your game**: light by day, dark at night, or the game's own colors.
- **Controller, touch and TV**, and the Steam Deck as a beta.
- **No mod loader and no game files changed.** The app and its maps update themselves.

Each [game's page](https://hypexmon5ter.github.io/game-maps/supported-games/) says what Game Maps can do there.

## Install

1. Download **`Game.Maps_x.y.z_x64-setup.exe`** from the
   [latest release](https://github.com/HYPExMon5ter/game-maps/releases/latest) and run it.
2. If Windows shows *"Windows protected your PC"*, click **More info**, then **Run anyway**.
   The installer isn't code-signed yet.
3. Set the game to **Fullscreen Window** (borderless) or a window, start it, and press **M**.

On a Steam Deck, Steam Machine or another Linux PC, follow the
[Steam Deck and Linux guide](https://hypexmon5ter.github.io/game-maps/linux) (beta).

The guide's [Install](https://hypexmon5ter.github.io/game-maps/install) and
[First run](https://hypexmon5ter.github.io/game-maps/first-run) pages go through it step by step.

## Documentation

Everything is in the guide at **[hypexmon5ter.github.io/game-maps](https://hypexmon5ter.github.io/game-maps/)**.
Its pages are written in [`docs/`](docs/), if you'd like to change one.

- **Playing**: [first run](https://hypexmon5ter.github.io/game-maps/first-run), [the map](https://hypexmon5ter.github.io/game-maps/map),
  [playing together](https://hypexmon5ter.github.io/game-maps/playing-together), [over the game](https://hypexmon5ter.github.io/game-maps/hud),
  [3D and flying](https://hypexmon5ter.github.io/game-maps/3d), [settings](https://hypexmon5ter.github.io/game-maps/settings),
  [controller, touch and TV](https://hypexmon5ter.github.io/game-maps/controller), [troubleshooting](https://hypexmon5ter.github.io/game-maps/troubleshooting),
  [languages](https://hypexmon5ter.github.io/game-maps/languages), [privacy](https://hypexmon5ter.github.io/game-maps/privacy)
- **Developing**: [architecture](https://hypexmon5ter.github.io/game-maps/architecture), [development](https://hypexmon5ter.github.io/game-maps/development),
  [releasing](https://hypexmon5ter.github.io/game-maps/releasing), [planned features](https://hypexmon5ter.github.io/game-maps/planned-features)

## How it works

Game Maps is a [Tauri](https://tauri.app) app (Rust, React and
[MapLibre](https://maplibre.org)). When a supported game starts, it loads a small Rust agent
into the game, which reads your position through the engine's own reflection (Unity's IL2CPP
or Mono, Unreal Engine, or Keen's engine in Enshrouded) and streams it to the app over a local
pipe. The map is a separate transparent window over the game, so it costs the game almost
nothing to draw. Maps are generated from the games' files and published apart from the app, so
map fixes reach everyone without an app update.

Games with anti-cheat aren't supported: Game Maps won't connect to a game with Easy Anti-Cheat
or BattlEye. The [architecture](https://hypexmon5ter.github.io/game-maps/architecture) page
has the details.

## Privacy

Game Maps asks the first time you open it whether to send anonymous usage counts. Nothing is
sent unless you choose **Share**, and never your name, location, pins or worlds.
[What it sends](https://hypexmon5ter.github.io/game-maps/privacy).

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

The Long Dark's guide add-ons follow the look of
[TLD Companion](https://github.com/XAHTEP-BNA/TLD-Companion) by XAHTEP and use its fonts (Golos
Text, NeverSmile, Nozhik, DejaVu Sans Mono) and textures; the fonts' licences ship with the
app and show under About in the guide.

Music in the showcase: "Epic Trailer" by Soundrider/Dope,
[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), from
[Jamendo](https://www.jamendo.com/track/1670474).
