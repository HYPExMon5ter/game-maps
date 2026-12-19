"""Render the Sunkenland map from the game's own files.

The world is one scene (`level2`): three terrains (seabed and the larger islands) plus
50 locations. Each location's buildings are streamed at runtime from an Addressables
prefab (`LocationStaticStreamer.streamedVisualPrefab`), so they're read from the
location visuals bundle and placed under their location, exactly as the game does.
Everything is drawn top-down on the GPU (see `topdown.py`) with its own textures, then
composited with the sea: seabed seen through water that darkens with depth.

Usage:
    python -I tools/mapgen/sunkenland.py --game "D:/SteamLibrary/steamapps/common/Sunkenland" \
        --out games/sunkenland [--locations world.json] [--size 32768] [--preview-only | --icons-only]
    python -I tools/mapgen/sunkenland.py --game ... --export-world world.json

`--export-world` writes every point of interest in the world scene (locations, traders,
research items, ore, ...) for `tools/pins/sunkenland.py`; the game places them in the
scene rather than spawning them, so no in-game export is needed.

Coordinate contract (must match `projection` in game.json): the image covers
[MIN_EAST, MIN_EAST + SPAN] x [MIN_NORTH, MIN_NORTH + SPAN] (x east, z north), north up.
"""
from __future__ import annotations

import argparse
from dataclasses import replace
import functools
import json
import math
import os
import re
import sys
import time
from typing import NamedTuple

import numpy as np
from PIL import Image

# Shared helpers (`python -I` leaves the script's directory off the import path).
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import biomes  # noqa: E402
import mesh3d  # noqa: E402
import tiles  # noqa: E402
from icons import trim_icon, write_creature_icons, write_icon_index  # noqa: E402
from models3d import Models, write_ground  # noqa: E402
from portraits import BUST, WHOLE, View, portrait  # noqa: E402
from topdown import SHADOW_REACH, TopDownRenderer  # noqa: E402
from unity_world import (  # noqa: E402
    Assets,
    Hierarchy,
    addressables_catalog,
    bundle_files,
    collect_renderers,
    read_material,
    read_mesh,
    read_texture_rgba,
    trs_matrix,
)

MAP_TILE_ZOOM, MAP_TILE_X, MAP_TILE_Y = 3, 3, 3
# 6 km square around the playable world (the game's own map covers x -2750..250,
# z -4000..2000; terrains and locations span x -2650..350, z -3850..1260).
MIN_EAST, MIN_NORTH, SPAN = -4200.0, -4300.0, 6000.0
UNITY_MAX_HEIGHT = 32766.0

SCENE = "level2"
DATA_FILES = ("level2", "sharedassets0.assets", "sharedassets1.assets", "sharedassets2.assets", "resources.assets", "globalgamemanagers.assets")
# Scene subtrees drawn on the map (the rest is UI, the player rig and cutscenes).
WORLD_ROOTS = ("Locations", "Shelter Island Location", "Scene/AirDropPos")
VISUALS_BUNDLE = "locationvisuals_assets_all_"
BUILTIN_BUNDLE = "unitybuiltinshaders"
STRINGS_BUNDLES = ("localization-string-tables-english(en)_assets_all", "localization-assets-shared_assets_all")

# World export: script class -> entry kind. Everything is a scene object; the streamed
# location prefabs are visuals only.
EXPORT_KINDS = {
    "Location": "location",
    "Trader": "trader",
    "NPC": "npc",
    "PrisonCage": "prison",
    "AssistantRescue": "companion",
    "LearningResource": "research",
    "VeinOfOre": "ore_vein",
    "CollectableByToolHit": "mineable",
    "FishSpawner": "fish",
    "ItemSpawner": "forage",
    "AirDropPlatform": "airdrop",
    "Fragments": "map_fragment",
    "Chest": "chest",
    "SupplyCrate": "supply_crate",
    "RadiationZone": "radiation",
}
# Glyph sprites exported for category icons and the custom pin picker, besides every
# location's own map icon and the game's `icon ...` UI glyphs.
EXTRA_ICONS = ("Island", "ICON RESEARCH", "Cage", "Box-Outline-Icon", "Fragment 1")
MAX_ICON_SIZE = 512
# Raw inventory textures, as opposed to sprites used by the map itself.
# Names on the right are the canonical pin slugs from tools/pins/sunkenland.py.
ITEM_TEXTURES = {
    "Iron Ore": "iron-ore", "Copper Ore": "copper-ore", "Anatase": "anatase-titanium", "Sulfur": "sulfur",
    "scallop": "scallop-rock", "red algae": "red-algae", "red flower": "flower", "seeds cotton": "cotton",
    "MUSHROOM1": "mushroom", "Wood Log": "branches", "Fridge": "fridge", "ToolBox": "toolbox",
    "Military Container": "military-container", "Safe": "safe", "Large Container": "large-container",
    "Metal Chest": "stash", "Locker": "locker", "Stove2": "stove", "ammo box": "ammo-box",
    "Solid Wood Shelf": "engineering-shelf", "Wooden Chair": "furniture-containers",
    "Food Container": "food-garbage", "Wooden Chest": "supply-crate-wood",
}

