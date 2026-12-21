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
and moves each of the regions and transition zones (17 in Great Bear, 12 more in the DLCs)
so its exits meet the places they lead
to, and writes `games/the-long-dark/atlas.json`: where each scene went, turned and moved,
and for each region the outline of its part of the island. Interiors lie in rows below the
island. The agent has that file built in (`provider/the_long_dark/atlas.rs`) and reports
every position on the plane, through the engine's `MapFrame`; `tools/pins/tld.py` places
pins the same way. `game.json`'s `maps[].areas` are the regions (with their outlines) and
the interiors, and an interior names its region as `parent`: the app's area list, the
region breadcrumb and the map following the player into a building all come from that.
Each has its `scene` too. The agent says which scene the player is in, so the app names
the region from that, and goes by the outlines only without it: on the dam of Winding
River, a few metres from the Ravine's part, they said Ravine (`areaOf`).

A scene and its parts (`_SANDBOX`, `_DLC01`, `_DLC02`, `_TrainTracks`, `_WILDLIFE`...) are
one scene to the atlas. A new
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
distances are smoothed over `SMOOTHING` (30 m), so the split is a line and not a patchwork.
Smoothed over more, a narrow region loses its land to the one along it: Winding River lost
its dam to the Ravine, whose ground was drawn 13 m over the player there. Three of Cauldron
Island's track sections run into each other and need 60 m (`SMOOTHING_OF`), or the last of
them is cut in two. `--extend-layout` draws the outlines anew when these rules change.

The regions' heights don't agree either: Mystery Lake's ground is about 200 m higher than
Broken Railroad's would put it. Each region is raised (or lowered) on the map by its `lift`
in `atlas.json` (`tld_island.lifts`), fitted the same way:

- where a door leads from one region to another, the player stands at the same height on
  both sides (as the arrival points in each have it);
- through a cave, a mine or the dam, likewise into it and out of it, counting less: an
  interior is drawn on its own, so a miss there doesn't show;
- every region with a coast has its sea at one height, counting most: a sea out of level
  would show all along the coast.

The heights don't add up round every loop, so the fit is towards as many doors as can be
meeting exactly (least absolute misses, by reweighted least squares) rather than all of them
a little off. Of the 48 doors straight from region to region, 33 meet within 2 m (none did
before), and the seas are at 40 to 47 m. The misses gather in the caves, and at Bleak
Inlet's door to the Ravine (251 m): the way round through Mystery Lake and Coastal Highway
puts the two that far apart. The agent raises the player, the creatures and the camera by
the same lift, and the pins are raised with their region.

The game's navigation mesh was tried as the playable land: it covers the out-of-bounds
mountains too, so it says nothing about where a player can go.

### The DLCs' regions

The survival DLCs keep their own Addressables catalogs and bundles under `tld_dlc/`:
`TFTFT/DLC01.json` (Tales from the Far Territory) and `IronRoad/DLC02.json` (Iron Road).
`tld_game.Game` reads them with the base game's catalog, the base game's copy of an asset
first, and the catalog version that names the work folder (`tld_game.catalog_version`)
takes in each DLC's `.hash`, so installing one or updating it makes everything anew.
Wintermute and Episode 5 are story builds, not read.

What each DLC adds was found in its files, not from memory:

- **Scenes.** Scene sets in the DLC catalogs, and DLC *extension* sets
  (`Sets/Extensions/<parent>_DLC01.asset`): no base scene, an `m_ParentSceneSet` and
  scenes loaded with the parent's (`tld_game.scene_sets` adds them to it). One extension
  names another scene than its file: `AshWoodCabinA_DLC01` extends `AirfieldWoodCabinA`,
  and is kept as the game has it.
- **Regions.** `RegionSpecification`s, each naming its world map (`m_WorldMap`):
  `WorldMap_SouthEastCoast` (Great Bear), `WorldMap_FarTerritories` and
  `WorldMap_CauldronIsland`. The world export keeps it as each region's `world`, and the
  region select screen's position (`SelectRegionItem` prefabs, their `Highlight`) as its
  `anchor`.
- **What Survival reaches.** Only scenes a door leads to from Survival's regions are in the
  pack: `LakeCabinCIronRoad`, the train repair depot's own base set (only its `A` and `B`
  variants are used) and the empty prepper caches are left out.

Great Bear's layout is kept as it was (`--extend-layout`): only the new regions are fitted
(`tld_island.layout`):

