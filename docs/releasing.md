# Releasing

Maps and the app are published separately, both through GitHub Releases. Installed
apps check for both every 30 minutes and whenever a game starts.

| You changed… | Publish with | Users get it |
|---|---|---|
| Map data: tiles, icons, pins | `python -I tools/mappack/publish.py <game>` | Automatically, within 30 minutes |
| Anything else, including live features | `python -I tools/release.py` | Automatically once no game is running, or after confirming if they turned automatic updates off |

## Map updates

After regenerating a game's map data (see [Development](development.md#map-data)):

```sh
python -I tools/mappack/publish.py sons-of-the-forest
python -I tools/mappack/publish.py --all        # every game with map data
python -I tools/mappack/publish.py --all --dry-run   # build only, to check sizes
```

To publish verified output without replacing locally generated assets, point
`--source-root` at a directory containing one folder per game. For example, use
`target/verified/grounded-2/game.json` and put that game's generated files beside it.

```sh
python -I tools/mappack/publish.py --source-root target/verified grounded-2 sunkenland --dry-run
python -I tools/mappack/publish.py --source-root target/verified grounded-2 sunkenland
```

The definitions must match the checkout. Inspect the dry run first. Verify that
the fixed-world pins match the ones you intend to commit and that every icon,
photo and terrain tile referenced in the pack is present. Valheim and Stranded
Deep publish only `icons/`. Their per-world maps and player data stay on the PC.

The publisher packages the selected files, excludes `game.json`, and uploads them to the
[`maps` release](https://github.com/HYPExMon5ter/game-maps/releases/tag/maps), then
points `maps.json` there at the new pack. Packs are built reproducibly, so a game
whose data hasn't changed is skipped and nobody downloads it again. The previous pack
is kept for apps that were mid-download, and older ones are deleted.

A pack is whatever the checkout has in `games/<id>/`, and the generated part of that
(tiles, icons, previews, `3d/`) isn't in git. A checkout with older generated data, or without a
game's `3d/`, publishes exactly that: an older map, or a game without its 3D view. Use
`--all` only where every game's data is current; otherwise name the games, and look at
what `--dry-run` builds first (it says how many files and megabytes go into each pack and
each optional part).

Each pack records the Steam build it was made from, read from the installed game, and its
pin counts. Before anything is uploaded, the pack is checked, and any of these stops it:

- a category lost more than 30% of its pins, which usually means an update broke a
  generator,
- the published pack has a part this one doesn't (a folder such as `nav/` or `tiles/caves`,
  a zoom level, or an optional part such as `3d/`): the checkout's data is incomplete,
- its pins use a category, or its biomes an id or name, that the latest app release's
  `game.json` doesn't have. Players would get pins they can't hide: release the app first,
  then the map.

Check what it says, or use `--force` if the change is real. `--dry-run` runs the same
checks.

To see which maps a game update has left behind:

```sh
python -I tools/mappack/outdated.py
```

## Updating maps automatically

`tools/mappack/regenerate.py` can rebuild Sunkenland, Enshrouded, Subnautica 2 and The Long Dark,
plus the icon packs for Valheim and Stranded Deep, from the installed games. Run on a
schedule, it looks for games whose installed Steam build differs from their published
map's, and for each:

1. regenerates its map data from nothing in `target/regenerate/<game>/out` (never in
   `games/<game>/`, whose generated data depends on the checkout). For Subnautica 2 it first
   takes the type mappings from the game: it starts it from Steam, loads a development build
   of the agent at the main menu, and closes it again (no save is loaded),
2. publishes it with `publish.py` and its checks. A map the update didn't change goes out
   again under a new version, so installed apps record the new build and stop warning
   players that the map is out of date,
3. when `pins.json` changed, opens a pull request with it, so `master` catches up.

Whatever fails publishes nothing. You get a Windows notification, and the details are in
`target/regenerate/regenerate.log` (each game's generator output in
`target/regenerate/<game>/generate.log`). A game that failed isn't tried again for the same
build until there's a new commit on `master`. Fix the generator, merge, and the next run
picks it up; or run it by hand:

