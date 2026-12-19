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
- A cave's floors are in `floors.bin` (the area's `floors`): the lowest floor every metre,
  from what faces up. Over a passage the view cuts away what's more than the headroom above
  that floor rather than above the player, so the rock over every passage goes, whichever
  way the cave climbs or drops, and the rock beside it stays. Standing on a passage over
  another, the cut is level again, over the player.
- Left out: what's more than 6 m past anywhere a player stands (the scenery outside the
  windows, the outside of a cave's hill), the `_Shadow` copies of furniture that only cast
  shadows, glass, decals, light shafts, and loose gear (`GEAR_...`), which the game places
  at random and the pins show. Also the `GLB_Glow...` cards that fake the light coming in at
  windows and cave mouths (they were the dome over The Riken), and in a building the
  terrain, cliffs and trees outside (`TRN_...`).
- `underground.apart` tells the app these are places beside the land, not under it: no
  ground around them, one at a time, and **Interiors** and **Outside** instead of
  **Underground** and **Surface**.

### Colours

What the game's shaders read, checked material by material in the farmhouse, the dam, the
mines and the ice caves:

- Most things use `TLD_StandardDiffuse` or `TLD_StandardComplexProp`: the colour is
  `_MainTex` times `_Color`, which is what's drawn. Their `_DetailOverlay` is the same
  screen-noise texture everywhere (`FX_ScreenNoiseForMaterial`), grain rather than detail,
  and `_UseVertexColour` is 0 in every interior looked at, so neither is used.
- Every texture that shows has its larger, 256-pixel picture (`CLOSEST`): the view gets
  close to the walls, and the 128-pixel ones were blurred there.
- The ice caves' fungus (`IceCaveFungus...`, see-through in the game) is drawn where it's
  at least 30% solid, and glows: its turquoise shows whatever the light (`glow` of the
  material). The ice rock (`TLD_IceGlow`) is dark navy in its texture and in the game; its
  shine is specular, which isn't drawn.
- Falling water is cut out where the game's `_AlphaCut` says.
- The dam's teal walls are right: its walls are painted that colour in the game.
- Mines and caves are dark grey rock with red-brown timber, as in the game. The game lights
  interiors with a strong colour grade (orange by day, blue at night), which the view
  leaves out: it shows the textures' own colours, lit evenly. Lightmaps aren't used: most
  of an interior's models have none.

To compare with the game: the farmhouse's kitchen and stairs, the dam's turbine hall, the
Blackrock mine's timbered tunnels, Ice Cave A's fungus walls, and The Riken's deck.

102 interiors, 56 MB, in about 6 minutes with 4 workers: 21 MB of it the larger textures and
1.4 MB the caves' floors. Most houses are 0.2–0.8 MB and caves 0.4–0.9 MB; the largest are
the prison yard (Blackrock Prison Buildings, 5.3 MB, 1.5 million triangles before
simplifying), the Blackrock mine (2.5 MB) and the dam (2.1 MB). One loads in 0.25–0.75 s
and a frame of one takes 0.1–0.2 ms of the processor and 0.03–0.25 ms of the graphics card,
at 1920×1080 and 3440×1440 alike.

## The guide data

The add-ons (Field guide, Crafting & cooking, Survival reference, Notes reader, Console)
read the pack part `guide` (`games/the-long-dark/guide/`, gitignored), made from the game's
files by `tools/mapgen/tld_guide.py`:

```
python -I tools/mapgen/tld_guide.py --game "D:\SteamLibrary\steamapps\common\TheLongDark"
```

- `tools/mapgen/tld_guide_read.py` reads the raw data (every gear prefab and its components,
  the blueprints, skills, feats, afflictions and the condition systems), with PPtrs turned
  into names and the game's fixed-point numbers left as they are. Reading all the gear takes
  about five minutes, so the result is kept as `build/<catalog version>/guide-raw.json`.
  Raise `RAW_VERSION` when what it reads changes.
- The names of the game's enums (inventory categories, difficulties, skills, crafting
  stations, affliction types...) come from its IL2CPP metadata
  (`tools/mapgen/il2cpp_metadata.py`), so a renumbered enum doesn't go unnoticed.
- Every text is the game's own localization key; `text/<lang>.json` has it in each of the
  app's languages. A text with numbers in it (`{cal-bonus} Calories from any cooked food`)
  is filled in from the same component the game reads, under a key of its own
  (`<key>#<what>`). The few words the game has no text for are `guide.*` keys, translated in
  the script (`OURS`). The script lists any placeholder it couldn't fill.
- Pictures are the game's: inventory art (512 px, cut down to 256), the HD UI atlas for
  skill and affliction icons (128 px), the skills' large art, the feats' badges and the
  furnishing's inventory art, all as webp. A picture the same as another's (every book's
  cover) is written once, and the entries share its path.
