"""Render the Sons of the Forest surface map from the installed game's own files.

Draws the island from above: terrain, plants, rocks and buildings (`sotf_scene.py`), with
sun shadows, the rivers, lakes and sea, trails and contours, and cuts the picture into a
MapLibre raster tile pyramid.
Re-run after game updates; nothing is hand-edited.

Usage:
    python -I tools/mapgen/sotf.py --game "D:/SteamLibrary/steamapps/common/Sons Of The Forest" \
        --out games/sons-of-the-forest [--size 16384] [--preview-only | --icons-only]

Coordinate contract (must match `projection` in game.json): the image covers the
terrain square [x0, x0+W] x [z0, z0+W] with north (+z) up; column = x, row 0 = max z.
"""
from __future__ import annotations

import argparse
import os
import sys
import time

import numpy as np
import UnityPy
from PIL import Image
from scipy import ndimage

# Shared tile writer (`python -I` leaves the script's directory off the import path).
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import biomes  # noqa: E402
import mesh3d  # noqa: E402
import tiles  # noqa: E402
from icons import trim_icon, write_creature_icons, write_icon_index  # noqa: E402
from models3d import Models, write_ground  # noqa: E402
from portraits import BUST, WHOLE, View, portrait  # noqa: E402
from raster import upscaled  # noqa: E402
from sotf_scene import Scene  # noqa: E402
from topdown import SHADOW_REACH, TopDownRenderer  # noqa: E402
from unity_world import Assets, Hierarchy, collect_renderers, read_material, read_mesh  # noqa: E402

# The map image occupies Web Mercator tile (MAP_TILE_X, MAP_TILE_Y) at zoom MAP_TILE_ZOOM;
# tiles are written in that absolute XYZ scheme. Must match `projection` in game.json.
# One eighth of the world wide, so even 32:9 screens can center the island without
# reaching the world's edge (MapLibre won't pan past it).
MAP_TILE_ZOOM = 3
MAP_TILE_X = 3
MAP_TILE_Y = 3
UNITY_MAX_HEIGHT = 32766.0
SEA_LEVEL = 14.0  # world Y of the ocean surface: "Atmosphere/CrestOcean" in level7
# The island terrain object sits at (-2000, -19, -2000) in level7 ("Site02Terrain Tess").
TERRAIN_ORIGIN = (-2000.0, -19.0, -2000.0)
SPAN = 4000.0  # metres the map image covers
# Rivers and lakes are meshes in "Site02StreamsAndLakes" (build scene 13), with their
# assets spread over these files. Meshes with a TerrainBlend material are moss on the
# banks, not water.
WATER_FILES = ("level13", "sharedassets13.assets", "sharedassets11.assets", "sharedassets10.assets", "sharedassets7.assets")
WATER_SCENE = "level13"
WATER_ROOTS = ("Streams", "Lakes")
NOT_WATER_MATERIAL = "TerrainBlend"
WATER_HEIGHT_RANGE = (0.0, 800.0)

# Terrain layer texture name fragment -> map color (sRGB), first match wins. The game's
# textures keep their grain and take this as their average: on their own they are too
# dark and too alike to read at map scale.
LAYER_COLORS = [
    ("Sand", (214, 200, 160)),
    ("Dirt", (150, 128, 96)),
    ("MuddyPath", (158, 128, 90)),
    ("SharpRocks", (128, 124, 118)),
    ("BedRock", (120, 116, 110)),
    ("Rock", (138, 134, 128)),
    ("GolfGrass", (120, 170, 80)),
    ("Grass", (122, 150, 82)),
    ("Moss", (84, 116, 64)),
    ("Roots", (92, 108, 68)),
    ("RiverBed", (150, 140, 118)),
]
DEFAULT_LAYER_COLOR = (110, 130, 85)
TRAIL_LAYER = "MuddyPath"
TRAIL_COLOR = np.array([206, 172, 122], dtype=np.float32)
# Grass the game grows over the ground textures, as one more ground layer.
MEADOW_LAYER, MEADOW_COLOR = "GrassAAlbedo", (84, 124, 62)
GROUND_TEXTURE_SIZE = 1024
SNOW_COLOR = np.array([244, 246, 250], dtype=np.float32)
SNOW_LINE, SNOW_FADE = 430.0, 60.0
DEEP_WATER = np.array([46, 92, 128], dtype=np.float32)
SHALLOW_WATER = np.array([110, 170, 190], dtype=np.float32)
INLAND_WATER = np.array([72, 138, 172], dtype=np.float32)

