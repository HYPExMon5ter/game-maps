# Map marker icons: a spec for artists

Each game's map in Game Maps shows its pins with the game's own icons, and the player with the
game's own marker. For The Long Dark these come from the game's map and journal icons. Each one
can be replaced by a file of your own, with no change to the app's code.

## Where the files go

```
games/the-long-dark/markers/<slot>.png      finished art, used as it is
games/the-long-dark/markers/<slot>.svg      a white silhouette, finished in the game's chalk look
```

One file for each slot, either a `.png` or a `.svg`, not both. A slot without a file keeps the
game's icon. The next map pack build (`tools/mapgen/markers.py`) picks your files up and turns
them into the pack's `icons/game/` pictures and `icons/markers.json`.

## The slots

| Slot | What it marks | The game's icon now |
|---|---|---|
| `landmark` | Landmarks | `icoMap_location` |
| `building` | Buildings | `icoMap_cabin` |
| `cave` | Caves and mines | `icoMap_cave` |
| `exit` | Exits and transitions | `icoMap_transitions` |
| `prepper` | Prepper cache hatches | `icoMap_hatch` |
| `vista` | Vistas | `ico_collections_polaroids` |
| `rope` | Rope climbs | `icoMap_rope` |
| `poi` | Points of interest | `icoMap_Generic` |
| `bed` | Beds | `ico_bedroll` |
| `fire` | Stoves and fire barrels | `ico_Radial_campCraft` |
| `crafting` | Workbenches and forges | `ico_crafting` |
| `fishing` | Ice fishing | `icoMap_fishing` |
| `collectible` | Notes and collectibles | `ico_log_Collectibles` |
| `cairn` | Cairns | `ico_collections_cairns` |
| `gear` | Gear spawns | `ico_inventory` |
| `container` | Containers | `icoMap_container` |
| `corpse` | Bodies | `icoMap_corpse` |
| `plant` | Plants | `icoMap_rosehips` |
| `wildlife` | Wildlife areas | `icoMap_rabbit` |
| `den` | Bear dens | the bear's picture (the map has a cougar den, not a bear's) |
| `carcass` | Carcasses | `icoMap_deerCarcass` |
| `player` | The player, the default look | `ico_map_directional` |
| `player-<look>` | Another look the player can pick, such as `player-female` and `player-male` | none |

The slot names are the category ids in `games/the-long-dark/game.json`. The Long Dark is played
alone, so it has no `friend` slot. Other games have one, for other players.

### The player's looks

Each `player-<look>` file adds a choice under **Settings → Map → Your marker**. The list shows
**Standard** first (the `player` slot), then each look, named by its file: `player-female.png`
shows as "Female". Look names use lowercase letters, digits and hyphens. The app can't tell
which character the player has, so the player picks the look.

The player's markers turn with the way the player is looking. Draw them pointing **up**.

## The format

- **PNG**: square, 128 × 128 px, with a transparent background and sRGB colour. Any square size
  works, but 128 is what's shipped. The build crops to what's drawn and leaves 6% clear on every
  side, so you don't need to add a margin.
- **SVG**: a `0 0 64 64` view box, everything filled white (`#fff`), with nothing in another
  colour. The build gives it TLD's chalk finish (a rough edge and a soft smudge), as it does the
  game's own icons.

Two kinds of picture are told apart by their colours, and drawn differently:

- **A symbol**: white or light grey, any shading. Most icons should be symbols. It goes in the
  middle of the frame, white on a dark frame and nearly black on a light one, so it reads on
  every category colour. Light-grey shading stays visible as shading.
- **Coloured art**: anything with colour in it. It's shown in its own colours on a light plate,
  ringed in the category's colour, as item pictures are.

## The frame it sits in

Each pin is a frame: a shape in the category's colour with a white and a dark edge. The frame is
the game's theme's job, not the icon's, so leave it out of your art.

- The frame is 44 px across at 100% (the player can set pins from 60% to 160%). Zoomed in and
  pointed at, it grows to at most 1.85 times that.
- A symbol fills a box 64% of the frame's radius from the middle, about 24 px at 100%.
- Coloured art fills a larger box, about 33 px at 100%.
- Everything is drawn at twice those sizes for sharp screens. At the largest, a symbol is about
  90 px across on screen, which is why the files are 128 px.

Player markers sit in a disc in the player's colour, 42 px across, at 76% of it (about 32 px).
On the mini-map, the player's marker is about 30 px across. Keep detail readable at 24 px: thin
lines under about 2 px at that size disappear.

## Trying it

```
python tools/mapgen/markers.py the-long-dark --game "<TheLongDark install>" --out <pack folder>
```

Then look at the pack in the app's development page (`docs/development.md`).
