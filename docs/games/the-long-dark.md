# The Long Dark

Unity 6000.0, **IL2CPP** (metadata v31, `GameAssembly.dll`), Steam app 305620. No
anti-cheat, single player only. The game is `tld.exe`. Tested on Direct3D 11, in Survival.

The provider is `crates/agent/src/provider/the_long_dark.rs`, the map pack comes from
`tools/mapgen/tld.py` and the pins from `tools/pins/tld.py`.

## One map of many scenes

The game loads one scene at a time: a region, a transition zone between two regions
(Ravine, Winding River...), or a building, cave or mine. Each has coordinates of its own,
and an interior's have nothing to do with where its door is.

The map pack puts them all on one plane. `tools/mapgen/tld_atlas.py` lays the 17 regions out
roughly where the game's world map has them, each with its interiors in a band below it,
and writes `games/the-long-dark/atlas.json`: where each scene went, turned and moved. The
agent has that file built in (`provider/the_long_dark/atlas.rs`) and reports every position
on the plane, through the engine's `MapFrame`; `tools/pins/tld.py` places pins the same way.
`game.json`'s `maps[].areas` are the rectangles, and an interior names its region as
`parent`: the app's area list, the region breadcrumb and the map following the player into a
building all come from that.

A scene and its parts (`_SANDBOX`, `_DLC`, `_WILDLIFE`...) are one scene to the atlas. A new
or moved scene after a game update stops the generator: `--new-layout` lays the map out
anew, and the agent and app then need a release with the new `atlas.json` and `game.json`.

## The map pack

Everything comes from the game's own Addressables bundles, read with UnityPy:

- A region is its own hand-drawn map (`map_bg_*` with `map_details_*` on top), placed by the
  game's transform from world to map.
- An interior has no map art, so `tools/mapgen/tld_floorplan.py` draws it from above from
  its meshes, cut at the floor the doors are on. Floors above are left out; their pins still
  show.
- `--export-world` writes what's in every scene Survival reaches (doors, map labels, beds,
  containers, gear spawns, plants, wildlife spawn regions...) in its own coordinates, with
  the English text that names it, cached in the work folder by the game's catalog version
  and `WORLD_VERSION`. Raise `WORLD_VERSION` when the export changes.
- A `LoadScene` whose component is switched off (`m_Enabled` 0) isn't a way anywhere: the
  farmhouse has one left from a prefab, which would pin an exit to Mystery Lake.
- Creature pictures are drawn from the models (`portraits.py`). Cougar and ptarmigan have
  none yet.
- A pin a few metres past the edge of its region's map (a cave mouth, firewood beside it)
  goes on the edge, so that it shows when the app shows only that region.
- The names and texts are translated with the game's own: `tools/pins/tld_messages.py`
  finds each in the game's localization and writes them for `bun run messages`. Names the
  tools put together ("Cave (Ash Canyon – Timberwolf Mountain)", "Trailer B") are put
  together from translated parts; a few words of the tools' own are in the script. What it
  can't find (category names, say) it lists, to translate by hand. Run it after the pins.

The regions of Tales from the Far Territory aren't in the pack.

## Interiors in 3D

`tools/mapgen/tld_interiors.py` puts every interior Survival reaches in the 3D pack, drawn
with the game's own models and textures: the `underground` of `3d/index.json`, one area per
scene, each with its own `3d/interiors/<scene>/` model files. The app loads an interior's
models only when it shows it. It writes nothing else of the index, so the surface's
generator can run before or after it.

- Each interior goes where `atlas.json` puts its scene, read when the script runs, so the
  player and pins land inside it. After `--new-layout`, run it again.
- Every floor is in it. The view cuts away what's more than 2.4 m above the player's feet
  (`headroom`): the farmhouse's downstairs ceiling is at 3.2 m, its upstairs floor at 3.5 m.
- Left out: what's more than 6 m past anywhere a player stands (the scenery outside the
  windows, the outside of a cave's hill), the `_Shadow` copies of furniture that only cast
  shadows, glass, decals, light shafts, and loose gear (`GEAR_...`), which the game places
  at random and the pins show.
- `underground.apart` tells the app these are places beside the land, not under it: no
  ground around them, one at a time, and **Interiors** and **Outside** instead of
  **Underground** and **Surface**.

102 interiors, 41 MB, in about 4 minutes with 4 workers. Most houses are 0.1–0.5 MB and caves
0.3–0.7 MB; the largest are the prison yard (Blackrock Prison Buildings, 5.2 MB, 1.5 million
triangles before simplifying), the Blackrock mine (2.1 MB) and the dam (1.8 MB). A frame
of one takes 0.1–0.3 ms of the processor and at most 0.7 ms of the graphics card at
1600×1000.

## Agent

Members are all looked up by name; the list is at the top of the provider. Notes:

- **Camera.** `Camera.main` is none: the game's camera isn't tagged `MainCamera`. The
  provider reads `GameManager.GetMainCamera()` instead (`Provider::camera`), and reports no
  camera while `InterfaceManager.s_IsOverlayActive` (the inventory, journal or map covers the
  world), so nothing is drawn over the game's panels.