MAP_ID = "surface"
# Keeps the terrain's 4097 native samples a side for close 3D views.
DEM_MAX_ZOOM = MAP_TILE_ZOOM + 4
SMALLEST_MODEL = 3.0  # metres; what's smaller stays painted on the 3D view's ground

BLOCK = 2048  # output pixels drawn at a time
SUPERSAMPLE = 2
CONTOUR_STEP = 25.0  # metres


def load_terrain(data_dir: str) -> dict:
    """The island's height field, its ground textures and how they are blended. Every grid
    has row 0 at the south edge."""
    env = UnityPy.load(
        os.path.join(data_dir, "sharedassets7.assets"),
        os.path.join(data_dir, "resources.assets"),
    )
    td_obj = next(o for o in env.objects if o.type.name == "TerrainData" and o.peek_name() == "Site2Terrain")
    td = td_obj.read_typetree()
    hm = td["m_Heightmap"]
    res = hm["m_Resolution"]
    heights = np.array(hm["m_Heights"], dtype=np.int16).astype(np.float32).reshape(res, res)
    world_h = TERRAIN_ORIGIN[1] + heights / UNITY_MAX_HEIGHT * hm["m_Scale"]["y"]

    # Resolve splat textures and layers through the asset file's PPtr table.
    sf = td_obj.assets_file
    by_file = {}
    for f in env.files.values():
        for o in getattr(f, "objects", {}).values():
            by_file.setdefault(os.path.basename(f.name), {})[o.path_id] = o
    externals = [os.path.basename(e.path) for e in sf.externals]

    def lookup(ref):
        fid, pid = ref.get("m_FileID", 0), ref.get("m_PathID", 0)
        name = os.path.basename(sf.name) if fid == 0 else externals[fid - 1]
        return by_file.get(name, {}).get(pid)

    splat = td["m_SplatDatabase"]
    weights = []
    for ref in splat["m_AlphaTextures"]:
        tex = lookup(ref)
        if tex is None:
            raise SystemExit(f"cannot resolve splat texture {ref}")
        # Images come out top row first; the heightmap's row 0 is min z.
        img = np.asarray(tex.read().image.convert("RGBA"))[::-1]
        weights.extend(img[..., c] for c in range(4))
    names, textures = [], []
    for ref in splat["m_TerrainLayers"]:
        layer = lookup(ref)
        # Named after the texture: some layers are only called "Layer8" and so on.
        diffuse = lookup(layer.read_typetree()["m_DiffuseTexture"]) if layer is not None else None
        if diffuse is None:
            raise SystemExit(f"cannot resolve terrain layer {ref}")
        names.append(diffuse.peek_name())
        image = diffuse.read().image.convert("RGB").resize((GROUND_TEXTURE_SIZE, GROUND_TEXTURE_SIZE), Image.LANCZOS)
        textures.append(np.asarray(image)[::-1])
    weights = weights[: len(names)]
    trails = weights[next(i for i, n in enumerate(names) if TRAIL_LAYER in n)]

    colors = [layer_color(n) for n in names] + [MEADOW_COLOR]
    textures.append(textures[names.index(MEADOW_LAYER)])
    weights.append(meadow_weight(grass_cover(td["m_DetailDatabase"]), trails))
    return {
        "heights": world_h,
        "cell": hm["m_Scale"]["x"],
        "origin": TERRAIN_ORIGIN,
        "trails": trails,
        "ground_weights": pack_weights(weights),
        "ground_textures": np.stack(textures),
        "ground_tones": np.stack([np.float32(c) / np.maximum(t.reshape(-1, 3).mean(axis=0), 1) for c, t in zip(colors, textures)]),
    }