- **The Far Territory** goes on from Broken Railroad: the Far Range Branch Line's exit
  meets it. Transfer Pass's exits to Forsaken Airfield, the Zone of Contamination and
  Sundered Pass are a few hundred metres apart, and the game's regions there can't all
  meet: Forsaken Airfield, put at its exit, would cover half of Transfer Pass. So once one
  region of a DLC's world map is placed by a join, the others its select screen has go where
  that screen puts them, from it (`tld_island.starts`, 15 m a unit as Great Bear's), and
  their joins only keep them as far apart as that (`tld_island.loosened`).
- **Cauldron Island** (Iron Road) is reached through a tunnel from Desolation Point into
  its lighthouse. A way through an interior between two world maps is a crossing
  (`tld_island.crossing`): the island is fitted on its own and put out at sea as a whole,
  the nearest spot to the tunnel with 1 km of open sea round it (`tld_island.offshore`),
  which is east of Desolation Point. It keeps out of the interiors' band, the strip below
  Great Bear as wide as the kept rows: the floor plans' deeper tiles cover that strip, and
  the app would show nothing for land in it past the island's own zoom. Its track sections
  are 4 km strips that join in a ring through Port Remnant.
- An interior several regions lead into equally (Iron Road's lighthouse) is in the region the
  kept atlas has it in, else in the region of its own DLC's scene folder
  (`tld.scene_family`).
- New interiors go in rows below the kept ones, in the same band.
- Kept scenes keep their names, as pins' ids are made from them (`tld.scene_names`): Keeper's
  Pass South's trailer stays "Trailer (Keeper's Pass South)" though a door into it now comes
  from Forsaken Airfield. A new interior more than two regions lead into is named for the one
  it's in ("Cave (Forsaken Airfield)"), and a DLC's copy of a scene (`WoodCabinAIronRoad`) by
  its scene's name in words, with its region where that's another scene's ("Wood Cabin A (Port
  Remnant)").
- The territories are cut on cells at whole multiples of their size (`tld.territory`), so
  only the outlines of regions the new land comes near change: Broken Railroad, Hushed River
  Valley and Desolation Point. The others are as they'd be without the DLCs.
