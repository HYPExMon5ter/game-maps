# Add-ons, and The Long Dark as one island (work plan, 2026-12-19)

The plan for the work on branch `t3/tld-companion`. It is the contract between the people
working on it at the same time: change it only by adding, and say so in your report.

The user's decisions:

- An **add-on system for every game**. Add-ons are built into the app, off until the player
  turns them on, per game. For now only The Long Dark gets add-ons. Others come later.
- The Long Dark add-ons: **Field guide** (items), **Crafting & cooking** (crafting, cooking
  and safehouse furnishing recipes), **Survival reference** (afflictions and treatments,
  skills and their levels, feats), **Notes reader** (the full text of notes and journals), and
  a **Console** that does things in the game directly through our agent (spawn items, set
  skills and similar), with no mod needed.
- The model and the look come from XAHTEP's TLD-Companion
  (<https://github.com/XAHTEP-BNA/TLD-Companion>, a copy is in `C:\Users\blake\.t3\refs\TLD-Companion`).
  The user has permission to use its assets: use them where they fit (paper textures, journal
  and terminal looks, fonts, icons, pictures) rather than drawing new ones, and improve them
  where needed. **Data taken from it must be checked against the game's own files**: valid,
  current, nothing missing. The game's files are the source of truth, as for every game
  here. TLD-Companion ships only a built bundle (`docs/app.js`, `docs/assets/`, `docs/furnishing*/`).
  Its fonts come with their licences in `docs/licenses/`: ship those notices with anything
  that uses them.
- The Long Dark's map becomes **one continuous island** you can zoom out on, **drawn from the
  game's 3D scenes** like the other games' maps (a flat picture of what the game looks like
  from above), not the game's hand-drawn region maps. It has a **3D view** like the other
  games (the ground with the game's own models, to fly through), and **3D insides** of
  buildings, caves and mines.
- Buildings: their **outline and what's inside** on the outdoor map (in the building's card),
  and the floor plan when the player goes in, or from the card.

Keep the stack as it is (Tauri v2, React, Vite, Tailwind, MapLibre, three.js, Rust agent,
Python map tools) and the app as light as it is now: with every add-on off, nothing of them
is downloaded, loaded or run.

## Add-on system

Front end: `apps/overlay/src/addons/`.

- `registry.ts`: every add-on, as data: `id`, the `games` it's for, name and description
  (translated strings), an icon, the map pack part its data comes in (`dataPart`, optional,
  see below), and `load: () => import('./<id>/...')`, which brings in its code only when it's
  turned on and used. An add-on can have a `warning` shown before it's turned on (the
  Console changes the save).
- What an add-on can add, each optional:
  - **Guide panel pages**: the guide panel is a large panel over the map, opened from a
    button in the map's top bar (and from a key), with one section per turned-on add-on. The
    Long Dark's look follows TLD-Companion (the catalog as an open journal, favorites on an
    old terminal). It's in both the overlay and the map window.
  - **Pin card sections**: e.g. a loot pin shows its item's guide entry; a building shows what
    is inside it.
  - **Search results**: guide entries found from the map's search box, opening the entry.
  - **Map actions**: "show on map" from an entry filters the map to the pins of that item.
  - **Settings**: entries in the settings registry like any other.
