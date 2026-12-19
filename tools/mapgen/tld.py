"""The Long Dark's map pack from the game's own files: one map of every region with its
buildings, caves and mines beside it as floor plans.

Each region and transition zone is the game's own hand-drawn map (`map_bg_*` with
`map_details_*` on top), placed by the game's transform from world to map. Every interior
Survival can reach is drawn top-down from its meshes (`tld_floorplan.py`). `tld_atlas.py`
lays them all out on one plane, roughly where the game's world map has the regions, with
each region's interiors in a band below it, and `games/the-long-dark/atlas.json` says where
each scene went: the agent places the player with it, `tools/pins/tld.py` the pins.

Usage:
    python -I tools/mapgen/tld.py --game "D:/SteamLibrary/steamapps/common/TheLongDark" \
        --out games/the-long-dark [--work DIR] [--workers 4] [--layout atlas.json | --new-layout] [--icons-only]
    python -I tools/mapgen/tld.py --game ... --export-world world.json

The layout is kept from the atlas there is (`--layout`, else `<out>/atlas.json`), and the
square the map covers from `<out>/game.json`: the agent has the atlas built in and the app
ships game.json, so a pack made after a game update must put everything where they have it.
When a scene is new or no longer fits, the script stops; `--new-layout` lays the map out
anew, and the agent and app then need a release with the new atlas.json and game.json.

`--export-world` writes what's in every scene Survival reaches (doors, map labels, beds,
containers, gear, plants, wildlife...) in its own coordinates, with the English text it
names, for `tools/pins/tld.py`. Steps whose input hasn't changed are kept in `--work`
(default `<out>/build`), by the game's catalog version.

Tiles: the atlas is a square on Web Mercator tile (3, 3, 3). Regions are drawn at about a
metre a pixel (`MAX_BASE_MPP` at most: the game's map art has 0.9 to 1.7 m a pixel);
interiors get `PLAN_ZOOMS` more zoom levels, tiles only where they are (the app enlarges
the level above elsewhere).
"""
from __future__ import annotations

import argparse
import itertools
import json
import math
import os
import re
import shutil
import sys
import time
from collections import Counter
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tiles  # noqa: E402
import tld_atlas as atlas  # noqa: E402
import tld_export  # noqa: E402
import tld_floorplan as floorplan  # noqa: E402
import tld_game  # noqa: E402
from icons import trim_icon, write_creature_icons, write_icon_index  # noqa: E402
from portraits import WHOLE, View, portrait  # noqa: E402
from unity_world import Hierarchy  # noqa: E402

MAP_ID = "great-bear"
MAP_NAME = "Great Bear Island"
TILE_ZOOM, TILE_X, TILE_Y = 3, 3, 3
MAX_BASE_MPP = 1.25  # metres a pixel of the regions' level, at most
PLAN_ZOOMS = 3  # levels past it, for the floor plans
PLAN_MPP = 0.125  # metres a pixel plans are drawn at (resampled to their level's)
EXTRA_ZOOM = 2  # how far the app may enlarge the closest level
MARGIN = 300.0  # metres of background around everything
BACKGROUND = (38, 34, 30)  # the dark behind the game's paper maps
FIRST_REGION = "LakeRegion"

# Where the game's world map (`SelectRegionItem` prefabs, their "Highlight" positions; y
# north) has each region, and transition zones between the regions they join. Metres apart
# on the atlas: `WORLD_MAP_SCALE` a unit; the layout then moves whatever overlaps.
WORLD_MAP_SCALE = 15.0
ANCHORS = {
    "AshCanyonRegion": (394, 302),
    "BlackrockRegion": (125, 260),
    "CanneryRegion": (-78, -191),
    "TracksRegion": (-404, -62),
    "CoastalRegion": (182, -204),
    "WhalingStationRegion": (383, -248),
    "MarshRegion": (-251, -36),
    "MountainTownRegion": (-275, 112),
    "LakeRegion": (-88, 20),
    "RuralRegion": (134, 47),
    "RiverValleyRegion": (-315, 286),
    "CrashMountainRegion": (328, 187),
    "RavineTransitionZone": (20, -90),
    "DamRiverTransitionZoneB": (20, 60),
    "HighwayTransitionZone": (290, -230),
    "CanyonRoadTransitionZone": (130, 120),
    "BlackrockTransitionZone": (128, 190),
}

# Scenes whose plan follows the floor where a player stands (`tld_floorplan.CAVE`): caves,
# mines and tunnels. Buildings show the storey their doors lead onto, however many they have.
UNDERGROUND = re.compile(r"Cave|Mine|Tunnel")
# What isn't a place a player stands, for a plan's extent.
NOT_STANDING = {"spawn", "den", "mapdetail"}