def grass_cover(database: dict) -> np.ndarray:
    """Unity stores vegetation density per layer in small patches, X first.
    Keep the density at its actual location, including clearings between trails."""
    count, size = database["m_PatchCount"], database["m_PatchSamples"]
    cover = np.zeros((count * count, size, size), np.float32)
    for i, patch in enumerate(database["m_Patches"]):
        layers = len(patch["layerIndices"])
        if layers:
            values = np.asarray(patch["coverage"], dtype=np.float32)
            cover[i] = values.reshape(layers, size, size).sum(axis=0)
    return cover.reshape(count, count, size, size).transpose(0, 2, 1, 3).reshape(count * size, count * size)


def meadow_weight(cover: np.ndarray, trails: np.ndarray) -> np.ndarray:
    """How strongly grass covers the ground, uint8 at the size of `trails`, never over a trail."""
    size = trails.shape[1], trails.shape[0]
    grown = np.asarray(Image.fromarray(np.clip(cover / 12, 0, 1)).resize(size, Image.BILINEAR))
    return (np.clip(grown, 0, 1) * 130 * (1 - trails / 255.0)).astype(np.uint8)


def pack_weights(weights: list[np.ndarray]) -> np.ndarray:
    """Blend weights four to an RGBA picture: [ceil(n / 4), side, side, 4]."""
    empty = np.zeros_like(weights[0])
    padded = weights + [empty] * (-len(weights) % 4)
    return np.stack([np.stack(padded[i:i + 4], axis=-1) for i in range(0, len(padded), 4)])


def layer_color(name: str):
    for frag, color in LAYER_COLORS:
        if frag.lower() in name.lower():
            return color
    return DEFAULT_LAYER_COLOR


def load_inland_water(data_dir: str) -> TopDownRenderer:
    """The rivers and lakes on their own. A picture of them has the height of their surface
    and nothing anywhere else."""
    assets = Assets()
    assets.load(*[os.path.join(data_dir, f) for f in WATER_FILES])
    scene = Hierarchy(assets, WATER_SCENE)
    gpu = TopDownRenderer(WATER_HEIGHT_RANGE)
    meshes = 0
    for root in scene.roots():
        if scene.nodes[root].name not in WATER_ROOTS:
            continue
        for rd in collect_renderers(scene, root):
            if not rd.materials or rd.materials[0] is None or NOT_WATER_MATERIAL in read_material(assets, rd.materials[0]).name:
                continue
            mesh = read_mesh(assets, rd.mesh)
            pos, parts = rd.geometry(mesh)
            for triangles in parts:
                gpu.add(pos, None, triangles, -1, (1.0, 1.0, 1.0, 1.0), None)
            meshes += 1
    if not meshes:
        raise SystemExit(f"no rivers or lakes found in {WATER_SCENE}")
    gpu.build()
    return gpu


def ocean_mask(h: np.ndarray) -> np.ndarray:
    """Ground below sea level that the ocean reaches, leaving out dry inland hollows."""
    regions, _ = ndimage.label(h < SEA_LEVEL)
    edges = np.concatenate((regions[0], regions[-1], regions[:, 0], regions[:, -1]))
    return np.isin(regions, np.unique(edges[edges > 0]))


def contour_shade(h: np.ndarray, metres: float) -> np.ndarray:
    """How much the height lines darken each pixel of `metres`: one every 25 m and a
    stronger one every 100 m, the same width on any slope and none on flat ground."""
    dy, dx = np.gradient(h)
    gradient = np.hypot(dx, dy)
    level = np.rint(h / CONTOUR_STEP)
    major = level % 4 == 0
    distance = np.abs(h - CONTOUR_STEP * level) / np.maximum(gradient, 1e-6)
    width = 0.5 + (0.2 + 0.1 * major) / metres
    return (np.clip(width - distance, 0, 1) * (0.12 + 0.12 * major) * (gradient > 0.02 * metres)).astype(np.float32)


class Grid:
    """A terrain grid (row 0 = south) that can be read at any finer scale."""

    def __init__(self, values: np.ndarray, samples_at_corners: bool = False):
        self.values = values[::-1]
        side = len(values)
        # Heights are measured at cell corners, so the first and last lie on the map's edge.
        self.offset, self.scale = (0.5, (side - 1) / SPAN) if samples_at_corners else (0.0, side / SPAN)

    def block(self, west: float, top: float, metres: float, px: int, resample=Image.BICUBIC) -> np.ndarray:
        """The square `metres` wide whose top left corner is `west` metres from the map's
        west edge and `top` metres from its north edge."""
        x, y = west * self.scale + self.offset, top * self.scale + self.offset
        return upscaled(self.values, x, y, metres * self.scale, px, resample)