CHUNK = 2048  # output pixels per GPU render
TEXTURE_SIZE = 512  # many textures are sheets shared by a whole set of buildings

# Terrain colors (sRGB), curated for readability at map scale.
SEABED = np.array([194, 178, 140], dtype=np.float32)
SAND = np.array([214, 196, 150], dtype=np.float32)
GREEN = np.array([92, 112, 62], dtype=np.float32)
ROCK = np.array([118, 112, 104], dtype=np.float32)
# Each ground's colour, and part of the name of the game's texture that gives it its grain.
GROUND = ((SEABED, "sand"), (SAND, "sand"), (GREEN, "heather"), (ROCK, "rock"))
GROUND_REPEAT = 5.0  # metres a ground texture spans
DEEP_WATER = np.array([22, 58, 92], dtype=np.float32)
SHALLOW_WATER = np.array([48, 150, 160], dtype=np.float32)
EMPTY_DEPTH = 300.0  # treated as open ocean where nothing was drawn
DEEPEST = 70.0  # metres down to the deepest colour of the water
CLEAR = 10.0  # metres of water that leave about a third of what's under it to see
UNDER_WATER = 0.85  # the most that's ever seen through it

MAP_ID = "world"
SMALLEST_MODEL = 1.2  # metres; what's smaller stays painted on the 3D view's ground


# The prefab that shows each creature the agent reports (`provider/sunkenland/creatures.rs`).
CREATURES = {
    "Marauder": "Marauder Crossbow_2_1",
    "Pirate": "Pirate5 Variant Crossbow",
    "Slaver": "Slaver5 Variant Iron Sword",
    "Hunter": "Hunter4 Variant SMG",
    "Warhead": "Warheads1 Variant LW59",
    "Atomic Clan": "Atomic Clan 3 Variant STG44",
    "Salvation Clan": "Salvation Clan1 Machete_4_1",
    "New Atlantis": "New Atlantis3 Variant LW59",
    "Oceanic": "Oceanic1 Crossbow",
    "Settler": "Settler21 Variant",
    "Zion": "Zion Civ1",
    "Mutant": "Mutant Male",
    "Strong mutant": "Strong Mutant Iron Spear",
    "Halloween monster": "Halloween_Monster Melee",
    "PirateKing": "Boss",
    "SlaveOwner": "Boss 1",
    "Warlord": "Boss 2",
    "Boar": "Boar",
    "Giant rat": "Giant Rat",
    "Shark": "Shark",
    "Hammerhead shark": "Shark Hammerhead",
    "Sea snake": "Seasnake",
    "Marlin": "Marlin",
    "Turtle": "Turtle",
    # Companions.
    "Freya": "Freya",
    "Leia": "Leia",
    "Ronan": "Ronan",
}
# Pins show these too (`tools/pins/sunkenland.py`).
PIN_CREATURES = ("Tigerfish",)
CREATURE_VIEWS = {name: WHOLE for name in ("Boar", "Giant Rat", "Shark", "Shark Hammerhead", "Marlin", "Turtle", "Tigerfish")} | {
    "Seasnake": View(yaw=55.0, front=0.5),
    "Halloween_Monster Melee": View(yaw=25.0, pitch=4.0, top=0.35),
}
CREATURE_FILE = "resources.assets"


@functools.cache
def load_assets(game: str) -> tuple[Assets, str]:
    """The game's files, read once: a normal run needs them for the icons and for the map."""
    data = os.path.join(game, "Sunkenland_Data")
    aa = os.path.join(data, "StreamingAssets", "aa")
    assets = Assets()
    assets.load(*[os.path.join(data, f) for f in DATA_FILES])
    # Only the bundle the catalog references (older builds can leave stale copies).
    _, ids = addressables_catalog(os.path.join(aa, "catalog.json"))
    platform = os.path.join(aa, "StandaloneWindows64")
    visuals = next(os.path.join(platform, os.path.basename(i.replace("\\", "/"))) for i in ids if VISUALS_BUNDLE in i)
    visuals_key = assets.load(visuals)[0]
    assets.load(*[f for f in bundle_files(platform, "") if BUILTIN_BUNDLE in f])
    assets.use_game_scripts(game)
    return assets, visuals_key


