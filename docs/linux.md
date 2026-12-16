# Linux and Steam Deck

How to install it is in the [README](../README.md#linux-and-steam-deck). This page is about
what's different there, and what to do when something doesn't work.

## What has been tested

Game Maps draws over a game, finds it and connects to it in different ways on Linux than on
Windows. That part is new. It was tested with a stand-in for a game, a small Windows program
in a fullscreen or ordinary window, in:

- GE-Proton 9 and 11, also inside Steam's container (Steam Linux Runtime 4)
- KDE Plasma's window manager (KWin 6.8) on Wayland, and Openbox with picom on X11
- gamescope 3.17, which is what Steam's Game mode runs in, with a stand-in for Steam

**Not tried yet:** any of the supported games, a real Steam Deck or Steam Machine with its
touchscreen and controller, GNOME, Flatpak Steam, games on an SD card, and NVIDIA, AMD and
Intel graphics. If you have one of them, an
[issue](https://github.com/HYPExMon5ter/game-maps/issues/new/choose) saying what works is a
big help.

## The game

The game has to run through Proton or Wine: the part of Game Maps that goes into the game is
a Windows program, like the game. The Game Maps window warns you when the Linux version of a
game is running. To switch, open the game's **Properties → Compatibility** in Steam and
choose a Proton version. Steam then downloads the Windows version. Check first that your
saves are in Steam Cloud or backed up, since the two versions can keep them in different
places.

**Anti-cheat** is checked as on Windows. If Game Maps can't read the game's folder, it can't
check, and doesn't connect.

Nothing is added to the game's folder. In its Proton prefix, Game Maps keeps its files in
`drive_c/ProgramData/GameMaps`.

## Desktop mode and other desktops

- The map and mini-map work over games on X11 and, on Wayland, over games that run through
  XWayland. That's how Proton runs games unless you tell it otherwise.
- With Proton's Wayland driver turned on (`PROTON_ENABLE_WAYLAND=1`), or in a gamescope you
  start yourself on the desktop, Game Maps can't see the game's window. There's no mini-map
  then, and the map opens as a fullscreen window of its own. Turn that option off, or use the
  [map window](../README.md#second-monitor).
- On X11, the mini-map needs a desktop that draws see-through windows. Most do; on one that
  doesn't, the Game Maps window says so.
- GNOME shows tray icons only with an extension. Start Game Maps again to bring its window
  back; **Quit** is in there.

## Game mode

Game mode shows one program at a time, so Game Maps has to start with the game, from its
launch options:

```
"/home/deck/Applications/GameMaps.AppImage" --with-game %command%
```

It starts in the background, connects, and quits when the game does. If the game has other
launch options, put this right before `%command%`. Without Game Maps in that folder the game
won't start, so take the option out again before you delete the file.

- **Opening the map:** give a button the **M** key in the game's controller layout. A
  keyboard works too.
- **Using the map:** give a trackpad or stick the mouse in that layout, for pointing at
  things on the map.
- **Steam's menus:** opening one closes the map and hides the mini-map while it's open.
- **Typing:** Game mode shows either the map or Steam's on-screen keyboard, so searching the
  map needs a real keyboard.
- **The performance overlay:** older versions of SteamOS can show either that or the
  mini-map.

Change settings in Desktop mode, or with the gear on the map.

## Help

**Where's the log?** In `~/.local/share/com.gamemaps.overlay/logs`. Settings → Advanced →
**Report a problem** puts it in a report, with the log from inside the game.

**The window stays empty or white.** Start Game Maps with
`WEBKIT_DISABLE_DMABUF_RENDERER=1` in front. Some graphics drivers, mostly NVIDIA's, have
trouble with how WebKitGTK draws.

**It says the game can't be reached.** Check that Game Maps and Steam run as the same user,
then start the game again. If it keeps happening, report it and say which Proton version the
game uses.