def paint(rgb: np.ndarray, height: np.ndarray, shade: np.ndarray, water: np.ndarray, ground: np.ndarray,
          ocean: np.ndarray, trails: np.ndarray, inshore: np.ndarray, metres: float) -> np.ndarray:
    """Finishes a block of the scene: light, snow, trails, height lines and water.
    `height` is the top of whatever is drawn there, `ground` the bare terrain below it."""
    sun, sky = shade[..., 0:1] / 255.0, shade[..., 1:2] / 255.0
    light = (0.62 + 0.38 * sun) * (0.58 + 0.42 * sky)
    color = rgb.astype(np.float32)
    snow = np.clip((height - SNOW_LINE) / SNOW_FADE, 0, 1)[..., None]
    grain = color.mean(axis=2, keepdims=True) / 140.0
    color += (SNOW_COLOR * np.clip(0.55 + 0.4 * grain, 0.5, 1.02) - color) * snow * 0.85
    # Shadows keep some of the blue of the sky.
    color *= light * np.array([1.12, 1.12, 1.1], np.float32) + (1 - light) * np.array([0.0, 0.015, 0.05], np.float32)

    # A path stays readable under the trees that hide it.
    path = np.clip((trails - 0.2) * 4, 0, 1)
    covered = np.clip((height - ground - 1.0) / 2.0, 0, 1)
    mark = (path * (0.2 + 0.5 * covered))[..., None]
    color += (TRAIL_COLOR * (0.6 + 0.4 * light) - color) * mark
    color *= (1.0 - contour_shade(ground, metres) * (1 - 0.5 * covered))[..., None]

    deep = np.nan_to_num(water, nan=-1e3) - height
    inland = np.clip(deep / 0.35, 0, 1) * (0.62 + 0.38 * (1 - np.exp(-np.maximum(deep, 0) / 1.5)))
    shallow = np.exp(-np.maximum(deep, 0) / 2)[..., None]
    river = INLAND_WATER + (SHALLOW_WATER - INLAND_WATER) * shallow * 0.6
    # The light was measured on the bed, whose shadows would show as dark shapes in the water.
    color += (river * 0.95 - color) * inland[..., None]

    depth = SEA_LEVEL - height
    clear = np.exp(-np.maximum(depth, 0) / 5.0)[..., None]
    sea = SHALLOW_WATER + (DEEP_WATER - SHALLOW_WATER) * np.clip(depth / 30.0, 0, 1)[..., None]
    sea = sea * (1 - clear * 0.6) + color * clear * 0.6
    foam = np.clip(1 - np.abs(depth - 0.15) / 0.3, 0, 1)[..., None] * 0.35
    sea += (245 - sea) * foam
    sea = DEEP_WATER + (sea - DEEP_WATER) * inshore[..., None]
    wet = np.clip(depth / 0.3, 0, 1) * np.clip(ocean * 2, 0, 1)
    color += (sea - color) * wet[..., None]
    return np.clip(color, 0, 255)


def open_sea(west: float, top: float, metres: float, px: int) -> np.ndarray:
    """0 at the map's edge to 1 further in: the sea takes the deep-water color behind the
    map on its way out, so the map doesn't end in a hard square."""
    def edge(start):
        at = start + (np.arange(px, dtype=np.float32) + 0.5) * metres / px
        return np.minimum(at, SPAN - at)

    return np.clip(np.minimum(edge(top)[:, None], edge(west)[None, :]) / (0.06 * SPAN), 0, 1)


def look() -> dict:
    """How the 3D view colours the models, so they match `paint`."""
    return {"gain": 1.06, "gamma": 1.0, "snow": {"from": SNOW_LINE, "fade": SNOW_FADE, "color": SNOW_COLOR.tolist()}}


