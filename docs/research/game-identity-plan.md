# Game identity, add-on management, game detection and The Long Dark's DLCs

Plan for the work after 0.15.0 (2026-12-20). The integration branch is `t3/game-identity`, and each part
below gets its own branch made from it. Parts merge back into the integration branch; nothing goes to
master, is pushed, published or released until the whole is checked and the user agrees.

Where it comes from: the user's request of 2026-12-20, and feedback from XAHTEP, TLD-Companion's
author, on Discord:

- The Long Dark's 2D map is low resolution: bring it up to Grounded 2's level or higher.
- The Long Dark's 3D has terrain elevation rendering problems.
- Each game should have its own look while the experience stays consistent across games.
- Markers should be in each game's own visual style.
- The add-on system's strength is that it's modular: nothing downloads until you need it. How add-ons
  are presented and reached can improve.
- Survival mode only: story mode isn't worth the time.

## User decisions (2026-12-20)

- **DLCs**: add the survival DLCs, Tales from the Far Territory (`tld_dlc/TFTFT`) and Iron Road
  (`tld_dlc/IronRoad`), to The Long Dark's island map, 3D, pins, guide and console. Skip Wintermute
  and Episode 5 (story mode, separate builds).
- **Themes**: a full skin for each of the 8 games: colours, fonts and text hierarchy, panel textures
  and ornaments, backgrounds from game art, and marker frames in the game's style. The layout stays
  the same in every game.
- **Markers**: per-game marker sets built from each game's own icons now. The Long Dark's set is
  structured so XAHTEP's designs can replace it later with no code change, following a written spec.
- **Game detection** (Steam, Epic, Xbox and custom folders, several allowed): on by default for
  everyone, existing users included. Show one note the first time, and a **Show all games** switch in
  Settings. Hiding games keeps working. No live/non-live distinction (every map is live).
- Add-ons: install every add-on of a game at once, and turn all of them on or off at once (when any
  are installed). Easy to find and manage from the launcher, with a per-game add-ons button (a puzzle
  or similar), and from the map's settings.
- Launcher: a section for hidden games, a layout that fits every screen size, and a sensible minimum
  and maximum window size. General UI and UX polish.
- The map must look sharp both zoomed in and zoomed out.

## Rules for every part

- Same stack: Tauri v2, React, Vite, Tailwind, MapLibre, three.js, and the Rust agent. Fast and light:
  nothing a user hasn't turned on may load. Measure anything that could cost frame time or memory.
- Make file edits with the Edit and Write tools only. Commit messages are written as a senior developer
  would write them. Never credit an AI anywhere. Don't push.
- The user's own Game Maps install and its data (`%APPDATA%\com.gamemaps.overlay`,
  `%LOCALAPPDATA%\com.gamemaps.overlay`) are never touched. Test the real app as `com.gamemaps.livetest`.
- Games and saves:
  - Only the part that owns a game may start it.
  - Back up the saves first, use only a throwaway game, then restore and hash-check.
  - The Long Dark's saves are in `%LOCALAPPDATA%\Hinterland\TheLongDark` and `TheLongDarkNoSync`.
  - In TLD's Survival menu, **Resume** sits right under **New** and loads the user's save: press Enter
    on New, don't click near it.
- Game assets (icons, art) are extracted from the user's installed games, as Grounded 2's and TLD's
  item icons already are. Heavy art goes in map packs (per game, downloaded on use), not in the app
  bundle. Fonts must have a licence that allows redistribution (OFL and similar). TLD-Companion's
  assets are allowed, because the user has permission.
- Regenerated map data goes to `C:\Users\blake\.t3\refs\<part>-out\`, never into the main checkout.
- Before reporting, run every check that applies:
  - In `apps/overlay`: tsc, vitest and lint.
  - `cargo clippy --workspace --all-targets -- -D warnings`. The overlay crate needs the agent crate,
    `game-maps-agent`, built in release mode first.
  - `cargo test`.
  - The Python tests in `tools/pins` and `tools/mapgen`. Use the venv
    `C:\Users\blake\.t3\projects\game-maps-maps\.venv\Scripts\python.exe -I -m unittest discover -s <dir>`.
- Docs (`docs/`, a VitePress site) are updated for anything a user sees. Pictures of the old look are
  replaced or removed.
- A pack whose format or categories need a new app is only published after that app is released.

## Parts

| Branch | Owns | Scope |
|---|---|---|
| `t3/tld-dlc` | The Long Dark game (only part that may start it) | Far Territory + Iron Road regions in the island layout, tiles, 3D, pins, interiors, guide data, console items |
| `t3/tld-render` | TLD map rendering code | 2D resolution ≥ Grounded 2, sharp at every zoom; 3D terrain elevation and other fidelity fixes; no game launch |
| `t3/game-themes` | `apps/overlay/src/lib/theme`, styles, shell components' look | Per-game skins for launcher and map shell, all 8 games |
| `t3/game-markers` | `games/*/game.json` icons, `games/*/icons`, marker drawing | Per-game marker sets from game icons, per-game player marker, XAHTEP spec |
| `t3/launcher-addons` | `apps/overlay/src/launcher`, `addons` management UI, settings rows for add-ons | Add-on install/toggle all, discoverability, hidden games section, responsive launcher, window min/max |
| `t3/game-detection` | `src-tauri` detection code, detection settings | Steam/Epic/Xbox/custom folders, installed-only default, Show all games |

Overlaps to handle at merge time:

- **Themes and launcher-addons** both touch launcher components. Themes works through theme tokens,
  CSS custom properties and a theme provider. Launcher-addons owns component structure and behaviour.
- **Markers and themes** split marker drawing. Themes owns the frame style per game (shape, outline,
  shadow). Markers owns the icon inside the frame and the player marker art.
- **TLD DLC and TLD render** split The Long Dark's map code. `t3/tld-dlc` owns region, layout and
  extraction data. `t3/tld-render` owns tile rendering and 3D terrain. Whoever changes a shared file
  keeps the change small and explains it in its report.
- **Detection and launcher-addons** split the launcher. Detection exposes which games are installed
  through the backend, plus a pure filter in `launcher/view.ts`. Launcher-addons lays out the
  launcher's sections.

After all parts are merged, the order is:

1. One in-game check of The Long Dark: 3D against the game, the DLC regions, and teleport.
2. Pictures for the docs.
3. A full check.
4. Show the user, and ask before releasing as 0.16.0.
5. Publish the packs.

## Notes from `t3/tld-dlc`

- The Long Dark's pack now has 160 scenes: 12 DLC regions (Tales from the Far Territory's five,
  Iron Road's Port Remnant and six track sections) and 29 DLC interiors. Great Bear's scenes keep
  their offsets, rotations and regions, so an older agent still places them right, but it doesn't
  know the DLC scenes: the pack needs the new agent (its built-in atlas) and app.
- The map's square grows from 16,384 m to 32,768 m a side: the island's tiles go to zoom 10 and the
  floor plans' to 13, and the 3D height map doubles to keep about 4 m a sample. Base region outlines
  move by a cell or so once (the territory grid now sits on whole cells); after that only outlines
  near new land change.
- Shared files touched, kept small: `tools/mapgen/tld.py` (`Canvas.blank` and `write_3d` size the
  height map by `DEM_MPP`; the creature list gains the cougar and ptarmigan) and
  `tools/mapgen/portraits.py` (`as_modelled`, for meshes whose bones the game makes).
- No new pin categories, so the pack needs no new app for its categories; it does for the scenes.
