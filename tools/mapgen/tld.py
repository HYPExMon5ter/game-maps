"""The Long Dark's map pack from the game's own files: Great Bear Island as one island,
drawn from above from its scenes, with its buildings, caves and mines beside it as floor
plans.

Each region and transition zone is drawn from its own scene (`tld_surface.py`): its
terrain with the game's ground textures, and every mesh on it with its own textures. They
don't fit together as they are: `tld_island.py` turns and moves each one so its exits meet
the places they lead to, raises or lowers it so its doors meet at one height (`lift`), and
splits the island between them where their ground overlaps.
Every interior Survival can reach is drawn top-down from its meshes (`tld_floorplan.py`) in
rows below the island. `games/the-long-dark/atlas.json` says where each scene went: the
agent places the player with it, `tools/pins/tld.py` the pins.

Usage:
    python -I tools/mapgen/tld.py --game "D:/SteamLibrary/steamapps/common/TheLongDark" \
        --out games/the-long-dark [--work DIR] [--workers 4] [--layout atlas.json | --new-layout | --extend-layout] [--icons-only]
    python -I tools/mapgen/tld.py --game ... --export-world world.json

The layout (with the regions' lifts, once it has them) is kept from the atlas there is
(`--layout`, else `<out>/atlas.json`), and the
square the map covers from `<out>/game.json`: the agent has the atlas built in and the app
ships game.json, so a pack made after a game update must put everything where they have it.
When a scene is new or no longer fits, the script stops; `--new-layout` lays the map out
anew, `--extend-layout` lays out only what's new (a DLC's regions and interiors) around what's
kept and draws the regions' outlines anew, and the agent and app then need a release with the new atlas.json and game.json.

`--export-world` writes what's in every scene Survival reaches (doors, map labels, beds,
containers, gear, plants, wildlife...) in its own coordinates, with the English text it
names, for `tools/pins/tld.py`. Steps whose input hasn't changed are kept in `--work`
(default `<out>/build`), by the game's catalog version.

Tiles: the atlas is a square on Web Mercator tile (3, 3, 3), its side chosen so the
canvas's level is `REGION_MPP` metres a pixel. The island goes `DEEP_ZOOMS` levels past
it: too big to hold at once, that's drawn region by region in blocks kept on disk (`Deep`),
and every level from there out, the canvas's too, is shrunk from it. Interiors get
`PLAN_ZOOMS` more zoom levels than the canvas, tiles only where they are (the app enlarges
the level above elsewhere). The 3D view gets the ground's heights, the bare ground's
picture and the models that stand on it.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import shutil
import sys
import time
from collections import Counter
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, field, replace
from functools import partial

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mesh3d  # noqa: E402
import tiles  # noqa: E402
import tld_export  # noqa: E402
import tld_floorplan as floorplan  # noqa: E402
import tld_game  # noqa: E402
import tld_island as island  # noqa: E402
import tld_surface as surface  # noqa: E402
from icons import trim_icon, write_creature_icons, write_icon_index  # noqa: E402
from models3d import GROUND_TILE, Models, write_ground  # noqa: E402
from portraits import WHOLE, View, portrait  # noqa: E402
from unity_world import Hierarchy  # noqa: E402

MAP_ID = "great-bear"
MAP_NAME = "Great Bear Island"
TILE_ZOOM, TILE_X, TILE_Y = 3, 3, 3
REGION_MPP = 1.0  # metres a pixel of the canvas's level: the 3D view's ground pictures
RENDER_SCALE = 2  # regions are drawn this many times sharper, then shrunk: no jagged edges
# The island's levels past the canvas's: at 25 cm a pixel the game's snow, paths, logs and
# roofs are sharper than Grounded 2's map (33 cm, from a painting enlarged four times). They're
# drawn in blocks of `DEEP_BLOCK` pixels, read back with `DEEP_MARGIN` more around them when
# they're shrunk, so no block's edge shows. Their tiles are kept at `DEEP_QUALITY`, past which
# a tile grows faster than it gains: from 75 to 80 a quarter more bytes for 1.4 dB, from 80 to
# 85 another quarter for 1.6 dB, most of it on the snow's grain.
DEEP_ZOOMS, DEEP_BLOCK, DEEP_MARGIN, DEEP_QUALITY = 2, 2048, 32, 80
PLAN_ZOOMS = 3  # levels past the canvas's, for the floor plans
PLAN_MPP = 0.125  # metres a pixel plans are drawn at (resampled to their level's)
EXTRA_ZOOM = 2  # how far the app may enlarge the closest level
MARGIN = 300.0  # metres of background around everything
BACKGROUND = (33, 40, 47)  # the sea, and the mountains between regions no one walks
# Ground past where a player can go fades: from this far past the region's playable land
# (metres), to `FADED` of the way to grey this far.
FADE_FROM, FADE_TO, FADED = 150.0, 450.0, 0.45
# The island's deepest level is only written this far (metres) from the playable land: past
# it the ground fades, the level above shows as much, and it'd be a fifth of the deepest's tiles.
DEEPEST_REACH = FADE_FROM
COAST = 40.0  # metres over which the island's edge fades into the background
DEM_MPP = 4.0  # metres a sample of the 3D view's heights, at most
# Past the island's edge the 3D view's ground goes on, each region's own as far as this
# (metres) and its terrain go, sinking under the sea all of the way by then: the island ends
# in slopes into the sea that follow its edge, where it was a wall down to the lowest sea bed.
# The ground sinks the same way over `EDGE_SINK` towards wherever no region drew any (where
# its terrain's square ends), which would otherwise stand above the water without a picture.
# There the shore wanders in and out by about `EDGE_WANDER`, else the square's straight sides
# would show. Within `HELD` of where players go the ground never sinks, fully from twice that.
# The sea is drawn over it all, and what stands on ground that sank is left out.
GROUND_REACH, EDGE_SINK, EDGE_WANDER, HELD = 300.0, 250.0, 100.0, 40.0
# Ground that sank fades into the background colour the deeper under the sea it is, fully by
# this (metres), as far as it sank: through the sea, its snow ended in its terrain's straight
# edge, past which no region drew.
SUNK_FADE = 30.0
# Where two regions' ground meets, each region's share of a height falls off over about
# twice this (metres, a Gaussian's sigma): the regions were made one at a time, and their
# grounds meet at different heights, where one picked a cell's height or the other's was a
# wall up to tens of metres high.
SEAM_BLEND = 20.0
# Land no region's terrain reaches is filled from the ground round it (`fill_land`): between
# regions inside the island, and past a region without a coast in the game (the Far
# Territory, Great Bear's mountains), as far as `INLAND_SHORE` (metres) from the island, give or
# take `EDGE_WANDER`, where it comes down to `SHORE_DEPTH` under the sea. Only past a region
# with a coast is there sea. Its heights are filled from `INLAND_MARGIN` cells of the heights'
# grid round it, eased over `INLAND_RELAX` steps, and its pictures from theirs, `INLAND_SEAM`
# metres into which, where they blend into the background colour, are drawn anew too; a gap
# bigger than `FILL_EXACT` pixels a side from a smaller copy of them.
INLAND_MARGIN, INLAND_RELAX, INLAND_SEAM = 32, 100, 3.0
INLAND_SHORE, SHORE_DEPTH, FILL_EXACT = 1500.0, 4.0, 4096
FILL_ROWS = 512  # rows of the pictures filled from the smaller copy at once
# It's filled towards `SHORE_HEIGHT` metres above the sea, and slopes down under it over the
# last `SHORE_SLOPE` metres: filled towards the sea bed, where the ground round it is low too
# it lay just under the sea for a kilometre inland.
SHORE_HEIGHT, SHORE_SLOPE = 8.0, 120.0
# Its colours go over from those round it to the land's usual one about this far in (metres):
# a frozen pond by its edge coloured it for hundreds of metres, like a pool.
FILL_FADE = 80.0
# Its steep slopes are snow as the rest of it, not a wall's rock (`ROCK`): they're smooth, and
# rock on them looked like pools or slabs. So are a region's own walls whose rock is this wide
# on the map (metres), as far as they go within `SMOOTH_REACH` (`broad_walls`). Rock comes back
# over about `SMOOTH_EDGE` past them.
SMOOTH_WIDTH, SMOOTH_REACH, SMOOTH_EDGE = 36.0, 64.0, 12.0
# So are all the regions' slopes away from where players go, from this far (metres) more and
# more to twice that, from the first steepness (metres down a metre) to the second: the
# game's rocks don't cover those, as no one sees them (`bare_slopes`).
BARE_AWAY, BARE_STEEP = 60.0, (0.6, 1.2)
# The shade drawn into the pictures of such slopes goes this much of the way to the land's
# usual colour: with no rock on them, the dark side of one looked like a slab or a pool.
# Wholly from `SHADE` (of 255) darker than that.
SMOOTH_LIGHTEN, SHADE = 0.7, 24.0
# A region's ground is cut back from that land by about this (metres), give or take
# `EDGE_WANDER`, and filled with it (`trim_edges`): else the fill met its terrain's square in a
# straight line, where its picture ended and the smooth fill began. Not within twice `HELD`
# of where players go.
EDGE_TRIM = 120.0
# Some neighbours on the map are only joined through caves, or not at all, and their grounds
# meet hundreds of metres apart: a wall. Where the ground rises by more than `CLIFF` metres
# within `CLIFF_SPAN` of a seam, `CLIFF_SHARE` of that rise is cut away on either side of it, at
# most `CLIFF_REACH` metres, and filled the same way: a mountainside. Up to `CLIFF_HELD` of where
# players go: their ground is wrong right under a wall anyway.
CLIFF, CLIFF_SPAN, CLIFF_SHARE, CLIFF_REACH, CLIFF_HELD = 90.0, 30.0, 0.6, 160.0, 20.0
# A region's terrain can end in a wall too, up to 230 m down to another of its terrains, where
# no player sees it: cut away and filled the same way (`terrain_walls`) where the ground steps
# `WALL_STEP` metres or more at a terrain's edge, beyond what it does beside it, for `WALL_LENGTH`
# metres on end, further than `WALL_AWAY` from where players go. A cliff that crosses an edge
# is no such line.
WALL_STEP, WALL_LENGTH, WALL_AWAY = 8.0, 120.0, 80.0
# A model whose ground moved by more than this (metres), as it was filled anew or sank, is
# left out of the 3D view: it'd hang over it or be buried. So is one the ground sank from under
# at more than `MODEL_HANGS` of its footprint: a cliff's rocks reach far out from where they stand.
MODEL_SHIFT, MODEL_HANGS = 2.0, 0.25
# But the cliffs around where players go stay: a model from this long to this (metres; longer
# ones are the mountains behind them) with some of its footprint this near to there, while at
# least half of that still stands on the ground.
CLIFF_SIZE, CLIFF_NEAR, CLIFF_STANDS = (20.0, 150.0), 40.0, 0.5
# A model stands in the 3D view in the region whose part of the island has this much of its
# footprint; a landmark this long (metres), such as the dam's walls, with less. Each region's
# scene has its own copies of what's by its edges, and that keeps one of them.
STANDS_SHARE, LANDMARK, LANDMARK_SHARE = 0.5, 40.0, 0.25
# But not one that goes this far (metres) or more above a spot players go to in another region
# (`in_the_way`): a neighbour's cliffs reach over it where the two regions' grounds don't match.
OVERHANG = 1.5
# The 3D view's ground picture is stretched down steep slopes: from the first slope (metres
# down a metre) to the second, its colours run together over so many metres: as far as the
# streaks are apart on the walls where two regions' grounds meet at different heights. Those
# walls run straight while the regions' colours meet in the territory's steps, up to one of
# its cells off the wall: the ground that far beside a slope runs together with it.
STEEP, STEEP_BLUR, STEEP_SPREAD = (1.0, 2.5), 32.0, island.TERRITORY_CELL
# Walls steeper still, from the first slope to the second, are the game's rock (its colour on
# the cliffs of the dam's gorge), as the game's cliffs are: the tallest are the seams where
# two regions' grounds meet, and from above they show the snow on top, which stretched down
# them was tall white sheets. The rock reaches this far (metres) past their foot and their
# top, so that however coarsely the view draws a wall's face (MapLibre's 128 squares a tile),
# all of it is rock; little past the top, where it's seen from above as a dark rim.
ROCK, ROCK_STEEP, ROCK_SPREAD = (45.0, 58.0, 80.0), (2.5, 4.0), (8.0, 2.0)
# Up close the ground's pictures (1 m a pixel) are a smear where the game has the grain of its
# snow. Its two commonest snows, as Mystery Lake has them (each repeating every 15 m), lighten
# and darken the ground there (`ground.detail` in the 3D index): each zoom one picture that all
# its tiles show, which the view draws only where it would draw tiles that close, from where
# the pictures are shown twice their size, 0.5 m a pixel, to 12.5 cm (closer still it's drawn
# larger). Each has as much of the grain as its pixels hold, from what's finer than the
# pictures have (metres). Every tile the view draws costs it time each frame, however small:
# so they're big, as many pixels a side as the view counts it.
DETAIL_REGION, DETAIL_LAYERS = "LakeRegion", ("TRN_Snow_Ground_A_Noise", "TRN_Snow_Ground_B_Noise")
DETAIL_REPEAT, DETAIL_COARSEST, DETAIL_ZOOMS, DETAIL_TILE = 15.0, 1.0, 3, 512
# What's left of a tree's cut-out leaves at each level of detail (`Models`): the game's pines
# are a trunk and about fifty cards, 600 to 800 triangles, that the packer would thin to poles.
LEAVES = (900, 480, 240, 120)
STEEP_ROWS = 1024  # rows of the picture made even at once
WATER_CELL = 4.0  # metres a side of the squares the 3D view's rivers are made of
SEA_CELL = 64.0  # and of its sea's
SEA_EVENING = 2000  # rounds of evening out the sea's height between the regions'
# Ground without the sea up to `ICE_LOW` metres lower than it, within `ICE_BESIDE` of its
# water, is raised to `ICE_ABOVE` over it.
ICE_LOW, ICE_ABOVE, ICE_BESIDE = 1.5, 0.3, 48.0
# How much of what's under it the water hides, seen from straight above. The game's sea is
# dark and deep; its rivers are shallow and clear.
WATER_COVER = {"sea": 0.85, "river": 0.6}
FIRST_REGION = "LakeRegion"
LIFT_MET = 2.0  # metres within which a door between regions counts as meeting, in the log

# Scenes whose plan follows the floor where a player stands (`tld_floorplan.CAVE`): caves,
# mines and tunnels. Buildings show the storey their doors lead onto, however many they have.
UNDERGROUND = re.compile(r"Cave|Mine|Tunnel")
# What isn't a place a player stands, for a plan's extent.
NOT_STANDING = {"spawn", "den", "mapdetail"}

# Pictures of the wildlife (`icons/game/creature-<name>`), by the prefab drawn for each, and
# which shows each creature the agent reports (`provider/the_long_dark/wildlife.rs`,
# `Species.id`). The cougar and ptarmigan are Tales from the Far Territory's: without it they
# have no picture. The timberwolf's model isn't in its prefab: timberwolves show as wolves.
CREATURE_PREFABS = {"wolf": "WILDLIFE_Wolf", "deer": "WILDLIFE_Stag", "doe": "WILDLIFE_Doe", "moose": "WILDLIFE_Moose",
                    "bear": "WILDLIFE_Bear", "rabbit": "WILDLIFE_Rabbit", "crow": "WILDLIFE_crow",
                    "cougar": "WILDLIFE_CougarA", "ptarmigan": "WILDLIFE_Ptarmigan"}
CREATURES = {"wolf": "wolf", "deer": "deer", "moose": "moose", "bear": "bear", "rabbit": "rabbit", "cougar": "cougar",
             "ptarmigan": "ptarmigan"}
CREATURE_VIEWS = {"crow": View(yaw=60.0, pitch=10.0), "rabbit": View(yaw=55.0, pitch=10.0), "ptarmigan": View(yaw=90.0, pitch=10.0)}
# Eyes whose bones only the game poses: drawn from the prefab, they float beside the animal.
# The ptarmigan's wings are spread out flat, as modelled.
CREATURE_SKIP = {"bear": ("bear:mesh_right_eye", "bear:mesh_left_eye"), "wolf": ("WOLF:mesh_eyes",), "rabbit": ("rabbit:mesh_eyes",),
                 "ptarmigan": ("Ptarmigan_001_LWing", "Ptarmigan_001_RWing")}
# Drawn as modelled (`portraits.model`): their meshes hang on bones the game turns, and where
# the prefab leaves them the cougar lies on its side.
CREATURE_AS_MODELLED = {"cougar", "ptarmigan"}
SPRITE_ATLAS = os.path.join("StreamingAssets", "Bundles", "Windows", "ui", "atlas_sd")
GEAR_ICONS = "Assets/ArtAssets/UI/InventoryGridIcons/ico_GearItem__"
ICON_SIZE = 128


def log(message: str) -> None:
    print(message, flush=True)


# --- the world export -------------------------------------------------------------------


def strings_used(scenes: dict, sets: dict[str, tld_game.SceneSet], strings: dict[str, str]) -> dict[str, str]:
    """The English text of every localization key the export names."""
    keys = {s.name_loc for s in sets.values()}
    for entries in scenes.values():
        for e in entries:
            for k in ("loc", "label", "transition", "text"):
                if isinstance(e.get("props", {}).get(k), str):
                    keys.add(e["props"][k])
    return {k: strings[k] for k in sorted(keys) if k in strings}


# Goes up whenever the export reads something differently, so a kept one is made anew.
WORLD_VERSION = 4


def export_world(game: tld_game.Game, workers: int) -> dict:
    sets = tld_game.scene_sets(game)
    maps = tld_game.region_maps(game)
    scenes = tld_export.export_scenes(game, sets, sorted(maps), workers=workers, log=log)
    strings = tld_game.load_strings(game.root)
    return {
        "version": WORLD_VERSION,
        "scenes": {name: {"nameLoc": sets[name].name_loc, "outdoors": sets[name].outdoors, "parts": sets[name].scenes,
                          "entries": entries} for name, entries in scenes.items()},
        "regions": {name: {"center": list(m.center), "radius": m.radius, "angle": m.angle, "background": m.background,
                           "details": m.details, "detailsShare": list(m.details_share), "world": m.world,
                           "anchor": list(m.anchor) if m.anchor else None} for name, m in maps.items()},
        "strings": strings_used(scenes, sets, strings),
    }


# --- scenes: which region, what name ------------------------------------------------------


def doors_into(world: dict) -> dict[str, Counter]:
    """For each scene, how many doors of each other scene lead into it."""
    into: dict[str, Counter] = {name: Counter() for name in world["scenes"]}
    for name, scene in world["scenes"].items():
        for e in scene["entries"]:
            target = e["props"].get("target") if e["kind"] == "door" else None
            if target in into and target != name:
                into[target][name] += 1
    return into


def region_order(world: dict) -> list[str]:
    """Regions with map art, Mystery Lake first, then by name."""
    names = {r: display_name(world, r) for r in world["regions"]}
    return sorted(names, key=lambda r: (r != FIRST_REGION, names[r]))


def scene_family(world: dict, scene: str) -> str:
    """Which content a scene is part of, by its scenes' folder: a DLC that keeps its scenes
    in a folder of its own (`Assets/Scenes/IronRoad/`), else '' (the base game's folders,
    `_Zones` and `_Interiors`, which Tales from the Far Territory shares)."""
    parts = (world["scenes"][scene].get("parts") or [""])[0].split("/")
    return parts[2] if len(parts) > 3 and parts[1] == "Scenes" and not parts[2].startswith("_") else ""


def interior_regions(world: dict, kept: dict[str, str] | None = None) -> dict[str, str]:
    """Each interior's region: the one with the most doors into it; on a tie, the one `kept`
    has (a kept atlas's: a trailer Forsaken Airfield leads into too stays Keeper's Pass
    South's), then one of the interior's own content (Iron Road's lighthouse, which a tunnel
    from Desolation Point leads into too, is Port Remnant's), then the first in
    `region_order`. An interior only another interior leads into (a basement, the prison's
    cell block) is in that one's region."""
    kept = kept or {}
    order = region_order(world)
    into = doors_into(world)
    out: dict[str, str] = {}
    pending = [s for s in world["scenes"] if s not in world["regions"]]
    while pending:
        left = []
        for scene in pending:
            counts = Counter({r: n for r, n in into[scene].items() if r in world["regions"]})
            if not counts:
                counts = Counter({out[s]: n for s, n in into[scene].items() if s in out})
            if counts:
                best = max(counts.values())
                family = scene_family(world, scene)
                out[scene] = min((r for r in order if counts.get(r) == best),
                                 key=lambda r: (r != kept.get(scene), scene_family(world, r) != family))
            else:
                left.append(scene)
        if len(left) == len(pending):
            raise RuntimeError(f"no region leads into {sorted(left)}")
        pending = left
    return out


def display_name(world: dict, scene: str) -> str:
    key = world["scenes"][scene]["nameLoc"]
    return world["strings"].get(key, scene).replace("\u2019", "'").strip()


def scene_names(world: dict, regions: dict[str, str], kept: dict[str, str] | None = None) -> dict[str, str]:
    """A unique name for every scene: the game's. Where several interiors share one ("Cave",
    "Trailer"), the first of these no other scene has: with the one or two regions that
    lead in ("Cave (Forlorn Muskeg)", "Cave (Bleak Inlet – Forlorn Muskeg)"); with the
    region it's in, where more lead in; with the letter the scene's name ends with ("Trailer
    B"); the scene's name in words ("Lake Cabin D"); that with its region. `kept`: names a
    kept atlas has, which stay as they are, as pins' ids are made from them."""
    into = doors_into(world)
    game_names = {scene: display_name(world, scene) for scene in world["scenes"]}

    order = region_order(world)
    # Suffixes of scenes made again for a mode or a DLC (`LakeCabinDIronRoad`).
    copy = re.compile(r"(Survival|IronRoad)$")

    def with_region(scene: str) -> str | None:
        between = sorted({r for r in into[scene] if r in world["regions"]} | {regions[scene]}, key=order.index)
        return f"{game_names[scene]} ({' – '.join(display_name(world, r) for r in between)})" if len(between) <= 2 else None

    def in_region(scene: str) -> str:
        return f"{game_names[scene]} ({display_name(world, regions[scene])})"

    def with_letter(scene: str) -> str | None:
        m = re.search(r"([A-Z]\d*)$", copy.sub("", scene))
        return f"{game_names[scene]} {m.group(1)}" if m else None

    def in_words(scene: str) -> str:
        return re.sub(r"(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", " ", copy.sub("", scene))

    def in_words_and_region(scene: str) -> str:
        return f"{in_words(scene)} ({display_name(world, regions[scene])})"

    out = {s: n for s, n in (kept or {}).items() if s in game_names}
    shared, taken = Counter(game_names.values()), set(out.values())
    out |= {s: n for s, n in game_names.items() if s not in out and (s in world["regions"] or (shared[n] == 1 and n not in taken))}
    left = sorted(s for s in game_names if s not in out)
    for candidate in (with_region, in_region, with_letter, in_words, in_words_and_region):
        tried = {s: candidate(s) for s in left}
        counts = Counter([*out.values(), *(n for n in tried.values() if n)])
        for scene, name in tried.items():
            if name and counts[name] == 1:
                out[scene] = name
        left = [s for s in left if s not in out]
    if left:
        raise RuntimeError(f"no unique name for {left}")
    return out


# --- floor plans --------------------------------------------------------------------------


def plan_input(world: dict, scene: str) -> tuple[str, float, list[list[float]]]:
    """How an interior's plan is drawn: mode, the floor its doors lead onto, and where a
    player stands in it."""
    data = world["scenes"][scene]
    standing = [e["position"] for e in data["entries"] if e["kind"] not in NOT_STANDING]
    arrivals = {e["name"]: e["position"][1] for e in data["entries"] if e["kind"] == "arrival"}
    used = Counter(e["props"]["arrival"] for s in world["scenes"].values() for e in s["entries"]
                   if e["kind"] == "door" and e["props"]["target"] == scene and e["props"]["arrival"] in arrivals)
    floor = arrivals[used.most_common(1)[0][0]] if used else float(np.median([p[1] for p in standing]))
    if data["outdoors"]:
        mode = floorplan.OUTDOOR
    elif UNDERGROUND.search(scene):
        mode = floorplan.CAVE
    else:
        mode = floorplan.BUILDING
    return mode, float(floor), standing


def _render_plan(job) -> tuple[str, list[float] | None, int, str]:
    game, scene, parts, mode, floor, standing, path = job
    assets = game.assets()
    hierarchies = [Hierarchy(assets, assets.asset(p)) for p in parts]
    plan = floorplan.render_plan(assets, hierarchies, mode, floor, np.asarray(standing, np.float32), PLAN_MPP)
    if plan is None:
        return scene, None, 0, mode
    plan.image.save(path)
    return scene, list(plan.bounds), plan.triangles, mode


# Goes up whenever plans are drawn differently, so kept ones are drawn anew.
PLANS_VERSION = 2


def render_plans(game: tld_game.Game, world: dict, folder: str, workers: int) -> dict[str, dict]:
    """Every interior's plan (`<folder>/<scene>.png`), and where it is in its scene:
    {scene: {"bounds", "mode"}}. Plans already drawn are kept."""
    os.makedirs(folder, exist_ok=True)
    index_path = os.path.join(folder, "plans.json")
    done = {}
    if os.path.exists(index_path):
        with open(index_path, encoding="utf-8") as f:
            kept = json.load(f)
        if kept.get("version") == PLANS_VERSION:
            done = kept["plans"]
    jobs = []
    for scene, data in world["scenes"].items():
        if scene in world["regions"] or (scene in done and os.path.exists(os.path.join(folder, f"{scene}.png"))):
            continue
        mode, floor, standing = plan_input(world, scene)
        jobs.append((game, scene, data["parts"], mode, floor, standing, os.path.join(folder, f"{scene}.png")))
    if jobs:
        with ProcessPoolExecutor(workers) as pool:
            for scene, bounds, triangles, mode in pool.map(_render_plan, jobs):
                log(f"  plan {scene}: {mode}, {triangles:,} triangles" if bounds else f"  plan {scene}: nothing to draw")
                done[scene] = {"bounds": bounds, "mode": mode}
                with open(index_path, "w", encoding="utf-8") as f:
                    json.dump({"version": PLANS_VERSION, "plans": done}, f, indent=1)
    return done


# --- the atlas ----------------------------------------------------------------------------


def region_grounds(game: tld_game.Game, world: dict, work: str) -> dict[str, list[float]]:
    """What each region's terrain covers in its own coordinates (min x, min z, max x, max z):
    no region's ground shows past it. Kept in `work`."""
    path = os.path.join(work, "terrains.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            kept = json.load(f)
        if set(kept) == set(world["regions"]):
            return kept
    assets = game.assets()
    out = {}
    for region in sorted(world["regions"]):
        scenes = [Hierarchy(assets, assets.asset(p)) for p in world["scenes"][region]["parts"] if not surface.skipped(p)]
        rects = np.array([surface.ground_of(h, tid, td).rect for h, tid, _, td in surface.terrains(assets, scenes)])
        if len(rects):
            out[region] = [float(rects[:, 0].min()), float(rects[:, 1].min()), float(rects[:, 2].max()), float(rects[:, 3].max())]
        else:  # a zone with no terrain: as far as its land reaches
            pts = island.land(world, region)
            lo, hi = pts.min(axis=0) - island.ISLAND_REACH, pts.max(axis=0) + island.ISLAND_REACH
            out[region] = [float(lo[0]), float(lo[1]), float(hi[0]), float(hi[1])]
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, indent=1)
    return out


def region_seas(game: tld_game.Game, world: dict, work: str) -> dict[str, float]:
    """How high each region's sea is in its own coordinates (`tld_surface.sea_level`), for
    those that have one: those with a coast. Kept in `work`."""
    path = os.path.join(work, "seas.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            kept = json.load(f)
        if set(kept["regions"]) == set(world["regions"]):
            return kept["seas"]
    assets = game.assets()
    seas = {}
    for region in sorted(world["regions"]):
        level = surface.sea_level(assets, world["scenes"][region]["parts"])
        if level is not None:
            seas[region] = round(level, 2)
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"regions": sorted(world["regions"]), "seas": seas}, f, indent=1)
    return seas


def with_lifts(scenes: dict, world: dict, seas: dict[str, float], kept: dict[str, float] | None = None) -> list[tuple[island.Step, float]]:
    """Each region's `lift` (`tld_island.lifts`) into its atlas entry, after its turn; the
    misses at its doors. `kept`: lifts an atlas has already (the agent's), kept as they are;
    then only the misses at the doors between regions, as the interiors' aren't kept."""
    if kept is None:
        lifted, misses = island.lifts(world, seas)
    else:
        lifted = kept
        misses = [(s, kept[s.a] + s.at_a - kept[s.b] - s.at_b) for s in island.steps(world) if not s.through]
    for region in world["regions"]:
        entry = scenes[region]
        keys = list(entry)
        at = keys.index("rotation") + 1
        scenes[region] = {k: entry[k] for k in keys[:at]} | {"lift": lifted.get(region, 0.0)} | {k: entry[k] for k in keys[at:] if k != "lift"}
    return misses


def plan_bounds(plans: dict[str, dict], scene: str, world: dict) -> tuple[float, float, float, float]:
    """What an interior's slot covers, in its own coordinates: its plan, or where a player
    stands in it when there's nothing to draw."""
    bounds = plans.get(scene, {}).get("bounds")
    if bounds:
        return tuple(bounds)
    points = np.array([e["position"] for e in world["scenes"][scene]["entries"]])
    return float(points[:, 0].min()) - 5, float(points[:, 2].min()) - 5, float(points[:, 0].max()) + 5, float(points[:, 2].max()) + 5


class LayoutChanged(Exception):
    """The scenes no longer fit the layout kept from before."""


@dataclass
class Territory:
    """Which region the island shows where (`tld_island.territories`)."""

    grid: island.Grid
    names: list[str]  # regions, as `owner` numbers them
    owner: np.ndarray
    distance: np.ndarray  # metres to the owner's playable land
    coast: np.ndarray  # metres to the island's edge
    ground: np.ndarray  # whose ground the 3D view shows (`ground_reach`), as `owner` numbers them
    ground_edge: np.ndarray  # metres to the edge of that, where it meets the sea
    sea: np.ndarray | None = None  # the cells that are sea (`coast_sea`); else `open_sea`


def territory(world: dict, slots: dict[str, dict], grounds: dict[str, list[float]]) -> Territory:
    from scipy import ndimage

    lands = {r: island.land(world, r) for r in slots}
    placed = np.concatenate([np.stack(island.to_atlas(slots[r], p[:, 0], p[:, 1]), -1) for r, p in lands.items()])
    reach = island.ISLAND_REACH + 4 * island.TERRITORY_CELL
    # Cells on whole multiples of their size, so land added further off (a DLC's) leaves the
    # cells, and the outlines, of the regions away from it as they were.
    lo = np.floor((placed.min(axis=0) - reach) / island.TERRITORY_CELL) * island.TERRITORY_CELL
    hi = placed.max(axis=0) + reach
    grid = island.Grid(float(lo[0]), float(lo[1]), island.TERRITORY_CELL, int(math.ceil(float((hi - lo).max()) / island.TERRITORY_CELL)))
    owner, distance = island.territories(slots, lands, {r: tuple(g) for r, g in grounds.items()}, grid)
    # Room round it for the 3D view's ground and land past the island's edge, in whole cells,
    # so the island's own cells stay where they are.
    pad = math.ceil((INLAND_SHORE + 3 * EDGE_WANDER) / grid.cell)
    owner = np.pad(owner, pad, constant_values=-1)
    distance = np.pad(distance, pad, constant_values=np.inf)
    grid = island.Grid(grid.min_east - pad * grid.cell, grid.min_north - pad * grid.cell, grid.cell, grid.size + 2 * pad)
    coast = ndimage.distance_transform_edt(owner >= 0).astype(np.float32) * grid.cell
    names = sorted(slots)
    ground = ground_reach(owner, grid, [slots[n] for n in names], [grounds[n] for n in names])
    edge = ndimage.distance_transform_edt(ground >= 0).astype(np.float32) * grid.cell
    return Territory(grid, names, owner, distance, coast, ground, edge)


def wander(shape: tuple[int, int], cells: float) -> np.ndarray:
    """Smooth noise about `cells` across, of standard deviation 1: the same on every run."""
    from scipy import ndimage

    noise = ndimage.gaussian_filter(np.random.default_rng(0).standard_normal(shape, np.float32), cells)
    return noise / max(float(noise.std()), 1e-6)


def coast_sea(land: Territory, coastal: set[int]) -> np.ndarray:
    """The cells of the territory's grid that are sea: past the island's coast (`open_sea`)
    where the nearest region has a coast in the game (`coastal`, as `owner` numbers them),
    and anyway past `INLAND_SHORE` from the island, give or take `EDGE_WANDER`. Past a region
    without one (the Far Territory, Great Bear's mountains) it's land, as far as that."""
    from scipy import ndimage

    outside = land.owner < 0
    distance, (rows, cols) = ndimage.distance_transform_edt(outside, return_indices=True)
    shore = INLAND_SHORE + EDGE_WANDER * wander(outside.shape, EDGE_WANDER / land.grid.cell)
    return open_sea(land) & (np.isin(land.owner[rows, cols], sorted(coastal)) | (distance * land.grid.cell > shore))


def with_coast(land: Territory, coastal: set[str]) -> Territory:
    """`land` with its sea (`coast_sea`) for the regions with a coast (`coastal`), and the edge
    of the regions' ground in the 3D view where it meets that: past a region without a coast
    its ground goes on as land (`fill_land`), so its pictures don't fade out there. An island
    most of whose regions have a coast (Cauldron Island) has the sea all round it."""
    from scipy import ndimage

    found = {land.names.index(r) for r in coastal if r in land.names}
    parts, count = ndimage.label(land.owner >= 0)
    for part in range(1, count + 1):
        regions = set(np.unique(land.owner[parts == part]).tolist())
        if len(regions & found) > len(regions) / 2:
            found |= regions
    sea = coast_sea(land, found)
    edge = ndimage.distance_transform_edt((land.ground >= 0) | ~sea).astype(np.float32) * land.grid.cell
    return replace(land, sea=sea, ground_edge=edge)


def sea_cells(land: Territory) -> np.ndarray:
    """The territory's sea: `coast_sea`'s if it's known (`with_coast`), else all `open_sea`."""
    return land.sea if land.sea is not None else open_sea(land)


def open_sea(land: Territory) -> np.ndarray:
    """The cells of the territory's grid past the island's coast: no region's, and joined to
    the grid's edge. What's no region's but closed in by the island (the mountains between
    two regions, far from where anyone goes) is inland."""
    from scipy import ndimage

    parts, _ = ndimage.label(land.owner < 0)
    edge = np.unique(np.concatenate([parts[0], parts[-1], parts[:, 0], parts[:, -1]]))
    return np.isin(parts, edge[edge > 0])


def ground_reach(owner: np.ndarray, grid: island.Grid, slots: list[dict], grounds: list[list[float]]) -> np.ndarray:
    """Which region's ground the 3D view shows in each cell of `grid` (-1: none): the
    island's own (`owner`), and past its edge the nearest region's, as far as `GROUND_REACH`
    and that region's terrain (`grounds`, its local min x, min z, max x, max z) go."""
    from scipy import ndimage

    outside = owner < 0
    distance, (rows, cols) = ndimage.distance_transform_edt(outside, return_indices=True)
    reached = np.where(outside & (distance * grid.cell <= GROUND_REACH), owner[rows, cols], owner)
    east, north = grid.centres()
    for i, (slot, (x0, z0, x1, z1)) in enumerate(zip(slots, grounds)):
        mine = np.flatnonzero((reached == i) & outside)
        x, z = island.rotate(east.flat[mine] - slot["offset"][0], north.flat[mine] - slot["offset"][1], -slot["rotation"])
        reached.flat[mine[(x < x0) | (x > x1) | (z < z0) | (z > z1)]] = -1
    return reached


def fit_regions(world: dict, regions: list[str], fixed: dict[str, dict] | None = None,
                avoid: list[tuple[float, float, float, float]] = ()) -> dict[str, dict]:
    """The regions' slots, fitted (`tld_island.layout`); those in `fixed` stay as they are,
    and a land of its own keeps clear of `avoid`."""
    def region(r: str) -> island.Region:
        m = world["regions"][r]
        anchor = m.get("anchor")
        return island.Region(r, tuple(m["center"]), m["angle"], m.get("world", ""), tuple(anchor) if anchor else None)

    model = [region(r) for r in regions]
    by = {r.scene: r for r in model}
    links = island.joins(world, set(regions))
    slots = {**(fixed or {}), **island.layout(model, links, {r: island.land(world, r) for r in regions}, fixed=fixed, avoid=avoid)}
    def by_screen(j: island.Join) -> bool:
        """Between two regions of a DLC's world map, laid out as its select screen has them
        (`tld_island.starts`): they're as far apart as that says, whatever their exits."""
        return all(by[s].anchor is not None and s not in island.ANCHORS and by[s].world == by[j.a].world for s in (j.a, j.b))

    fitted = [(j, e) for j, e in island.join_errors(slots, links)
              if not island.crossing(j, by) and not (fixed and j.a in fixed and j.b in fixed)]
    errors = [e for j, e in fitted if not by_screen(j)]
    if errors:
        log(f"  {len(errors)} joins fitted, {np.median(errors):.0f} m apart at the median, {max(errors):.0f} m at most")
    if screened := [e for j, e in fitted if by_screen(j)]:
        log(f"  {len(screened)} more between regions laid out by their select screen, {max(screened):.0f} m apart at most")
    return slots


def build_atlas(world: dict, plans: dict[str, dict], regions_of: dict[str, str], names: dict[str, str], grounds: dict[str, list[float]],
                keep: dict | None = None, extend: bool = False) -> tuple[dict, Territory]:
    """Where every scene goes, and which region shows where. `keep`: an atlas whose slots
    (offset and rotation) and outlines are kept, so what's on the map stays where the agent
    (which has the atlas built in) and the app's game.json have it; only the interiors'
    areas follow their plans. Raises `LayoutChanged` when a scene is new or the kept slots
    now overlap. With `extend`, scenes new to the kept atlas (a DLC's) are laid out around
    the kept ones instead: new regions fitted to them, new interiors in rows below theirs,
    and every region's outline is drawn anew, as a new region next to one changes its edge
    (and so do the rules for which region shows where, `island.territories`)."""
    regions = region_order(world)
    new: list[str] = []
    if keep is not None:
        new = sorted(set(world["scenes"]) - set(keep["scenes"]))
        if new and not extend:
            raise LayoutChanged(f"not on the kept atlas: {', '.join(new)}")
        if any("outline" not in keep["scenes"][r] for r in regions if r in keep["scenes"]):
            raise LayoutChanged("the kept atlas isn't laid out as an island")
        slots = {s: {"offset": keep["scenes"][s]["offset"], "rotation": keep["scenes"][s]["rotation"]} for s in world["scenes"] if s not in new}
        # The interiors' band: the kept rows' width, from their top all the way south, as new
        # interiors go below them. A land of its own keeps out of it, so that the floor plans'
        # deeper tiles (`map_tiles`), which cover the band, have no land in it to leave out.
        kept_interiors = [e["bounds"] for e in keep["scenes"].values() if e["kind"] == "interior"]
        band = (min(b[0] for b in kept_interiors), -math.inf,
                max(b[2] for b in kept_interiors), max(b[3] for b in kept_interiors)) if kept_interiors else None
        if any(r in new for r in regions):
            slots = {**slots, **fit_regions(world, regions, {r: slots[r] for r in regions if r in slots}, avoid=[band] if band else [])}
        land = territory(world, {r: slots[r] for r in regions}, grounds)
        outlines = {r: island.outline(land.owner == land.names.index(r), land.grid) if extend else keep["scenes"][r]["outline"] for r in regions}
    else:
        slots = fit_regions(world, regions)
        land = territory(world, slots, grounds)
        outlines = {r: island.outline(land.owner == land.names.index(r), land.grid) for r in regions}
    scenes = {}
    for region in regions:
        poly = np.array(outlines[region])
        bounds = [*poly.min(axis=0).round(1).tolist(), *poly.max(axis=0).round(1).tolist()]
        scenes[region] = {"name": names[region], "kind": "region", **slots[region], "bounds": bounds, "outline": outlines[region]}
    interiors = sorted((s for s in world["scenes"] if s not in world["regions"]),
                       key=lambda s: (regions.index(regions_of[s]), names[s]))
    rects = {s: plan_bounds(plans, s, world) for s in interiors}
    boxes = np.array([scenes[r]["bounds"] for r in regions])
    west, south, east = float(boxes[:, 0].min()), float(boxes[:, 1].min()), float(boxes[:, 2].max())
    if keep is None:
        slots.update(island.place_interiors(rects, interiors, west, south - island.BAND_GAP, east - west))
    elif added := [s for s in interiors if s in new]:
        if band is None:
            slots.update(island.place_interiors({s: rects[s] for s in added}, added, west, south - island.BAND_GAP, east - west))
        else:
            # In the band, below the kept rows, or below land that now reaches into it.
            kept = [s for s in interiors if s not in new]
            lowest = min(island.to_atlas(slots[s], rects[s][0], rects[s][1])[1] for s in kept)
            into = [float(b[1]) for b in boxes if b[0] < band[2] and band[0] < b[2] and b[1] < band[3]]
            top = min([lowest - island.INTERIOR_GAP] + [n - island.BAND_GAP for n in into])
            slots.update(island.place_interiors({s: rects[s] for s in added}, added, band[0], top, band[2] - band[0]))
    for scene in interiors:
        x0, z0, x1, z1 = rects[scene]
        e0, n0 = island.to_atlas(slots[scene], x0, z0)
        e1, n1 = island.to_atlas(slots[scene], x1, z1)
        bounds = [round(min(e0, e1), 1), round(min(n0, n1), 1), round(max(e0, e1), 1), round(max(n0, n1), 1)]
        scenes[scene] = {"name": names[scene], "kind": "interior", "region": regions_of[scene], **slots[scene], "bounds": bounds}
    if keep is not None:
        def overlap(p, q) -> bool:
            return p[0] < q[2] and q[0] < p[2] and p[1] < q[3] and q[1] < p[3]

        boxes = {s: scenes[s]["bounds"] for s in interiors}
        for i, a in enumerate(interiors):
            if reached := next((r for r in regions if overlap(boxes[a], scenes[r]["bounds"])), None):
                raise LayoutChanged(f"{a} now reaches {reached}")
            for b in interiors[i + 1:]:
                if overlap(boxes[a], boxes[b]):
                    raise LayoutChanged(f"{a} and {b} now overlap")
    return {"scenes": scenes}, land


def frame(scenes: dict) -> tuple[float, float, float, int]:
    """The square the map covers (min east, min north, side, in whole metres) and its levels
    past the first: the canvas's level is `TILE_ZOOM` + that, at `REGION_MPP` metres a
    pixel. The side is whatever that makes it: tiles with nothing on them aren't written."""
    boxes = np.array([s["bounds"] for s in scenes.values()])
    lo, hi = boxes[:, :2].min(axis=0) - MARGIN, boxes[:, 2:].max(axis=0) + MARGIN
    levels = math.ceil(math.log2(float(max(hi - lo)) / (tiles.TILE * REGION_MPP)))
    side = tiles.TILE * 2**levels * REGION_MPP
    centre = (lo + hi) / 2
    return round(float(centre[0] - side / 2)), round(float(centre[1] - side / 2)), side, levels


def projection_frame(game_json: str) -> tuple[float, float, float, int] | None:
    """The frame (as `frame` gives it) of the map in a game.json, if it has one."""
    if not os.path.exists(game_json):
        return None
    with open(game_json, encoding="utf-8") as f:
        maps = json.load(f).get("maps") or []
    if not maps:
        return None
    p = maps[0]["projection"]
    side = p["maxEast"] - p["minEast"]
    # From the side, not the tiles: how deep they go has changed, the canvas's sharpness hasn't.
    return p["minEast"], p["minNorth"], side, round(math.log2(side / (tiles.TILE * REGION_MPP)))


def inside(scenes: dict, framed: tuple[float, float, float, int]) -> bool:
    min_east, min_north, side, _ = framed
    return all(b[0] >= min_east and b[1] >= min_north and b[2] <= min_east + side and b[3] <= min_north + side
               for b in (s["bounds"] for s in scenes.values()))


# --- the island's pictures ------------------------------------------------------------------


@dataclass(frozen=True)
class Frame:
    """Where a north-up picture is on the atlas: its west and north edges, metres a pixel and
    its size in pixels."""

    west: float
    north: float
    mpp: float
    width: int
    height: int

    def box(self, bounds) -> tuple[int, int, int, int]:
        """The pixels that `bounds` (west, south, east, north) covers: columns u0..u1, rows
        v0..v1."""
        u0, u1 = max(0, math.floor((bounds[0] - self.west) / self.mpp)), min(self.width, math.ceil((bounds[2] - self.west) / self.mpp))
        v0, v1 = max(0, math.floor((self.north - bounds[3]) / self.mpp)), min(self.height, math.ceil((self.north - bounds[1]) / self.mpp))
        return u0, v0, u1, v1

    def centres(self, box) -> tuple[np.ndarray, np.ndarray]:
        """East and north of the centres of pixels `box`."""
        u0, v0, u1, v1 = box
        east = (self.west + (np.arange(u0, u1, dtype=np.float64) + 0.5) * self.mpp).astype(np.float32)
        north = (self.north - (np.arange(v0, v1, dtype=np.float64) + 0.5) * self.mpp).astype(np.float32)
        return np.meshgrid(east, north)

    @property
    def bounds(self) -> tuple[float, float, float, float]:
        return self.west, self.north - self.height * self.mpp, self.west + self.width * self.mpp, self.north


class Heights:
    """A height grid of the map's square, row 0 north, that regions are added to each with
    its share of every cell (`add_heights`): where two regions meet, the ground goes from one's
    height to the other's."""

    def __init__(self, size: int):
        self.total = np.zeros((size, size), np.float32)
        self.weight = np.zeros((size, size), np.float32)

    @property
    def size(self) -> int:
        return self.total.shape[0]

    def heights(self) -> np.ndarray:
        """Each cell's height, NaN where no region has ground."""
        return np.divide(self.total, self.weight, out=np.full(self.total.shape, np.nan, np.float32), where=self.weight > 0)


@dataclass
class Canvas:
    """What the 3D view takes from the island: the bare ground at the canvas's level
    (`REGION_MPP`), and the ground with everything on it (`overview`, for the 3D view from
    afar) at half its sharpness, both not faded past the playable land, and the heights of
    its top (`terrain`) and of the ground (`ground`)."""

    min_east: float
    min_north: float
    side: float
    bare: np.ndarray
    overview: np.ndarray
    terrain: Heights
    ground: Heights
    # Each terrain's edges, by its region's number: [4, 2, 2], their two ends, east and north.
    edges: list[tuple[int, np.ndarray]] = field(default_factory=list)

    @classmethod
    def blank(cls, min_east: float, min_north: float, side: float, px: int) -> Canvas:
        def picture(n: int) -> np.ndarray:
            return np.full((n, n, 3), BACKGROUND, np.uint8)

        # Heights in whole 3D tiles, a power of two of them a side, as many as `DEM_MPP` asks.
        dem = mesh3d.DEM_TILE * 2 ** max(0, math.ceil(math.log2(side / DEM_MPP / mesh3d.DEM_TILE)))
        return cls(min_east, min_north, side, picture(px), picture(px // 2), Heights(dem), Heights(dem))

    def frame(self, n: int) -> Frame:
        """The frame of an n-pixel picture of the map's square."""
        return Frame(self.min_east, self.min_north + self.side, self.side / n, n, n)


@dataclass
class Local:
    """A picture of a scene in its own coordinates: west and north edges, metres a pixel.
    A colour picture has an alpha: none where nothing was drawn."""

    picture: np.ndarray
    west: float
    north: float
    mpp: float


class Deep:
    """The island's deepest level, too big to hold at once: blocks of `DEEP_BLOCK` pixels a
    side, kept as files in `folder` (made anew), RGB with an alpha that says what's drawn. A
    block that has nothing drawn yet is the background."""

    def __init__(self, folder: str, min_east: float, min_north: float, side: float, levels: int):
        if os.path.isdir(folder):
            shutil.rmtree(folder)
        os.makedirs(folder)
        self.folder = folder
        self.px = tiles.TILE * 2**levels
        self.count = self.px // DEEP_BLOCK
        self.mpp = side / self.px
        self.west, self.north = min_east, min_north + side
        self._kept: dict[tuple[int, int], np.ndarray] = {}  # the latest blocks read, oldest first
        self._keep = 2 * self.count + 4  # two rows of blocks and a few: what `read` goes over

    def frame(self, bx: int, by: int) -> Frame:
        return Frame(self.west + bx * DEEP_BLOCK * self.mpp, self.north - by * DEEP_BLOCK * self.mpp, self.mpp, DEEP_BLOCK, DEEP_BLOCK)

    def over(self, bounds) -> list[tuple[int, int]]:
        """The blocks that `bounds` (west, south, east, north) touches."""
        span = DEEP_BLOCK * self.mpp
        x0, x1 = max(0, math.floor((bounds[0] - self.west) / span)), min(self.count - 1, math.floor((bounds[2] - self.west) / span))
        y0, y1 = max(0, math.floor((self.north - bounds[3]) / span)), min(self.count - 1, math.floor((self.north - bounds[1]) / span))
        return [(bx, by) for by in range(y0, y1 + 1) for bx in range(x0, x1 + 1)]

    def _path(self, bx: int, by: int) -> str:
        return os.path.join(self.folder, f"{bx}_{by}.npy")

    def drawn(self) -> list[tuple[int, int]]:
        """The blocks something's drawn on, row by row."""
        found = [tuple(int(v) for v in name[:-4].split("_")) for name in os.listdir(self.folder) if name.endswith(".npy")]
        return sorted(found, key=lambda b: (b[1], b[0]))

    def get(self, bx: int, by: int) -> np.ndarray:
        """A block, RGBA: changing it changes nothing until it's `put` back."""
        return self._block(bx, by).copy()

    def _block(self, bx: int, by: int) -> np.ndarray:
        key = (bx, by)
        if key in self._kept:
            self._kept[key] = self._kept.pop(key)
            return self._kept[key]
        path = self._path(bx, by)
        if os.path.exists(path):
            block = np.load(path)
        else:
            block = np.zeros((DEEP_BLOCK, DEEP_BLOCK, 4), np.uint8)
            block[..., :3] = BACKGROUND
        self._kept[key] = block
        while len(self._kept) > self._keep:
            self._kept.pop(next(iter(self._kept)))
        return block

    def put(self, bx: int, by: int, block: np.ndarray) -> None:
        np.save(self._path(bx, by), block)
        self._kept[(bx, by)] = block

    def read(self, x0: int, y0: int, x1: int, y1: int) -> np.ndarray:
        """Pixels x0..x1, y0..y1 of the level (RGBA), the background past its edges."""
        out = np.zeros((y1 - y0, x1 - x0, 4), np.uint8)
        out[..., :3] = BACKGROUND
        for by in range(max(0, y0 // DEEP_BLOCK), min(self.count, -(-y1 // DEEP_BLOCK))):
            for bx in range(max(0, x0 // DEEP_BLOCK), min(self.count, -(-x1 // DEEP_BLOCK))):
                if not os.path.exists(self._path(bx, by)):
                    continue
                block = self._block(bx, by)
                a0, b0 = max(x0, bx * DEEP_BLOCK), max(y0, by * DEEP_BLOCK)
                a1, b1 = min(x1, (bx + 1) * DEEP_BLOCK), min(y1, (by + 1) * DEEP_BLOCK)
                out[b0 - y0:b1 - y0, a0 - x0:a1 - x0] = block[b0 - by * DEEP_BLOCK:b1 - by * DEEP_BLOCK, a0 - bx * DEEP_BLOCK:a1 - bx * DEEP_BLOCK]
        return out

    def discard(self) -> None:
        self._kept.clear()
        shutil.rmtree(self.folder, ignore_errors=True)


def _sample(field: np.ndarray, grid: island.Grid, east, north, order: int = 1, outside: float = 0.0) -> np.ndarray:
    from scipy import ndimage

    rows = (grid.min_north + grid.size * grid.cell - north) / grid.cell - 0.5
    cols = (east - grid.min_east) / grid.cell - 0.5
    return ndimage.map_coordinates(field, [rows, cols], order=order, mode="constant", cval=outside)


def warp(local: Local, slot: dict, frame: Frame, box) -> np.ndarray:
    """A scene's picture turned and moved onto pixels `box` of a picture in `frame`, drawn
    `RENDER_SCALE` times sharper and shrunk."""
    u0, v0, u1, v1 = box
    mpp = frame.mpp
    fine = mpp / RENDER_SCALE
    west = frame.west + u0 * mpp
    north = frame.north - v0 * mpp
    t = math.radians(slot["rotation"])
    c, s = math.cos(t), math.sin(t)
    oe, on = slot["offset"]
    m = local.mpp
    # Output pixel (u, v), from the box's corner, is at east = west + u * fine, north =
    # north - v * fine; in the scene, x = c (e - oe) + s (n - on), z = -s (e - oe) + c (n - on).
    coefficients = (c * fine / m, -s * fine / m, (c * (west - oe) + s * (north - on) - local.west) / m,
                    s * fine / m, c * fine / m, (local.north + s * (west - oe) - c * (north - on)) / m)
    size = ((u1 - u0) * RENDER_SCALE, (v1 - v0) * RENDER_SCALE)
    fill = BACKGROUND + (0,) if local.picture.ndim == 3 and local.picture.shape[2] == 4 else BACKGROUND
    picture = Image.fromarray(local.picture).transform(size, Image.AFFINE, coefficients, resample=Image.BICUBIC, fillcolor=fill)
    return np.asarray(picture.reduce(RENDER_SCALE))


def lay_down(target: np.ndarray, colour: np.ndarray, frame: Frame, box, grid: island.Grid, soft: np.ndarray, edge: np.ndarray,
             distance: np.ndarray | None = None) -> np.ndarray:
    """Puts a region's warped picture (with its alpha) on `target` (in `frame`) where it's
    the region's (`soft`, on `grid`, above a half) and drawn, faded into the background where
    it's less than `COAST` from the `edge` of what's shown (metres, on `grid`), and with a
    `distance` from the playable land (metres, on `grid`), faded past that. Which pixels of
    `box` it put down."""
    u0, v0, u1, v1 = box
    east, north = frame.centres(box)
    mine = (_sample(soft, grid, east, north) > 0.5) & (colour[..., 3] > 127)
    colour = colour[..., :3]
    if not mine.any():
        return mine
    coast = _sample(edge, grid, east, north)[mine]
    c = colour[mine].astype(np.float32)
    if distance is not None:
        far = _sample(np.minimum(distance, 4 * FADE_TO), grid, east, north, outside=4 * FADE_TO)[mine]
        fade = (np.clip((far - FADE_FROM) / (FADE_TO - FADE_FROM), 0, 1) * FADED)[:, None]
        c = c * (1 - fade) + c.mean(axis=1, keepdims=True) * 0.85 * fade
    rim = np.clip(coast / COAST, 0, 1)[:, None]
    c = np.asarray(BACKGROUND, np.float32) * (1 - rim) + c * rim
    target[v0:v1, u0:u1][mine] = np.clip(c, 0, 255).astype(np.uint8)
    return mine


def block_heights(heights: np.ndarray, k: int) -> np.ndarray:
    """Heights averaged over k x k blocks (what's known of each), row 0 north."""
    if k <= 1:
        return heights
    h, w = heights.shape[0] // k * k, heights.shape[1] // k * k
    cells = heights[:h, :w].reshape(h // k, k, w // k, k)
    known = np.isfinite(cells)
    count = known.sum(axis=(1, 3))
    return np.divide(np.where(known, cells, 0).sum(axis=(1, 3)), count, out=np.full(count.shape, np.nan, np.float32), where=count > 0).astype(np.float32)


def add_heights(target: Heights, local: Local, slot: dict, canvas: Canvas, grid: island.Grid, share: np.ndarray, bounds) -> None:
    """A region's heights (`local`, raised by its `lift`) onto `target`, each cell with the
    region's `share` of it (on `grid`) wherever the region has ground, over `bounds` (west,
    south, east, north).

    They're averaged over squares the size of a cell and read between them, which is what a
    grid turned on the atlas needs: the nearest square's height steps up and down a slope
    across a turned region, a crosshatch of steps as high as the slope over a few metres."""
    from scipy import ndimage

    frame = canvas.frame(target.size)
    k = max(1, round(frame.mpp / local.mpp))
    heights = block_heights(local.picture, k)
    mpp = local.mpp * k
    box = frame.box(bounds)
    east, north = frame.centres(box)
    weight = _sample(share, grid, east, north)
    x, z = island.rotate(east - slot["offset"][0], north - slot["offset"][1], -slot["rotation"])
    at = [(local.north - z) / mpp - 0.5, (x - local.west) / mpp - 0.5]
    known = np.isfinite(heights)
    total = ndimage.map_coordinates(np.where(known, heights, 0).astype(np.float32), at, order=1, mode="constant", cval=0.0)
    cover = ndimage.map_coordinates(known.astype(np.float32), at, order=1, mode="constant", cval=0.0)
    # Where under half of what's read between is known, it's past the region's ground.
    keep = (cover > 0.5) & (weight > 1e-3)
    u0, v0, u1, v1 = box
    target.total[v0:v1, u0:u1][keep] += weight[keep] * (total[keep] / cover[keep] + slot.get("lift", 0.0))
    target.weight[v0:v1, u0:u1][keep] += weight[keep]


def _drawn(colour: np.ndarray, heights: np.ndarray) -> np.ndarray:
    """A render's colour with an alpha that leaves out where nothing was drawn, there the
    background's colour so none of the black seeps in when it's warped."""
    drawn = np.isfinite(heights)
    out = np.empty(colour.shape[:2] + (4,), np.uint8)
    out[..., :3] = np.where(drawn[..., None], colour, np.asarray(BACKGROUND, np.float32)).astype(np.uint8)
    out[..., 3] = drawn * np.uint8(255)
    return out


def stands_in(owned: np.ndarray, grid: island.Grid, footprint: np.ndarray) -> bool:
    """Whether a model whose footprint is these points (`tld_surface.footprint`) stands in
    the region that `owned` (cells of `grid`) is: enough of it is (`STANDS_SHARE`,
    `LANDMARK_SHARE`)."""
    row, col = grid.cell_of(footprint[:, 0], footprint[:, 1])
    inside = (row >= 0) & (row < grid.size) & (col >= 0) & (col < grid.size)
    share = float(np.where(inside, owned[np.clip(row, 0, grid.size - 1), np.clip(col, 0, grid.size - 1)], False).mean())
    longest = float(np.ptp(footprint, axis=0).max())
    return share >= STANDS_SHARE or (longest >= LANDMARK and share >= LANDMARK_SHARE)


def in_the_way(spots: np.ndarray, footprint: np.ndarray, triangles: Callable[[], np.ndarray]) -> bool:
    """Whether a model goes `OVERHANG` or more above any of `spots` ([n, 3] east, up, north),
    where players go in other regions. `triangles` ([n, 3, 3], the same axes) is only asked
    for when some are within its `footprint`."""
    low, high = footprint.min(axis=0), footprint.max(axis=0)
    under = spots[((spots[:, [0, 2]] >= low) & (spots[:, [0, 2]] <= high)).all(axis=1)]
    if not len(under):
        return False
    a, b, c = triangles().transpose(1, 0, 2)
    area = (b[:, 2] - c[:, 2]) * (a[:, 0] - c[:, 0]) + (c[:, 0] - b[:, 0]) * (a[:, 2] - c[:, 2])
    flat = np.abs(area) > 1e-6  # not seen edge on from above
    a, b, c, area = a[flat], b[flat], c[flat], area[flat]
    for east, up, north in under:
        first = ((b[:, 2] - c[:, 2]) * (east - c[:, 0]) + (c[:, 0] - b[:, 0]) * (north - c[:, 2])) / area
        second = ((c[:, 2] - a[:, 2]) * (east - c[:, 0]) + (a[:, 0] - c[:, 0]) * (north - c[:, 2])) / area
        third = 1.0 - first - second
        over = (first >= 0) & (second >= 0) & (third >= 0)
        if ((first * a[:, 1] + second * b[:, 1] + third * c[:, 1])[over] > up + OVERHANG).any():
            return True
    return False


def local_rect(bounds, slot: dict, within) -> tuple[float, float, float, float] | None:
    """What `bounds` (west, south, east, north on the atlas) covers in a scene's own
    coordinates (min x, min z, max x, max z), within `within` (the same), or None if nothing."""
    corners = np.array([[bounds[0], bounds[1]], [bounds[2], bounds[1]], [bounds[0], bounds[3]], [bounds[2], bounds[3]]])
    x, z = island.rotate(corners[:, 0] - slot["offset"][0], corners[:, 1] - slot["offset"][1], -slot["rotation"])
    rect = (max(float(x.min()), within[0]), max(float(z.min()), within[1]), min(float(x.max()), within[2]), min(float(z.max()), within[3]))
    return rect if rect[0] < rect[2] and rect[1] < rect[3] else None


def owns_some(owned: np.ndarray, grid: island.Grid, bounds) -> bool:
    """Whether any cell of `owned` (on `grid`) is in `bounds` (west, south, east, north), or
    a cell beside them."""
    r0, c0 = grid.cell_of(bounds[0], bounds[3])
    r1, c1 = grid.cell_of(bounds[2], bounds[1])
    return bool(owned[max(0, int(r0) - 1):max(0, int(r1) + 2), max(0, int(c0) - 1):max(0, int(c1) + 2)].any())


def draw_region(assets, world: dict, region: str, slot: dict, ground: list[float], land: Territory, canvas: Canvas, deep: Deep,
                models: Models, textures: surface.Textures, water: Water, places: Places) -> None:
    """A region drawn from its scene: onto the deep level where the island is the region's,
    and onto the canvas's pictures and heights for the 3D view where its ground is shown.
    None of its models stand in the way of the other regions' `places`."""
    from scipy import ndimage

    index = land.names.index(region)
    owned = land.owner == index
    soft = ndimage.gaussian_filter(owned.astype(np.float32), 1.0)
    bounds = island.outline_box(owned, land.grid)
    # The 3D view's ground goes on past the island's edge: there it shows the region with
    # everything on it, as nothing stands there.
    reached = land.ground == index
    reached_soft = ndimage.gaussian_filter(reached.astype(np.float32), 1.0)
    beyond = ndimage.gaussian_filter((reached & (land.owner < 0)).astype(np.float32), 1.0)
    share = ndimage.gaussian_filter(reached.astype(np.float32), SEAM_BLEND / land.grid.cell)
    shown = island.outline_box(reached, land.grid)
    blended = (shown[0] - 3 * SEAM_BLEND, shown[1] - 3 * SEAM_BLEND, shown[2] + 3 * SEAM_BLEND, shown[3] + 3 * SEAM_BLEND)
    rect = local_rect(blended, slot, ground)

    def standing_here(footprint: np.ndarray) -> bool:
        return stands_in(owned, land.grid, footprint)

    parts = world["scenes"][region]["parts"]
    drawn = surface.build(assets, parts, slot["rotation"], tuple(slot["offset"]), models, rect, textures, standing_here, log=log,
                          lift=slot.get("lift", 0.0), in_the_way=partial(in_the_way, places.at[places.region != index]))
    for ground_part in drawn.grounds:
        x0, z0, x1, z1 = ground_part.rect
        corners = np.stack(island.to_atlas(slot, np.array([x0, x1, x1, x0]), np.array([z0, z0, z1, z1])), -1)
        canvas.edges.append((index, np.stack([corners, np.roll(corners, -1, axis=0)], 1)))
    for triangles, kind, colour in drawn.water:
        water.add(index, triangles, kind, colour)
    try:
        mpp = canvas.side / canvas.bare.shape[0]
        rgb, heights, light = surface.render(drawn, mpp / RENDER_SCALE, rect)
        north = rect[1] + rgb.shape[0] * mpp / RENDER_SCALE
        colour = Local(_drawn(surface.lit(rgb, light, surface.OUTDOOR_SHADE), heights), rect[0], north, mpp / RENDER_SCALE)
        tops = Local(heights, rect[0], north, mpp / RENDER_SCALE)
        del rgb, light
        rgb, heights, light = surface.render(drawn, mpp / RENDER_SCALE, rect, bare=True)
        bare = Local(_drawn(surface.lit(rgb, light, surface.OUTDOOR_SHADE), heights), rect[0], north, mpp / RENDER_SCALE)
        floor = Local(heights, rect[0], north, mpp / RENDER_SCALE)
        del rgb, light
        blocks = draw_deep(drawn, deep, slot, local_rect(bounds, slot, ground), owned, soft, land)
    finally:
        drawn.renderer.release()
    log(f"    {blocks} blocks of the deep level")
    # The 3D view shows the ground as it is: faded, it'd be grey hills.
    for target, picture, mask, box_of in ((canvas.bare, colour, beyond, shown), (canvas.bare, bare, soft, bounds), (canvas.overview, colour, reached_soft, shown)):
        frame = canvas.frame(target.shape[0])
        box = frame.box(box_of)
        lay_down(target, warp(picture, slot, frame, box), frame, box, land.grid, mask, land.ground_edge)
    add_heights(canvas.terrain, tops, slot, canvas, land.grid, share, blended)
    add_heights(canvas.ground, floor, slot, canvas, land.grid, share, blended)


def draw_deep(drawn: surface.Drawn, deep: Deep, slot: dict, rect, owned: np.ndarray, soft: np.ndarray, land: Territory) -> int:
    """A region onto the deep level's blocks where the island is its own, each drawn in
    its scene's coordinates over just what the block covers. How many blocks it drew on."""
    if rect is None:
        return 0
    count = 0
    fine = deep.mpp / RENDER_SCALE
    for bx, by in deep.over(island.outline_box(owned, land.grid)):
        frame = deep.frame(bx, by)
        if not owns_some(owned, land.grid, frame.bounds):
            continue
        # A metre more all round, for what the warp reads beside its edge.
        margin = (frame.bounds[0] - 1.0, frame.bounds[1] - 1.0, frame.bounds[2] + 1.0, frame.bounds[3] + 1.0)
        here = local_rect(margin, slot, rect)
        if here is None:
            continue
        rgb, heights, light = surface.render(drawn, fine, here)
        picture = Local(_drawn(surface.lit(rgb, light, surface.OUTDOOR_SHADE), heights), here[0], here[1] + rgb.shape[0] * fine, fine)
        del rgb, heights, light
        block = deep.get(bx, by)
        box = (0, 0, frame.width, frame.height)
        mine = lay_down(block[..., :3], warp(picture, slot, frame, box), frame, box, land.grid, soft, land.coast, land.distance)
        if mine.any():
            block[..., 3][mine] = 255
            deep.put(bx, by, block)
            count += 1
    return count


def write_deep(deep: Deep, base: np.ndarray, folder: str, canvas_zoom: int, land: Territory) -> int:
    """The deep level's tiles and every level between it and the canvas's (absolute zoom
    `canvas_zoom`) into `folder` (`<zoom>/<x>/<y>.webp`), each shrunk from the one below,
    only where something's drawn, the deepest only near the playable land (`DEEPEST_REACH`);
    and the canvas's level, `base` (changed in place), shrunk from them too, so that every
    level is drawn alike. How many tiles it wrote."""
    from concurrent.futures import ThreadPoolExecutor

    side = tiles.TILE
    pad = DEEP_MARGIN
    written = 0
    near = (land.owner >= 0) & (land.distance <= DEEPEST_REACH)

    def save(picture: Image.Image, path: str) -> None:
        picture.save(path, "WEBP", quality=DEEP_QUALITY, method=4)

    with ThreadPoolExecutor(max_workers=min(os.cpu_count() or 4, 16)) as pool:
        futures = []
        for bx, by in deep.drawn():
            # The block with a margin, so its edges shrink as the rest does.
            x0, y0 = bx * DEEP_BLOCK - pad, by * DEEP_BLOCK - pad
            raw = deep.read(x0, y0, x0 + DEEP_BLOCK + 2 * pad, y0 + DEEP_BLOCK + 2 * pad)
            level, drawn = Image.fromarray(np.ascontiguousarray(raw[..., :3])), raw[..., 3] > 0
            u0, v0 = bx * DEEP_BLOCK, by * DEEP_BLOCK
            n, margin = DEEP_BLOCK, pad
            for step in range(DEEP_ZOOMS, -1, -1):
                zoom = canvas_zoom + step
                count = n // side
                if step == DEEP_ZOOMS:
                    # Only the deepest is ever enlarged: its tiles' facing edges meet.
                    tiles.match_tile_edges(level, side, first=margin)
                if step == 0:
                    v0, u0 = by * count * side, bx * count * side
                    base[v0:v0 + n, u0:u0 + n] = np.asarray(level)[margin:margin + n, margin:margin + n]
                    break
                tx0, ty0 = TILE_X * 2 ** (zoom - TILE_ZOOM) + bx * count, TILE_Y * 2 ** (zoom - TILE_ZOOM) + by * count
                for i in range(count):
                    column = os.path.join(folder, str(zoom), str(tx0 + i))
                    for j in range(count):
                        u, v = margin + i * side, margin + j * side
                        if not drawn[v:v + side, u:u + side].any():
                            continue
                        if step == DEEP_ZOOMS:
                            west, north = deep.west + (u0 + i * side) * deep.mpp, deep.north - (v0 + j * side) * deep.mpp
                            if not owns_some(near, land.grid, (west, north - side * deep.mpp, west + side * deep.mpp, north)):
                                continue
                        os.makedirs(column, exist_ok=True)
                        futures.append(pool.submit(save, level.crop((u, v, u + side, v + side)), os.path.join(column, f"{ty0 + j}.webp")))
                        written += 1
                # Lanczos: sharp and without shimmer, where a box filter's would blur and every
                # other pixel's would flicker as the map moves.
                level = level.resize((level.width // 2, level.height // 2), Image.LANCZOS)
                drawn = drawn.reshape(drawn.shape[0] // 2, 2, drawn.shape[1] // 2, 2).any(axis=(1, 3))
                n, margin = n // 2, margin // 2
            while len(futures) > 4096:
                futures.pop(0).result()
        for future in futures:
            future.result()
    return written


def scaled(picture: Image.Image, size: tuple[int, int]) -> Image.Image:
    """An RGBA picture resampled to `size`, premultiplied so its edges don't darken."""
    if picture.size == size:
        return picture
    return picture.convert("RGBa").resize(size, Image.LANCZOS).convert("RGBA")


def lay_plans(base: Image.Image, scenes: dict, plans: dict[str, dict], plan_dir: str, origin: tuple[float, float], side: float) -> None:
    """Every interior's plan on the island's level."""
    mpp = side / base.width
    top = origin[1] + side
    for scene, entry in scenes.items():
        if entry["kind"] != "interior" or not plans.get(scene, {}).get("bounds"):
            continue
        b = entry["bounds"]
        w, h = round((b[2] - b[0]) / mpp), round((b[3] - b[1]) / mpp)
        if w < 1 or h < 1:
            continue
        with Image.open(os.path.join(plan_dir, f"{scene}.png")) as plan:
            picture = scaled(plan.convert("RGBA"), (w, h))
        base.paste(picture, (round((b[0] - origin[0]) / mpp), round((top - b[3]) / mpp)), picture)


def write_plan_tiles(base: Image.Image, scenes: dict, plans: dict[str, dict], plan_dir: str, out: str, origin: tuple[float, float],
                     side: float, levels: int) -> int:
    """The floor plans' levels: tiles only where an interior is, each the island's level
    enlarged (or the island's own deeper tile, if it has one) with the plans drawn sharp on
    top."""
    top = origin[1] + side
    pictures = {}
    for scene, entry in scenes.items():
        if entry["kind"] == "interior" and plans.get(scene, {}).get("bounds"):
            with Image.open(os.path.join(plan_dir, f"{scene}.png")) as plan:
                pictures[scene] = plan.convert("RGBA")
    written = 0
    for step in range(1, PLAN_ZOOMS + 1):
        zoom = TILE_ZOOM + levels + step
        n = 2 ** (levels + step)
        mpp = side / (n * tiles.TILE)
        wanted: dict[tuple[int, int], list[str]] = {}
        for scene in pictures:
            b = scenes[scene]["bounds"]
            for tx in range(int((b[0] - origin[0]) / mpp) // tiles.TILE, int((b[2] - origin[0]) / mpp) // tiles.TILE + 1):
                for ty in range(int((top - b[3]) / mpp) // tiles.TILE, int((top - b[1]) / mpp) // tiles.TILE + 1):
                    wanted.setdefault((tx, ty), []).append(scene)
        sized = {}
        for scene, picture in pictures.items():
            b = scenes[scene]["bounds"]
            size = (max(1, round((b[2] - b[0]) / mpp)), max(1, round((b[3] - b[1]) / mpp)))
            sized[scene] = scaled(picture, size)
        source = tiles.TILE / 2**step  # base pixels a tile covers
        for (tx, ty), here in sorted(wanted.items()):
            folder = os.path.join(out, "tiles", "surface", str(zoom), str(TILE_X * n + tx))
            path = os.path.join(folder, f"{TILE_Y * n + ty}.webp")
            if os.path.exists(path):
                with Image.open(path) as deeper:
                    tile = deeper.convert("RGB")
            else:
                tile = base.crop((round(tx * source), round(ty * source), round((tx + 1) * source), round((ty + 1) * source))).resize((tiles.TILE, tiles.TILE), Image.BICUBIC)
            for scene in here:
                b = scenes[scene]["bounds"]
                x, y = round((b[0] - origin[0]) / mpp) - tx * tiles.TILE, round((top - b[3]) / mpp) - ty * tiles.TILE
                tile.paste(sized[scene], (x, y), sized[scene])
            os.makedirs(folder, exist_ok=True)
            tile.save(path, "WEBP", quality=88, method=4)
            written += 1
    return written


# --- game.json ------------------------------------------------------------------------------


def map_tiles(scenes: dict, plans: dict[str, dict], levels: int) -> dict:
    """The map's `tiles` in game.json. The island's pictures stop at the deep level, and the
    floor plans', deeper, are a part of their own (`parts`) around every interior with a
    plan: one source to the plans' depth would have the app ask for island tiles that aren't
    there, and show nothing in their place."""
    island_top, plans_top = TILE_ZOOM + levels + DEEP_ZOOMS, TILE_ZOOM + levels + PLAN_ZOOMS
    source = {"url": "tiles/surface/{z}/{x}/{y}.webp", "tileSize": tiles.TILE, "minNativeZoom": TILE_ZOOM,
              "maxNativeZoom": island_top, "maxZoom": plans_top + EXTRA_ZOOM}
    drawn = [e["bounds"] for s, e in scenes.items() if e["kind"] == "interior" and plans.get(s, {}).get("bounds")]
    if drawn and plans_top > island_top:
        source["parts"] = [{"minEast": min(b[0] for b in drawn), "maxEast": max(b[2] for b in drawn),
                            "minNorth": min(b[1] for b in drawn), "maxNorth": max(b[3] for b in drawn),
                            "maxNativeZoom": plans_top}]
    return source


def update_game_json(out: str, scenes: dict, plans: dict[str, dict], origin: tuple[float, float], side: float, levels: int) -> None:
    """The map in game.json: its areas (regions first, with their outlines, then interiors
    under their region), tiles and projection. Categories and groups are written by hand."""
    path = os.path.join(out, "game.json")
    with open(path, encoding="utf-8") as f:
        game = json.load(f)
    order = [s for s, e in scenes.items() if e["kind"] == "region"]
    areas = []
    for scene in order:
        b = scenes[scene]["bounds"]
        areas.append({"name": scenes[scene]["name"], "scene": scene, "minEast": b[0], "maxEast": b[2], "minNorth": b[1], "maxNorth": b[3],
                      "outline": scenes[scene]["outline"]})
    for region in order:
        for scene, e in sorted(scenes.items(), key=lambda kv: kv[1]["name"]):
            if e["kind"] == "interior" and e["region"] == region:
                b = e["bounds"]
                areas.append({"name": e["name"], "scene": scene, "parent": scenes[region]["name"], "minEast": b[0], "maxEast": b[2], "minNorth": b[1], "maxNorth": b[3]})
    game["maps"] = [{
        "id": MAP_ID,
        "name": MAP_NAME,
        "areas": areas,
        "layers": ["surface"],
        "background": "#%02x%02x%02x" % BACKGROUND,
        "tiles": map_tiles(scenes, plans, levels),
        "projection": {"east": "x", "north": "z", "up": "y", "minEast": origin[0], "maxEast": origin[0] + side, "minNorth": origin[1],
                       "maxNorth": origin[1] + side, "tileZoom": TILE_ZOOM, "tileX": TILE_X, "tileY": TILE_Y},
    }]
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(game, f, indent=1, ensure_ascii=False)
        f.write("\n")


# --- the 3D view --------------------------------------------------------------------------


class Water:
    """The 3D view's water.

    Rivers are each region's own where the island is that region's, at their own height,
    made of `WATER_CELL` squares, a row of them one rectangle: their edges are under the
    ground around them.

    The sea is one surface all over the map, of `SEA_CELL` squares, cut to `WATER_CELL` ones
    along its edges: at each region's own sea's height where the island is that region's
    (the regions' seas aren't at one height), and evened out between them past the coast.
    Wherever the ground is higher it hides the sea, which is how the sea gets its shore. On a
    region's own ground it's only where the game has it: the ice of a frozen bay can lie
    lower than the open water past it. There's none where a region without a sea is, nor in
    the gaps between regions inside the island."""

    def __init__(self, land: Territory):
        self.land = land
        self.split = max(1, round(land.grid.cell / WATER_CELL))
        self.cell = land.grid.cell / self.split
        self.size = land.grid.size * self.split
        self.found: dict[tuple, list[tuple[np.ndarray, np.ndarray]]] = {}
        self.seas: dict[int, list[np.ndarray]] = {}  # the heights of each region's sea's triangles
        self.sea_colours: list[tuple[int, ...]] = []
        self.ocean = np.zeros((self.size, self.size), bool)  # where the regions have their sea

    def add(self, region: int, triangles: np.ndarray, kind: str, colour: tuple[float, float, float]) -> None:
        """A region's water surfaces ([n, 3, 3] east, up, north), "sea" or "river"."""
        key = (kind, *(int(round(c * 255)) for c in colour))
        if kind == "sea":
            self.seas.setdefault(region, []).append(triangles[..., 1].mean(axis=1))
            self.sea_colours.append(key[1:])
            # On its ground past the island's edge too.
            if (found := self._over(triangles, self.land.ground == region)) is not None:
                heights, c0, r0 = found
                self.ocean[r0:r0 + heights.shape[0], c0:c0 + heights.shape[1]] |= np.isfinite(heights)
        elif (found := self._over(triangles, self.land.owner == region)) is not None:
            self.found.setdefault(key, []).append(self._rectangles(*found))

    def _over(self, triangles: np.ndarray, where: np.ndarray) -> tuple[np.ndarray, int, int] | None:
        """The heights of water surfaces on the grid of `WATER_CELL` squares, NaN beside them
        and off the territory's cells of `where`: the part they're on, and its first column
        and row. None when that's off the grid."""
        from PIL import ImageDraw

        g = self.land.grid
        top = g.min_north + g.size * g.cell
        cols = (triangles[..., 0] - g.min_east) / self.cell
        rows = (top - triangles[..., 2]) / self.cell
        c0, r0 = max(0, math.floor(cols.min())), max(0, math.floor(rows.min()))
        c1, r1 = min(self.size, math.ceil(cols.max()) + 1), min(self.size, math.ceil(rows.max()) + 1)
        if c1 <= c0 or r1 <= r0:
            return None
        height = Image.new("F", (c1 - c0, r1 - r0), float("nan"))
        draw = ImageDraw.Draw(height)
        for tri, y in zip(np.stack([cols - c0, rows - r0], axis=-1), triangles[..., 1].mean(axis=1)):
            draw.polygon([tuple(p) for p in tri.tolist()], fill=float(y))
        heights = np.asarray(height)
        wet = np.isfinite(heights) & where[np.arange(r0, r1)[:, None] // self.split, np.arange(c0, c1)[None] // self.split]
        return np.where(wet, np.round(heights, 1), np.nan), c0, r0

    def ocean_at(self, east: np.ndarray, north: np.ndarray) -> np.ndarray:
        """Where a region has its sea in the game, on the grid of these eastings (columns) and
        northings (rows)."""
        g = self.land.grid
        cols = np.floor((east - g.min_east) / self.cell).astype(int)
        rows = np.floor((g.min_north + g.size * g.cell - north) / self.cell).astype(int)
        inside = ((rows >= 0) & (rows < self.size))[:, None] & ((cols >= 0) & (cols < self.size))[None]
        return self.ocean[np.ix_(np.clip(rows, 0, self.size - 1), np.clip(cols, 0, self.size - 1))] & inside

    def _rectangles(self, heights: np.ndarray, c0: int, r0: int) -> tuple[np.ndarray, np.ndarray]:
        """Each row's runs of cells at one height as rectangles: positions and faces."""
        g = self.land.grid
        top = g.min_north + g.size * g.cell
        same = np.isfinite(heights)
        starts = same & ~np.pad(same[:, :-1] & (heights[:, :-1] == heights[:, 1:]), ((0, 0), (1, 0)))
        row, first = np.nonzero(starts)
        run = np.cumsum(starts.ravel())[same.ravel()] - 1  # the run each wet cell is in
        last = np.zeros(len(row), np.int64)
        np.maximum.at(last, run, np.nonzero(same.ravel())[0] % heights.shape[1])
        y = heights[row, first]
        west, east = g.min_east + (c0 + first) * self.cell, g.min_east + (c0 + last + 1) * self.cell
        north, south = top - (r0 + row) * self.cell, top - (r0 + row + 1) * self.cell
        positions = np.stack([np.stack([west, y, south], 1), np.stack([east, y, south], 1), np.stack([east, y, north], 1),
                              np.stack([west, y, north], 1)], 1).reshape(-1, 3)
        base = np.arange(len(row), dtype=np.uint32)[:, None] * 4
        faces = (base + np.array([[0, 1, 2, 0, 2, 3]], np.uint32)).reshape(-1, 3)
        return positions.astype(np.float32), faces

    def _owners(self, east: np.ndarray, north: np.ndarray, outside: np.ndarray) -> np.ndarray:
        """Each point's region; -1 on land no region's, -2 out at sea (`outside`: `sea_cells`)."""
        g = self.land.grid
        row, col = g.cell_of(east, north)
        on = (row >= 0) & (row < g.size) & (col >= 0) & (col < g.size)
        r, c = np.clip(row, 0, g.size - 1), np.clip(col, 0, g.size - 1)
        return np.where(on, np.where(outside[r, c], -2, self.land.owner[r, c]), -2)

    def _sea_of(self) -> np.ndarray:
        """Each region's own sea's height (the median of its sea's), by its owner number + 2;
        NaN for a region with none, a gap and the open sea."""
        sea_of = np.full(len(self.land.names) + 2, np.nan)
        for r, h in self.seas.items():
            sea_of[r + 2] = float(np.median(np.concatenate(h)))
        return sea_of

    def surface(self, west: float, south: float, side: float) -> np.ndarray | None:
        """The sea's height over the map's square (`west`, `south`, `side` metres) on a grid of
        `SEA_CELL` from its north-west corner, which reaches as far as the square or a little
        further; None if no region has a sea. Each region's own where the island is that
        region's, between them from the nearest, evened out: the sea slopes too gently to see."""
        from scipy import ndimage

        if not self.seas:
            return None
        n = math.ceil(side / SEA_CELL)
        steps = np.arange(n + 1) * SEA_CELL
        east, north = np.meshgrid(west + steps, south + n * SEA_CELL - steps)
        heights = self._sea_of()[self._owners(east, north, sea_cells(self.land)) + 2]
        known = np.isfinite(heights)
        _, (rows, cols) = ndimage.distance_transform_edt(~known, return_indices=True)
        heights = heights[rows, cols]
        for _ in range(SEA_EVENING):
            padded = np.pad(heights, 1, mode="edge")
            even = (padded[:-2, 1:-1] + padded[2:, 1:-1] + padded[1:-1, :-2] + padded[1:-1, 2:]) / 4
            heights = np.where(known, heights, even)
        return heights

    def sea(self, west: float, south: float, side: float, sunk: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray] | None:
        """The sea over the map's square (`west`, `south`, `side` metres): positions and faces,
        or None if no region has one. It's where the regions have it in the game, and where
        `sunk` (a grid of the square, row 0 north) says there's no ground of theirs or it was
        brought down under the sea, a region with no sea of its own and gaps inside the
        island included. Without `sunk`, all over the open sea."""
        if (heights := self.surface(west, south, side)) is None:
            return None
        n = heights.shape[0] - 1
        north = south + n * SEA_CELL
        steps = np.arange(n + 1) * SEA_CELL
        k = round(SEA_CELL / WATER_CELL)
        middle = (np.arange(n * k) + 0.5) * WATER_CELL
        open_sea = sea_cells(self.land) if sunk is None else None
        positions = [np.stack([*np.meshgrid(west + steps, north - steps), heights], axis=-1)[..., [0, 2, 1]].reshape(-1, 3)]
        faces = []
        count = (n + 1) ** 2
        for r in range(n):
            y = middle[r * k:(r + 1) * k]
            wet = self.ocean_at(west + middle, north - y)
            if sunk is None:
                wet |= self._owners(*np.meshgrid(west + middle, north - y), open_sea) == -2
            else:
                per = side / sunk.shape[0]
                rows = np.clip(((y - (n * SEA_CELL - side)) / per).astype(int), 0, sunk.shape[0] - 1)
                wet |= sunk[np.ix_(rows, np.clip((middle / per).astype(int), 0, sunk.shape[0] - 1))]
            squares = wet.reshape(k, n, k).transpose(1, 0, 2)
            whole = squares.all(axis=(1, 2))
            col = np.nonzero(whole)[0]
            sw, se = (r + 1) * (n + 1) + col, (r + 1) * (n + 1) + col + 1
            ne, nw = r * (n + 1) + col + 1, r * (n + 1) + col
            faces += [np.stack([sw, se, ne], 1), np.stack([sw, ne, nw], 1)]
            col = np.nonzero(squares.any(axis=(1, 2)) & ~whole)[0]
            if not len(col):
                continue
            # The runs of wet cells in each row of a square the sea's edge goes through.
            edge = np.diff(np.pad(squares[col].astype(np.int8), ((0, 0), (0, 0), (1, 1))), axis=2)
            at, line, first = np.nonzero(edge == 1)
            last = np.nonzero(edge == -1)[2]
            corners = []
            for down, along in ((line + 1, first), (line + 1, last), (line, last), (line, first)):
                c, v, u = col[at], down / k, along / k
                up = (heights[r, c] * (1 - u) + heights[r, c + 1] * u) * (1 - v) + (heights[r + 1, c] * (1 - u) + heights[r + 1, c + 1] * u) * v
                corners.append(np.stack([west + (c + u) * SEA_CELL, up, north - (r + v) * SEA_CELL], 1))
            positions.append(np.stack(corners, 1).reshape(-1, 3))
            faces.append((count + np.arange(len(at))[:, None] * 4 + np.array([[0, 1, 2, 0, 2, 3]])).reshape(-1, 3))
            count += 4 * len(at)
        return np.concatenate(positions).astype(np.float32), np.concatenate(faces).astype(np.uint32)

    def write(self, out: str, west: float, south: float, side: float, sunk: np.ndarray | None = None) -> list[dict]:
        """Writes the rivers and the sea over the map's square into `out`'s `3d` folder, one
        file a kind and colour, and says how the app has to show them. `sunk`: as `sea`."""
        found = dict(self.found)
        if (sea := self.sea(west, south, side, sunk)) is not None:
            colour = max(set(self.sea_colours), key=self.sea_colours.count)
            found[("sea", *colour)] = found.get(("sea", *colour), []) + [sea]
        listed = []
        for i, ((kind, *colour), pieces) in enumerate(sorted(found.items())):
            file = f"3d/water-{i}.bin"
            mesh3d.write_mesh(os.path.join(out, file), *mesh3d.merge(pieces))
            listed.append({"file": file, "color": colour, "cover": WATER_COVER[kind]})
        return listed


def even_slopes(picture: np.ndarray, heights: np.ndarray, mpp: float, filled: np.ndarray | None = None, usual: np.ndarray | None = None) -> None:
    """A picture of the 3D view's ground (uint8, changed in place, `mpp` metres a pixel) with
    its steep slopes in even colours (`mesh3d.without_streaks`) and its walls rock (`ROCK`),
    a band of rows at a time. `heights` are the ground's over the same square, at any size:
    enlarged to the picture's a band at a time too, as all at once they'd be a gigabyte.
    `filled` (on their grid, 0 to 1) is how much of the rock its walls are left without, and
    how far their shade is lightened towards the land's `usual` colour (by default the
    picture's own, `_usual`)."""
    source = Image.fromarray(heights.astype(np.float32))
    plain = Image.fromarray(filled.astype(np.float32)) if filled is not None else None
    if filled is not None and usual is None:
        usual = _usual(picture)
    rows, side = picture.shape[0], picture.shape[1]
    scale = source.height / rows
    margin = math.ceil(max(STEEP_BLUR + STEEP_SPREAD, 2 * ROCK_SPREAD[0]) / mpp) + 4
    for top in range(0, rows, STEEP_ROWS):
        a, b = max(0, top - margin), min(rows, top + STEEP_ROWS + margin)
        fine = np.asarray(source.resize((side, b - a), Image.BILINEAR, box=(0, a * scale, source.width, b * scale)))
        part = mesh3d.without_streaks(picture[a:b].astype(np.float32), fine, mpp, STEEP, STEEP_BLUR, STEEP_SPREAD)
        walls = rock(fine, mpp)
        if filled is not None:
            few = np.asarray(plain.resize((side, b - a), Image.BILINEAR, box=(0, a * scale, source.width, b * scale)))
            walls = walls * (1.0 - few)
            darker = np.clip((usual.mean() - part.mean(axis=2)) / SHADE, 0.0, 1.0)
            part += (usual - part) * (SMOOTH_LIGHTEN * few * darker)[..., None]
        part += (np.asarray(ROCK, np.float32) - part) * walls[..., None]
        picture[top:top + STEEP_ROWS] = np.clip(part[top - a:top - a + STEEP_ROWS] + 0.5, 0, 255).astype(np.uint8)


def rock(heights: np.ndarray, mpp: float) -> np.ndarray:
    """How much of each pixel of a picture of the ground (`heights` at its size, `mpp` metres
    a pixel) is a wall's rock: from `ROCK_STEEP`'s first slope to its second, and past it as
    far as `ROCK_SPREAD` has: below the wall's middle height nearby, past its foot, and
    otherwise past its top. Its edge is softened over a metre either side."""
    from scipy import ndimage

    gy, gx = np.gradient(heights, mpp)
    share = np.clip((np.hypot(gx, gy) - ROCK_STEEP[0]) / (ROCK_STEEP[1] - ROCK_STEEP[0]), 0.0, 1.0).astype(np.float32)
    if not share.any():
        return share
    foot, top = (2 * round(spread / mpp) + 1 for spread in ROCK_SPREAD)
    weight = ndimage.uniform_filter(share, foot)
    middle = ndimage.uniform_filter(share * heights, foot) / np.maximum(weight, 1e-6)
    below = (weight > 0) & (heights < middle)
    share = np.where(below, ndimage.maximum_filter(share, foot), ndimage.maximum_filter(share, top))
    return ndimage.uniform_filter(share, max(1, round(2 / mpp)))


def broad_walls(heights: np.ndarray, mpp: float) -> np.ndarray:
    """Where a wall's rock (`rock`) is `SMOOTH_WIDTH` wide or more on the map, not the thin
    line a cliff is, and what goes on from there, within `SMOOTH_REACH`."""
    from scipy import ndimage

    any_rock = rock(heights, mpp)
    walls = any_rock > 0.5
    across = 2 * round(SMOOTH_WIDTH / 2 / mpp) + 1
    broad = walls & ndimage.maximum_filter(ndimage.minimum_filter(walls, across), across + 4)
    return ndimage.binary_dilation(broad, iterations=max(1, round(SMOOTH_REACH / mpp)), mask=any_rock > 0)


def bare_slopes(canvas: Canvas, land: Territory, heights: np.ndarray) -> np.ndarray:
    """How much of each cell of `heights` (on a grid of the map's square, row 0 north) is a
    slope the game left bare, away from where players go (`BARE_AWAY`), 0 to 1."""
    size = heights.shape[0]
    away = _sample(np.nan_to_num(land.distance, nan=1e9, posinf=1e9), land.grid, *canvas.frame(size).centres((0, 0, size, size)), outside=1e9)
    steep = np.hypot(*np.gradient(heights, canvas.side / size))
    first, second = BARE_STEEP
    return (np.clip(away / BARE_AWAY - 1.0, 0.0, 1.0) * np.clip((steep - first) / (second - first), 0.0, 1.0)).astype(np.float32)


def snow(assets, world: dict) -> np.ndarray | None:
    """The snow the ground's detail is made of: `DETAIL_LAYERS`' textures as `DETAIL_REGION`'s
    terrains have them, half and half, in shades of grey. None when the game has none of them."""
    scenes = [Hierarchy(assets, assets.asset(p)) for p in world["scenes"][DETAIL_REGION]["parts"] if not surface.skipped(p)]
    found: dict[str, Image.Image] = {}
    for _, _, _, td in surface.terrains(assets, scenes):
        owner = td["_ref"][0]
        for pptr in td["m_SplatDatabase"]["m_TerrainLayers"]:
            layer = assets.deref(owner, pptr)
            texture = layer and assets.resolve(layer[0][0], layer[1]["m_DiffuseTexture"])
            name = texture and assets.tt(texture).get("m_Name")
            if name in DETAIL_LAYERS and name not in found:
                found[name] = assets.obj(texture).read().image.convert("RGB")
    if len(found) < len(DETAIL_LAYERS):
        log(f"  no detail up close: {DETAIL_REGION} has none of {sorted(set(DETAIL_LAYERS) - set(found))}")
        return None
    side = max(image.width for image in found.values())
    mixed = np.mean([np.asarray(image.resize((side, side), Image.LANCZOS), np.float32) for image in found.values()], axis=0)
    return np.asarray(Image.fromarray(np.clip(mixed + 0.5, 0, 255).astype(np.uint8)).convert("L"), np.float32)


def write_detail(snow: np.ndarray, out: str, side: float, ground_zoom: int, brightness: float) -> dict:
    """A picture of `snow`'s grain (`snow` is one repeat of it) for each of `DETAIL_ZOOMS`, on
    a map `side` metres across whose closest ground pictures are at `ground_zoom` and of land
    this bright in the middle (`detail_rgba`): what `write_ground` puts in the index."""
    from scipy import ndimage

    folder = os.path.join(out, "3d", "ground-detail")
    if os.path.isdir(folder):
        shutil.rmtree(folder)
    os.makedirs(folder)
    ground, source = float(snow.mean()), Image.fromarray(snow)
    # The view draws a zoom's tiles where they'd be about their size on screen: from where the
    # closest pictures are drawn twice their size.
    lo = ground_zoom + 1 - int(math.log2(DETAIL_TILE / GROUND_TILE))
    hi = lo + DETAIL_ZOOMS - 1
    for zoom in range(lo, hi + 1):
        tile = side / 2 ** (zoom - TILE_ZOOM)
        # A whole number of repeats (a power of two, so the picture stays DETAIL_TILE pixels)
        repeats = 2 ** max(0, round(math.log2(tile / DETAIL_REPEAT)))
        pixel = tile / DETAIL_TILE
        grain = np.asarray(source.resize((DETAIL_TILE // repeats,) * 2, Image.BOX), np.float32)
        grain = (grain - ndimage.gaussian_filter(grain, DETAIL_COARSEST / pixel, mode="wrap")) / ground
        picture = np.tile(detail_rgba(grain, brightness), (repeats, repeats, 1))
        Image.fromarray(picture, "RGBA").save(os.path.join(folder, f"{zoom}.webp"), lossless=True, exact=True, method=6)
    return {"url": "3d/ground-detail/{z}.webp", "tileSize": DETAIL_TILE, "minNativeZoom": lo, "maxNativeZoom": hi}


def detail_rgba(grain: np.ndarray, ground: float) -> np.ndarray:
    """A picture that, laid over ground of `ground` brightness, makes each pixel lighter or
    darker by its share in `grain` (-0.05: 5% darker): white or black, as see-through as that
    takes. On other ground it darkens as much (a share of what's there) and lightens more on
    darker ground and less on lighter: made for the land's middle brightness, sunlit snow is
    left a level or two (in 255) darker on the whole, where made for the snow white specks
    stood out on the shaded ground and ice."""
    lighter = grain > 0
    alpha = np.where(lighter, grain * ground / (255.0 - ground), -grain)
    rgba = np.zeros((*grain.shape, 4), np.uint8)
    rgba[lighter, :3] = 255
    rgba[..., 3] = np.clip(alpha * 255 + 0.5, 0, 255).astype(np.uint8)
    return rgba


def painted(canvas: Canvas, size: int) -> np.ndarray:
    """Which cells of a `size` grid of the map's square (row 0 north) a region drew the 3D
    view's ground pictures on, both of them: not the background there. Specks of the
    background's colour a few cells across in the middle of a picture are counted as drawn."""
    from scipy import ndimage
    blank = np.zeros((size, size), bool)
    for picture in (canvas.bare, canvas.overview):
        step = picture.shape[0] // size
        middle = picture[step // 2::step, step // 2::step]
        blank |= (middle == np.asarray(BACKGROUND, np.uint8)).all(axis=2)
    blank = np.pad(blank, 2, constant_values=True)  # none drawn past the square either
    return ~ndimage.binary_opening(blank, iterations=2)[2:-2, 2:-2]


def smooth_fill(values: np.ndarray, known: np.ndarray) -> np.ndarray:
    """`values` (rows, columns[, channels]) where `known`, and smoothly between them where
    not: each level of a pyramid fills its gaps from the level above, which averages what's
    known (push-pull)."""
    from scipy import ndimage

    stack = values[..., None] if values.ndim == 2 else values
    weight = known.astype(np.float32)
    data = np.where(known[..., None], stack, 0.0).astype(np.float32)
    levels = []
    while min(weight.shape) > 1 and not (weight > 0).all():
        levels.append((data, weight))
        h, w = weight.shape
        pad = ((0, h % 2), (0, w % 2))
        weight2 = np.pad(weight, pad)
        data2 = np.pad(data * weight[..., None], (*pad, (0, 0)))
        weight = weight2[0::2, 0::2] + weight2[1::2, 0::2] + weight2[0::2, 1::2] + weight2[1::2, 1::2]
        total = data2[0::2, 0::2] + data2[1::2, 0::2] + data2[0::2, 1::2] + data2[1::2, 1::2]
        data = np.divide(total, weight[..., None], out=np.zeros_like(total), where=weight[..., None] > 0)
        weight = np.minimum(weight, 1.0)
    for fine, fine_weight in reversed(levels):
        h, w = fine_weight.shape
        up = np.stack([ndimage.zoom(data[..., c], (h / data.shape[0], w / data.shape[1]), order=1, mode="nearest", grid_mode=True)
                       for c in range(data.shape[2])], -1)
        data = fine * fine_weight[..., None] + up * (1.0 - fine_weight[..., None])
    out = data if values.ndim == 3 else data[..., 0]
    return out.astype(values.dtype)


def fill_land(canvas: Canvas, heights: list[np.ndarray], gaps: np.ndarray, shore: np.ndarray) -> None:
    """Fills the land no region's ground reaches (`gaps`, on the heights' grid) from the ground
    round it, smoothly: the gaps between regions inside the island and the land past those
    without a coast. Their heights (in place, each of `heights`) come down to `shore` where
    they meet the sea (its heights there, NaN elsewhere); and the 3D view's pictures. Else
    they'd be holes, or pools of sea the game hasn't."""
    from scipy import ndimage

    size = gaps.shape[0]
    parts, _ = ndimage.label(gaps)
    margin = INLAND_MARGIN
    usual = _usual(canvas.bare)  # for both, else the land changes colour where the view changes pictures
    for index, found in enumerate(ndimage.find_objects(parts), 1):
        rows, cols = found
        r0, r1 = max(0, rows.start - margin), min(size, rows.stop + margin)
        c0, c1 = max(0, cols.start - margin), min(size, cols.stop + margin)
        hole = parts[r0:r1, c0:c1] == index
        edge = shore[r0:r1, c0:c1]
        for grid in heights:
            block = grid[r0:r1, c0:c1]
            given = np.where(np.isfinite(block), block, edge)
            known = np.isfinite(given) & ~hole
            if not known.any():
                continue
            filled = smooth_fill(np.where(known, given, 0.0), known)
            # Relaxed a little more, so the ground has no creases where the pyramid's levels meet.
            for _ in range(INLAND_RELAX):
                padded = np.pad(filled, 1, mode="edge")
                filled = np.where(known, filled, (padded[:-2, 1:-1] + padded[2:, 1:-1] + padded[1:-1, :-2] + padded[1:-1, 2:]) / 4)
            block[hole] = filled[hole]
            del given, known, filled
        for picture in (canvas.bare, canvas.overview):
            k = picture.shape[0] // size
            around = ndimage.binary_dilation(hole, iterations=2)
            if max(r1 - r0, c1 - c0) * k <= FILL_EXACT:
                _fill_exact(picture[r0 * k:r1 * k, c0 * k:c1 * k], around, k, canvas.side / picture.shape[0], usual)
            else:
                _fill_coarse(picture, around, (r0, r1, c0, c1), k, canvas.side / picture.shape[0], usual)


def slope_shore(heights: list[np.ndarray], gaps: np.ndarray, sea: np.ndarray, mpp: float) -> None:
    """Slopes the filled land (`gaps`; each of `heights`, in place) down into the sea (`sea`)
    over its last `SHORE_SLOPE`, from `SHORE_HEIGHT` above it to `SHORE_DEPTH` under it."""
    from scipy import ndimage

    distance = ndimage.distance_transform_edt(~sea).astype(np.float32) * mpp
    drop = (SHORE_HEIGHT + SHORE_DEPTH) * np.clip(1.0 - distance / SHORE_SLOPE, 0.0, 1.0)
    for grid in heights:
        np.subtract(grid, drop, out=grid, where=gaps)


def trim_edges(canvas: Canvas, land: Territory, drawn: np.ndarray, gaps: np.ndarray, ground: np.ndarray) -> np.ndarray:
    """The cells of the regions' ground (`drawn`, its heights `ground`, on a grid of the map's
    square, row 0 north) to fill anew: those within `EDGE_TRIM` of land no region's terrain
    reaches (`gaps`), along a line that wanders by `EDGE_WANDER` and not within
    twice `HELD` of where players go, and those by the walls where two regions' grounds meet
    far apart (`cliffs`), not within `CLIFF_HELD` of there. Their pictures are cleared to the
    background colour, so that they're filled with the gaps (`fill_land`)."""
    from scipy import ndimage

    size = gaps.shape[0]
    frame = canvas.frame(size)
    wandering = wander((size, size), EDGE_WANDER / frame.mpp)
    near = _sample(np.nan_to_num(land.distance, nan=1e9, posinf=1e9), land.grid, *frame.centres((0, 0, size, size)), outside=1e9)
    cut = cliffs(canvas, land, ground, wandering) & (near > CLIFF_HELD)
    if gaps.any():
        reach = ndimage.distance_transform_edt(~gaps).astype(np.float32) * frame.mpp
        cut |= (reach < EDGE_TRIM + EDGE_WANDER * wandering) & (near > 2 * HELD)
        del reach
    del wandering, near
    cut &= drawn
    for picture in (canvas.bare, canvas.overview):
        _clear(picture, cut)
    return cut


def cliffs(canvas: Canvas, land: Territory, ground: np.ndarray, wandering: np.ndarray) -> np.ndarray:
    """The cells of `ground` (heights on a grid of the map's square, row 0 north) by a wall
    where two regions' grounds meet, or one's terrain ends (`terrain_walls`): the higher it is,
    the further from it. `wandering`: the noise its line follows (`wander`)."""
    from scipy import ndimage

    frame = canvas.frame(ground.shape[0])
    whose = _sample(land.ground.astype(np.float32), land.grid, *frame.centres((0, 0, *ground.shape)), order=0, outside=-1.0).astype(np.int16)
    seam = np.zeros(ground.shape, bool)
    seam[1:] |= (whose[1:] != whose[:-1]) & (whose[1:] >= 0) & (whose[:-1] >= 0)
    seam[:, 1:] |= (whose[:, 1:] != whose[:, :-1]) & (whose[:, 1:] >= 0) & (whose[:, :-1] >= 0)
    del whose
    span = 2 * max(1, round(CLIFF_SPAN / frame.mpp)) + 1
    given = np.isfinite(ground)
    rise = (ndimage.maximum_filter(np.where(given, ground, -np.inf), span) - ndimage.minimum_filter(np.where(given, ground, np.inf), span))
    seam &= given & (rise > CLIFF)
    seam |= terrain_walls(canvas, land, ground)
    if not seam.any():
        return seam
    distance, (rows, cols) = ndimage.distance_transform_edt(~seam, return_indices=True)
    reach = np.minimum(CLIFF_SHARE * rise[rows, cols], CLIFF_REACH) * (1.0 + 0.25 * wandering)
    return distance * frame.mpp < reach


def terrain_walls(canvas: Canvas, land: Territory, ground: np.ndarray) -> np.ndarray:
    """The cells of `ground` (heights on a grid of the map's square, row 0 north) on the walls
    a region's terrains end in (`canvas.edges`, `WALL_STEP`), away from where players go."""
    from scipy import ndimage

    size = ground.shape[0]
    mpp = canvas.side / size
    walls = np.zeros(ground.shape, bool)

    def cells(at: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        rows, cols = ((canvas.min_north + canvas.side - at[:, 1]) / mpp).astype(int), ((at[:, 0] - canvas.min_east) / mpp).astype(int)
        return np.clip(rows, 0, size - 1), np.clip(cols, 0, size - 1)

    for region, edges in canvas.edges:
        for start, end in edges:
            length = float(np.hypot(*(end - start)))
            along = (end - start) / length
            at = start + (np.arange(int(length / mpp)) + 0.5)[:, None] * mpp * along
            row, col = land.grid.cell_of(at[:, 0], at[:, 1])
            on = (row >= 0) & (row < land.grid.size) & (col >= 0) & (col < land.grid.size)
            at, row, col = at[on], row[on], col[on]
            beside = [ground[cells(at + steps * mpp * np.array([-along[1], along[0]]))] for steps in (-4, -2, 2, 4)]
            step = np.abs(beside[2] - beside[1]) - 2 * np.maximum(np.abs(beside[1] - beside[0]), np.abs(beside[3] - beside[2]))
            found = (land.ground[row, col] == region) & (land.distance[row, col] > WALL_AWAY) & (step > WALL_STEP)
            parts, count = ndimage.label(ndimage.binary_closing(found, iterations=2))
            long = np.flatnonzero(np.bincount(parts, minlength=count + 1) * mpp >= WALL_LENGTH)
            walls[cells(at[np.isin(parts, long[long > 0])])] = True
    return walls


def closed_in(sea: np.ndarray, ocean: np.ndarray) -> np.ndarray:
    """The parts of the `sea` no region drew that aren't joined to the map's edge, a notch
    between the grounds of regions, but for those by one's own sea (`ocean`): a hole in the
    land with a pool in it."""
    from scipy import ndimage

    parts, count = ndimage.label(sea)
    outside = np.concatenate([parts[0], parts[-1], parts[:, 0], parts[:, -1], parts[ndimage.binary_dilation(ocean, iterations=2)]])
    return ~np.isin(parts, np.append(outside, 0)) if count else np.zeros(sea.shape, bool)


def _clear(picture: np.ndarray, cells: np.ndarray) -> None:
    """A picture (in place) in the background colour over `cells` (a grid of the same square
    that fits a whole number of times into it), a band of rows at a time."""
    k = picture.shape[0] // cells.shape[0]
    rows = max(1, STEEP_ROWS // k)
    colour = np.asarray(BACKGROUND, np.uint8)
    for r in range(0, cells.shape[0], rows):
        part = cells[r:r + rows]
        if part.any():
            picture[r * k:(r + rows) * k][np.repeat(np.repeat(part, k, axis=0), k, axis=1)] = colour


def _blank(block: np.ndarray, around: np.ndarray, k: int, mpp: float, first: int = 0) -> np.ndarray:
    """Which pixels of a picture's `block` are to be drawn anew: the background's colour where
    the gap is (`around`, cells of `k` pixels, from `first` pixels into its first row of them),
    and `INLAND_SEAM` into what was drawn round it, where its pictures blend into that colour."""
    from scipy import ndimage

    cells = np.kron(around, np.ones((k, k), bool))[first:first + block.shape[0], :block.shape[1]]
    blank = _background(block) & cells
    return ndimage.binary_dilation(blank, iterations=max(1, round(INLAND_SEAM / mpp)))


def _usual(picture: np.ndarray) -> np.ndarray:
    """The usual colour of the land in a picture."""
    step = max(1, picture.shape[0] // 2048)
    some = picture[::step, ::step]
    some = some[~_background(some)]
    return np.median(some, axis=0).astype(np.float32) if len(some) else np.asarray(BACKGROUND, np.float32)


def _fill_colours(values: np.ndarray, known: np.ndarray, mpp: float, usual: np.ndarray) -> np.ndarray:
    """A picture's `values` where `known`, and where not from those round it, over to the
    `usual` colour about `FILL_FADE` in."""
    from scipy import ndimage

    filled = smooth_fill(values, known)
    share = np.exp(-ndimage.distance_transform_edt(~known).astype(np.float32) * mpp / FILL_FADE)[..., None]
    return np.where(known[..., None], filled, filled * share + usual * (1.0 - share))


def _fill_exact(block: np.ndarray, around: np.ndarray, k: int, mpp: float, usual: np.ndarray) -> None:
    """A gap's pictures (`block`, in place) filled from what's round it, pixel by pixel."""
    blank = _blank(block, around, k, mpp)
    known = ~blank & ~_background(block)
    if blank.any() and known.any():
        filled = _fill_colours(block.astype(np.float32), known, mpp, usual)
        block[blank] = np.clip(filled[blank] + 0.5, 0, 255).astype(np.uint8)


def _background(block: np.ndarray) -> np.ndarray:
    """Where a picture is the background's colour: nothing drawn, out at sea. The land's
    picture is filled from what's drawn only, else it darkened towards the sea for
    kilometres."""
    return (block == np.asarray(BACKGROUND, np.uint8)).all(axis=2)


def _fill_coarse(picture: np.ndarray, around: np.ndarray, cells: tuple[int, int, int, int], k: int, mpp: float, usual: np.ndarray) -> None:
    """A big gap's pictures (`picture` over the heights' `cells` r0, r1, c0, c1; `around` the
    gap's there) filled from a copy at most `FILL_EXACT` pixels a side, a band of rows at a
    time: the pictures are gigabytes."""
    r0, r1, c0, c1 = cells
    y0, x0 = r0 * k, c0 * k
    height, width = (r1 - r0) * k, (c1 - c0) * k
    step = 1
    while max(height, width) / step > FILL_EXACT:
        step *= 2
    ch, cw = -(-height // step), -(-width // step)
    band = max(step, (FILL_ROWS // step) * step)  # rows at a time, a whole number of the copy's
    seam = max(1, round(INLAND_SEAM / mpp)) + 1
    total = np.zeros((ch, cw, 3), np.float32)
    count = np.zeros((ch, cw), np.float32)
    for top in range(0, height, band):
        bottom = min(height, top + band)
        # A few rows more either side, so the blank's seam is whole across the bands.
        a, b = max(0, top - seam), min(height, bottom + seam)
        block = picture[y0 + a:y0 + b, x0:x0 + width]
        blank = _blank(block, around[a // k:-(-b // k)], k, mpp, a % k)[top - a:top - a + bottom - top]
        rows = block[top - a:top - a + bottom - top]
        keep = ~blank & ~_background(rows)
        rows = rows.astype(np.float32)
        pad_r, pad_c = -(bottom - top) % step, -width % step
        rows = np.pad(rows * keep[..., None], ((0, pad_r), (0, pad_c), (0, 0)))
        keep = np.pad(keep, ((0, pad_r), (0, pad_c))).astype(np.float32)
        n = rows.shape[0] // step
        total[top // step:top // step + n] += rows.reshape(n, step, cw, step, 3).sum(axis=(1, 3))
        count[top // step:top // step + n] += keep.reshape(n, step, cw, step).sum(axis=(1, 3))
    known = count > 0
    if not known.any() or known.all():
        return
    copy = _fill_colours(np.where(known[..., None], total / np.maximum(count, 1.0)[..., None], 0.0), known, mpp * step, usual)
    del total, count
    # Between the copy's pixels, read linearly: their middles are `step` pixels apart.
    xs = (np.arange(width) + 0.5) / step - 0.5
    i = np.clip(np.floor(xs).astype(int), 0, cw - 1)
    j = np.clip(i + 1, 0, cw - 1)
    wx = np.clip(xs - i, 0.0, 1.0)[None, :, None].astype(np.float32)
    for top in range(0, height, band):
        bottom = min(height, top + band)
        a, b = max(0, top - seam), min(height, bottom + seam)
        block = picture[y0 + a:y0 + b, x0:x0 + width]
        blank = _blank(block, around[a // k:-(-b // k)], k, mpp, a % k)[top - a:top - a + bottom - top]
        if not blank.any():
            continue
        ys = (np.arange(top, bottom) + 0.5) / step - 0.5
        p = np.clip(np.floor(ys).astype(int), 0, ch - 1)
        q = np.clip(p + 1, 0, ch - 1)
        wy = np.clip(ys - p, 0.0, 1.0)[:, None, None].astype(np.float32)
        lines = copy[p] * (1.0 - wy) + copy[q] * wy
        filled = lines[:, i] * (1.0 - wx) + lines[:, j] * wx
        rows = block[top - a:top - a + bottom - top]
        rows[blank] = np.clip(filled[blank] + 0.5, 0, 255).astype(np.uint8)


def kept_heights(canvas: Canvas, land: Territory, drawn: np.ndarray) -> np.ndarray:
    """How much of its height above the lowest sea bed each cell of a grid of the map's
    square (row 0 north) keeps, 0 to 1: all of it on the island and the land past it, less
    and less into the sea (`sea_cells`) and none by `GROUND_REACH`, and likewise over
    `EDGE_SINK` towards where nothing is drawn (`drawn` false, on the same grid: out at sea),
    along a line that wanders by `EDGE_WANDER`. Within `HELD` of where players go it all
    stays."""
    from scipy import ndimage

    size = drawn.shape[0]
    past = ndimage.distance_transform_edt(sea_cells(land)).astype(np.float32) * land.grid.cell
    frame = canvas.frame(size)
    east, north = frame.centres((0, 0, size, size))
    # Off the territory's grid is further than the reach.
    beyond = _sample(past, land.grid, east, north, outside=GROUND_REACH)
    gap = ndimage.distance_transform_edt(drawn).astype(np.float32) * frame.mpp
    gap = np.where(drawn, gap + EDGE_WANDER * wander((size, size), EDGE_WANDER / frame.mpp), 0.0)
    near = _sample(np.nan_to_num(land.distance, nan=1e9, posinf=1e9), land.grid, east, north, outside=1e9)
    t = np.minimum(1.0 - np.clip(beyond / GROUND_REACH, 0.0, 1.0), np.clip(gap / EDGE_SINK, 0.0, 1.0))
    t = np.maximum(t, np.clip(2.0 - near / HELD, 0.0, 1.0))
    return t * t * (3.0 - 2.0 * t)


def sea_height(canvas: Canvas, water: Water, size: int) -> np.ndarray | None:
    """The sea's height (`Water.surface`) on a `size` grid of the map's square, row 0 north;
    None with no sea."""
    surface = water.surface(canvas.min_east, canvas.min_north, canvas.side)
    if surface is None:
        return None
    surface = surface.astype(np.float32)
    n = surface.shape[0] - 1
    centres = (np.arange(size) + 0.5) * (canvas.side / size)

    def between(at: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        first = np.clip(np.floor(at).astype(int), 0, n - 1)
        return first, np.clip(at - first, 0.0, 1.0).astype(np.float32)

    col, east = between(centres / SEA_CELL)
    # The surface's grid starts north of the square when the square isn't a whole number of cells.
    row, south = between((n * SEA_CELL - canvas.side + centres) / SEA_CELL)
    across = surface[:, col] * (1 - east) + surface[:, col + 1] * east
    return across[row] * (1 - south)[:, None] + across[row + 1] * south[:, None]


def sea_depth(canvas: Canvas, water: Water, heights: np.ndarray) -> np.ndarray:
    """How far under the sea (`Water.surface`) each cell of `heights` is, in metres, 0 above
    it or with no sea: `heights` on a grid of the map's square, row 0 north."""
    level = sea_height(canvas, water, heights.shape[0])
    if level is None:
        return np.zeros(heights.shape, np.float32)
    return np.maximum(level - heights, 0.0)


def under_sea(canvas: Canvas, ground: np.ndarray, level: np.ndarray, wet: np.ndarray, places: np.ndarray) -> np.ndarray:
    """Which `places` (east and north) are on ground under the sea as it's drawn: `ground` and
    the sea's height `level` on a grid of the map's square (row 0 north), where it's `wet`."""
    size = ground.shape[0]
    mpp = canvas.side / size
    rows = np.clip(((canvas.min_north + canvas.side - places[:, 1]) / mpp).astype(int), 0, size - 1)
    cols = np.clip(((places[:, 0] - canvas.min_east) / mpp).astype(int), 0, size - 1)
    return wet[rows, cols] & (ground[rows, cols] < level[rows, cols])


def fade_sunk(picture: np.ndarray, share: np.ndarray) -> None:
    """A picture of the 3D view's ground (uint8, changed in place) faded into the background:
    each pixel keeps `share` (0 to 1, on a grid of the same square that fits a whole number of
    times into it) of its colour. The sea shows what's under it the same however deep, and
    where no region drew there's only the background, so sunk ground kept its picture's snow
    out to the straight edge of its region's terrain, a line through the sea."""
    k = picture.shape[0] // share.shape[0]
    background = np.array(BACKGROUND, np.float32)
    rows = max(1, STEEP_ROWS // k)
    for r in range(0, share.shape[0], rows):
        part = share[r:r + rows]
        if (part >= 1.0).all():
            continue
        part = np.repeat(np.repeat(part, k, axis=0), k, axis=1)[..., None]
        block = picture[r * k:(r + rows) * k]
        block[...] = np.clip(block * part + background * (1.0 - part) + 0.5, 0, 255).astype(np.uint8)


def on_same_ground(canvas: Canvas, land: Territory, before: np.ndarray, ground: np.ndarray) -> Callable[[np.ndarray, np.ndarray, np.ndarray], np.ndarray]:
    """Whether a model's ground stayed as it was where it stands, and didn't sink from under
    it (`Models.keep`), or it's a cliff by where players go that still stands on it
    (`CLIFF_SIZE`): `before` and `ground` are its heights then and now, on a grid of the map's
    square, row 0 north."""
    size = ground.shape[0]
    mpp = canvas.side / size

    def heights_at(grid: np.ndarray, east: np.ndarray, north: np.ndarray) -> np.ndarray:
        rows = np.clip(((canvas.min_north + canvas.side - north) / mpp).astype(int), 0, size - 1)
        cols = np.clip(((east - canvas.min_east) / mpp).astype(int), 0, size - 1)
        return grid[rows, cols]

    share = np.stack(np.meshgrid(*[np.linspace(0.1, 0.9, 5)] * 2), -1).reshape(-1, 2)

    def stayed(at: np.ndarray, low: np.ndarray, high: np.ndarray) -> np.ndarray:
        moved = heights_at(ground, at[:, 0], at[:, 2]) - heights_at(before, at[:, 0], at[:, 2])
        spots = low[:, None, [0, 2]] + (high - low)[:, None, [0, 2]] * share
        now, then = (heights_at(grid, spots[..., 0], spots[..., 1]) for grid in (ground, before))
        hangs = (now < low[:, None, 1] - MODEL_SHIFT) & (then - now > MODEL_SHIFT)
        same = (np.abs(moved) < MODEL_SHIFT) & (hangs.mean(axis=1) <= MODEL_HANGS)  # False where there was no ground
        buried = now > high[:, None, 1]
        row, col = land.grid.cell_of(spots[..., 0], spots[..., 1])
        inside = (row >= 0) & (row < land.grid.size) & (col >= 0) & (col < land.grid.size)
        away = np.where(inside, land.distance[np.clip(row, 0, land.grid.size - 1), np.clip(col, 0, land.grid.size - 1)], np.inf).min(axis=1)
        long = (high - low)[:, [0, 2]].max(axis=1)
        cliff = (long >= CLIFF_SIZE[0]) & (long <= CLIFF_SIZE[1]) & (away <= CLIFF_NEAR)
        return same | (cliff & ((hangs | buried).mean(axis=1) <= 1.0 - CLIFF_STANDS))

    return stayed


@dataclass
class Places:
    """Where players go: the regions' things (`island.CONTENT`) on their own region's part of
    the map."""

    at: np.ndarray  # [n, 3] east, up, north
    region: np.ndarray  # each one's, as `Territory.owner` numbers them

    @classmethod
    def of(cls, world: dict, scenes: dict, land: Territory) -> Places:
        found = []
        for i, region in enumerate(land.names):
            at = np.array([e["position"] for e in world["scenes"][region]["entries"] if e["kind"] in island.CONTENT], np.float64).reshape(-1, 3)
            east, north = island.to_atlas(scenes[region], at[:, 0], at[:, 2])
            row, col = land.grid.cell_of(east, north)
            found.append(np.stack([east, at[:, 1] + scenes[region].get("lift", 0.0), north], 1)[land.owner[row, col] == i])
        return cls(np.concatenate(found), np.repeat(np.arange(len(found)), [len(f) for f in found]))


def write_3d(canvas: Canvas, land: Territory, out: str, levels: int, models: Models, textures: surface.Textures, water: Water,
             snow: np.ndarray | None, places: Places) -> None:
    """The ground's heights and pictures, the heights of what's on it, the models that stand
    on it and the water. Only the keys this writes change in `3d/index.json`. `snow`: what
    the ground's detail up close is made of (`snow()`), if anything. `places`: where players
    go, which the sea mustn't be over."""
    from scipy import ndimage

    ground, tops = canvas.ground.heights(), canvas.terrain.heights()
    size = canvas.terrain.size
    max_zoom = TILE_ZOOM + (size // mesh3d.DEM_TILE).bit_length() - 1
    # What no region drew and isn't sea is land: filled, down to the sea where it meets it.
    drawn = painted(canvas, size) & np.isfinite(ground)
    sea = _sample(sea_cells(land).astype(np.float32), land.grid, *canvas.frame(size).centres((0, 0, size, size)), order=0, outside=1.0) > 0.5
    centres = (np.arange(size) + 0.5) * canvas.side / size
    ocean = water.ocean_at(canvas.min_east + centres, canvas.min_north + canvas.side - centres)
    sea &= ~closed_in(sea & ~drawn, ocean)
    gaps = ~drawn & ~sea
    before = ground.copy()
    trimmed = trim_edges(canvas, land, drawn, gaps, ground)
    gaps |= trimmed
    drawn &= ~trimmed
    del trimmed
    level = sea_height(canvas, water, size)
    meets = sea & ~drawn & ndimage.binary_dilation(gaps, iterations=2)
    shore = np.where(meets, (level if level is not None else 0.0) + SHORE_HEIGHT, np.nan).astype(np.float32)
    del meets
    fill_land(canvas, [ground, tops], gaps, shore)
    del shore
    # The sea goes on under the filled land that comes down into it, else it ended in its
    # squares' corners before the land was up out of it.
    if level is not None:
        slope_shore([ground, tops], gaps, sea, canvas.side / size)
        under = gaps & (ground < level + 1.0)
        flooded = ndimage.binary_propagation(ndimage.binary_dilation(sea) & under, mask=under)
        del under
    else:
        flooded = np.zeros(gaps.shape, bool)
    del sea, level
    drawn |= gaps & np.isfinite(ground)
    shown = np.isfinite(ground)
    level = float(np.nanmin(ground))
    # Past the island and where no region drew, under the sea.
    kept = kept_heights(canvas, land, drawn)
    for heights in (ground, tops):
        heights[...] = np.where(np.isfinite(heights), level + (heights - level) * kept, level)
    sunk = (kept < 0.999) | ~shown | flooded
    if (surface_height := sea_height(canvas, water, size)) is not None:
        wet = sunk | ocean
        # Ice about as high as the open water beside it, or a little lower, is raised out of
        # it: the water's edge would be a line of squares on it.
        beside = ndimage.uniform_filter(wet.astype(np.float32), 2 * round(ICE_BESIDE * size / canvas.side) + 1) > 1e-6
        rise = surface_height + ICE_ABOVE - ground
        ice = beside & ~wet & (rise > 0) & (rise < ICE_LOW + ICE_ABOVE)
        for heights in (ground, tops):
            heights[ice] += rise[ice]
        spots = places.at[:, [0, 2]]
        drowned = under_sea(canvas, ground, surface_height, wet, spots)
        log(f"  the sea is over {drowned.sum()} of {len(spots)} places players go" + "".join(f"\n    {e:.0f} {n:.0f}" for e, n in spots[drowned][:20]))
        del wet, beside, rise, ice, surface_height
    # What sank fades out under the sea; a region's own sea bed and what's still above stay.
    faded = 1.0 - np.clip(sea_depth(canvas, water, ground) / SUNK_FADE, 0.0, 1.0) * (1.0 - kept)
    # Its slopes run on through the spots kept for players in them (`CLIFF_HELD`): one colour.
    smooth = ndimage.distance_transform_edt(~gaps) * canvas.side / size < 2 * CLIFF_HELD
    smooth |= broad_walls(np.where(shown, ground, level), canvas.side / size)
    # Whole a little past them, then less and less: their edges mustn't show either.
    smooth = np.maximum(smooth, bare_slopes(canvas, land, np.where(shown, ground, level)))
    smooth = np.clip(1.5 * ndimage.gaussian_filter(smooth, SMOOTH_EDGE * size / canvas.side), 0.0, 1.0)
    usual = _usual(canvas.bare)  # for both, as in `fill_land`
    for picture in (canvas.bare, canvas.overview):
        even_slopes(picture, ground, canvas.side / picture.shape[0], smooth, usual)
        fade_sunk(picture, faded)
    del faded, smooth
    ground_zoom = TILE_ZOOM + (canvas.bare.shape[0] // GROUND_TILE).bit_length() - 1
    detail = None
    if snow is not None:
        step = canvas.bare.shape[0] // ground.shape[0]
        brightness = float(np.median(canvas.bare[::step, ::step][shown].mean(axis=1)))
        detail = write_detail(snow, out, canvas.side, ground_zoom, brightness)
    # The bare ground for the two closest levels: at 1 m a pixel, the game's own snow and
    # paths up close, where 2 m was a smear; further out the overview.
    write_ground(Image.fromarray(canvas.bare), Image.fromarray(canvas.overview), ground, level, canvas.side, out, MAP_ID, TILE_ZOOM, TILE_X,
                 TILE_Y, max_zoom, bare_zooms=2, detail=detail)
    terrain = mesh3d.write_terrain(tops, out, TILE_ZOOM, TILE_X, TILE_Y, max_zoom)
    mesh3d.update_index(out, MAP_ID, terrain=terrain, water=water.write(out, canvas.min_east, canvas.min_north, canvas.side, sunk=sunk))
    # What stood on ground that sank or was filled anew would hang over it.
    models.keep(on_same_ground(canvas, land, before, ground))
    models.write(textures.layers, out, MAP_ID, surface.look())


# --- icons ----------------------------------------------------------------------------------


def gear_item(prefab: str) -> str:
    """The item a gear prefab is (`GEAR_Hatchet`, `GEAR_Hatchet_2`, `GEAR_Hatchet (3)`: Hatchet)."""
    return re.sub(r"(_\d+|\s*\(\d+\))+$", "", prefab).removeprefix("GEAR_")


def gear_icon(prefab: str) -> str:
    """Its picture's name in `icons/game` (an `item-` picture, in colour)."""
    return f"item-{gear_item(prefab)}"


def gear_icon_path(prefab: str) -> str:
    """The game's inventory picture of a gear prefab."""
    return f"{GEAR_ICONS}{gear_item(prefab)}.png"


# Items whose picture goes by another name: what's picked from a plant, a can of one colour.
GEAR_PICTURES = {"OldMansBeardHarvested": "OldMansBeard", "SprayPaintCan": "SprayPaint"}


def gear_picture(item: str, pictures: set[str] | dict[str, str]) -> str | None:
    """Where the game keeps the inventory picture of `item`: its own, else that of the item it's a
    kind of (`BookC`, `BookHopen` and `CandyBar_Vintage` look like `Book` and `CandyBar`)."""
    base = re.sub(r"(?<=[a-z])(?:[A-Z]|[A-Z]?open)$", "", item.removesuffix("_Vintage"))
    for name in (item, GEAR_PICTURES.get(item), item.removesuffix("_Vintage"), base):
        if name and f"{GEAR_ICONS}{name}.png" in pictures:
            return f"{GEAR_ICONS}{name}.png"
    return None


def sprites(root: str) -> dict[str, Image.Image]:
    """The game's UI sprites (map icons `icoMap_*` and more), from its sprite atlas."""
    import UnityPy

    env = UnityPy.load(os.path.join(root, tld_game.DATA, SPRITE_ATLAS))
    sheet, table = None, None
    for obj in env.objects:
        if obj.type.name == "Texture2D":
            sheet = obj.read().image
        elif obj.type.name == "MonoBehaviour":
            table = obj.read_typetree().get("mSprites")
    if sheet is None or not table:
        raise RuntimeError("no sprite atlas in the game's UI bundle")
    return {s["name"]: sheet.crop((s["x"], s["y"], s["x"] + s["width"], s["y"] + s["height"])) for s in table}


def export_icons(game: tld_game.Game, world: dict, out: str) -> tuple[int, int, int]:
    """Map sprites, pictures of the gear lying around and the creatures, as `icons/game`."""
    folder = os.path.join(out, "icons", "game")
    os.makedirs(folder, exist_ok=True)
    found = sprites(game.root)
    used = {e["props"].get("sprite") for s in world["scenes"].values() for e in s["entries"] if e["kind"] == "mapdetail"}
    wanted = sorted(n for n in found if n.startswith(("icoMap_", "ico_collections_")) or n in used)
    for name in wanted:
        trim_icon(found[name]).save(os.path.join(folder, f"{name}.png"))
    assets = game.assets()
    gear = sorted({gear_item(e["name"]) for s in world["scenes"].values() for e in s["entries"] if e["kind"] == "gear"}
                  | {gear_item(e["props"]["gear"]) for s in world["scenes"].values() for e in s["entries"] if e["kind"] == "plant"})
    pictures = 0
    item_data = tld_game.item_data_paths(game)
    for name in gear:
        # Its own inventory art or its base item's, else the one its item data names (wax
        # cylinders share one).
        if (path := gear_picture(name, game.containers)) is not None:
            image = tld_game.read_asset(assets, path).read().image
        elif data := item_data.get(f"GearItemData_{name}"):
            image = tld_game.icon_data_image(assets, tld_game.find_asset(assets, data))
        else:
            image = None
        if image is None:
            continue
        icon = trim_icon(image)
        icon.thumbnail((ICON_SIZE, ICON_SIZE), Image.LANCZOS)
        icon.save(os.path.join(folder, f"{gear_icon(name)}.png"))
        pictures += 1
    creatures = {}
    for name, prefab in CREATURE_PREFABS.items():
        path = f"Assets/Prefabs/Wildlife/{prefab}.prefab"
        if path not in game.containers:  # a DLC's, not installed
            continue
        h, root = tld_game.prefab(assets, path)
        creatures[name] = portrait(assets, h, root, CREATURE_VIEWS.get(name, WHOLE), CREATURE_SKIP.get(name, ()), name in CREATURE_AS_MODELLED)
    count = write_creature_icons(out, creatures, {c: n for c, n in CREATURES.items() if n in creatures})
    write_icon_index(folder)
    return len(wanted), pictures, count


# --- main -----------------------------------------------------------------------------------


catalog_version = tld_game.catalog_version


def load_world(game: tld_game.Game, work: str, workers: int) -> dict:
    path = os.path.join(work, "world.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            world = json.load(f)
        if world.get("version") == WORLD_VERSION:
            return world
    world = export_world(game, workers)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(world, f, ensure_ascii=False)
    return world


def previews(base: Image.Image, out: str) -> None:
    small = base.copy()
    small.thumbnail((2048, 2048), Image.LANCZOS)
    small.save(os.path.join(out, "preview.png"))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--game", required=True, help="The Long Dark's install folder")
    ap.add_argument("--out", help="games/the-long-dark")
    ap.add_argument("--work", help="where steps keep what they made (default build/ in --out, else beside --export-world)")
    ap.add_argument("--workers", type=int, default=4, help="scenes read and drawn at once (each takes up to 2 GB)")
    ap.add_argument("--export-world", metavar="PATH", help="only write the world export (input of tools/pins/tld.py)")
    ap.add_argument("--icons-only", action="store_true", help="only export icons")
    ap.add_argument("--layout", metavar="PATH", help="the atlas whose layout is kept (default <out>/atlas.json, if there is one)")
    layout_mode = ap.add_mutually_exclusive_group()
    layout_mode.add_argument("--new-layout", action="store_true",
                             help="lay the scenes out anew; the agent has the atlas built in and the app game.json's projection, so both need a release")
    layout_mode.add_argument("--extend-layout", action="store_true",
                             help="keep the atlas's scenes where they are and lay out the ones it hasn't (a DLC's) around them; needs a release too")
    args = ap.parse_args()
    if not args.export_world and not args.out:
        ap.error("--out is required")
    started = time.time()
    version = catalog_version(args.game)
    work_root = args.work or os.path.join(args.out or os.path.dirname(os.path.abspath(args.export_world)), "build")
    work = os.path.join(work_root, version)
    if os.path.isdir(work_root):  # what an older version of the game left
        for old in os.listdir(work_root):
            if old != version and re.fullmatch(r"[0-9a-f]{32}", old):
                shutil.rmtree(os.path.join(work_root, old))
    os.makedirs(work, exist_ok=True)
    game = tld_game.Game.open(args.game, os.path.join(work, "index.json"))
    world = load_world(game, work, args.workers)
    log(f"world: {len(world['scenes'])} scenes ({time.time() - started:.0f} s)")
    if args.export_world:
        with open(args.export_world, "w", encoding="utf-8") as f:
            json.dump(world, f, ensure_ascii=False)
        log(f"wrote {args.export_world}")
        return
    if args.icons_only:
        sprites_n, gear_n, creature_n = export_icons(game, world, args.out)
        log(f"icons: {sprites_n} map sprites, {gear_n} gear pictures, {creature_n} creatures")
        return

    keep, kept_frame = None, None
    layout_path = args.layout or os.path.join(args.out, "atlas.json")
    if not args.new_layout and os.path.exists(layout_path):
        with open(layout_path, encoding="utf-8") as f:
            keep = json.load(f)
        kept_frame = projection_frame(os.path.join(args.out, "game.json"))
    regions_of = interior_regions(world, {s: e["region"] for s, e in keep["scenes"].items() if e.get("region")} if keep else None)
    names = scene_names(world, regions_of, {s: e["name"] for s, e in keep["scenes"].items()} if keep else None)
    plan_dir = os.path.join(work, "plans")
    plans = render_plans(game, world, plan_dir, args.workers)
    failed = sorted(s for s, p in plans.items() if not p.get("bounds"))
    log(f"plans: {len(plans) - len(failed)} drawn, {len(failed)} with nothing to draw {failed} ({time.time() - started:.0f} s)")

    grounds = region_grounds(game, world, work)
    try:
        layout, land = build_atlas(world, plans, regions_of, names, grounds, keep, extend=args.extend_layout)
        if kept_frame and not inside(layout["scenes"], kept_frame):
            if not args.extend_layout:
                raise LayoutChanged("the scenes reach past the map's projection")
            kept_frame = None  # the map's square grows with what's added
    except LayoutChanged as e:
        sys.exit(f"{e}: lay the map out anew with --new-layout, or add new scenes with --extend-layout, "
                 "then release the agent and the app with it")
    seas = region_seas(game, world, work)
    # The heights are kept with the layout: the agent has them built in too.
    kept_lifts = {r: e["lift"] for r, e in keep["scenes"].items() if r in world["regions"] and "lift" in e} if keep else {}
    misses = with_lifts(layout["scenes"], world, seas, kept_lifts if set(kept_lifts) == set(world["regions"]) else None)
    land = with_coast(land, set(seas))
    regions_met = [abs(m) for step, m in misses if not step.through]
    log(f"heights: {len(seas)} regions with a sea; of {len(regions_met)} doors between regions, "
        f"{sum(m <= LIFT_MET for m in regions_met)} meet within {LIFT_MET:g} m, the worst misses by {max(regions_met, default=0):.0f} m")
    for step, miss in sorted(misses, key=lambda sm: -abs(sm[1]))[:12]:
        log(f"    {step.a} -> {step.b}: {miss:+.1f} m{' (through an interior)' if step.through else ''}")
    with open(os.path.join(args.out, "atlas.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(layout, f, indent=1, ensure_ascii=False)
        f.write("\n")
    min_east, min_north, side, levels = kept_frame or frame(layout["scenes"])
    log(f"atlas: {len(layout['scenes'])} scenes ({'kept' if keep else 'laid out anew'}) on {side / 1000:.1f} km square, "
        f"the island at zoom {TILE_ZOOM + levels}, {side / (tiles.TILE * 2**levels):.2f} m a pixel ({time.time() - started:.0f} s)")
    update_game_json(args.out, layout["scenes"], plans, (min_east, min_north), side, levels)

    canvas = Canvas.blank(min_east, min_north, side, tiles.TILE * 2**levels)
    deep = Deep(os.path.join(work, "deep"), min_east, min_north, side, levels + DEEP_ZOOMS)
    models, textures, water = Models(surface.SMALLEST_MODEL, leaves=LEAVES), surface.Textures(), Water(land)
    visited = Places.of(world, layout["scenes"], land)
    for region in region_order(world):
        log(f"  {region}")
        # Each region loads its own bundles, so they are let go before the next one: kept for
        # the whole island they come to more memory than most machines have.
        draw_region(game.assets(), world, region, layout["scenes"][region], grounds[region], land, canvas, deep, models, textures, water, visited)
    log(f"island drawn ({time.time() - started:.0f} s)")
    write_3d(canvas, land, args.out, levels, models, textures, water, snow(game.assets(), world), visited)
    canvas.bare = canvas.overview = None  # a gigabyte the map's own tiles need more
    log(f"3D view: ground, heights and models ({time.time() - started:.0f} s)")
    tiles_dir = os.path.join(args.out, "tiles")
    if os.path.isdir(tiles_dir):
        shutil.rmtree(tiles_dir)
    # The deep levels' tiles wait beside the others', which are written to a folder of their own.
    deep_dir = os.path.join(work, "deep-tiles")
    if os.path.isdir(deep_dir):
        shutil.rmtree(deep_dir)
    picture = np.full((tiles.TILE * 2**levels, tiles.TILE * 2**levels, 3), BACKGROUND, np.uint8)
    deep_count = write_deep(deep, picture, deep_dir, TILE_ZOOM + levels, land)
    deep.discard()
    base = Image.fromarray(picture)
    del picture
    lay_plans(base, layout["scenes"], plans, plan_dir, (min_east, min_north), side)
    previews(base, args.out)
    reference = base.copy()
    lo, hi = tiles.write_tiles(base, args.out, TILE_ZOOM, TILE_X, TILE_Y)
    for zoom in os.listdir(deep_dir):
        os.replace(os.path.join(deep_dir, zoom), os.path.join(tiles_dir, "surface", zoom))
    os.rmdir(deep_dir)
    count = write_plan_tiles(reference, layout["scenes"], plans, plan_dir, args.out, (min_east, min_north), side, levels)
    tiles.write_tiles_meta(args.out, {"surface": (lo, hi + PLAN_ZOOMS)}, TILE_ZOOM, TILE_X, TILE_Y)
    log(f"tiles: z{lo}..{hi + DEEP_ZOOMS} ({deep_count} past z{hi}), and {count} floor plan tiles to z{hi + PLAN_ZOOMS} "
        f"({time.time() - started:.0f} s)")
    sprites_n, gear_n, creature_n = export_icons(game, world, args.out)
    log(f"icons: {sprites_n} map sprites, {gear_n} gear pictures, {creature_n} creatures ({time.time() - started:.0f} s)")


if __name__ == "__main__":
    main()