```sh
.venv/Scripts/python -I tools/mappack/regenerate.py subnautica-2 --dry-run   # regenerate and check, upload nothing
.venv/Scripts/python -I tools/mappack/regenerate.py subnautica-2             # and publish
```

A named game is regenerated even if it's up to date. For Subnautica 2, `--mappings <file>`
reads the game with mappings you have instead of taking them from the game, for when the
agent can't load into a new build. Mappings from the build before may read it, but whatever
they can't read is left out without an error, so compare the dry run's pins with the
published ones first.

Sons of the Forest and Grounded 2 need an in-game export for their pins (see
[Development](development.md#map-data)), so the job only tells you when they're out of date.
Neither can be done without a person yet:

- Their pins aren't all in the game's files: Grounded 2 makes its items, resources and
  creatures when a world starts, and Sons of the Forest's scenes hold most of its pickups
  but not what containers spawn, with item ids in fields that player builds give no layout
  for (see [Grounded 2](games/grounded-2.md#pins) and
  [Sons of the Forest](games/sons-of-the-forest.md#pins-and-points-of-interest)).
- Starting a new game for the export can't be scripted reliably: Sons of the Forest's menus
  took synthetic clicks one day and ignored clicks and keys on later ones, and Grounded 2's
  are clicked by screen position, which a menu or window change breaks, and every run would
  leave a new world in the player's cloud saves. Having the agent start a game instead would
  add a command to it that any program on the PC could send.

It runs nothing while one of the games is running, and needs the same tools as making maps
by hand: the map tools' virtual environment, Rust, the .NET 10 SDK, and the GitHub CLI logged
in. Its type mappings need Game Maps not to load its own agent into the game first: close
the app while the job runs, or set Subnautica 2 to connect manually.

### Setting it up

Give it a checkout of its own, which it moves to `origin/master` before every run (so fixes
merged there are what runs next), with the map tools' virtual environment. From your
checkout:

```powershell
git worktree add --detach ..\game-maps-maps origin/master
cd ..\game-maps-maps
python -m venv .venv
.venv\Scripts\pip install -r tools/mapgen/requirements.txt
```

Then register the scheduled task (PowerShell). It runs every hour once the computer has been
idle for 10 minutes, as you, while you're logged in: the maps are drawn on the GPU, and the
notifications need your desktop.

```powershell
$dir = (Resolve-Path .).Path   # the job's checkout
Register-ScheduledTask -TaskName "Game Maps map updates" `
  -Action (New-ScheduledTaskAction -Execute "$dir\.venv\Scripts\pythonw.exe" -Argument "-I tools\mappack\regenerate.py --update" -WorkingDirectory $dir) `
  -Trigger (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Hours 1)) `
  -Settings (New-ScheduledTaskSettingsSet -RunOnlyIfIdle -IdleDuration 00:10:00 -IdleWaitTimeout 01:00:00 -DontStopOnIdleEnd -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 4) -MultipleInstances IgnoreNew)
```

`Unregister-ScheduledTask -TaskName "Game Maps map updates"` removes it. Steam has to keep
the games updated for the job to see an update: set them to "Always keep this game updated".

`maps` is a pre-release on purpose. It must never become the "latest" release,
because that's where the app looks for its own updates.

## App updates

Merge your changes into `master`, then:

```sh
python -I tools/release.py                        # 0.1.0 -> 0.1.1
python -I tools/release.py minor "What changed"   # 0.1.0 -> 0.2.0
python -I tools/release.py 1.0.0 "What changed"   # an exact version
```

You can also go to **Actions → Release → Run workflow** on GitHub. The notes appear in
the release and in the app's update prompt.

The [Release workflow](https://github.com/HYPExMon5ter/game-maps/blob/master/.github/workflows/release.yml) then:

1. runs the [CI checks](https://github.com/HYPExMon5ter/game-maps/blob/master/.github/workflows/ci.yml) and, at the same time, sets the
   version (`tools/version.py`) and builds and signs the Windows installer into a draft
   release with `latest.json`, which the app's updater reads,
2. adds the Linux AppImage to the same draft and to its `latest.json` (see
   [The Linux build](#the-linux-build)),
3. once all of it succeeds, commits the version to `master`, tags it, and publishes the
   release as the latest. If anything but the Linux part fails, the draft is deleted and
   nothing is published.

It takes about 20 minutes. The workflow only runs on `master`, and two releases never
run at once.

### The Linux build

Linux gets one file, an AppImage for x86_64. It needs no installation, so it also works on
SteamOS, whose system folders are read-only, and it can replace itself with an update
without a password. A `.deb` or `.rpm` can't: each update would ask for one.

- It brings the agent and `game-maps-helper.exe`, both Windows programs, built by the
  release's Windows job. The agent is the very file that goes into the Windows installer.
- It also brings its own WebKitGTK, GTK and most libraries they need, from the system it's
  built on. The graphics driver (Mesa) and glibc are the player's, and glibc has to be as new
  as the build system's. That's why it's built on Ubuntu 24.04 and not on a newer one: it
  needs glibc 2.39, so SteamOS 3.6, Fedora 40, Debian 13, or newer. Ubuntu 22.04 would reach
  older systems, but has had no new WebKitGTK since January 2026.
- The Linux job starts after the Windows one. Both change the draft's `latest.json`, and two
  at once would lose an entry.

Linux is a beta and doesn't hold up Windows. If its
[checks](https://github.com/HYPExMon5ter/game-maps/blob/master/.github/workflows/ci-linux.yml) or its build fail, or it takes more than an hour,
the release is published without it: whatever it left in the draft is taken out, and
`latest.json` goes back to what the Windows build wrote. The run shows as failed and has a
warning, so look at it after every release. Players on Linux keep the version they have, and
get the next one that has a Linux build. To give them this one, fix the problem and release a
patch version.

Updating replaces the file the player downloaded and keeps its name, so the version in the
name can be older than the app.

## The documentation site

The guide at [hypexmon5ter.github.io/game-maps](https://hypexmon5ter.github.io/game-maps/) is
built from `docs/` with [VitePress](https://vitepress.dev) and published by the
[Docs workflow](https://github.com/HYPExMon5ter/game-maps/blob/master/.github/workflows/docs.yml)
whenever a change to `docs/` reaches `master`, or by hand from **Actions → Docs → Run
workflow**. The Markdown stays readable on GitHub: links go to `.md` files and pictures sit in
`docs/images/`, the site also serving those at its top at a fixed address
(`/game-maps/images/…`) for release notes. Drafts of the release notes are kept in `docs/releases/`, which the site leaves
out. Release notes link to the guide's pages (`https://hypexmon5ter.github.io/game-maps/map`,
without `.md`) rather than to the Markdown here, and load their pictures from the site.

To see it while writing:

```sh
cd docs
bun install
bun run dev       # http://localhost:5173/game-maps/
bun run build     # what the workflow builds, into docs/.vitepress/dist
```

**Once, before the first publish:** in the repository's **Settings → Pages**, set **Source**
under **Build and deployment** to **GitHub Actions**. Until then the workflow's deploy step fails.

## Signing key

Installed apps only accept updates signed with this project's updater key. Its
public half is in `apps/overlay/src-tauri/tauri.conf.json`. The private key and
its password are stored as the repository secrets `TAURI_SIGNING_PRIVATE_KEY` and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and in `~/.tauri/` on the machine that created
them.

**Keep a backup of `~/.tauri/game-maps.key` and its password.** If they're lost,
existing installs can't receive updates and everyone has to reinstall from the
releases page.

To set the secrets again (PowerShell):

```powershell
gh secret set TAURI_SIGNING_PRIVATE_KEY --body (Get-Content ~/.tauri/game-maps.key -Raw).Trim()
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --body (Get-Content ~/.tauri/game-maps.key.password -Raw).Trim()
```

## Building an installer locally

With the two variables above set in your environment:

```sh
cd apps/overlay
bun run app:build    # output: target/release/bundle/nsis/, on Linux bundle/appimage/
```

On Linux, build the Windows files first (see
[Development](development.md#on-linux)).

To try a build on your own machine, skip the update files and you don't need the key:

```sh
bun run tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'
```

Unlike development builds, these send usage counts if you choose Share, so they show up
in PostHog alongside real players.