class Collector:
    """Turns renderers into GPU geometry, caching meshes, materials and textures. What's big
    enough to stand in the 3D view goes to `models` too."""

    def __init__(self, assets: Assets, renderer: TopDownRenderer, models: Models | None = None):
        self.assets, self.r, self.models = assets, renderer, models
        self.meshes: dict = {}
        self.materials: dict = {}
        self.parts: dict = {}
        self.triangles = 0

    def material(self, ref):
        if ref is None:
            return (-1, (0.55, 0.55, 0.55, 1.0), None, (1.0, 1.0, 0.0, 0.0), False)
        if ref not in self.materials:
            m = read_material(self.assets, ref)
            if m.transparent:
                self.materials[ref] = None
            else:
                layer = -1
                if m.texture:
                    layer = self.r.texture_layer(m.texture, read_texture_rgba(self.assets, m.texture, self.r.tex_size))
                self.materials[ref] = (layer, m.color, m.alpha_clip, m.tiling, not m.two_sided)
        return self.materials[ref]

    def add(self, renderers):
        for rd in renderers:
            if rd.mesh not in self.meshes:
                try:
                    self.meshes[rd.mesh] = read_mesh(self.assets, rd.mesh)
                except Exception as e:  # unreadable mesh: skip it, keep the map
                    print(f"  skipped mesh {rd.mesh}: {e}")
                    self.meshes[rd.mesh] = None
            md = self.meshes[rd.mesh]
            if md is None:
                continue
            key = (rd.mesh, rd.parts.start, rd.parts.stop, tuple(rd.materials))
            if key not in self.parts:
                self.parts[key] = self.drawn(md, rd)
            parts, low, high = self.parts[key]
            if not parts:
                continue
            pos, _ = rd.geometry(md)
            matrix = np.asarray(rd.matrix, np.float32)[None, :3]
            stands = self.models is not None and bool(self.models.standing(low, high, matrix)[0])
            for tri, (layer, tint, clip, (sx, sy, ox, oy), _) in parts:
                uv = md.uv * np.array([sx, sy], np.float32) + np.array([ox, oy], np.float32) if md.uv is not None else None
                self.r.add(pos, uv, tri, layer, tint, clip, stands)
                self.triangles += len(tri)
            if stands:
                self.models.add(key, matrix, lambda md=md, parts=parts: (md.positions, md.uv, [(tri, self.models.material(*mat)) for tri, mat in parts]))

    def drawn(self, md, rd):
        """The triangles and material of each part of a mesh that shows, and their bounds."""
        parts = []
        for i, tri in enumerate(md.submeshes[rd.parts]):
            mat = self.material(rd.materials[min(i, len(rd.materials) - 1)] if rd.materials else None)
            if mat is not None and len(tri):
                parts.append((tri, mat))
        used = md.positions[np.unique(np.concatenate([tri.reshape(-1) for tri, _ in parts]))] if parts else np.zeros((1, 3))
        return parts, used.min(axis=0), used.max(axis=0)


def find_path(h: Hierarchy, path: str) -> int | None:
    parts = path.split("/")
    level = h.roots()
    tid = None
    for name in parts:
        tid = next((t for t in level if h.nodes[t].name == name), None)
        if tid is None:
            return None
        level = h.nodes[tid].children
    return tid


def location_visuals(assets: Assets, scene: Hierarchy, visuals_key: str, catalog: dict) -> tuple[list[tuple[int, int]], Hierarchy]:
    """(location transform, prefab root transform in the visuals bundle) per streamer."""
    bundle = next(o for o in assets.objects[visuals_key].values() if o.type.name == "AssetBundle").read_typetree()
    container = {path: info["asset"]["m_PathID"] for path, info in bundle["m_Container"]}
    prefabs = Hierarchy(assets, visuals_key)
    out = []
    for tid, node in scene.nodes.items():
        for cname, cid in node.components:
            if cname != "MonoBehaviour":
                continue
            b = assets.behaviour((SCENE, cid))
            if not b or b[0] != "LocationStaticStreamer" or b[1] is None:
                continue
            guid = b[1]["streamedVisualPrefab"]["m_AssetGUID"]
            path = next((p for p in catalog.get(guid, []) if p in container), None)
            if path is None:
                print(f"  {scene.path(tid)}: streamed visual {guid} not in the bundle")
                continue
            out.append((tid, prefabs.by_go[container[path]]))
    return out, prefabs


def ground_weights(height: np.ndarray, cell: float, sea: float) -> np.ndarray:
    """How much of each `GROUND` a terrain shows, uint8 [1, n, n, 4] (row 0 = south), from
    height above the sea and slope: seabed and beach sand, vegetation inland, rock on steep
    slopes. The terrains' splat maps are shared between terrains and don't match their
    shapes, so they aren't used."""
    gz, gx = np.gradient(height, cell)
    rock = np.clip((np.hypot(gx, gz) - 0.45) / 0.5, 0, 1)
    above = height - sea
    dry = np.clip(above / 0.5, 0, 1)
    green = np.clip((above - 1.5) / 2.5, 0, 1)
    shares = np.stack([1 - dry, dry - green, green, np.zeros_like(rock)], -1) * (1 - rock[..., None])
    shares[..., 3] = rock
    return np.round(shares * 255).astype(np.uint8)[None]


def ground_textures(assets: Assets, owner: str, layers: list) -> tuple[np.ndarray, np.ndarray]:
    """The game's textures for `GROUND`, uint8 [4, side, side, 3], and what turns each one's
    average into its map colour. Without the texture looked for, the first one lends its grain."""
    found = []
    for ref in layers:
        (file, _), layer = assets.deref(owner, ref)
        texture = assets.resolve(file, layer["m_DiffuseTexture"])
        found.append((assets.obj(texture).peek_name().lower(), texture))
    textures = [read_texture_rgba(assets, next((t for name, t in found if part in name), found[0][1]), TEXTURE_SIZE)[..., :3] for _, part in GROUND]
    tones = [color / np.maximum(t.reshape(-1, 3).mean(axis=0), 1) for (color, _), t in zip(GROUND, textures)]
    return np.stack(textures), np.stack(tones)