- **Map key.** Input goes through Rewired, not `UnityEngine.Input`, so the usual input guard
  doesn't hide the map hotkey from the game. `InputManager.GetOpenMapPressed` is hooked
  instead (`focus::install_map_key_guard`, from `Provider::map_key_check`): it says no while
  the app's map hotkey is held or the app is in front.
- **Unity 6 icalls.** Injected icalls take a native pointer and are registered under their
  bare name; `unity-runtime` falls back to that name.
- **Saves.** `SaveGameSystem.m_CurrentGameId` is the playthrough (`game-<id>`), the same
  whatever slot it's saved to; the slot's name the player gave it
  (`SaveGameSlots.GetUserDefinedSlotName`) is the world's name.
- **Found.** The game's own map labels (`MapDetailManager.s_MapDetails`) with
  `m_IsDiscovered` mark pins found.
- **Wildlife.** `BaseAiManager.m_BaseAis`: the class names the animal (`AiTimberwolf`,
  `AiStagWhite`...), else `m_AiSubType`. Dead and disabled ones are left out.
- **Time and weather.** `TimeOfDay.GetDayNumber()` counts from 1; the app's day from 0.
  `Weather.GetWeatherStage()`, and `Wind.m_CurrentDirection` and `m_CurrentMPH`.

## Teleport

Within the scene the player is in, `PlayerManager.TeleportPlayer(position, rotation)`.

Into another scene, through a door or region exit of the scene the player is in
(`LoadScene`: `m_SceneToLoad`, `Activate()`), as the player would go through it: the game
saves the scene left and loads the next with its loading screen, and the player is moved to
the target once it's loaded. A door switched off (`Behaviour.enabled` false) doesn't count.
A scene no door here leads to is refused with a message: one hop at a time.

`GameManager.LoadSceneWithLoadingScreen(scene)` loads any scene, but skips what a door sets
up: where the player comes out and what's saved of the scene left. It's behind
`travel::DIRECT_SCENE_LOADS`, off.

Refused while dead, while climbing a rope and while the game is already moving the player.
Tested between Mystery Lake, the Ravine, Coastal Highway, the Abandoned Mine and Pleasant
Valley, and into and out of the Camp Office, the Pleasant Valley farmhouse and Barn B.

## The game's own map

`Panel_Map.AddMapElement` puts the player's pins on the game's map of the region they're
in, with their names. The game saves its map's elements with the game, so ours are known by
their location id (`m_LocationNameLocID`), which also says where the pin is: ones left from
another session are taken off again, and nothing else on the map is touched.

## What's inside a building

A building, cave or mine pin on a region links to the exit pin inside it (`link`). Its card
lists what's inside by category and kind, and **Show floor plan** frames the interior's area
(`lib/interiors.ts`). The interior is found from data that doesn't depend on where the atlas
puts it: the exit pin's area, which must have a `parent`, and the scene in the pins' ids
(`category:scene:slug@x,z`), so the list is every pin with the exit's scene. A landmark without
a link finds the area that has its name and its region as parent. Open caves with no scene of
their own have neither, and show no list.

## Guide add-ons

The Field guide, Crafting & cooking, Survival reference and Notes reader are add-ons (see
[Add-ons](../architecture.md#add-ons)) in `apps/overlay/src/addons/tld/`, all on the `guide`
map pack part (`games/the-long-dark/guide/`, its shape in
[the plan](../research/tld-companion-plan.md)).
Recipes may also have `name`, `image` and `group` (a furnishing's group), which the plan
doesn't list.

- `guide.ts` reads `guide.json` and the text of the app's language, falling back to English
  key by key, and `entries.ts` makes the entries (`item:`, `recipe:`, `affliction:`, `skill:`,
  `feat:`, `note:`) and searches them in both languages (MiniSearch).
- A loot pin's icon names its item: `game:item-Hatchet` is `GEAR_Hatchet`. That's how a pin
  card finds the item's entry and an entry finds its pins; a note pin finds its note the same
  way.
- The look follows TLD Companion by XAHTEP (an open journal, a terminal for favorites), with
  its fonts (Golos Text, NeverSmile, Nozhik, DejaVu Sans Mono) and paper and screen textures in
  `tld/assets/`, and their licences in `tld/assets/licenses/`, shown under About in the panel.
  Light and dark are two papers.
- In a browser, `src/dev/guide/the-long-dark/guide/` is a small made-up `guide.json` with
  English and Russian text, which the dev server serves in place of a downloaded part (see
  [Development](../development.md#in-a-browser)). Item pictures fall back to the map's icons.

## Testing

- Saves are in `%LOCALAPPDATA%\Hinterland\TheLongDark` (and `TheLongDarkNoSync`). Back the
  folder up first; a Survival game rewrites the Survival profile (`profile_survival.*`).
- Make a throwaway Pilgrim game and delete it after: Survival is permadeath, and loading
  someone's save moves it on.
- The game takes synthetic clicks and keys on the main monitor. On 3440×1440: Survival
  (368, 788), Load (278, 893), Load Game (3050, 1352); in game, Quit (273, 995) and Confirm
  (1587, 853). **I** opens the inventory, whose **Map** tab is at (1940, 86).
- The game minimizes when the dev app starts: bring it back before reading anything.
- `tools/mapgen/test_tld.py` and `tools/pins/test_tld.py` cover the generators.
