# The Long Dark

Unity 6000.0, **IL2CPP** (metadata v31, `GameAssembly.dll`), Steam app 305620. No
anti-cheat, single player only. The game is `tld.exe`. Tested on Direct3D 11, in Survival.

The provider is `crates/agent/src/provider/the_long_dark.rs`, the map pack comes from
`tools/mapgen/tld.py` and the pins from `tools/pins/tld.py`.

## One map of many scenes

The game loads one scene at a time: a region, a transition zone between two regions
(Ravine, Winding River...), or a building, cave or mine. Each has coordinates of its own,
and an interior's have nothing to do with where its door is.

The map pack puts them all on one plane, as one island. `tools/mapgen/tld_island.py` turns
and moves each of the 17 regions and transition zones so its exits meet the places they lead
to, and writes `games/the-long-dark/atlas.json`: where each scene went, turned and moved,
and for each region the outline of its part of the island. Interiors lie in rows below the
island. The agent has that file built in (`provider/the_long_dark/atlas.rs`) and reports
every position on the plane, through the engine's `MapFrame`; `tools/pins/tld.py` places
pins the same way. `game.json`'s `maps[].areas` are the regions (with their outlines) and
the interiors, and an interior names its region as `parent`: the app's area list, the
region breadcrumb and the map following the player into a building all come from that.

A scene and its parts (`_SANDBOX`, `_DLC`, `_WILDLIFE`...) are one scene to the atlas. A new
or moved scene after a game update stops the generator: `--new-layout` lays the map out
anew, and the agent and app then need a release with the new `atlas.json` and `game.json`.

### The layout

The game's regions don't fit together exactly: each was built on its own, and an exit and
where it lets the player out in the next region are often a hundred metres or more from
where the two regions' ground would meet. The layout is a least-squares fit
(`tld_island.solve`, scipy) of each region's turn and position:

- each exit lands on the spot it lets the player out at (`LoadScene` with its arrival point);
- two regions joined through a cave, mine or the dam are about as far apart as the way
  through it is long;
- one region's playable land keeps 80 m clear of another's, except by the exits between
  them. A region's playable land is where the game has things in it (plants, gear,
  containers, wildlife areas, map labels...): its terrain goes on well past that;
- weakly, the game's own world map: each region's place on it and the turn of its map.

Exits meet within about 90 m. Two pairs overlap a little where the game has them on top of
each other: Ash Canyon and Timberwolf Mountain, Mystery Lake and Mountain Town. Where two
regions' ground overlaps, the island is split between them by whose playable land is nearer
(`tld_island.territories`), and nothing shows further than 450 m past a region's land. The
regions' heights are the game's: where two meet, the ground can step.

The game's navigation mesh was tried as the playable land: it covers the out-of-bounds
mountains too, so it says nothing about where a player can go.
## The map pack

Everything comes from the game's own Addressables bundles, read with UnityPy:

- A region is drawn from above from its own scene (`tools/mapgen/tld_surface.py`, on the
  GPU with `topdown.py`): its terrain, painted with its ground textures as its splat maps
  blend them (each at its own tile size), and every mesh on it with its own texture and
  colour. The colours are what the game's shaders make of them, read from the materials'
  properties: `_MainTex` times `_Color`; the trees' `_LayoutTex`, which says where
  `_LeafColor` tints the texture rather than `_BarkColor`; the cars' `_TintMask` with
  `_TintColorR`, `G` and `B`; the snowy rocks' `Custom/SnowShader01_WithTex`, whose
  faces turn to `_SnowTex` where they face `_SnowDirection` by more than `_Snow` says; and
  the open sea's `TLD_WaterOcean`, whose colour is its `_Oceanwater` texture. The
  shaders' fine detail overlays and lighting boosts are left out: from above they're a faint
  grain at most. What's see-through or cut out is told by the shader's name, as the game's
  own shaders don't say it the way Unity's do.
- Each region is drawn in its own coordinates at twice the map's sharpness, lit as from the
  atlas's north-west whichever way it's turned, then turned onto the island and shrunk.
  Ground past where a player can go fades to grey, and the island's edge into the
  background.
- An interior has no map art, so `tools/mapgen/tld_floorplan.py` draws it from above from
  its meshes, cut at the floor the doors are on, lit as the island is. Floors above are left
  out; their pins still show.
- `--export-world` writes what's in every scene Survival reaches (doors, map labels, beds,
  containers, gear spawns, plants, wildlife spawn regions...) in its own coordinates, with
  the English text that names it, cached in the work folder by the game's catalog version
  and `WORLD_VERSION`. Raise `WORLD_VERSION` when the export changes.
- A `LoadScene` whose component is switched off (`m_Enabled` 0) isn't a way anywhere: the
  farmhouse has one left from a prefab, which would pin an exit to Mystery Lake.
- Creature pictures are drawn from the models (`portraits.py`). Cougar and ptarmigan have
  none yet.
- A pin a few metres past the edge of its region's part of the island (a cave mouth,
  firewood beside it) goes just inside it, so that it's in its region there too.
- The 3D view has the island's ground (its heights and the bare ground's picture), the
  heights of what stands on it and the models of what's bigger than 2 m, with their own
  textures. Caves and mines in 3D are a part of their own (`underground` in `3d/index.json`),
  written separately: the map step leaves it as it is.
- The names and texts are translated with the game's own: `tools/pins/tld_messages.py`
  finds each in the game's localization and writes them for `bun run messages`. Names the
  tools put together ("Cave (Ash Canyon – Timberwolf Mountain)", "Trailer B") are put
  together from translated parts; a few words of the tools' own are in the script. What it
  can't find (category names, say) it lists, to translate by hand. Run it after the pins.

The regions of Tales from the Far Territory aren't in the pack: the install the pack was made
from doesn't have them.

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