def add_terrains(assets: Assets, scene: Hierarchy, collector: Collector, renderer: TopDownRenderer, sea: float) -> int:
    count = 0
    for tid, node in scene.nodes.items():
        terr = scene.component(tid, "Terrain")
        if not terr or not scene.active_in_hierarchy(tid):
            continue
        (owner, _), td = assets.deref(SCENE, terr["m_TerrainData"])
        hm = td["m_Heightmap"]
        res, scale = hm["m_Resolution"], hm["m_Scale"]
        origin = scene.world(tid)[:3, 3]
        heights = origin[1] + np.asarray(hm["m_Heights"], dtype=np.float32).reshape(res, res) / UNITY_MAX_HEIGHT * scale["y"]
        cell = scale["x"]
        textures, tones = ground_textures(assets, owner, td["m_SplatDatabase"]["m_TerrainLayers"])
        renderer.add_ground(heights, (origin[0], origin[2]), cell, ground_weights(heights, cell, sea), textures, tones, GROUND_REPEAT)
        count += 1
        add_trees(assets, owner, td, origin, ((res - 1) * cell, scale["y"], (res - 1) * scale["z"]), collector)
    return count


def add_trees(assets: Assets, owner: str, td: dict, origin, size, collector: Collector) -> None:
    dd = td["m_DetailDatabase"]
    prototypes = []
    hierarchies: dict[str, Hierarchy] = {}
    for p in dd["m_TreePrototypes"]:
        ref = assets.resolve(owner, p["prefab"])
        if not ref:
            prototypes.append(None)
            continue
        if ref[0] not in hierarchies:
            hierarchies[ref[0]] = Hierarchy(assets, ref[0])
        h = hierarchies[ref[0]]
        prototypes.append(collect_renderers(h, h.by_go[ref[1]], root=np.eye(4)))
    for t in dd["m_TreeInstances"]:
        proto = prototypes[t["index"]] if t["index"] < len(prototypes) else None
        if not proto:
            continue
        p = t["position"]
        world = (origin[0] + p["x"] * size[0], origin[1] + p["y"] * size[1], origin[2] + p["z"] * size[2])
        rot = t.get("rotation", 0.0)
        q = (0.0, math.sin(rot / 2), 0.0, math.cos(rot / 2))
        m = trs_matrix(world, q, (t["widthScale"], t["heightScale"], t["widthScale"]))
        for rd in proto:
            collector.add([replace(rd, matrix=m @ rd.matrix)])


def sea_level(assets: Assets, scene: Hierarchy) -> float:
    """World y of the ocean surface: `WorldScene.oceanObject`'s height, which the game
    copies into `oceanObjectY` at startup."""
    for tid, node in scene.nodes.items():
        for cname, cid in node.components:
            if cname != "MonoBehaviour":
                continue
            b = assets.behaviour((SCENE, cid))
            if b and b[0] == "WorldScene" and b[1]:
                ocean = assets.resolve(SCENE, b[1]["oceanObject"])
                return float(scene.world(scene.by_go[ocean[1]])[1, 3])
    raise RuntimeError("WorldScene.oceanObject not found")


def look(sea: float) -> dict:
    """How the 3D view colours the models, so they match `composite`."""
    return {"gain": 1.2, "gamma": 0.8, "water": {"level": sea, "shallow": SHALLOW_WATER.tolist(), "deep": DEEP_WATER.tolist(), "deepest": DEEPEST, "clear": CLEAR, "most": UNDER_WATER}}


def build_scene(game: str, out: str | None = None) -> tuple[TopDownRenderer, float]:
    """The whole world on the GPU, and the sea's height. With `out`, the 3D view's models
    are written there on the way."""
    t0 = time.time()
    assets, visuals_key = load_assets(game)
    print(f"loaded game files in {time.time() - t0:.0f} s")
    scene = Hierarchy(assets, SCENE)
    sea = sea_level(assets, scene)
    print(f"sea level: y = {sea:.2f}")
    renderer = TopDownRenderer(height_range=(-600.0, 600.0), tex_size=TEXTURE_SIZE)
    models = Models(SMALLEST_MODEL) if out else None
    collector = Collector(assets, renderer, models)

    for path in WORLD_ROOTS:
        tid = find_path(scene, path)
        if tid is None:
            print(f"  missing scene object {path}")
            continue
        if scene.active_in_hierarchy(tid):
            collector.add(collect_renderers(scene, tid))
    print(f"scene: {collector.triangles:,} triangles")

    catalog, _ = addressables_catalog(os.path.join(game, "Sunkenland_Data", "StreamingAssets", "aa", "catalog.json"))
    visuals, prefabs = location_visuals(assets, scene, visuals_key, catalog)
    for loc, root in visuals:
        # InstantiateAsync(parent) keeps the prefab root's local transform under the location.
        collector.add(collect_renderers(prefabs, root, root=scene.world(loc)))
    print(f"+ {len(visuals)} streamed location visuals: {collector.triangles:,} triangles")

    terrains = add_terrains(assets, scene, collector, renderer, sea)
    print(f"+ {terrains} terrains and their trees: {collector.triangles:,} triangles, {len(renderer.layers)} textures")
    if models is not None:
        models.write(renderer.layers, out, MAP_ID, look(sea))
        print(f"packed the 3D view's models in {time.time() - t0:.0f} s")
    renderer.build()
    print(f"built GPU scene in {time.time() - t0:.0f} s")
    return renderer, sea