- An item's picture is the icon its data points at (`m_IconData`, read through the item's
  data, since some icon data has no path of its own: cured gut's), else the art named after
  the item, else the art named after its name's key (`GAMEPLAY_Ep4GoldNugget` is the gold
  nugget's, `GAMEPLAY_ElevatorCrank` the crank's). A variant with none shows its card's. The
  only entries with no picture are the two train levers, which TLD-Companion has none of
  either; nothing in the guide is TLD-Companion's art. The script lists what has no picture.

What's in it:

- **items**: every gear item a Survival game can have. An item is left out when every
  Survival difficulty (Pilgrim, Voyageur, Stalker, Interloper, Misery) switches it off, when
  it's story only, a dummy (marked as one, or named as one: `GEAR_CookingPotDummy`), or has
  no name in the game's text. `GEAR_CattailPlant` is left out too (`WRONG_NAMES`): it
  carries the Technical Backpack's name and description keys, nothing makes it and no pin is
  of it (a cattail gives Cat Tail Stalk and Cat Tail Head).
  `notIn` lists the difficulties that leave it out (most tools aren't in Interloper or
  Misery), by the ids in `difficulties`, which carry the game's names for them. Notes are
  `notes`, not items. Items the game names the same are one card: the first by id has
  `variants`, the others `variantOf`.
- `category` is the inventory filter (`food`, `clothing`, `material`, `tool`, `firstaid`,
  `firestarting`, `other`); `subcategory` is where clothing is worn, and for the rest the
  folder the game keeps the prefab in, where at least three items share it.
- `stats` are `{id, label, value, unit}`; a stat with no value is a yes (it stops bleeding).
  Units: `kg`, `cal`, `cal/kg`, `%`, `%/day`, `%/h`, `C` (degrees), `min`, `h`, `s`, `L`,
  `L/h`, `hp`, `x` (a multiplier). A fish's `weightKg` is `[min, max]`.
- `harvest`, `repair` and `becomes` (what an item cures into, and how many days) say what
  else can be done with it; `skill` is the skill a book trains.
- `pinNames` are the names of the item's pins in `pins.json`, matched as
  `tools/pins/tld.py` names their pictures (`item-<prefab without GEAR_ and its number>`).
  Loot and plant pins the map has no picture for (books, spray paint, cured hides, lichen)
  carry only the item's English name: they go to the one card with that name, and the script
  lists a name no card or several cards have.
- **recipes**: `craft` (the blueprints), `furnish` (the furnishing blueprints, whose
  `output` is a `decoration`, listed in `decorations`) and `cook` (from the food's `Cookable`:
  what it becomes on a fire, `readyMinutes` before it burns). `tools` are alternatives: any
  one does. `station` is one of `stations`. `requires` can hold `light`, `litFire`, `unlock`
  (locked in Survival until found) and `skill`. A powder or liquid input is the item that
  holds it with `kg` or `liters` instead of `count`.
- **skills** with their levels' points, benefits and descriptions; **afflictions** with
  `kind` (`affliction`, `risk`, `beneficial`), causes, treatment, `remedies` and
  `alternateRemedies`, and a few `stats` (how long it lasts, rest needed, condition lost);
  **feats** with `requirement` and `benefit`; **notes** with their full text.

Tales from the Far Territory isn't installed here, so the guide has none of its items,
recipes (the cooking pot's dishes) or notes; the script says so if it finds it. Its gear
prefabs are in the base game's bundles but their data isn't, so they drop out on their own.
The Shotgun skill is in the game's data but has no icon in its art yet, so it's left out.

`tools/mapgen/tld_guide_check.py` compares
[TLD-Companion](https://github.com/XAHTEP-BNA/TLD-Companion)'s data with the game's and
writes `docs/research/tld-guide-check.md`, including which of its console commands are still
in the game's code. Run it after the guide.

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
map pack part (`games/the-long-dark/guide/`, as [The guide data](#the-guide-data) describes
it).

- `guide.ts` reads `guide.json` and the text of the app's language, falling back to English
  key by key, and indexes it both ways (what an item is made from and used in, what it's
  harvested from, repairs, cures from and treats, which books and recipes train a skill).
  `entries.ts` makes the entries (`item:`, `recipe:`, `affliction:`, `skill:`, `feat:`,
  `note:`) and searches them in both languages (MiniSearch). `format.ts` writes numbers,
  units, ranges and lists the way the language does (`Intl`).
- A loot pin's icon names its item: `game:item-Hatchet` is `GEAR_Hatchet`. That's how a pin
  card finds the item's entry and an entry finds its pins; a note pin finds its note the same
  way. Pins the map has no picture for (the app gives them a symbol, `builtin:book`) go by
  their name, through the items' `pinNames`, where one card has that name.
- Notes with the same title and text (the two train levers) are one entry with both items'
  pins. In the list, notes that share a title are told apart by their opening words.
- Variants are named alike in the game, so an item's page offers only those that look
  different, by their pictures (the insulated flask's colours).
- Where the game has no text (four afflictions have no description, most have no cause, the
  furnishings have no description) the page says so or leaves the part out; nothing is made
  up. The train levers' note has no picture in the game and shows a plain box.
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