def water_table(t: dict, water: TopDownRenderer, side: int) -> np.ndarray:
    """The 3D view's ground (`side` samples a side, row 0 north): the terrain, with the sea,
    rivers and lakes filled in."""
    ground = Grid(t["heights"], samples_at_corners=True).block(0.0, 0.0, SPAN, side)
    sea = Grid(ocean_mask(t["heights"]).astype(np.float32), samples_at_corners=True).block(0.0, 0.0, SPAN, side, Image.BILINEAR)
    x0, _, z0 = t["origin"]
    _, surface = water.render(x0, z0, SPAN, SPAN, side, side)
    return np.fmax(np.where(sea > 0.5, np.maximum(ground, SEA_LEVEL), ground), surface).astype(np.float32)


# The island's biomes (`biomes.py`), as `game.json` names them: the way to fresh water to
# drink, the snow the cold comes with, and the sea.
LAND, FRESH_WATER, SNOW, SEA = 1, 2, 3, 4
# Where the ground is mostly white (`paint` fades snow in from SNOW_LINE).
SNOWY = SNOW_LINE + SNOW_FADE / 2


def island_biomes(t: dict, water: TopDownRenderer, side: int = biomes.SIDE) -> np.ndarray:
    """Land, fresh water, snow and sea, row 0 south."""
    ground = Grid(t["heights"], samples_at_corners=True).block(0.0, 0.0, SPAN, side)
    sea = Grid(ocean_mask(t["heights"]).astype(np.float32), samples_at_corners=True).block(0.0, 0.0, SPAN, side, Image.BILINEAR) > 0.5
    x0, _, z0 = t["origin"]
    _, surface = water.render(x0, z0, SPAN, SPAN, side, side)
    fresh = np.isfinite(surface) & (surface > ground)
    grid = np.select([sea & (ground < SEA_LEVEL), fresh, ground >= SNOWY], [SEA, FRESH_WATER, SNOW], LAND)
    return grid[::-1].astype(np.uint8)


def render(scene: Scene, water: TopDownRenderer, t: dict, size: int, bare: Image.Image | None = None) -> Image.Image:
    """The finished map, drawn block by block so any size fits in memory. `bare` is filled in
    with the ground of the 3D view, where the models aren't in the picture."""
    heights = Grid(t["heights"], samples_at_corners=True)
    ocean = Grid(ndimage.binary_dilation(ocean_mask(t["heights"]), iterations=3), samples_at_corners=True)
    trails = Grid(ndimage.gaussian_filter(t["trails"] / 255.0, 0.6))
    out = Image.new("RGB", (size, size))
    block = min(BLOCK, size)
    per_pixel = SPAN / size / SUPERSAMPLE
    margin = int(np.ceil(SHADOW_REACH / per_pixel / SUPERSAMPLE)) * SUPERSAMPLE
    px = block * SUPERSAMPLE + 2 * margin
    side = px * per_pixel
    inner = slice(margin, margin + block * SUPERSAMPLE)
    x0, _, z0 = t["origin"]
    for row in range(0, size, block):
        for column in range(0, size, block):
            west = column * SPAN / size - margin * per_pixel
            top = row * SPAN / size - margin * per_pixel
            corner = x0 + west, z0 + SPAN - top - side
            pictures = []  # (colour, height, light) of the scene, and of the bare ground under it
            ground_only = scene.render(*corner, side, px, bare=True) if bare is not None else None
            pictures.append((*scene.render(*corner, side, px), scene.gpu.shade()))
            if ground_only is not None:
                pictures.append((*ground_only, scene.gpu.shade(ground_only[1])))
            _, surface = water.render(*corner, side, side, px, px)
            cut = west + margin * per_pixel, top + margin * per_pixel, block * SPAN / size, block * SUPERSAMPLE
            ground = heights.block(*cut)
            around = surface[inner, inner], ground, ocean.block(*cut, Image.BILINEAR), trails.block(*cut), open_sea(*cut), per_pixel
            for picture, (rgb, height, shade) in zip((out, bare), pictures):
                height = height[inner, inner]
                height = np.where(np.isnan(height), ground, height)
                color = paint(rgb[inner, inner], height, shade[inner, inner], *around)
                small = color.reshape(block, SUPERSAMPLE, block, SUPERSAMPLE, 3).mean(axis=(1, 3))
                picture.paste(Image.fromarray(np.clip(small + 0.5, 0, 255).astype(np.uint8)), (column, row))
    return out