_GAMMA_LUT = (np.clip((np.arange(256, dtype=np.float32) / 255.0) ** 0.8 * 1.12, 0.0, 1.0) * 255.0).astype(np.float32)


def composite(rgb: np.ndarray, h: np.ndarray, sea: float, shade: np.ndarray | None = None) -> np.ndarray:
    """Sea over the rendered world: the seabed shows through shallow water and fades
    into deep blue with depth; a light rim marks the shoreline. `shade` is the world's light
    (`TopDownRenderer.shade`)."""
    h = np.where(np.isnan(h), sea - EMPTY_DEPTH, h)
    lit = _GAMMA_LUT[rgb]
    if shade is not None:
        sun, sky = shade[..., 0] / np.float32(255), shade[..., 1] / np.float32(255)
        lit *= ((0.6 + 0.4 * sun) * (0.5 + 0.5 * sky) * 1.1)[..., None]
    depth = np.clip(sea - h, 0, None)[..., None]
    water = SHALLOW_WATER + (DEEP_WATER - SHALLOW_WATER) * np.clip(depth / DEEPEST, 0, 1)
    visible = np.exp(-depth / CLEAR) * UNDER_WATER
    under = lit * visible + water * (1 - visible)
    wet = (h < sea)[..., None]
    out = np.where(wet, under, lit)
    # Fading out with depth keeps it a line along the shore instead of a patch over a sandbank.
    rim = np.where(depth > 0, 0.45 * np.clip(1 - depth / 0.7, 0, 1) ** 2, 0)
    out += (255 - out) * rim
    return np.clip(out, 0, 255).astype(np.uint8)


def elevation_samples(h: np.ndarray, side: int) -> np.ndarray:
    """Average the visible surface inside each DEM pixel, ignoring gaps in the ocean.
    The source already includes all island terrain, structures and the seabed."""
    if h.ndim != 2 or h.shape[0] != h.shape[1] or not h.size or side < 1 or h.shape[0] % side:
        raise ValueError("surface must divide evenly into terrain samples")
    step = h.shape[0] // side
    samples = h.reshape(side, step, side, step)
    valid = np.isfinite(samples)
    count = valid.sum(axis=(1, 3))
    total = samples.sum(axis=(1, 3), where=valid)
    return np.divide(total, count, out=np.full_like(total, np.nan), where=count > 0)


class Bare(NamedTuple):
    """The ground with nothing on it, for the 3D view."""

    image: Image.Image  # at half the map's size
    heights: np.ndarray