# Pictures of the wildlife (`icons/game/creature-<name>`), by the prefab drawn for each, and
# which shows each creature the agent reports (`provider/the_long_dark/wildlife.rs`,
# `Species.id`). This build has no cougar or ptarmigan prefab to draw, and its timberwolf's
# model isn't in its prefab: timberwolves show as wolves.
CREATURE_PREFABS = {"wolf": "WILDLIFE_Wolf", "deer": "WILDLIFE_Stag", "doe": "WILDLIFE_Doe", "moose": "WILDLIFE_Moose",
                    "bear": "WILDLIFE_Bear", "rabbit": "WILDLIFE_Rabbit", "crow": "WILDLIFE_crow"}
CREATURES = {"wolf": "wolf", "deer": "deer", "moose": "moose", "bear": "bear", "rabbit": "rabbit"}
CREATURE_VIEWS = {"crow": View(yaw=60.0, pitch=10.0), "rabbit": View(yaw=55.0, pitch=10.0)}
# Eyes whose bones only the game poses: drawn from the prefab, they float beside the animal.
CREATURE_SKIP = {"bear": ("bear:mesh_right_eye", "bear:mesh_left_eye"), "wolf": ("WOLF:mesh_eyes",), "rabbit": ("rabbit:mesh_eyes",)}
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
WORLD_VERSION = 2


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
                           "details": m.details, "detailsShare": list(m.details_share)} for name, m in maps.items()},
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


def interior_regions(world: dict) -> dict[str, str]:
    """Each interior's region: the one with the most doors into it (the first in
    `region_order` on a tie). An interior only another interior leads into (a basement, the
    prison's cell block) is in that one's region."""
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
                out[scene] = next(r for r in order if counts.get(r) == best)
            else:
                left.append(scene)
        if len(left) == len(pending):
            raise RuntimeError(f"no region leads into {sorted(left)}")
        pending = left
    return out


def display_name(world: dict, scene: str) -> str:
    key = world["scenes"][scene]["nameLoc"]
    return world["strings"].get(key, scene).replace("\u2019", "'").strip()


def scene_names(world: dict, regions: dict[str, str]) -> dict[str, str]:
    """A unique name for every scene: the game's. Where several interiors share one ("Cave",
    "Trailer"), the first of these no other scene has: with the one or two regions that
    lead in ("Cave (Forlorn Muskeg)", "Cave (Bleak Inlet – Forlorn Muskeg)"); with the
    letter the scene's name ends with ("Trailer B"); the scene's name in words ("Lake Cabin D")."""
    into = doors_into(world)
    game_names = {scene: display_name(world, scene) for scene in world["scenes"]}

    order = region_order(world)

    def with_region(scene: str) -> str | None:
        between = sorted({r for r in into[scene] if r in world["regions"]} | {regions[scene]}, key=order.index)
        return f"{game_names[scene]} ({' – '.join(display_name(world, r) for r in between)})" if len(between) <= 2 else None

    def with_letter(scene: str) -> str | None:
        m = re.search(r"([A-Z]\d*)(Survival)?$", scene)
        return f"{game_names[scene]} {m.group(1)}" if m else None

    def in_words(scene: str) -> str:
        return re.sub(r"(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", " ", scene.removesuffix("Survival"))

    out = {s: n for s, n in game_names.items() if s in world["regions"] or Counter(game_names.values())[n] == 1}
    left = sorted(s for s in game_names if s not in out)
    for candidate in (with_region, with_letter, in_words):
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


def render_plans(game: tld_game.Game, world: dict, folder: str, workers: int) -> dict[str, dict]:
    """Every interior's plan (`<folder>/<scene>.png`), and where it is in its scene:
    {scene: {"bounds", "mode"}}. Plans already drawn are kept."""
    os.makedirs(folder, exist_ok=True)
    index_path = os.path.join(folder, "plans.json")
    done = {}
    if os.path.exists(index_path):
        with open(index_path, encoding="utf-8") as f:
            done = json.load(f)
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
                    json.dump(done, f, indent=1)
    return done


# --- the atlas ----------------------------------------------------------------------------


def art_size(world: dict, region: str, art: Image.Image) -> tuple[float, float]:
    """Metres a region's map art covers: its width spans twice the radius, at one scale."""
    width = 2 * world["regions"][region]["radius"]
    return width, width * art.height / art.width


