# Install

Game Maps runs on Windows 10 and 11, and as a beta on the
[Steam Deck, the Steam Machine and Linux](linux.md).

## Windows

1. Download **`Game.Maps_x.y.z_x64-setup.exe`** from the
   [latest release](https://github.com/HYPExMon5ter/game-maps/releases/latest) and run it.
   No administrator rights are needed.
2. If Windows shows *"Windows protected your PC"*, click **More info**, then
   **Run anyway**. The installer isn't code-signed yet.

That's it. Game Maps downloads a game's map the first time you need it and keeps both the app
and your maps up to date. Next: [the first run](first-run.md).

## Steam Deck, Steam Machine and Linux

There's an AppImage for Linux, which also runs on SteamOS. It's a beta: the
[Steam Deck and Linux guide](linux.md) has every step, and what has been tested.

## Updates

Game Maps checks for new versions and new map data every 30 minutes and whenever a game
starts.

- **Maps** update on their own. A map that's open on screen switches over when you close it.
- **The app** installs new versions on its own as soon as no game is running. If you turn off
  **Install updates automatically** (Settings, App), it asks first instead. While Linux is a
  beta, a version can come out for Windows alone. Linux then stays on the one before.

To check right now, use **Check for updates** under Settings, App. Each game in the Game Maps
window says whether its map is up to date, with a button to download it if it doesn't arrive
on its own.

## Where your things are kept

Your pins, found items, explored areas and settings stay through updates.

| What | Windows | Linux |
|---|---|---|
| Pins, found items, settings (with a backup of each file from the last start) | `%APPDATA%\com.gamemaps.overlay` | `~/.local/share/com.gamemaps.overlay` |
| Explored areas (the `fog` folder, a file per world), map data, logs, exports | `%LOCALAPPDATA%\com.gamemaps.overlay` | the same folder |

To back up or move everything, copy both folders.

## Remove it

On Windows, uninstall **Game Maps** from Settings, Apps, like any other program. Your pins and
settings stay in the folders above until you delete them. On Linux, see
[Updates, moving and removing](linux.md#updates-moving-and-removing).
