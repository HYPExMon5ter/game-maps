# Linux and Steam Deck

How to install it is in the [README](../README.md#linux-and-steam-deck). This page is about
what's different there, and what to do when something doesn't work.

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

**Not tried yet:** any of the supported games, a real Steam Deck or Steam Machine with its
touchscreen and controller, Steam Input, Steam itself (also as a Flatpak), waking from sleep,
and NVIDIA, AMD and Intel graphics. If you have one of them, an
[issue](https://github.com/HYPExMon5ter/game-maps/issues/new/choose) saying what works is a
big help.

## The game

The game has to run through Proton or Wine: the part of Game Maps that goes into the game is
a Windows program, like the game. Most supported games only have a Windows version.

### Switching Valheim or Stranded Deep to Proton

These two also have a Linux version. When it's running, the Game Maps window says so and has
a button to the right place in Steam:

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

### What Game Maps does there

**Anti-cheat** is checked as on Windows. If Game Maps can't read the game's folder, it can't
check, and doesn't connect.

Nothing is added to the game's folder. In its Proton prefix, Game Maps keeps its files in
`drive_c/ProgramData/GameMaps`.

## Desktop mode and other desktops

- The map and mini-map work over games on X11 and, on Wayland, over games that run through
  XWayland. That's how Proton runs games unless you tell it otherwise.
- With Proton's Wayland driver turned on (`PROTON_ENABLE_WAYLAND=1`), it also works on KDE
  Plasma 6. Other desktops don't tell programs where such a game is. There's no mini-map
  there, and the map opens as a fullscreen window of its own. Turn that option off, or use
  the [map window](../README.md#second-monitor).
- In a gamescope you start yourself, Game Maps has to run inside it. Use
  `gamescope -f -- ~/.local/share/com.gamemaps.overlay/with-game %command%` as the game's
  launch option, with your own options for gamescope.
- On X11, the mini-map needs a desktop that draws see-through windows. Most do; on one that
  doesn't, the Game Maps window says so.
- GNOME shows tray icons only with an extension. Start Game Maps again to bring its window
  back; **Quit** is in there.

## Game mode

Game mode shows one program at a time, so Game Maps has to start with the game, from its
launch options:

```
~/.local/share/com.gamemaps.overlay/with-game & %command%
```

The Game Maps window has this line, with a button to copy it, when you open a game's entry
there. If the game has launch options already, put the line in front of them and keep
`%command%` only once.

`with-game` is a small script that starts Game Maps in the background. Game Maps then
connects, and quits when the game does. If you opened Game Maps yourself, it stays open.

- **If you move the AppImage**, start it once from its new place. That corrects the script and
  the entry that starts Game Maps at login. The line in Steam stays the same.
- **If Game Maps is gone**, the game still starts, just without it.
- **With Steam from Flatpak**, the game can't start Game Maps, because Flatpak keeps Steam
  from seeing the script. The game does start. On a desktop, open Game Maps yourself.

- **Opening the map:** hold both sticks in for a moment. The same closes it. To use another
  button, give it the **M** key in the game's controller layout.
- **Using the map:** with the [controller](../README.md#controller), the touchscreen, or a
  mouse. The bottom of the map shows what each button does. While the map is open, the game
  doesn't get the controller. If the game's layout turns a stick or button into a mouse or
  keys, the map gets the mouse or the keys.
- **Typing:** choose a text field with **A** or touch it, and a keyboard appears. It has the
  letters of Game Maps' language: English, Spanish, Portuguese or Russian. Chinese has only
  Latin letters here. To type Chinese, use a real keyboard or Desktop mode.
- **On a television:** text and controls are larger, for reading from a sofa. If they're
  still too small or too large, change the interface size in the settings.
- **Docking a Steam Deck:** the map changes its size with the screen. If the game keeps its
  resolution, that happens the next time you open the map.
- **Steam's menus:** opening one closes the map and hides the mini-map while it's open.
- **The performance overlay:** older versions of SteamOS can show either that or the
  mini-map.

Change settings in Desktop mode, or with the gear on the map. Choosing a new key for
something needs a keyboard.

## Help

**Where's the log?** In `~/.local/share/com.gamemaps.overlay/logs`. Settings → Advanced →
**Report a problem** puts it in a report, with the log from inside the game.

**The window stays empty or white.** Start Game Maps with
`WEBKIT_DISABLE_DMABUF_RENDERER=1` in front. Some graphics drivers, mostly NVIDIA's, have
trouble with how WebKitGTK draws.

**It says the game can't be reached.** Check that Game Maps and Steam run as the same user,
then start the game again. If it keeps happening, report it and say which Proton version the
game uses.