def plan_bounds(plans: dict[str, dict], scene: str, world: dict) -> atlas.Rect:
    """The rectangle of an interior's slot, in its own coordinates: its plan, or where a
    player stands in it when there's nothing to draw."""
    bounds = plans.get(scene, {}).get("bounds")
    if bounds:
        return atlas.Rect(*bounds)
    points = np.array([e["position"] for e in world["scenes"][scene]["entries"]])
    return atlas.Rect(float(points[:, 0].min()) - 5, float(points[:, 2].min()) - 5, float(points[:, 0].max()) + 5, float(points[:, 2].max()) + 5)


class LayoutChanged(Exception):
    """The scenes no longer fit the layout kept from before."""


def build_atlas(world: dict, arts: dict[str, Image.Image], plans: dict[str, dict], regions_of: dict[str, str], names: dict[str, str],
                keep: dict | None = None) -> dict:
    """Where every scene goes. `keep`: an atlas whose slots (offset and rotation) are kept, so
    what's on the map stays where the agent (which has the atlas built in) and the app's
    game.json have it; only the areas follow the plans. Raises `LayoutChanged` when a scene
    is new or the kept slots now overlap."""
    regions = [atlas.Region(r, tuple(world["regions"][r]["center"]), art_size(world, r, arts[r]), world["regions"][r]["angle"],
                            (ANCHORS[r][0] * WORLD_MAP_SCALE, ANCHORS[r][1] * WORLD_MAP_SCALE)) for r in region_order(world)]
    interiors = [atlas.Interior(s, regions_of[s], plan_bounds(plans, s, world)) for s in world["scenes"] if s not in world["regions"]]
    if keep is None:
        slots = atlas.layout(regions, interiors)
    else:
        new = sorted(set(world["scenes"]) - set(keep["scenes"]))
        if new:
            raise LayoutChanged(f"not on the kept atlas: {', '.join(new)}")
        slots = {s: {"offset": keep["scenes"][s]["offset"], "rotation": keep["scenes"][s]["rotation"]} for s in world["scenes"]}
    scenes = {}
    for region in regions:
        entry = {"name": names[region.scene], "kind": "region", **slots[region.scene]}
        r = atlas.region_rect(region, entry["offset"])
        scenes[region.scene] = {**entry, "bounds": [round(v, 1) for v in (r.min_east, r.min_north, r.max_east, r.max_north)]}
    for item in sorted(interiors, key=lambda i: i.scene):
        entry = {"name": names[item.scene], "kind": "interior", "region": item.region, **slots[item.scene]}
        r = atlas.scene_rect(entry, item.bounds)
        scenes[item.scene] = {**entry, "bounds": [round(v, 1) for v in (r.min_east, r.min_north, r.max_east, r.max_north)]}
    if keep is not None:
        boxes = {s: atlas.Rect(*e["bounds"]) for s, e in scenes.items()}
        for a, b in itertools.combinations(sorted(boxes), 2):
            if boxes[a].overlaps(boxes[b]):
                raise LayoutChanged(f"{a} and {b} now overlap")
    return {"scenes": scenes}


def frame(scenes: dict) -> tuple[float, float, float, int]:
    """The square the map covers (min east, min north, side, in whole metres) and its levels
    past the first: the regions' level is `TILE_ZOOM` + that, at `side` / 2^levels / 256
    metres a pixel, no more than `MAX_BASE_MPP`."""
    boxes = np.array([s["bounds"] for s in scenes.values()])
    lo, hi = boxes[:, :2].min(axis=0) - MARGIN, boxes[:, 2:].max(axis=0) + MARGIN
    side = float(math.ceil(max(hi - lo)))
    levels = math.ceil(math.log2(side / (tiles.TILE * MAX_BASE_MPP)))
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
    p, t = maps[0]["projection"], maps[0]["tiles"]
    return p["minEast"], p["minNorth"], p["maxEast"] - p["minEast"], t["maxNativeZoom"] - PLAN_ZOOMS - TILE_ZOOM


def inside(scenes: dict, framed: tuple[float, float, float, int]) -> bool:
    min_east, min_north, side, _ = framed
    return all(b[0] >= min_east and b[1] >= min_north and b[2] <= min_east + side and b[3] <= min_north + side
               for b in (s["bounds"] for s in scenes.values()))


# --- pictures -------------------------------------------------------------------------------