# Icon sources, all white glyphs on transparent backgrounds:
# - GPS map icons (bunkers, golf carts, radios, …) in the GPS locator item bundle;
# - the cave icon in the shared UI bundle;
# - inventory item icons (`<Item>Icon`, referenced by each item's UI data) in resources.assets.
GPS_BUNDLE_PREFIX = "items_assets_gpslocatoritem_"
UI_BUNDLE_PREFIX = "uishared_assets_all_"
UI_ICONS = {"Cave", "CaveOutline"}
MAX_ICON_SIZE = 512


# The prefab ("...Actor") of each creature the agent reports, by its `VailActorTypeId`.
CREATURES = {
    # Cannibals.
    "Andy": "MaleCannibalAndy",
    "Angel": "FemaleCannibalAngel",
    "Billy": "MaleCannibalBilly",
    "Brandy": "FemaleCannibalBrandy",
    "Carl": "MaleCannibalCarl",
    "Crystal": "FemaleCannibalCrystal",
    "Danny": "MaleCannibalDanny",
    "Destiny": "FemaleCannibalDestiny",
    "Eddy": "MaleCannibalEddy",
    "Elise": "FemaleCannibalElise",
    "FacelessMale": "FacelessCannibal",
    "FatFemale": "FatFemaleCannibal",
    "FatMale": "FatMaleCannibal",
    "Frank": "MaleCannibalFrank",
    "GoldMask": "MaleCannibalGoldMask",
    "Greg": "MaleCannibalGreg",
    "HeavyMale": "HeavyMaleCannibal",
    "Henry": "MaleCannibalHenry",
    "Igor": "MaleCannibalIgor",
    "MuddyFemale": "MuddyFemaleCannibal",
    "MuddyMale": "MuddyMaleCannibal",
    "PaintedMale": "MaleCannibalPainted",
    "SpongeTest": "MaleCannibalSponge",
    # Companions.
    "Kelvin": "Robby",
    "Virginia": "Virginia",
    # Mutants.
    "Armsy": "Armsy",
    "Baby": "Baby",
    "Demon": "MutantDemon",
    "DemonBoss": "DemonBoss",
    "Fingers": "Fingers",
    "Holey": "Holey",
    "John2": "John2",
    "Legsy": "Legsy",
    "MissPuffy": "MissPuffy",
    "MrPuffy": "MrPuffy",
    "PuffyBossFemale": "MrsPuffton",
    "PuffyBossMale": "MrPuffton",
    "Twins": "Twins",
    # Animals.
    "Bat": "Bat",
    "Bluebird": "SmallBird",
    "Deer": "Deer",
    "Duck": "Duck",
    "Eagle": "Eagle",
    "Hummingbird": "HummingBird",
    "KillerWhale": "KillerWhale",
    "LandTurtle": "LandTurtle",
    "Moose": "Moose",
    "Rabbit": "Rabbit",
    "Raccoon": "Raccoon",
    "Seagull": "Seagull",
    "Shark": "Shark",
    "Skunk": "Skunk",
    "Squirrel": "Squirrel",
    "Turtle": "Turtle",
}
CREATURE_FILES = ("resources.assets", "sharedassets0.assets", "globalgamemanagers.assets")
PEOPLE = ("Cannibal", "Robby", "Virginia")
CREATURE_VIEWS = {name: View(yaw=25.0, pitch=4.0, top=0.22) for name in ("MissPuffy", "MrPuffy", "MrPuffton", "MrsPuffton")}
# Cards of fur that only look right with the game's own shader.
FUR = ("RaccoonTrans", "SkunkFur")


def creature_portraits(data_dir: str) -> dict[str, Image.Image]:
    assets = Assets()
    assets.load(*(os.path.join(data_dir, name) for name in CREATURE_FILES))
    prefabs = Hierarchy(assets, CREATURE_FILES[0])
    by_name = {prefabs.nodes[tid].name: tid for tid in prefabs.roots()}

    def view(name: str) -> View:
        return CREATURE_VIEWS.get(name) or (BUST if any(word in name for word in PEOPLE) else WHOLE)

    return {name: portrait(assets, prefabs, by_name[f"{name}Actor"], view(name), FUR) for name in sorted(CREATURES.values())}


