# Troubleshooting

## It says Easy Anti-Cheat or BattlEye was found

Game Maps won't connect to a game with anti-cheat, because that could get you banned. The
map still opens by itself. This can also happen if a game adds anti-cheat in an update. On
Linux it also stays out of a game whose folder it can't read, since it can't check it.

## A game I have doesn't show

The Game Maps window lists the games it finds installed, and any game that's running. It looks
in:

- **Steam**: every library Steam lists, on Windows and Linux (including Flatpak and a Steam
  Deck's SD card). A game on a drive that's unplugged still counts.
- **Epic Games Launcher** (Windows).
- **Xbox app**, for Game Pass and the Microsoft Store (Windows): the game folders it sets for
  each drive, such as `C:\XboxGames`. Games the older Microsoft Store put in
  `C:\Program Files\WindowsApps` can't be seen without administrator rights.

Anything else, such as GOG, Heroic or a copied folder, needs its folder added under Settings,
App, **Game folders**. Or turn on **Show all games** there. Game Maps looks again each time
its window opens.

## The map doesn't appear when I press M

- Check that the game uses **Fullscreen Window** (borderless) or a regular window. The
  Game Maps window warns you if it detects exclusive fullscreen.
- Check the game in the Game Maps window. It should say **Connected**. If you turned off
  **Connect when a game starts** (Settings, App), click **Connect**.
- If you changed the key, use the one under Settings, Keys, *Open and close the map*.

## "Game Maps can't connect" or it says the game runs as administrator

Game Maps can't attach to a game that runs with more rights than it has. Quit Game
Maps from the tray, then right-click it and choose **Run as administrator**, or stop
running the game as administrator.

## The map is empty

The map downloads the first time it's needed. The line under the game's name in the Game Maps
window shows how far it is, or what went wrong, and so does **Map data** under Settings, App.
You need to be online for the first download.

## The map opens but my position doesn't show

Live features can stop after a game update or a failed connection. Game Maps keeps
retrying, and meanwhile the map key still opens a plain map. Settings, App,
*Connection to the game* shows what's happening. If a game update changed something Game
Maps relies on, [open an issue](https://github.com/HYPExMon5ter/game-maps/issues/new/choose).

## The window went black or my pins look wrong

A crashed window reloads, and Game Maps restarts itself if its web view stops, up to 3
times in 10 minutes. After that, quit it from the tray and start it again. A damaged save
file is moved aside at startup (`.corrupt-<time>`) and its last good copy restored.

## My antivirus flagged Game Maps

Game Maps attaches to the running game to read your position, the same way other
map and trainer tools do, and some antivirus products flag that behavior. The full
source code is [on GitHub](https://github.com/HYPExMon5ter/game-maps), and every release is built from it by
[GitHub Actions](https://github.com/HYPExMon5ter/game-maps/actions/workflows/release.yml).

## Reporting a problem

Go to Settings, App, **Report a problem** and save a report: your logs and setup
in one file, with your home folder and account name removed. Read it through, since it
has player names from your sessions, then attach it to
[a new issue](https://github.com/HYPExMon5ter/game-maps/issues/new/choose).

## Still stuck

[Open an issue](https://github.com/HYPExMon5ter/game-maps/issues/new/choose) with a problem
report attached. On Linux, see also the [Linux help](linux.md#help).
