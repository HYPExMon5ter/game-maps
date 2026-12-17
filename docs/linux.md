# Steam Deck, Steam Machine and Linux

> **Beta.** Nobody has tried Game Maps on a real Steam Deck or Steam Machine yet, or with the
> supported games on Linux. It was tested with a stand-in for a game (see
> [What has been tested](#what-has-been-tested)). If something doesn't work, or if it does,
> please [tell us](https://github.com/HYPExMon5ter/game-maps/issues/new/choose).

- [Install on a Steam Deck or Steam Machine](#install-on-a-steam-deck-or-steam-machine)
- [Add it to a game](#add-it-to-a-game)
- [Use it while you play](#use-it-while-you-play)
- [Updates, moving and removing](#updates-moving-and-removing)
- [Other Linux systems](#other-linux-systems)
- [Switching Valheim or Stranded Deep to Proton](#switching-valheim-or-stranded-deep-to-proton)
- [What has been tested](#what-has-been-tested)
- [Help](#help)

## Install on a Steam Deck or Steam Machine

You do this once, in Desktop mode, and need to be online. It's the same on both.

**You need** SteamOS 3.6 or newer. To update, press the **STEAM** button and go to **Settings →
System → Software Updates**. On a Steam Machine you also need a Steam Controller, or a keyboard
and mouse, to use the desktop.

1. **Go to the desktop.** Press the **STEAM** button, then **Power → Switch to Desktop**.

   On a Steam Deck and with a Steam Controller, the trackpad moves the pointer. Pressing the
   right trackpad clicks, pressing the left one is a right click, and **STEAM + X** opens a
   keyboard while Steam is running.
2. **Download Game Maps.** Open a web browser. If there isn't one yet, install one from
   **Discover**, the app store in the taskbar. Go to the
   [latest release](https://github.com/HYPExMon5ter/game-maps/releases/latest) and download
   **`Game.Maps_x.y.z_amd64.AppImage`**. If that release has no such file, take the newest
   [release](https://github.com/HYPExMon5ter/game-maps/releases) that does: while Linux is a
   beta, a version can come out for Windows alone.
3. **Put it where it can stay.** Open your files, make a folder called `Applications` in your
   home folder, and move the file there. You can rename it to `GameMaps.AppImage`.
4. **Allow it to run.** Right-click the file, choose **Properties**, open **Permissions** and
   turn on the option that makes it executable.
5. **Start it** with a double-click, and choose your language and how you want to play.

Your home folder is left alone by SteamOS updates, so you don't have to do this again.

## Add it to a game

Game mode shows one program at a time, so Steam has to start Game Maps together with the game.
Do this once for each game you want a map in, while you're still on the desktop:

1. In the Game Maps window, click the **arrow** next to the game.
2. Under **Game mode on Steam Deck and Steam Machine**, click **Copy**, then **Open its
   properties in Steam**.
3. In Steam, paste the line into **Launch Options** under **General**:

   ```
   ~/.local/share/com.gamemaps.overlay/with-game & %command%
   ```

   If there's something there already, put the line in front of it and keep `%command%` only
   once.
4. **Only for Valheim and Stranded Deep:** switch the game to Proton, and back up your saves
   first. [Here's how](#switching-valheim-or-stranded-deep-to-proton).
5. Download the map now if you'll play without internet later: there's a button for it in the
   same place in the Game Maps window.

Then go back with **Return to Gaming Mode** on the desktop.

## Use it while you play

Start the game as you always do. Game Maps starts with it, connects by itself, and quits when
the game does. The mini-map appears once you're in a world.

**Hold both sticks in for a moment to open the map.** The same closes it. The game doesn't get
the controller while the map is open.

| Action | Steam Deck and Steam Controller | Other controllers |
|---|---|---|
| Open / close the map | Hold both sticks in | Hold both sticks in |
| Back, and close | **B** | **B** |
| Move the map | Left stick | Left stick |
| Zoom | **L2** and **R2** | **LT** and **RT** |
| Turn and tilt in 3D | Right stick | Right stick |
| Go to the next pin | D-pad | D-pad |
| Open the pin in the middle | **A** | **A** |
| Track, teleport, mark found, add a pin | **X** | **X** |
| Search | **Y** | **Y** |
| Go to the sidebar, the top bar or another panel | **L1** and **R1** | **LB** and **RB** |
| Go to where you are | **View** | **View** |
| Settings | **Menu** | **Menu** |

The bottom of the map shows what each button does at that moment, with the names that Xbox
controllers have.

- **Another button for the map:** give it the **M** key in the game's controller layout in
  Steam.
- **Touch:** tap a pin to open it, hold a finger down for the menu that a right click opens,
  drag to move the map, and pinch to zoom.
- **Typing:** choose a text field with **A** or tap it, and a keyboard appears. It has the
  letters of Game Maps' language: English, Spanish, Portuguese or Russian. Chinese has only
  Latin letters here. To type Chinese, use a real keyboard or Desktop mode.
- **Steam's menus:** opening one closes the map and hides the mini-map while it's open.
- **The performance overlay:** older versions of SteamOS can show either that or the
  mini-map.
- **Settings:** change them with **Menu** on the map, or in the Game Maps window on the
  desktop. Choosing a new key for something needs a keyboard.

### On a television

Text and controls are larger, for reading from a sofa, on a Steam Machine and on a Steam Deck
in a dock. If they're still too small or too large, change the interface size in the settings.

When you put a Steam Deck in its dock or take it out, the map changes its size with the screen.
If the game keeps its resolution, that happens the next time you open the map.

### On the desktop

In Desktop mode you don't need the line in the launch options. Open Game Maps, start the game
and use the map as [on Windows](../README.md#using-the-map), with **M** or the controller.

## Updates, moving and removing

**Updates** install by themselves, on the desktop and in Game mode. In Game mode Game Maps only
runs while you play, so a new version installs just after a game starts, and the map can be gone
for a moment while Game Maps restarts. The file keeps its name, even if there's an older version
in it.

**If you move the file**, start it once from its new place. That corrects the script that starts
it with a game. The line in Steam stays the same.

**To remove Game Maps:**

1. Delete its line from each game's launch options. If you forget one, the game still starts.
2. If you turned on **Start when you log in**, turn it off in the settings.
3. Quit Game Maps and delete the AppImage.
4. Delete `~/.local/share/com.gamemaps.overlay` too if you don't want to keep your pins, found
   items and settings. Folders that start with a dot are hidden: press **Ctrl+H** to see them.

## Other Linux systems

You need a system with glibc 2.39, such as Ubuntu 24.04, Fedora 40, Debian 13 or anything newer,
on an x86_64 PC.

1. Download **`Game.Maps_x.y.z_amd64.AppImage`** from the
   [latest release](https://github.com/HYPExMon5ter/game-maps/releases/latest) and put it where
   it can stay, such as `~/Applications`.
2. Make it executable: right-click it, then **Properties → Permissions**, or
   `chmod +x Game.Maps_*.AppImage`.
3. Start it, then start the game and press **M**.

The game has to run through Proton or Wine: the part of Game Maps that goes into the game is a
Windows program, like the game. Most supported games only have a Windows version. For the other
two, see [below](#switching-valheim-or-stranded-deep-to-proton).

What depends on your desktop:

- The map and mini-map work over games on X11 and, on Wayland, over games that run through
  XWayland. That's how Proton runs games unless you tell it otherwise.
- With Proton's Wayland driver turned on (`PROTON_ENABLE_WAYLAND=1`), it also works on KDE
  Plasma 6. Other desktops don't tell programs where such a game is. There's no mini-map
  there, and the map opens as a fullscreen window of its own. Turn that option off, or use
  the [map window](../README.md#second-monitor).
- In a gamescope you start yourself, Game Maps has to run inside it. Use
  `gamescope -f -- ~/.local/share/com.gamemaps.overlay/with-game %command%` as the game's
  launch option, with your own options for gamescope.
- With Steam from Flatpak, the game can't start Game Maps, because Flatpak keeps Steam from
  seeing the script. The game does start. Open Game Maps yourself.
- On X11, the mini-map needs a desktop that draws see-through windows. Most do; on one that
  doesn't, the Game Maps window says so.
- GNOME shows tray icons only with an extension. Start Game Maps again to bring its window
  back; **Quit** is in there.

## Switching Valheim or Stranded Deep to Proton

These two also have a Linux version, which Game Maps can't connect to. When it's running, the
Game Maps window says so and has a button to the right place in Steam:

1. Back up your saves, or check that they're in Steam Cloud. The two versions keep them in
   different folders (see below).
2. Open the game's **Properties → Compatibility** in Steam, turn on the option to choose a
   compatibility tool, and choose a Proton version. Steam then downloads the Windows version.
3. Start the game once and close it again. If your saves aren't there, copy them.

| Game | The Linux version's saves | The Windows version's, in `steamapps/compatdata/` |
|---|---|---|
| Valheim | `~/.config/unity3d/IronGate/Valheim` | `892970/pfx/drive_c/users/steamuser/AppData/LocalLow/IronGate/Valheim` |
| Stranded Deep | `~/.config/unity3d/Beam Team Games/Stranded Deep` | `313120/pfx/drive_c/users/steamuser/AppData/LocalLow/Beam Team Games/Stranded Deep` |

`steamapps` is in the Steam library the game is installed in, most often
`~/.local/share/Steam/steamapps`.

## What has been tested

Game Maps draws over a game, finds it and connects to it in different ways on Linux than on
Windows. That part is new. It was tested with a stand-in for a game, a small Windows program
in a fullscreen or ordinary window, in:

- GE-Proton 9 and 11, also inside Steam's container (Steam Linux Runtime 4) and in a sandbox
  like Flatpak's
- KDE Plasma's window manager (KWin 6.8), GNOME Shell and Sway on Wayland, and Openbox with
  picom on X11
- Proton's Wayland driver on KWin
- gamescope 3.17, which is what Steam's Game mode runs in, with a stand-in for Steam, at the
  size of a Steam Deck and of 1080p and 4K televisions, and changing between them
- gamescope started on the desktop, without Steam
- Two monitors, a game in a folder on another drive, several games one after another, and a
  game that crashes
- A simulated Xbox 360 controller

The part that goes into the game is the same on Windows, where it was also tried in the real
games.

**Not tried yet:** any of the supported games on Linux, a real Steam Deck or Steam Machine with
its touchscreen and controller, any real controller, Steam Input, Steam itself (also as a
Flatpak), waking from sleep, and NVIDIA, AMD and Intel graphics.

## Help

**The map doesn't open in Game mode.** Check the line in the game's launch options: it has to
start with `~/.local/share/com.gamemaps.overlay/with-game &` and contain `%command%` once. Then
start Game Maps once on the desktop, which writes that script again, and look at the game there.
If it says the game connects *Manually*, change that to automatic in the game's settings.

**Holding the sticks does nothing.** If the game's controller layout in Steam turns them into
something else, the game never sees them pressed. Give another button the **M** key.

**The map is empty.** It downloads the first time it's needed, which takes a connection and a
moment. On the desktop, the arrow next to the game shows its progress.

**The window stays empty or white.** Start Game Maps with
`WEBKIT_DISABLE_DMABUF_RENDERER=1` in front. Some graphics drivers, mostly NVIDIA's, have
trouble with how WebKitGTK draws.

**It says the game can't be reached.** Check that Game Maps and Steam run as the same user,
then start the game again. If it keeps happening, report it and say which Proton version the
game uses.

**It doesn't connect because of anti-cheat.** That's checked as on Windows. If Game Maps can't
read the game's folder, it can't check, and doesn't connect.

**Where's the log?** In `~/.local/share/com.gamemaps.overlay/logs`. Settings → Advanced →
**Report a problem** puts it in a report, with the log from inside the game.

**What does it leave in the game?** Nothing in the game's folder. In its Proton prefix, Game
Maps keeps its files in `drive_c/ProgramData/GameMaps`.