def export_icons(game_dir: str, out_dir: str) -> int:
    """Exports the game's map and item icons and its creatures' portraits as PNGs, plus an
    index of their names."""
    data_dir = os.path.join(game_dir, "SonsOfTheForest_Data")
    bundles = os.path.join(data_dir, "StreamingAssets", "aa", "StandaloneWindows64")
    icons_dir = os.path.join(out_dir, "icons", "game")
    os.makedirs(icons_dir, exist_ok=True)

    sources = []
    for name in os.listdir(bundles):
        if name.startswith(GPS_BUNDLE_PREFIX):
            sources.append((os.path.join(bundles, name), lambda n: True))
        elif name.startswith(UI_BUNDLE_PREFIX):
            sources.append((os.path.join(bundles, name), lambda n: n in UI_ICONS))
    sources.append((os.path.join(data_dir, "resources.assets"), lambda n: n.endswith("Icon")))

    count = 0
    for path, wanted in sources:
        for obj in UnityPy.load(path).objects:
            if obj.type.name != "Texture2D" or not wanted(obj.peek_name()):
                continue
            tex = obj.read()
            if tex.m_Width > MAX_ICON_SIZE or tex.m_Height > MAX_ICON_SIZE:
                continue
            trim_icon(tex.image).save(os.path.join(icons_dir, f"{tex.m_Name}.png"))
            count += 1
    portraits = creature_portraits(data_dir)
    write_creature_icons(out_dir, portraits, CREATURES)
    count += len(portraits)
    write_icon_index(icons_dir)
    return count


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--game", required=True, help="Sons Of The Forest install directory")
    ap.add_argument("--out", required=True, help="games/sons-of-the-forest directory")
    ap.add_argument("--size", type=int, default=16384)
    ap.add_argument("--preview-only", action="store_true", help="only write preview.png, from a smaller picture")
    ap.add_argument("--icons-only", action="store_true")
    ap.add_argument("--biomes-only", action="store_true", help="only write biomes.bin")
    args = ap.parse_args()

    data_dir = os.path.join(args.game, "SonsOfTheForest_Data")
    if not args.preview_only and not args.biomes_only:
        print(f"exported {export_icons(args.game, args.out)} game icons")
    if args.icons_only:
        return
    os.makedirs(args.out, exist_ok=True)
    started = time.time()
    t = load_terrain(data_dir)
    water = load_inland_water(data_dir)
    if not args.preview_only:
        biomes.write(args.out, island_biomes(t, water))
        print("wrote biomes.bin")
    if args.biomes_only:
        water.release()
        return
    if args.preview_only:
        scene, bare = Scene(data_dir, t), None
    else:
        models = Models(SMALLEST_MODEL)
        scene = Scene(data_dir, t, models, lambda layers: models.write(layers, args.out, MAP_ID, look()))
        bare = Image.new("RGB", (args.size, args.size))
    print(f"read the island in {time.time() - started:.0f} s")
    img = render(scene, water, t, 4096 if args.preview_only else args.size, bare)
    if bare is not None:
        table = water_table(t, water, mesh3d.DEM_TILE * 2 ** (DEM_MAX_ZOOM - MAP_TILE_ZOOM))
        write_ground(bare, img, table, SEA_LEVEL, SPAN, args.out, MAP_ID, MAP_TILE_ZOOM, MAP_TILE_X, MAP_TILE_Y, DEM_MAX_ZOOM, bare_zooms=2)
    scene.release()
    water.release()
    print(f"drew it after {time.time() - started:.0f} s")
    img.resize((1024, 1024), Image.LANCZOS).save(os.path.join(args.out, "preview.png"))
    if args.preview_only:
        print("wrote preview.png")
        return
    zooms = tiles.write_tiles(img, args.out, MAP_TILE_ZOOM, MAP_TILE_X, MAP_TILE_Y)
    tiles.write_tiles_meta(args.out, {"surface": zooms}, MAP_TILE_ZOOM, MAP_TILE_X, MAP_TILE_Y)
    print(f"wrote tiles z{zooms[0]}..{zooms[1]}")


if __name__ == "__main__":
    main()