def render_map(renderer: TopDownRenderer, sea: float, size: int, supersample: int, *,
               elevation: np.ndarray | None = None, bare: Bare | None = None) -> Image.Image:
    """The map, `size` pixels a side. Fills in `elevation`, the heights of its topmost
    surface, and `bare` on the way."""
    image = Image.new("RGB", (size, size))
    chunk = min(CHUNK, size)
    inner = chunk * supersample
    mpp = SPAN / size / supersample
    # What stands just outside a chunk still casts its shadow into it.
    margin = math.ceil(SHADOW_REACH / mpp)
    px = inner + 2 * margin
    crop = slice(margin, margin + inner)
    block = elevation.shape[0] * chunk // size if elevation is not None else 0
    for cy in range(size // chunk):
        for cx in range(size // chunk):
            west = MIN_EAST + (cx * inner - margin) * mpp
            south = MIN_NORTH + SPAN - ((cy + 1) * inner + margin) * mpp
            view = west, south, px * mpp, px * mpp, px, px
            ground = renderer.render(*view, bare=True) if bare is not None else None
            rgb, h = renderer.render(*view)
            shade = renderer.shade()[crop, crop]
            here = slice(cy * block, (cy + 1) * block), slice(cx * block, (cx + 1) * block)
            if bare is not None:
                ground_shade = renderer.shade(ground[1])[crop, crop]
                ground_rgb, ground_h = ground[0][crop, crop], ground[1][crop, crop]
                picture = Image.fromarray(composite(ground_rgb, ground_h, sea, ground_shade))
                bare.image.paste(picture.resize((chunk // 2, chunk // 2), Image.BOX), (cx * chunk // 2, cy * chunk // 2))
                bare.heights[here] = elevation_samples(ground_h, block)
            rgb, h = rgb[crop, crop], h[crop, crop]
            if elevation is not None:
                elevation[here] = elevation_samples(h, block)
            tile = Image.fromarray(composite(rgb, h, sea, shade))
            if supersample > 1:
                tile = tile.resize((chunk, chunk), Image.LANCZOS)
            image.paste(tile, (cx * chunk, cy * chunk))
        print(f"  rendered row {cy + 1}/{size // chunk}")
    return image


# The map locator is always the camera target. Match the field of view to the
# landmark rather than showing a raft at the scale of a fortified island.
VIEW_WIDTH = {
    "Stormborn Outpost": 65, "Trading Outpost": 70, "Three Barrel Island": 86,
    "Cape Lookout": 94, "Pirate Transport Ship": 94, "Two-Rock Beach": 96,
    "Kraken's Cove": 118, "Nameless Beach": 100, "Skeleton Camp": 134,
    "Mutant Settlement": 114, "Pirate Hideout": 116, "Floating Refuge": 172,
    "Small Rock Island": 134, "The Castaway Island": 150, "Bridge Trading Post": 164,
    "Big Bucket Fortress": 200, "Green Isle": 184, "The Eden Isle": 192,
    "The Cliffton Outpost": 190, "Zion Atoll": 224, "Machine Factory": 188,
    "Amuzement Park": 300, "The Mansion": 128, "ShipGraveyard": 246,
    "Neptune": 214, "Apartments": 230, "Airport": 340, "Refinery": 250,
    "Radio Island": 276, "Loner Base": 282, "Metal Mine": 282,
    "Halloween Island": 284, "Dreadville": 292, "Warehouse": 310, "Military Port": 322,
    "Prison Island": 326, "Power Plant": 370, "The Ruins Island": 360,
    "Rolling Stone Fortress": 394, "Abandoned Town": 396,
    "Underground Fortress": 760, "Winding Mountain Fortress": 800,
}


def location_view(renderer: TopDownRenderer, sea: float, entry: dict) -> Image.Image:
    """Render a selected landmark from its scene geometry with north at the top."""
    from scipy.ndimage import uniform_filter

    pos = entry["position"]
    x, y, z = pos["x"], pos["y"], pos["z"]
    name = entry["name"].removesuffix(".")
    submerged = y < sea - 10 or name == "Eastmost Ranch"
    width = VIEW_WIDTH.get(name, 180 if submerged else 228)
    height = width * 5 / 8
    level = y + 7 if submerged else max(y, sea + 6)
    rgb, h = renderer.render(x - width / 2, z - height / 2, width, height, 1600, 1000,
                             tilt=43 if submerged else 49, center_y=level)

    # Contact shading separates the walls from the ground. This is all done once
    # while making the pack, never while the player has the map open.
    surface = np.where(np.isnan(h), level, h)
    shade = 1.0 - 0.24 * np.clip((uniform_filter(surface, size=31) - surface) / 2.5, 0, 1)
    if submerged:
        # At the normal map's depth falloff most wrecks would be solid blue.
        # Move the waterline to the camera, retaining some depth and distance haze.
        distance = np.linspace(0.34, 0.04, h.shape[0], dtype=np.float32)[:, None]
        haze = distance + np.clip((level - h + 6) * 0.012, 0, 0.46)
        haze = np.where(np.isnan(haze), 1.0, haze)[..., None]
        lit = _GAMMA_LUT[rgb] * np.array([0.82, 1.03, 1.09], np.float32)
        color = lit * (1 - haze) + haze * np.array([12, 77, 100], np.float32)
    else:
        color = composite(rgb, h, sea)
        # The water surface hides the seabed, including its contact shadows.
        shade = np.where(h >= sea, shade, 1.0)
    pixels = np.clip(color * shade[..., None], 0, 255).astype(np.uint8)
    return Image.fromarray(pixels).resize((800, 500), Image.Resampling.LANCZOS)


def render_locations(renderer: TopDownRenderer, sea: float, entries: list[dict], out_dir: str) -> int:
    folder = os.path.join(out_dir, "previews")
    os.makedirs(folder, exist_ok=True)
    count = 0
    for entry in entries:
        if entry["kind"] != "location" or not entry.get("active", True):
            continue
        filename = entry.get("props", {}).get("preview")
        if filename is None:  # Exports from before location photos.
            continue
        if not isinstance(filename, str) or not re.fullmatch(r"location--?[0-9]+", filename):
            raise ValueError(f"invalid location preview: {filename}")
        image = location_view(renderer, sea, entry)
        image.save(os.path.join(folder, filename + ".webp"), quality=88)
        count += 1
    return count


def load_strings(assets: Assets, game: str) -> dict[int, str]:
    """English localized strings by key id."""
    platform = os.path.join(game, "Sunkenland_Data", "StreamingAssets", "aa", "StandaloneWindows64")
    keys = []
    for prefix in STRINGS_BUNDLES:
        keys += assets.load(*bundle_files(platform, prefix))
    strings: dict[int, str] = {}
    for key in keys:
        for pid, o in assets.objects[key].items():
            if o.type.name != "MonoBehaviour":
                continue
            b = assets.behaviour((key, pid))
            if b and b[1] and "m_TableData" in b[1]:
                for e in b[1]["m_TableData"]:
                    strings[e["m_Id"]] = e["m_Localized"]
    return strings


def localized(strings: dict[int, str], ref) -> str | None:
    if not isinstance(ref, dict):
        return None
    key = ref.get("m_TableEntryReference", {}).get("m_KeyId")
    text = strings.get(key) if key else None
    return text.strip() if text and text.strip() else None


def object_name(assets: Assets, owner: str, pptr) -> str | None:
    """GameObject name behind a PPtr to a GameObject or component (prefabs, items)."""
    ref = assets.resolve(owner, pptr) if isinstance(pptr, dict) else None
    if not ref:
        return None
    obj = assets.obj(ref)
    if obj.type.name == "GameObject":
        return assets.tt(ref).get("m_Name")
    # Components: only the base fields are needed (scripts may lack type trees).
    go = obj.read(check_read=False).m_GameObject
    found = assets.deref(ref[0], {"m_FileID": go.m_FileID, "m_PathID": go.m_PathID})
    return found[1].get("m_Name") if found else None


def clean_name(name: str) -> str:
    """`Mine Copper New_3` -> `Mine Copper New`; `ornamental fish_9` -> `Ornamental fish`."""
    name = re.sub(r"[ _]?\(?\d+\)?$", "", name.replace("_LOD0", "")).replace("_", " ").strip()
    return name[:1].upper() + name[1:]


def export_world(game: str) -> dict:
    """Every point of interest in the world scene, in the agent's export entry format."""
    assets, _ = load_assets(game)
    scene = Hierarchy(assets, SCENE)
    sea = sea_level(assets, scene)
    strings = load_strings(assets, game)

    behaviours: dict[int, dict[str, dict]] = {}  # transform -> class -> fields
    for tid, node in scene.nodes.items():
        for cname, cid in node.components:
            if cname == "MonoBehaviour":
                b = assets.behaviour((SCENE, cid))
                if b:  # fields may be unreadable; the class alone still identifies objects
                    behaviours.setdefault(tid, {})[b[0]] = b[1] or {}

    # Display name of each location, and which location every object belongs to.
    location_names: dict[int, str] = {}
    for tid, classes in behaviours.items():
        loc = classes.get("Location")
        if loc:
            location_names[tid] = localized(strings, loc.get("localizedName")) or loc["locationName"]
    location_of: dict[int, str] = {}
    for tid, name in location_names.items():
        for t in scene.descendants(tid):
            location_of[t] = name

    def position(tid: int) -> dict:
        x, y, z = scene.world(tid)[:3, 3]
        return {"x": round(float(x), 2), "y": round(float(y), 2), "z": round(float(z), 2)}

    def ancestor_with(tid: int, cls: str) -> int | None:
        while tid:
            if cls in behaviours.get(tid, {}):
                return tid
            tid = scene.nodes[tid].parent
        return None

    entries = []
    for tid, classes in behaviours.items():
        for cls, kind in EXPORT_KINDS.items():
            f = classes.get(cls)
            if f is None:
                continue
            node = scene.nodes[tid]
            props: dict[str, str] = {}
            name = clean_name(node.name)
            pos_tid = tid
            if kind == "location":
                name = location_names[tid]
                props["internal_name"] = f["locationName"]
                props["preview"] = f"location-{tid}"
                props["level"] = str(f.get("level", 0))
                props["blueprints"] = str(len(f.get("blueprints") or []))
                desc = localized(strings, f.get("localizedDescription"))
                if desc:
                    props["description"] = desc
                icon = assets.deref(SCENE, f.get("locationIcon", {}))
                if icon:
                    props["icon"] = icon[1]["m_Name"]
                # The game's own map places the location at its map locator.
                locator = assets.resolve(SCENE, f.get("mapLocator", {}))
                if locator and locator[1] in scene.nodes:
                    pos_tid = locator[1]
            elif kind in ("npc", "trader"):
                npc = classes.get("NPC")
                name = (localized(strings, npc.get("NPCName")) if npc else None) or name
                if kind == "npc" and ("Trader" in classes or "Slaver" in classes):
                    continue  # covered by the trader and prison entries
            elif kind == "prison":
                props["captives"] = str(len(f.get("slavers") or []))
            elif kind == "companion":
                owner = ancestor_with(tid, "Assistant")
                if owner:
                    name, pos_tid = clean_name(scene.nodes[owner].name), owner
            elif kind == "research":
                taught = [object_name(assets, SCENE, r) for r in (f.get("LearnedPiece") or []) + (f.get("LearnedItem") or [])]
                taught = sorted({clean_name(t) for t in taught if t})
                if taught:
                    props["teaches"] = ", ".join(taught)
            elif kind == "ore_vein" and node.parent:
                name = clean_name(scene.nodes[node.parent].name)
            elif kind == "chest":
                props["level"] = str(f.get("itemsLevel", 0))
            elif kind == "radiation":
                props["radius"] = str(round(f.get("Radius", 0.0), 1))
            if tid in location_of:
                props["location"] = location_of[tid]
            entries.append({"kind": kind, "name": name, "position": position(pos_tid), "active": scene.active_in_hierarchy(tid), "props": props})
    return {"game": "sunkenland", "sea_level": round(sea, 3), "entries": entries}


def export_icons(game: str, out_dir: str) -> int:
    """Exports location map icons, the game's UI glyphs and its creatures' portraits as PNGs,
    plus an index."""
    assets, _ = load_assets(game)
    scene = Hierarchy(assets, SCENE)
    wanted: dict = {}
    for tid, node in scene.nodes.items():
        for cname, cid in node.components:
            if cname != "MonoBehaviour":
                continue
            b = assets.behaviour((SCENE, cid))
            if b and b[0] == "Location" and b[1]:
                ref = assets.resolve(SCENE, b[1].get("locationIcon", {}))
                if ref:
                    wanted[ref] = None
    for key, objects in assets.objects.items():
        for pid, o in objects.items():
            if o.type.name == "Sprite":
                name = o.peek_name() or ""
                if name in EXTRA_ICONS or name.lower().startswith("icon "):
                    wanted[(key, pid)] = None
    icons_dir = os.path.join(out_dir, "icons", "game")
    os.makedirs(icons_dir, exist_ok=True)
    count = 0
    for ref in wanted:
        sprite = assets.obj(ref).read()
        if sprite.m_Rect.width > MAX_ICON_SIZE or sprite.m_Rect.height > MAX_ICON_SIZE:
            continue
        trim_icon(sprite.image).save(os.path.join(icons_dir, f"{sprite.m_Name}.png"))
        count += 1
    for objects in assets.objects.values():
        for obj in objects.values():
            if obj.type.name != "Texture2D" or not (slug := ITEM_TEXTURES.get(obj.peek_name())):
                continue
            texture = obj.read()
            if texture.m_Width != 256 or texture.m_Height != 256:
                continue
            icon = trim_icon(texture.image)
            icon.thumbnail((128, 128), Image.LANCZOS)
            icon.save(os.path.join(icons_dir, f"item-{slug}.png"))
            count += 1
    prefabs = Hierarchy(assets, CREATURE_FILE)
    by_name = {prefabs.nodes[tid].name: tid for tid in prefabs.roots()}
    pictures = {prefab.replace(" ", "-"): portrait(assets, prefabs, by_name[prefab], CREATURE_VIEWS.get(prefab, BUST)) for prefab in (*CREATURES.values(), *PIN_CREATURES)}
    write_creature_icons(out_dir, pictures, {name: prefab.replace(" ", "-") for name, prefab in CREATURES.items()})
    count += len(pictures)
    write_icon_index(icons_dir)
    return count


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--game", required=True, help="Sunkenland install directory")
    ap.add_argument("--out", help="games/sunkenland directory (not needed for --export-world)")
    ap.add_argument("--size", type=int, default=32768, help="base image size in pixels (power of two)")
    ap.add_argument("--supersample", type=int, default=2)
    ap.add_argument("--preview-only", action="store_true")
    ap.add_argument("--icons-only", action="store_true", help="only export icons")
    ap.add_argument("--locations", help="also render location previews using the world export")
    ap.add_argument("--export-world", metavar="PATH", help="only write the world export (input of tools/pins/sunkenland.py)")
    args = ap.parse_args()
    if not args.export_world and not args.out:
        ap.error("--out is required")

    if args.export_world:
        export = export_world(args.game)
        with open(args.export_world, "w", encoding="utf-8") as f:
            json.dump(export, f, indent=1, ensure_ascii=False)
        print(f"wrote {len(export['entries'])} entries to {args.export_world}")
        return
    if not args.preview_only:
        print(f"exported {export_icons(args.game, args.out)} game icons")
    if args.icons_only:
        return

    os.makedirs(args.out, exist_ok=True)
    renderer, sea = build_scene(args.game, None if args.preview_only else args.out)
    size = 2048 if args.preview_only else args.size
    try:
        if args.locations and not args.preview_only:
            with open(args.locations, encoding="utf-8") as f:
                entries = json.load(f)["entries"]
            print(f"rendered {render_locations(renderer, sea, entries, args.out)} location previews")
        dem_size = min(size, 4096)
        elevation = None if args.preview_only else np.full((dem_size, dem_size), np.nan, dtype=np.float32)
        bare = None if args.preview_only else Bare(Image.new("RGB", (size // 2, size // 2)), np.full_like(elevation, np.nan))
        img = render_map(renderer, sea, size, args.supersample, elevation=elevation, bare=bare)
    finally:
        renderer.release()
    img.resize((1024, 1024), Image.LANCZOS).save(os.path.join(args.out, "preview.png"))
    if args.preview_only:
        print("wrote preview.png")
        return
    # Open ocean beyond the rendered world slopes down to the deepest seabed.
    floor = float(np.nanmin(elevation))
    max_zoom = MAP_TILE_ZOOM + (dem_size // mesh3d.DEM_TILE).bit_length() - 1
    write_ground(bare.image, img, bare.heights, floor, SPAN, args.out, MAP_ID, MAP_TILE_ZOOM, MAP_TILE_X, MAP_TILE_Y, max_zoom)
    mesh3d.fill_margins(elevation, SPAN / dem_size, floor)
    # Land, the shallows and the open and deep sea, so the way to the nearest island is a click.
    biomes.write(args.out, biomes.sea_bands(biomes.resample(elevation[::-1]), sea))
    terrain = mesh3d.write_terrain(elevation, args.out, MAP_TILE_ZOOM, MAP_TILE_X, MAP_TILE_Y, max_zoom)
    mesh3d.update_index(args.out, MAP_ID, terrain=terrain)
    lo, hi = tiles.write_tiles(img, args.out, MAP_TILE_ZOOM, MAP_TILE_X, MAP_TILE_Y)
    tiles.write_tiles_meta(args.out, {"surface": (lo, hi)}, MAP_TILE_ZOOM, MAP_TILE_X, MAP_TILE_Y)
    print(f"wrote tiles z{lo}..{hi}")


if __name__ == "__main__":
    main()