- The square the map covers grows to fit them: 32,768 m a side rather than 16,384, so the
  island's tiles go a level deeper (see below). The 3D view's ground keeps about 4 m a
  sample (`tld.DEM_MPP`), so its height map grows with the square.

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
  the open sea's `TLD_WaterOcean`, whose colour is its `_Oceanwater` texture (in 3D,
  tinted by its `_Waterlowercolour`: see [The surface in 3D](#the-surface-in-3d)). The
  shaders' fine detail overlays and lighting boosts are left out: from above they're a faint
  grain at most. What's see-through or cut out is told by the shader's name, as the game's
  own shaders don't say it the way Unity's do.
- Each region is drawn in its own coordinates at twice the map's sharpness, lit as from the
  atlas's north-west whichever way it's turned, then turned onto the island and shrunk.
  Its shade is bluish, as the game's is outdoors: measured on the snow by the dam, out of
  the sun green darkens 0.92 and blue 0.82 as much as red (`tld_surface.OUTDOOR_SHADE`;
  the floor plans' shade stays grey). Without it, snowy slopes facing away from the light
  read as grey hills. On the 2D map, ground past where a player can go fades to grey, and the island's edge into
  the background. The 3D view's pictures aren't faded.
- An interior has no map art, so `tools/mapgen/tld_floorplan.py` draws it from above from
  its meshes, cut at the floor the doors are on, lit as the island is. Floors above are left
  out; their pins still show.
- The canvas's level, 1 m a pixel, is zoom 10 on the 32.8 km square. The island goes two
  levels deeper, to 25 cm a pixel at zoom 12 (`DEEP_ZOOMS`): each region is drawn onto 2048
  px blocks of that level, kept on disk (`Deep`), and every level above, the canvas's
  included, is shrunk from the one below, so every zoom is drawn alike. Zoom 12 is only
  written within 150 m of the playable land (`DEEPEST_REACH`), where the ground isn't faded.
  The floor plans go a level deeper still, to 13 (12.5 cm a pixel). `game.json` says so: the
  island's `maxNativeZoom` is 12 and the plans' box is one of the tiles' `parts`, with 13
  (`tld.map_tiles`, written by `update_game_json`). The app enlarges the island's deepest
  level past it and asks for the plans' tiles only in their box, so the land stays sharp
  after flying from a plan to a pin on it.
- Some places are one of a few sets, picked when a game starts (`RandomSpawnObject`): The
  Coastal Highway's fishing huts are `Design/RandomSpawnStructures/RandomFishHuts`, four sets
  and one for old saves. The export takes every set. For the huts that's right: all the sets
  have the same nine huts and differ only in which have a door, so every hut is in every game.
  The stove pin at (2958, 23, −1089), which a test found under the ice with no hut, is in
  one of them. The pin is the hut's, and the 3D heights say the hut's roof is 3 m over its
  floor, so the teleport most likely put the player on the roof or beside the closed hut.
  Other `RandomSpawnObject` sets aren't checked: one where the sets aren't alike would pin
  things some games don't have.
- `--export-world` writes what's in every scene Survival reaches (doors, map labels, beds,
  containers, gear spawns, plants, wildlife spawn regions...) in its own coordinates, with
  the English text that names it, cached in the work folder by the game's catalog version
  and `WORLD_VERSION`. Raise `WORLD_VERSION` when the export changes.
- A `LoadScene` whose component is switched off (`m_Enabled` 0) isn't a way anywhere: the
  farmhouse has one left from a prefab, which would pin an exit to Mystery Lake.
- Creature pictures are drawn from the models (`portraits.py`). The cougar and ptarmigan
  are Tales from the Far Territory's; their meshes hang on bones the game turns, so they're
  drawn as modelled (`CREATURE_AS_MODELLED`): where the prefab leaves them, the cougar lies
  on its side. The ptarmigan's wings are left out: modelled, they're spread out flat.
- A pin a few metres past the edge of its region's part of the island (a cave mouth,
  firewood beside it) goes just inside it, so that it's in its region there too; one further
  out than `EDGE_REACH` (50 m) that's in another region's part stays where it is
  (`tools/pins/tld.py`). Where two regions' scenes overlap on the plane, one's ground lies
  under the other's part of the map: Crash Mountain's reaches under Ash Canyon's, with its
  door to Ash Canyon's cave there, and Mountain Town's under Mystery Lake's. Moved onto the
  nearest edge of their outline, those pins were up to 500 m from where the live position
  shows a player standing by them; about 250 pins now stay put. Teleporting to such a pin
  goes by the scene in its id, not the outline it lies in (see [Teleport](#teleport)).
- The Desolation Point boat (`OBJ_Fulmar_Boat_Prefab`) has a storage door into Iron Road's
  lighthouse; it's pinned as an exit named for the boat, "Door (The Fulmar)"
  (`DOOR_OF`), and linked to the lighthouse's door back: among several ways back to the same
  scene, the one through the same kind of object.
- The 3D view has the island's ground (its heights and the bare ground's picture), the
  heights of what stands on it and the models of what's bigger than 2 m, with their own
  textures. Caves and mines in 3D are a part of their own (`underground` in `3d/index.json`),
  written separately: the map step leaves it as it is.
- The names and texts are translated with the game's own: `tools/pins/tld_messages.py`
  finds each in the game's localization and writes them for `bun run messages`. Names the
  tools put together ("Cave (Ash Canyon – Timberwolf Mountain)", "Trailer B") are put
  together from translated parts; a few words of the tools' own are in the script. What it
  can't find (category names, say) it lists, to translate by hand. Run it after the pins.

## The surface in 3D

`tld.py` writes it with the 2D map (`write_3d`). Compared with the game, by the dam, The
Riken, Hibernia and the sea off Desolation Point:

- **What stands where.** Every region's scene has its own copy of what's near its edges, so
  a model is kept in one region only: the one with at least half its footprint
  (`stands_in`, the model's bounds sampled 5 x 5), or, for a landmark 40 m or longer, any
  region with a quarter of it. Going by where a model's pivot is lost the Carter Hydro
  Dam's wall: its pivot is in the next region's part of the island. What only casts a
  shadow in the game (`m_CastShadows` 3) isn't drawn: the `_Shadow` copies inside rocks
  and trees, and the black `TRN_CrashMountain_ShadowProxy` meshes, which stood out of
  Timberwolf Mountain's valleys as black blots once the landmark rule let them in.
- **The sea** is one surface over the whole map square (`Water.sea`): each region with sea
  at its own level (the median of its sea's heights), the rest of the square filled in
  between them and evened out, so there's no step or edge where regions meet. It's drawn
  over everything below it, so it ends at the coast. Its colour is the ocean shader's
  `_Waterlowercolour` times its texture, a dark blue, and it hides 85 % of what's under it.
  Rivers and lakes are each region's own, only on its part of the island, and hide 60 %.
- **Water or ice.** On a region's own ground the sea is only where the scene has the ocean's
  mesh (`Water.ocean`, on 4 m squares): the bays are ice, a terrain of its own, and some of
  it lies lower than the open water past it. A sea over everything lower than it drowned
  Bleak Inlet's ice. What's up to `ICE_LOW` (1.5 m) lower beside the water is raised
  just over it, so the water's edge isn't a line of squares. The Coastal Highway's bay,
  Desolation Point, the Crumbling Highway and Cauldron Island's track have ice along the
  shore and open water past it; Bleak Inlet has ice with an open pool by the cannery; Port
  Remnant has open sea in the north and frozen flats inland. The map step counts the
  places players go (`Places`) that are under the drawn sea and logs them.
- **Terrains that aren't square.** The ice terrains are longer one way than the other
  (the Coastal Highway's is 3800 x 3000 m), and `m_Heightmap.m_Scale` has a size for each:
  taking one for both put their paint and edges up to 600 m off, on the 2D map as well,
  and showed the bay as snow and open sea. The bay's paint is snow and cracked ice, about half
  and half. The cracks are some 0.3 m wide, so in the 1 m ground picture they're a faint
  net, and up close the ice in 3D is paler and plainer than the game's. Terrains also have holes (`m_Holes`), cut
  for caves and buildings, and what's under one shows.
- **The heights** are the game's, each region raised by its lift (see [The layout](#the-layout)),
  its models and water with it.
- **Where the sea is.** Only past a region with a coast in the game (one whose scene has the
  ocean's water): Great Bear's coast, Cauldron Island and its track. Past the others (the
  Far Territory, the mountains; Cauldron Island's last bit of track has no water of its own
  either, but most of its island's regions have, so the sea goes all round that) it's land for `INLAND_SHORE` (1.5 km, give or take
  `EDGE_WANDER`), then the sea (`coast_sea`). That land is filled from the ground round it as
  the gaps inside the island are (`fill_land`, below), towards `SHORE_HEIGHT` above the sea,
  and slopes to `SHORE_DEPTH` under it over its last `SHORE_SLOPE` (`slope_shore`), and the regions' ground and pictures go on into it without sinking.
- **Where the regions end.** Each region's terrain is a square, much larger than its part of
  the island. Past the coast (`coast_sea`) its ground goes on for `GROUND_REACH` and sinks
  under the sea all the way by then, and it
  sinks the same way over `EDGE_SINK` towards where its square ends, along a line that
  wanders by `EDGE_WANDER` so the square's straight sides don't show (`kept_heights`); within
  `HELD` of where players go it never sinks. What stood on ground that sank is left out, and
  the sea is drawn over it. The sea shows what's under it the same however deep, so sunk
  ground fades into the background colour as it goes under, fully `SUNK_FADE` down
  (`fade_sunk`): its snow ended at its square's edge, a straight line through the sea off
  Crash Mountain. Where two regions' grounds overlap, each one's share of a height falls off
  over `SEAM_BLEND`, so they meet smoothly instead of in a wall.
- **Between regions, inside the island**, a few patches no region's terrain reaches (four,
  0.1 km² in all; the largest, 58,000 m², between Timberwolf Mountain, Mystery Lake and
  Crash Mountain) are filled from the ground round them (`fill_land`): heights and
  pictures from `INLAND_MARGIN` cells round them, smoothed out from coarse to fine and eased
  over `INLAND_RELAX` steps; the pictures' fringe of background colour `INLAND_SEAM` into
  what was drawn is drawn anew too. They don't sink: inland, only the sea makes ground
  sink. They were pools of sea the game hasn't. The land past the Far Territory is filled the
  same way; it's kilometres across, so its pictures are filled from a copy at most
  `FILL_EXACT` pixels a side, a band of rows at a time. The pictures are filled from what
  the regions drew only: counting the background colour out at sea, the land darkened
  towards the sea for kilometres. The colours go over to the land's usual colour about `FILL_FADE`
  (80 m) in: a frozen pond by the edge coloured it like a pool. Away from where players go, a
  region's ground is cut back from that land by `EDGE_TRIM` (120 m), give or take `EDGE_WANDER`, and
  filled with it (`trim_edges`): its terrain's square ended in a straight line there, where
  its picture stopped and the smooth fill began, and the crease between the two caught the
  light. The sea's surface goes on under the filled land that comes down into it. A notch of
  sea between regions' grounds that isn't joined to the open sea (80 m of it between the
  Coastal Highway and the Crumbling Highway) is filled too, or it's a pool (`closed_in`).
- **Where neighbours don't meet.** Some regions side by side on the map are only joined
  through caves, or not at all, and their grounds meet up to 300 m apart (Mystery Lake and
  Hushed River Valley, Zone of Contamination and Hushed River Valley): walls. Where the
  ground rises more than `CLIFF` (90 m) right at a seam, a strip either side of it, wider the
  higher the wall, is cut away and filled as the gaps are, into a mountainside (`cliffs`); up
  to `CLIFF_HELD` (20 m) of where players go. Filled slopes are snow like the
  rest of the filled land, without the walls' rock colour: smooth and all in it, or a
  quarter of it, they looked like dark pools and slabs. So is a region's own wall where its
  rock is `SMOOTH_WIDTH` (36 m) wide or more on the map (`broad_walls`), and the rock fades in
  past them over about `SMOOTH_EDGE`. Their shade is lightened to within `SMOOTH_LIGHTEN` of the
  land's usual colour: the dark side of one still looked like a slab. All slopes more than 60 to
  120 m from where players go are treated so too (`bare_slopes`): the game's rocks stop there.
- **Where a terrain ends.** A region can have more than one terrain, and out of players' sight
  the main one can end in a straight wall up to 230 m down to the next: 1.3 km of it east of
  the Coastal Highway. Where the ground steps like that along a terrain's edge for 120 m or
  more, 80 m or more from where players go (`terrain_walls`), it's cut away and filled as
  the seams above are.
- **Models on ground that moved.** What stood on ground that sank or was filled anew by more
  than `MODEL_SHIFT` (2 m) is left out: it would hang over it. So is a model the ground sank
  from under at more than a quarter of its footprint (`on_same_ground`): a cliff's rocks
  reach far out from where they stand. The cliffs within 40 m of where players go stay as
  long as half their footprint is on the ground still (`CLIFF_NEAR`, up to 150 m long), else there were gaps in
  the walls around them. Past them, on the side no one sees in the game, some overhang.
- **A neighbour's cliffs.** Each region's scene has its own copy of the cliffs around its
  edges, and a region's own ones could reach over its neighbour's land, where the two grounds
  don't match: one of the Ravine's hung over the top of Winding River's dam. A model that
  goes 1.5 m or more above a spot players go to in another region (`in_the_way`) is left
  out, with the other meshes of the same object, its snow and its rock. The neighbour has its
  own copy of what the game shows there. That's about 110 of some 200,000 models.
- **The ground's pictures aren't faded** past the playable land (the 2D map's are): faded,
  the hills around the edges were grey.
- **Steep slopes.** The view stretches the ground picture down a slope, so every speck on it
  is a streak down the wall. From 1 m down a metre to 2.5 its colours run together over
  32 m. Where two regions' grounds meet at different heights the wall runs straight but
  their colours meet in the territory's 8 m steps, a cell to either side of it, which drew
  stripes down the wall; the ground 8 m beside a slope runs together with it too
  (`STEEP_SPREAD`).
- **Walls are rock.** The tallest walls left are such seams, close to where players go; the
  game, whose regions are separate scenes, has no wall there at all.
  Seen from above, the ground picture there is the snow on top, and stretched down the wall
  it was tall white sheets. Ground steeper than 2.5 m down a metre turns to the rock colour
  of the game's cliffs, (45, 58, 80) as measured in the dam's gorge, fully from 4
  (`ROCK`, `ROCK_STEEP`). The rock goes on 8 m past a wall's foot, so however coarsely
  the view draws the wall's face all of it is rock, and 2 m past its top, so the snow up
  there isn't edged with a dark rim (`ROCK_SPREAD`; which side is which goes by the wall's
  middle height).
- **Up close** the ground's picture is 1 m a pixel (zoom 9), rendered from the game's own
  ground textures as the 2D map is; it was 2 m. Closer still it's a smear where the game has
  the grain of its snow, so the grain of its two commonest snows (`TRN_Snow_Ground_A_Noise`
  and `_B_Noise`, as Mystery Lake has them, mixed half and half) lightens and darkens the
  ground there: `ground.detail` in the 3D index, one 512-pixel picture a zoom (10 to 12,
  0.5 m to 12.5 cm a pixel, repeating every 16 m) that every tile of that zoom shows. The view
  draws them only where it would draw tiles that close, from where the 1 m picture is shown
  twice its size. They're white and black, as see-through as makes the ground lighter or
  darker by the grain's share, made for the land's middle brightness (151 in 255). The grain
  is the snow's light and shade only: its blue patches are already in the picture.
- **Trees.** The game's pines are a trunk and about fifty cut-out cards, 600 to 800
  triangles. The packer's usual thinning (320 triangles of leaves at most) left grey poles,
  so the pack keeps 900, 480, 240 and 120 at its four levels of detail (`LEAVES`).
- **The light.** The pictures carry the light, as on the 2D map, with the bluish shade.
- **What it costs**, measured on an RTX 2080 Ti at 3440x1440 (GPU time a frame): the whole
  island 1.9 ms before the first round of these changes and 2.0 after, a tilted region 4.8
  and 5.4, close up 4.3 and 6.3; at 1920x1080 close up 3.2 and 4.2. Sons of the Forest's
  views take 5.5 to 8.1 ms. The fuller trees are most of it: the pack has 2.65 million
  triangles, 2.49 before. The 3D pack (without interiors) grew from 43 to 45 MB, 1.2 MB of
  it water.
- The rock, the 1 m pictures and the grain cost no GPU time a frame that can be told from
  the noise (close up 6.5 ms at 3440x1440 before and 6.6 after, 5.4 and 5.2 at
  1920x1080). They cost the browser's own work a frame, flying close up: 5.7 to 6.6 ms
  close up and 7.4 to 8.9 among the trees at 3440x1440, about what Grounded 2's mid view
  takes (10.5); 0.4 ms of that is the 1 m pictures. The grain's pictures take graphics
  memory: up to 370 MB of it as tiles of 1024 pixels. They're 512 now (`DETAIL_TILE`), about
  210 MB, for up to 2 ms more a frame close up. The 3D pack grew from 45 to 50 MB, the
  1 m pictures; the grain is 19 KB. It loads as fast as before.

Still off:

- The bare rock peaks out past the playable land (`TRN_RockPeakA`, for one above the dam)
  are white and black facets: their snow shader blends snow and rock per pixel along
  smoothed normals, and the export splits them per face. The split matches the shader's
  rule, but from afar the game's look mostly white.
- The water's ripples, sky reflection and glints are the 3D view's own, the same in every
  game; the game's sea has broken ice near the coast, which the view doesn't. The sea
  ends square at the edge of the map.
- The 2D map's sea is its texture's colour, (93, 104, 109): as bright as the game's but
  greyer, as it has no sky in it.
- The Blackrock mine's tunnels and Ice Cave A weren't compared with the game.
- The seam walls left are rock where the game has none: under 90 m high, or right by where
  players go. From above, the 2 m of rock past a wall's top is a thin dark line,
  and beside the dam's waterfall, where the ground's steepness comes and goes, short
  streaks of snow still run down between patches of rock.
- The grain is the same snow everywhere, on rock, ice and roads too, and it repeats every
  16 m, as the game's own snow does. The game's snow also sparkles and has normal maps,
  which a picture can't have. Closer than 12.5 cm a pixel it's drawn larger.
- Not every door can meet its other side: some ways round the island don't add up in the
  game's own heights (see [The layout](#the-layout)).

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
  (locked in Survival until found), `skill` and `skillLevel`. A powder or liquid input is the
  item that holds it (a container's, or a drink's own, as broth is) with `kg` or `liters`
  instead of `count`. A dish's meat, fruit or vegetables go by weight too (`kg`), where its
  blueprint's `m_Units` is `Kilograms`.
- The cooking pot's dishes (Tales from the Far Territory) are `cook` recipes too. In the
  game a dish is a `RECIPE_` (`TLD.Cooking.RecipeData`): the pots it's made in
  (`m_AllowedCookingPots`, its `tools`), how it's unlocked (`m_UnlockRule`: a recipe card
  found in the world, unless it's `Unlocked`), the Cooking level it needs, and its
  `BLUEPRINT_DISH_` blueprint, which holds the inputs and makes the uncooked dish. The
  blueprint isn't listed on its own.
- **skills** with their levels' points, benefits and descriptions; **afflictions** with
  `kind` (`affliction`, `risk`, `beneficial`), causes, treatment, `remedies` and
  `alternateRemedies`, and a few `stats` (how long it lasts, rest needed, condition lost);
  **feats** with `requirement` and `benefit`; **notes** with their full text.

The DLCs' items, recipes and notes come from their catalogs as the base game's do; the
script lists the DLCs it read. A DLC's gear prefabs are in the base game's bundles but its
data isn't, so without the DLC they drop out on their own. The Shotgun skill is in the
game's data but has no icon in its art yet, so it's left out.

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
- **Menu.** Once a game is quit to the menu, `GameManager.GetPlayerTransform()` still gives
  the player. `GameManager.IsMainMenuActive()` says it's the menu, and the provider then has
  no player.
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

Which scene a spot on the map is in: the pin's own, when the app sends it (a position
target's `scene`, from the pin's id), else the region whose outline it's in. Where two
regions overlap, a pin of one can lie in the other's outline.

Into another scene, through a door or region exit of the scene the player is in
(`LoadScene`: `m_SceneToLoad`, `Activate()`), as the player would go through it: the game
saves the scene left and loads the next with its loading screen, and the player is moved to
the target once it's loaded. A door switched off (`Behaviour.enabled` false) doesn't count.
A scene no door here leads to is refused with a message: one hop at a time.

The game holds such a load while it isn't in front (the map has the focus) and carries it out
whenever it gets the focus back, long after the agent has given up on it. So after a teleport
into another scene the app hands the game the focus: the full map closes for the loading
screen, and from the map's own window the game is brought forward.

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

A player inside is on the interior's plan, below the island. While that spot is out of view,
the map draws them at a door on the land into the plan (`doorsInto` in `lib/interiors.ts`),
the one nearest where they last were outside (`state/outside.ts`), as one plan serves
several houses. When the plan is in view, they're drawn on it.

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

## Console add-on

The Console add-on (`addons/tld/console.tsx`, on the same `guide` part for its item list)
does what the game's developer console does, without a mod. The agent runs the game's own
console commands (`provider/the_long_dark/console.rs`); the page sends a `Command::Console`
through the `console` backend command, which only the overlay and map windows may call.

### How it runs a command

The game registers every console command at `GameManager.Start`, whether or not the console's
window is there: only the window is missing from the released game. So the agent runs a line
of text through `uConsole.RunCommandSilent(line)`, the same path the window takes, and the
game's own handler does the work: it finds the item, sets its condition, keeps a bar within
what's allowed and adds a skill's points.

This was chosen over calling the game's methods directly because it survives updates better.
The command names are text in the game, kept for years and used by the Developer Console mod
and TLD-Companion, while the methods behind them change. Each name is checked before it's
offered, so a command the game drops disappears from the page instead of being misused.

- **Checking a command.** `uConsole.CommandAlreadyRegistered(name)`: the name, lowercased, is a
  key of the command table with a handler. Not `CommandIsRegistered`, which also says no when
  another command starts with the name: `gear_add` because of `gear_add_type`, `spawn_wolf`,
  `spawn_grey_wolf`, `spawn_bear` and the `skill_<x>` commands likewise.
- **Items.** `gear_add <GEAR_name> 1 [condition]`, run once per item asked for (at most 100). The
  count argument only fills stacks: three cans asked for in one line give one can. `gear_add`
  says nothing about a name it doesn't know, so the agent looks it up first in
  `ConsoleManager.m_SearchStringToGearNames` and refuses an unknown one.
- **Skills.** `skill_<x>_level <n>`. Levels are read from `GameManager.GetSkillsManager()`:
  `GetSkill(SkillType)`, `Skill.GetCurrentTierNumber()` and `m_TierPoints`. Shotgun and tool
  repair have commands but no skill in a Survival game, so they aren't offered.
- **Bars.** `set_<bar> <percent>` and `get_<bar>` for condition, hunger, thirst, fatigue and
  cold (warmth), each the bar's fullness in percent.
- **Afflictions.** `<affliction>_cure` for each of 23, and `afflictions_cure` for all.
- **World.** `set_time <hour>` and `set_weather <stage>`.
- **Animals.** `spawn_<animal>`, which puts it near the player: wolf, timberwolf, starving wolf,
  bear, cougar, moose, stag, doe, rabbit, ptarmigan, and the aurora wolf, timberwolf, bear and
  cougar.
- **Map.** `map_reveal`, which draws the whole region's map.

Run this way, a command writes nothing to the console's log, so the agent reads the game's state
itself after each one. Nothing runs unless the page asks: the agent has no per-frame work for
the console, and the page asks for the state once when it opens, not on a timer. Each request
runs on the game's thread in the agent's tick and is logged with how long it took.

A request is refused at a menu, while a scene loads, while the game is moving the player
(`travel::busy`), and once the player is dead. At a menu the page still learns which commands
the game has, from the same request.

### What a command leaves in the save

`PlayerManager.OnPlayerCheat`, which would set the saved `m_CheatsUsed`, isn't called anywhere
in the game, so the console doesn't mark a save. What it does stays in the save, though, and
two things count beyond it:

- `map_reveal` runs `Panel_Map.RevealCurrentScene`, which surveys every place of the region
  (`MapDetailManager.UnlockMapDetailObjectsNearPosition`) and so counts toward the Faithful
  Cartographer achievement (`AchievementManager.MaybeUnlockFaithfulCartographer`). In the test
  game, Surveyed Locations went from 0 to 22 of 215. The add-on's warning says so.
- The profile's all-time statistics (in the journal) include the game's play, as any game
  does.

### Compared with TLD-Companion

TLD-Companion lists console commands to copy into the Developer Console mod
([the check](../research/tld-guide-check.md#console-commands)). The add-on has its items,
skills, bars, cures, weather, the time, its animals and the map reveal. It leaves out:

- giving afflictions, and the feats, which change a save's progress for good;
- Steam achievements, badges and challenges;
- the equipment kits (`bow`, `rifle`...), which `gear_add` covers item by item;
- the story's animals (`spawn_bear_old`, `spawn_bear_challenge`) and the Darkwalker's toxic fog;
- the wind, the fog scale, the time scale, passing time and the world's age;
- scenes, saving and quitting, which the game's own menus do;
- `survey`, `recipe_unlock_all`, `lamp_infinite`, `map_enablegps` and `spawn_travois`.

### Tested

In a throwaway Pilgrim game in Mystery Lake (Steam build 27218006): an item with a condition
(a hatchet at 35%), stacks (five sticks), three cans of beans, cooked venison at 5%, an
unknown item refused, three skill levels checked in the journal, the five bars read back and
seen on the status screen, the time at 23:00 and noon, a blizzard and a clear sky, a stag and
a rabbit seen near the player, and the map drawn with its places surveyed. Each tab was then
used from the guide panel in a release build of the app, after its warning, and a command
was run again from Recent. Refused while loading through a door, once dead, and at the menu
after quitting a game. Not seen: a cure of an affliction the player had (none came), and
the wolf, which the command placed out of view.

A command takes 0.1 to 2 ms on the game's thread; spawning an animal or revealing the map
about 40 ms, and 100 items about 230 ms, each a single hitch. With the add-on off, or on and
not used, nothing of it runs.

## Testing

- Saves are in `%LOCALAPPDATA%\Hinterland\TheLongDark` (and `TheLongDarkNoSync`). Back the
  folder up first; a Survival game rewrites the Survival profile (`profile_survival.*`).
- Make a throwaway Pilgrim game and delete it after: Survival is permadeath, and loading
  someone's save moves it on.
- The game takes synthetic clicks and keys on the main monitor. On 3440×1440: Survival
  (368, 788), Load (278, 893), Load Game (3050, 1352); in game, Quit (273, 995) and Confirm
  (1587, 853). **I** opens the inventory, whose **Map** tab is at (1940, 86).
- The game minimizes when the dev app starts, or when the launcher window takes the focus,
  and a minimized game doesn't tick: bring it back before reading anything.
- The game's `Application.runInBackground` is off, so it stops its whole frame loop when
  another window takes the focus. The agent turns it on while a Game Maps window is in front
  (the open map takes the focus) and gives it back otherwise (`crates/agent/src/background.rs`):
  behind the map the player keeps moving and teleports and console commands run; behind any
  other app the game pauses as usual.
- In Survival's menu, **New** is selected first and **Resume** loads the last save: press
  **Enter** on New rather than clicking near it. The experience, survivor and name screens
  take Enter too.
- Run the game's own console commands for a test with the console add-on, not a mod. Dying
  (condition 0) ends a Pilgrim game and deletes it.
- `tools/mapgen/test_tld.py` and `tools/pins/test_tld.py` cover the generators.
