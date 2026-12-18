<div align="center">

<img src="assets/icon.svg" width="88" height="88" alt="Game Maps logo">

# Game Maps

**An in-game map overlay for PC games: searchable locations, your live position,
your friends, and teleport. Press a key and it's there.**

[![Latest release](https://img.shields.io/github/v/release/HYPExMon5ter/game-maps?label=download&color=1c733e)](https://github.com/HYPExMon5ter/game-maps/releases/latest)
[![CI](https://github.com/HYPExMon5ter/game-maps/actions/workflows/ci.yml/badge.svg)](https://github.com/HYPExMon5ter/game-maps/actions/workflows/ci.yml)
![Windows 10/11, and Linux as a beta](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011%20%7C%20Linux%20(beta)-0078d4)
[![License: GPL-3.0](https://img.shields.io/github/license/HYPExMon5ter/game-maps)](LICENSE)

<img src="docs/images/map.webp" alt="The Grounded 2 map open over the game, with three friends in the row at the bottom" width="900">

**[Read the guide](https://hypexmon5ter.github.io/game-maps/)** ·
[Download](https://github.com/HYPExMon5ter/game-maps/releases/latest) ·
[Watch the showcase](https://youtu.be/pidK20TMtgQ)

[Sons of the Forest](docs/supported-games/sons-of-the-forest.md) · [Grounded 2](docs/supported-games/grounded-2.md) · [Sunkenland](docs/supported-games/sunkenland.md) · [Valheim](docs/supported-games/valheim.md) · [Stranded Deep](docs/supported-games/stranded-deep.md) · [Enshrouded](docs/supported-games/enshrouded.md) · [Subnautica 2](docs/supported-games/subnautica-2.md)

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

Each [game's page](docs/supported-games/index.md) says what Game Maps can do there.

## Install

1. Download **`Game.Maps_x.y.z_x64-setup.exe`** from the
   [latest release](https://github.com/HYPExMon5ter/game-maps/releases/latest) and run it.
2. If Windows shows *"Windows protected your PC"*, click **More info**, then **Run anyway**.
   The installer isn't code-signed yet.
3. Set the game to **Fullscreen Window** (borderless) or a window, start it, and press **M**.

On a Steam Deck, Steam Machine or another Linux PC, follow the
[Steam Deck and Linux guide](docs/linux.md) (beta).

## Documentation

The guide is at **[hypexmon5ter.github.io/game-maps](https://hypexmon5ter.github.io/game-maps/)**,
and in [`docs/`](docs/) here.

- **Playing**: [first run](docs/first-run.md), [the map](docs/map.md),
  [playing together](docs/playing-together.md), [over the game](docs/hud.md),
  [3D and flying](docs/3d.md), [settings](docs/settings.md),
  [controller, touch and TV](docs/controller.md), [troubleshooting](docs/troubleshooting.md),
  [languages](docs/languages.md), [privacy](docs/privacy.md)
- **Developing**: [architecture](docs/architecture.md), [development](docs/development.md),
  [releasing](docs/releasing.md), [planned features](docs/planned-features.md)

## How it works

Game Maps is a [Tauri](https://tauri.app) app (Rust, React and
[MapLibre](https://maplibre.org)). When a supported game starts, it loads a small Rust agent
into the game, which reads your position through the engine's own reflection (Unity's IL2CPP
or Mono, Unreal Engine, or Keen's engine in Enshrouded) and streams it to the app over a local
pipe. The map is a separate transparent window over the game, so it costs the game almost
nothing to draw. Maps are generated from the games' files and published apart from the app, so
map fixes reach everyone without an app update.

Games with anti-cheat aren't supported: Game Maps won't connect to a game with Easy Anti-Cheat
or BattlEye.

## Privacy

Game Maps asks the first time you open it whether to send anonymous usage counts. Nothing is
sent unless you choose **Share**, and never your name, location, pins or worlds.
[What it sends](docs/privacy.md).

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