def region_art(game: tld_game.Game, world: dict) -> dict[str, Image.Image]:
    """Each region's map: its background with the details on top, where the game puts them."""
    assets = game.assets()
    out = {}
    for name, r in world["regions"].items():
        art = tld_game.map_texture(assets, r["background"]).convert("RGBA")
        details = tld_game.map_texture(assets, r["details"]).convert("RGBA")
        w, h = round(art.width * r["detailsShare"][0]), round(art.height * r["detailsShare"][1])
        details = details.resize((w, h), Image.LANCZOS)
        art.alpha_composite(details, ((art.width - w) // 2, (art.height - h) // 2))
        out[name] = art
    return out


def scaled(picture: Image.Image, size: tuple[int, int]) -> Image.Image:
    """An RGBA picture resampled to `size`, premultiplied so its edges don't darken."""
    if picture.size == size:
        return picture
    return picture.convert("RGBa").resize(size, Image.LANCZOS).convert("RGBA")


def compose(scenes: dict, arts: dict[str, Image.Image], plans: dict[str, dict], plan_dir: str, origin: tuple[float, float], side: float,
            levels: int) -> Image.Image:
    """The regions' level: every region's art and every plan."""
    px = tiles.TILE * 2**levels
    mpp = side / px
    img = Image.new("RGB", (px, px), BACKGROUND)
    top = origin[1] + side

    def paste(picture: Image.Image, bounds) -> None:
        w, h = round((bounds[2] - bounds[0]) / mpp), round((bounds[3] - bounds[1]) / mpp)
        if w < 1 or h < 1:
            return
        x, y = round((bounds[0] - origin[0]) / mpp), round((top - bounds[3]) / mpp)
        picture = scaled(picture, (w, h))
        img.paste(picture, (x, y), picture)

    for scene, entry in scenes.items():
        if entry["kind"] == "region":
            paste(arts[scene], entry["bounds"])
        elif plans.get(scene, {}).get("bounds"):
            with Image.open(os.path.join(plan_dir, f"{scene}.png")) as plan:
                paste(plan.convert("RGBA"), entry["bounds"])
    return img


def write_plan_tiles(base: Image.Image, scenes: dict, plans: dict[str, dict], plan_dir: str, out: str, origin: tuple[float, float],
                     side: float, levels: int) -> int:
    """The floor plans' levels: tiles only where an interior is, each the regions' level
    enlarged with the plans drawn sharp on top."""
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
            tile = base.crop((round(tx * source), round(ty * source), round((tx + 1) * source), round((ty + 1) * source))).resize((tiles.TILE, tiles.TILE), Image.BICUBIC)
            for scene in here:
                b = scenes[scene]["bounds"]
                x, y = round((b[0] - origin[0]) / mpp) - tx * tiles.TILE, round((top - b[3]) / mpp) - ty * tiles.TILE
                tile.paste(sized[scene], (x, y), sized[scene])
            folder = os.path.join(out, "tiles", "surface", str(zoom), str(TILE_X * n + tx))
            os.makedirs(folder, exist_ok=True)
            tile.save(os.path.join(folder, f"{TILE_Y * n + ty}.webp"), "WEBP", quality=88, method=4)
            written += 1
    return written


# --- game.json ------------------------------------------------------------------------------


def update_game_json(out: str, scenes: dict, origin: tuple[float, float], side: float, levels: int) -> None:
    """The map in game.json: its areas (regions first, then interiors under their region),
    tiles and projection. Categories and groups are written by hand."""
    path = os.path.join(out, "game.json")
    with open(path, encoding="utf-8") as f:
        game = json.load(f)
    order = [s for s, e in scenes.items() if e["kind"] == "region"]
    areas = []
    for scene in order:
        b = scenes[scene]["bounds"]
        areas.append({"name": scenes[scene]["name"], "minEast": b[0], "maxEast": b[2], "minNorth": b[1], "maxNorth": b[3]})
    for region in order:
        for scene, e in sorted(scenes.items(), key=lambda kv: kv[1]["name"]):
            if e["kind"] == "interior" and e["region"] == region:
                b = e["bounds"]
                areas.append({"name": e["name"], "parent": scenes[region]["name"], "minEast": b[0], "maxEast": b[2], "minNorth": b[1], "maxNorth": b[3]})
    top = TILE_ZOOM + levels + PLAN_ZOOMS
    game["maps"] = [{
        "id": MAP_ID,
        "name": MAP_NAME,
        "areas": areas,
        "layers": ["surface"],
        "background": "#%02x%02x%02x" % BACKGROUND,
        "tiles": {"url": "tiles/surface/{z}/{x}/{y}.webp", "tileSize": tiles.TILE, "minNativeZoom": TILE_ZOOM, "maxNativeZoom": top, "maxZoom": top + EXTRA_ZOOM},
        "projection": {"east": "x", "north": "z", "up": "y", "minEast": origin[0], "maxEast": origin[0] + side, "minNorth": origin[1],
                       "maxNorth": origin[1] + side, "tileZoom": TILE_ZOOM, "tileX": TILE_X, "tileY": TILE_Y},
    }]
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(game, f, indent=1, ensure_ascii=False)
        f.write("\n")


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
    for name in gear:
        path = gear_icon_path(name)
        if path not in game.containers:
            continue
        icon = trim_icon(tld_game.read_asset(assets, path).read().image)
        icon.thumbnail((ICON_SIZE, ICON_SIZE), Image.LANCZOS)
        icon.save(os.path.join(folder, f"{gear_icon(name)}.png"))
        pictures += 1
    creatures = {}
    for name, prefab in CREATURE_PREFABS.items():
        h, root = tld_game.prefab(assets, f"Assets/Prefabs/Wildlife/{prefab}.prefab")
        creatures[name] = portrait(assets, h, root, CREATURE_VIEWS.get(name, WHOLE), CREATURE_SKIP.get(name, ()))
    count = write_creature_icons(out, creatures, CREATURES)
    write_icon_index(folder)
    return len(wanted), pictures, count


# --- main -----------------------------------------------------------------------------------


def catalog_version(root: str) -> str:
    with open(os.path.join(root, tld_game.DATA, "StreamingAssets", "aa", "catalog.hash"), encoding="utf-8") as f:
        return f.read().strip()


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
    ap.add_argument("--new-layout", action="store_true",
                    help="lay the scenes out anew; the agent has the atlas built in and the app game.json's projection, so both need a release")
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

    regions_of = interior_regions(world)
    names = scene_names(world, regions_of)
    plan_dir = os.path.join(work, "plans")
    plans = render_plans(game, world, plan_dir, args.workers)
    failed = sorted(s for s, p in plans.items() if not p.get("bounds"))
    log(f"plans: {len(plans) - len(failed)} drawn, {len(failed)} with nothing to draw {failed} ({time.time() - started:.0f} s)")

    arts = region_art(game, world)
    keep, kept_frame = None, None
    layout_path = args.layout or os.path.join(args.out, "atlas.json")
    if not args.new_layout and os.path.exists(layout_path):
        with open(layout_path, encoding="utf-8") as f:
            keep = json.load(f)
        kept_frame = projection_frame(os.path.join(args.out, "game.json"))
    try:
        layout = build_atlas(world, arts, plans, regions_of, names, keep)
        if kept_frame and not inside(layout["scenes"], kept_frame):
            raise LayoutChanged("the scenes reach past the map's projection")
    except LayoutChanged as e:
        sys.exit(f"{e}: lay the map out anew with --new-layout, then release the agent and the app with it")
    with open(os.path.join(args.out, "atlas.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(layout, f, indent=1, ensure_ascii=False)
        f.write("\n")
    min_east, min_north, side, levels = kept_frame or frame(layout["scenes"])
    log(f"atlas: {len(layout['scenes'])} scenes ({'kept' if keep else 'laid out anew'}) on {side / 1000:.1f} km square, "
        f"regions at zoom {TILE_ZOOM + levels}, {side / (tiles.TILE * 2**levels):.2f} m a pixel")

    base = compose(layout["scenes"], arts, plans, plan_dir, (min_east, min_north), side, levels)
    previews(base, args.out)
    tiles_dir = os.path.join(args.out, "tiles")
    if os.path.isdir(tiles_dir):
        shutil.rmtree(tiles_dir)
    reference = base.copy()
    lo, hi = tiles.write_tiles(base, args.out, TILE_ZOOM, TILE_X, TILE_Y)
    count = write_plan_tiles(reference, layout["scenes"], plans, plan_dir, args.out, (min_east, min_north), side, levels)
    tiles.write_tiles_meta(args.out, {"surface": (lo, hi + PLAN_ZOOMS)}, TILE_ZOOM, TILE_X, TILE_Y)
    log(f"tiles: z{lo}..{hi}, and {count} floor plan tiles to z{hi + PLAN_ZOOMS} ({time.time() - started:.0f} s)")
    update_game_json(args.out, layout["scenes"], (min_east, min_north), side, levels)
    sprites_n, gear_n, creature_n = export_icons(game, world, args.out)
    log(f"icons: {sprites_n} map sprites, {gear_n} gear pictures, {creature_n} creatures ({time.time() - started:.0f} s)")


if __name__ == "__main__":
    main()