- Which add-ons are on is a per-game UI setting, kept and synced like the others. They're
  turned on and off in the launcher (per game) and in the settings panel (a page or group for
  the game's add-ons), with their download size and progress.
- **Data**: an add-on's data is a map pack part of its own, through the existing optional
  parts (`EXTRAS`, the way `3d/` works: `src-tauri/src/games.rs`, `mappacks.rs`,
  `tools/mappack/publish.py`). The Long Dark's guide data is the part `guide`
  (`games/the-long-dark/guide/`), downloaded when the first add-on that uses it is turned on.
  The Field guide, Crafting, Survival reference, Notes reader and Console all use it.
- **Live game data and actions** go through the agent as always: new requests in the
  protocol, a capability the provider reports, nothing read or run per frame for them, and
  nothing at all while the add-on is off.
- No third-party code. Only add-ons that ship with the app.

## The Long Dark guide data (`games/the-long-dark/guide/`)

Made from the game's files by a script under `tools/` (UnityPy, like `tools/mapgen/tld_game.py`),
with text in every language the app has (en, zh-CN, ru, es, pt-BR), from the game's own
localization. The shape, which can grow:

```
guide/guide.json
{
  "version": 1,
  "gameBuild": "<steam build>",
  "items": [{
    "id": "GEAR_Hatchet",                 // the game's prefab name, also what the console spawns
    "name": "<text key>", "description": "<text key>",
    "category": "tools", "subcategory": "...",
    "image": "images/items/GEAR_Hatchet.webp",
    "weightKg": 1.5,
    "stats": [{"label": "<text key>", "value": 50, "unit": "%"}],
    "variants": ["GEAR_..."],             // same card, variant picker
    "pinNames": ["..."],                  // names of the map's pins for it, for "show on map"
    "foundIn": [...]                      // optional
  }],
  "recipes": [{
    "id": "...", "kind": "craft" | "cook" | "furnish",
    "output": {"item": "GEAR_...", "count": 1},
    "inputs": [{"item": "GEAR_...", "count": 2}],
    "tools": ["GEAR_..."], "station": "workbench" | "forge" | "fire" | ..., "minutes": 60,
    "requires": {...}                     // skill level, etc.
  }],
  "skills": [{"id", "name", "description", "icon", "levels": [{"level": 1, "benefits": ["<text key>"]}]}],
  "afflictions": [{"id", "name", "description", "icon", "causes": [...], "treatment": [...]}],
  "feats": [{"id", "name", "description", "icon", "requirement": "..."}],
  "notes": [{"id", "title", "text", "item": "GEAR_..."}],
  "categories": [{"id", "name", "parent"}]
}
guide/text/<language>.json   { "<text key>": "text" }
guide/images/...             webp
```

## The island map

- Every region and transition zone is drawn from above from its own scene (terrain and
  meshes, `tools/mapgen/topdown.py`), the way the other games are, and they're laid out as
  one island: each region placed so its exits meet the zones they lead to. The game's regions
  don't fit together exactly, so the joins are close, not exact.
- `atlas.json` changes (the agent has it built in), so this needs an app release with the
  pack, as `tld.py --new-layout` says.
- The map shows the whole island, not one region at a time. The area list and breadcrumb
  still work for jumping to a region.
- Interiors are still floor plans, drawn the same way, kept off the island, and the map follows
  the player into them as now. A building's card on the island lists what's inside and opens
  its floor plan.
- 3D: the surface with the game's models (`models3d.py`, `mesh3d.py`, like Sons of the Forest
  and Grounded 2), and the insides of buildings, caves and mines as 3D areas (like the Sons of
  the Forest caves and Grounded 2's labs).
  - Interiors done on `t3/tld-interiors-3d`: `tools/mapgen/tld_interiors.py` writes only
    `underground` of `3d/index.json`, one model file per interior, placed by `atlas.json` as
    it is when the script runs. Run it again after the island layout lands.

## Testing

- The Long Dark is at `D:\SteamLibrary\steamapps\common\TheLongDark`, saves in
  `%LOCALAPPDATA%\Hinterland\TheLongDark` (and `TheLongDarkNoSync`). Back the folders up
  first, play only a throwaway Pilgrim game, delete it after and restore the backup. Never load
  the user's saves. See `docs/games/the-long-dark.md` → Testing.
- Run test builds as a second app (`com.gamemaps.livetest`), never on the user's app data.
- Only one person drives the game at a time.

## The island map as built (added 2026-12-19)

- The layout is a least-squares fit (`tools/mapgen/tld_island.py`): exits meet within about
  90 m, and Ash Canyon with Timberwolf Mountain, and Mystery Lake with Mountain Town, overlap
  a little where the game has them on top of each other. Each region's part of the island is
  an outline in `atlas.json` and `game.json`; the app and agent test positions against it.
- Where no region has ground, the island has gaps: the map shows them as the background.
- The game's navigation mesh was tried for where a player can go and dropped: it covers the
  out-of-bounds mountains too.
- Tales from the Far Territory isn't in it: the install it was made from doesn't have it.
- The pack is about 30 MB of map tiles (the old maps were 35 MB) and 43 MB of 3D, most of
  it the models.

## After the in-game test (added 2026-12-19)

- The island's tiles stop at zoom 9 and the floor plans' at 12, so `game.json` gives the
  plans their own tile source (`tiles.parts`). The land was dark after flying from a plan
  to a pin on it: the map asked for land tiles at 10 to 12, which don't exist.
- The Coastal Highway stove pin with no hut is a hut's: all four random sets of fishing huts
  have the same nine, so every hut is in every game. No pin changed; to check in the game.
- The mini-map hides on the death screen; the player shows at the building's door while
  their spot on its plan is out of view; in 3D the pins of the floors below hide;
  "cattail" finds the Cat Tail Stalks (two words in the game); the console's Items row has
  room, and its switch stays off until its warning is accepted.
