"""Subnautica 2 map tiles, biomes and 3D terrain from the game's level.

The game has no map of its own, so this draws one: a chart of the seabed seen from above.
`tools/mapgen/subnautica2-extract` reads the game's packages into a data folder (see its
`Program.cs`):

- the seabed's height fields (`landscape.json`, `landscape.bin`),
- every static mesh in the level, and where each copy of it stands (`meshes.json`,
  `meshes.bin`, `instances.bin`): most of what a diver sees as terrain is rock meshes set
  on the seabed, not the seabed itself,
- every actor (`world.json`), for the edge of the world and the zones the game fills with
  life, which stand for its biomes,
- the picture of each kind of signal on the game's HUD (`icons/`), for live markers.

Everything solid is drawn from straight above on the GPU (`topdown.py`), which gives the
height of the topmost surface per pixel. The chart is coloured by depth, shaded as relief
and lined with depth contours; coral, what people built (wrecks, bases, ruins) and the
tar that runs through the Tar Delta keep a tint of their own. Plants are left out: a kelp
forest isn't terrain. The 3D view's models have the game's own colours (`Paints`), from
what the extract says of their materials (`materials.json`, `textures/`, `curves/`).

Positions in the data are Unreal's (centimetres, Z up). The map's are metres with east
+X and north -Y, as the game's compass has them, which is also how the agent reports
positions (`crates/agent/src/unreal.rs`, `North::MinusY`).

Usage:
    .venv/Scripts/python -I tools/mapgen/subnautica2.py --data <extract out dir> --out games/subnautica-2
"""
from __future__ import annotations

import argparse
import collections
import itertools
import json
import math
import os
import re
import shutil
import sys
from concurrent.futures import ThreadPoolExecutor
from typing import NamedTuple

import contourpy
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mesh3d  # noqa: E402
from icons import trim_icon, write_creature_icons, write_icon_index  # noqa: E402
from models3d import Models, write_ground  # noqa: E402
from tiles import write_tiles, write_tiles_meta  # noqa: E402
from topdown import SHADOW_REACH, TopDownRenderer  # noqa: E402

# The map's id in game.json, which the 3D index is keyed by.
MAP_ID = "world"
TILE_ZOOM, TILE_X, TILE_Y = 3, 3, 3
# The map's square, metres. Today's world is 2.7 km by 1.9 km in the middle of it (the Tar
# Delta took 0.8 km of the room to the north); the rest of that room is where the level
# has the next region blocked out. Explored areas are kept per map square, so it shouldn't
# have to grow with every update.
MIN_EAST, MAX_EAST = -4095.0, -695.0
MIN_NORTH, MAX_NORTH = -5700.0, -2300.0
WORLD = MAX_EAST - MIN_EAST
# 0.2 m per pixel.
CANVAS = 16384
SEA_LEVEL = 0.0
# Heights the renderer tells apart, metres: from under the deepest trench to over the
# tallest thing standing out of the sea.
HEIGHT_RANGE = (-2000.0, 700.0)
# The chart is drawn in squares of this many pixels, each sampled twice as finely both ways.
BLOCK, SUPERSAMPLE = 2048, 2
DRAWERS = 4  # squares coloured at the same time
# Size of the height samples the 3D terrain is made from, metres.
HEIGHT_PIXEL = WORLD / 8192
# How far under the rocks the 3D view's seabed stays where the level has none of its own, metres.
UNDER_ROCKS = 4.0
# How far past the world's edge the 3D view still has rocks, metres.
EDGE_CLIFFS = 60.0
# The seabed is sheets laid over each other. A drop of this much from one pixel to the next is
# where one ends, and the 3D view's ground has a gap this far around it (metres): as a
# height map it would go straight down from there to the next sheet.
SHEET_DROP, SHEET_GAP = 2.5, 2.0
# A picture from above is stretched down a steep slope, and every speck on it becomes a streak.
# From the first slope (metres down per metre) to the second, its colours run together over so
# many metres.
STEEP, STEEP_BLUR = (1.0, 2.5), 4.0
EDGE_SOFTNESS = 1.0  # metres the edge of the world takes to fade
# Depth contours, metres.
CONTOUR, INDEX_CONTOUR = 25.0, 100.0
# Close-up seabed tiles have 1 m pixels. Preserve high points at 2 m as well.
DEM_MAX_ZOOM = TILE_ZOOM + 4
# Biome cells, metres.
BIOME_CELL = 8.0
BIOME_SMOOTHING = 2.0
MIN_BIOME_PIECE = 60

# Depth (m below the surface) to colour: sunlit shallows down to the dark.
TINT = [
    (0, (110, 205, 200)),
    (30, (64, 170, 190)),
    (80, (38, 128, 172)),
    (160, (32, 104, 164)),
    (280, (32, 84, 148)),
    (450, (28, 64, 122)),
    (700, (20, 42, 90)),
    (1200, (6, 12, 34)),
]
# What stands out of the sea.
LAND_COLOR = (196, 182, 138)
# Where nothing is: open water with no bottom in reach, and outside the world.
VOID_COLOR = (5, 10, 28)
CORAL_COLOR = (232, 128, 142)
STRUCTURE_COLOR = (226, 208, 150)
TAR_COLOR = (30, 24, 26)

# What a mesh is, by its name: only these are drawn. Rock is the seabed's own colour;
# coral, structures and tar keep a tint.
ROCK = re.compile(r"Rock|Tufa|Cliff|Cave|Spire|Dolerite|Ground|Sand|Scree|Rubble|Limestone|Boulder|Stalactite|Plateau|Striated|RootSegment|RootBranch|RootVent|RootIntersection|Pillow|Dune|Canal|Crater|MicMat", re.I)
# The shells of the Great Jaws count as coral: clams tens of metres across, rooted in place.
CORAL = re.compile(r"CoralDome(?!Growth)|SuperCoral_Core|CoralPlating|CoralTubes|CoralCabbage|CoralBranchingTree|Clamthulu_01_Shell|ClamDead_\d", re.I)
STRUCTURE = re.compile(r"Wreck|Cicada|Corridor|Room_|Foundations|InteriorWall|InteriorArch|Axum|LifepodBay|Lifepod|Hatch|Roof_|Wall_|BrokenFloor|Trident|ClamFarm|Alterra|PipeLarge|Bunker|ControlTower|FarmHouse|FarmShed", re.I)
# Tar lies on the seabed in lakes, runs down it in rivers and drops off its ledges.
TAR = re.compile(r"TarLake|TarRiver|TarFall", re.I)
# Never drawn, whatever else their names say: merged stand-ins for far-away scenery (the
# same rocks twice), helpers, and plain shapes used as volumes and blockouts. A power
# plant isn't a plant.
NOT_SCENERY = re.compile(r"HLODLayer|Decal|Collision|^(SM_)?(Cube|Cylinder|Sphere|Plane|StaticMesh|Cone)(_|$)|Resource_|Grass|Kelp|Algae|Moss|Vine|(?<!Power)Plant|Node$", re.I)

# The tints meshes are drawn with, to tell what the topmost surface at a pixel is: the
# renderer's light scales every channel alike, so the channels' ratios survive it.
CLASS_TINT = {"rock": (0.8, 0.8, 0.8, 1.0), "sand": (0.4, 0.8, 0.8, 1.0), "coral": (0.8, 0.4, 0.4, 1.0), "structure": (0.4, 0.4, 0.8, 1.0), "tar": (0.8, 0.8, 0.4, 1.0)}
# The colour each kind takes and how much of it: rock and the open seabed stay close to the
# colour of their depth, the rest stands out from it. The 3D view's models have the game's
# own colours (`Paints`), and these only where a material says nothing.
CLASS_COLOR = {"rock": ((50, 96, 122), 0.22), "sand": ((150, 218, 214), 0.18), "coral": (CORAL_COLOR, 0.7), "structure": (STRUCTURE_COLOR, 0.75), "tar": (TAR_COLOR, 0.75)}
# How much of the game's colour a model in the 3D view shows over the colour of its depth.
PAINT_SHARE = 0.7
# A mesh painted one way here and another there is a model of its own for each, and one with
# only a few copies is put in place copy by copy (pack-models.ts merges it): one painted with
# fewer copies than this is drawn like the closest in colour with more.
VARIANT_COPIES = 30
# Shaders of what isn't seen from outside, or only through: what casts a base's shadow, the
# water in it, its glass, decals.
UNSEEN_SHADER = re.compile(r"ShadowCatcher|OceanVolume|Glass|Decal|Volume", re.I)
# Where a material has the texture its colour comes from, by the parameter's name, and the
# textures that aren't one: blank stand-ins, masks, normals and the like, which some put there.
COLOR_TEXTURE = re.compile(r"BaseColor|Diffuse|BCM|Albedo", re.I)
NOT_COLOR = re.compile(r"^(T_)?(Flat|Default|Generic|Noise)|Blank|Mask|Grunge|_(OAE|OAES|NRH|NR|NMM)$", re.I)
# Where a material without a colour texture has its colour, best first.
PLAIN_COLORS = ("Base_Color", "BaseColor", "Base Color", "Color")

# The zones the game fills with life name a region each; these are the names players
# know them by. The game shows none, and its own names for them are its developers'
# ("CG - Tufa Towers", "Scorpius"): those say which region is which (the Power Plant's is
# "OR - Power Plant"), not what to call it. The Tar Delta is one region to the game, with
# nothing that tells its named parts (Great Jaw Farms, Tar Trenches, …) apart.
REGION_NAMES = {
    "DA_CGShallows": "Shallows",
    "DA_CGPlateaus": "Plateaus",
    "DA_CGGraveyard": "Graveyard",
    "DA_CGLeadzone": "Lead Zone",
    "DA_CGTufaTowers": "Dolerite Spires",
    "DA_CGAnemoneHills": "Necrolei Hills",
    "DA_CGNorthRaceway": "North Raceway",
    "DA_CGSouthRaceway": "South Raceway",
    "DA_CGBlightedCoral": "Blighted Coral",
    "DA_AR-PowerPlant": "Power Plant",
    "DA_AR-Observatory": "Observatory Island",
    "DA_AR-RootCanyon": "Root Canyon",
    "DA_Scorpius": "Tar Delta",
    # The basin between the Coral Gardens and the delta, which the tar runs down into.
    "DA_SparsePlainsTest": "Tar Delta",
}
# `game.json`'s colour for each, for the map's biome layer.
REGION_COLORS = {
    "Shallows": "#7fd6c8",
    "Plateaus": "#f2b56b",
    "Graveyard": "#b9a7d6",
    "Lead Zone": "#8fa3ad",
    "Dolerite Spires": "#d98a6a",
    "Necrolei Hills": "#e58fb1",
    "North Raceway": "#6fb7e8",
    "South Raceway": "#5a9bd8",
    "Blighted Coral": "#9ccc65",
    "Power Plant": "#e0c060",
    "Observatory Island": "#66bb6a",
    "Root Canyon": "#a1887f",
    "Tar Delta": "#b085f5",
}


def projection() -> dict:
    return {
        "east": "x",
        "north": "z",
        "up": "y",
        "minEast": MIN_EAST,
        "maxEast": MAX_EAST,
        "minNorth": MIN_NORTH,
        "maxNorth": MAX_NORTH,
        "tileZoom": TILE_ZOOM,
        "tileX": TILE_X,
        "tileY": TILE_Y,
    }


# --- coordinates ---------------------------------------------------------------------------


def to_map(points: np.ndarray) -> np.ndarray:
    """Unreal positions ([n, 3], centimetres) as the map's (east, up, north), metres."""
    p = np.asarray(points, dtype=np.float64)
    return np.stack([p[..., 0], p[..., 2], -p[..., 1]], axis=-1) / 100.0


def map_matrices(rows: np.ndarray) -> np.ndarray:
    """Unreal transforms ([n, 12]: the X, Y and Z axes with their scale, then the position,
    as Unreal multiplies row vectors) as [n, 3, 4] matrices that take a mesh's own vertex
    (centimetres) to the map's (east, up, north), metres."""
    rows = np.asarray(rows, dtype=np.float64).reshape(-1, 4, 3)
    # world = x * X axis + y * Y axis + z * Z axis + position: the axes are the columns.
    world = np.concatenate([rows[:, :3].transpose(0, 2, 1), rows[:, 3][:, :, None]], axis=2)
    east, north, up = world[:, 0], -world[:, 1], world[:, 2]
    return (np.stack([east, up, north], axis=1) / 100.0).astype(np.float32)


def mesh_class(name: str) -> str | None:
    """What a mesh is drawn as, or `None` for one that's left out."""
    if NOT_SCENERY.search(name):
        return None
    if TAR.search(name):
        return "tar"
    if STRUCTURE.search(name):
        return "structure"
    if CORAL.search(name):
        return "coral"
    return "rock" if ROCK.search(name) else None


# --- geometry ------------------------------------------------------------------------------


def grid_faces(side: int) -> np.ndarray:
    """Two triangles per quad of a `side` by `side` grid of vertices, row by row."""
    i = np.arange(side - 1)
    a = (i[:, None] * side + i[None, :]).reshape(-1)
    return np.stack([a, a + 1, a + side, a + 1, a + side + 1, a + side], axis=1).reshape(-1, 3).astype(np.uint32)


def landscape_pieces(data: str):
    """The seabed's pieces as (positions [n, 3] in map space, faces). A height is 16 bits,
    32768 at the piece's own zero and 128 steps to a unit of its transform."""
    with open(os.path.join(data, "landscape.json")) as f:
        pieces = json.load(f)["pieces"]
    heights = np.fromfile(os.path.join(data, "landscape.bin"), dtype="<u2")
    for piece in pieces:
        side = piece["side"]
        start = piece["offset"] // 2
        h = (heights[start : start + side * side].astype(np.float64) - 32768.0) / 128.0
        y, x = np.divmod(np.arange(side * side), side)
        local = np.stack([x, y, h], axis=1)
        m = np.asarray(piece["matrix"], dtype=np.float64).reshape(4, 3)
        yield to_map(local @ m[:3] + m[3]), grid_faces(side)


def in_square(east: np.ndarray, north: np.ndarray, margin: float = 0.0) -> np.ndarray:
    return (east > MIN_EAST - margin) & (east < MAX_EAST + margin) & (north > MIN_NORTH - margin) & (north < MAX_NORTH + margin)


def stands_in(matrices: np.ndarray, area: np.ndarray) -> np.ndarray:
    """Which copies of a mesh stand in an area of the map, a mask of its square."""
    side = area.shape[0]
    column = ((matrices[:, 0, 3] - MIN_EAST) / WORLD * side).astype(int)
    row = ((MAX_NORTH - matrices[:, 2, 3]) / WORLD * side).astype(int)
    inside = (column >= 0) & (row >= 0) & (column < side) & (row < side)
    return inside & area[np.clip(row, 0, side - 1), np.clip(column, 0, side - 1)]


# --- the models' colours -------------------------------------------------------------------


def to_linear(srgb: np.ndarray) -> np.ndarray:
    srgb = np.asarray(srgb, np.float32)
    return np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)


def to_srgb(linear: np.ndarray) -> np.ndarray:
    linear = np.clip(np.asarray(linear, np.float32), 0.0, 1.0)
    return np.where(linear <= 0.0031308, linear * 12.92, 1.055 * linear ** (1 / 2.4) - 0.055)


def luminance(rgb: np.ndarray) -> np.ndarray:
    return np.asarray(rgb, np.float32) @ np.array([0.2126, 0.7152, 0.0722], np.float32)


def hue_shifted(rgb: np.ndarray, turns: float) -> np.ndarray:
    """Colours turned about the grey axis by this share of the colour wheel, as Unreal's
    HueShift does."""
    angle = 2 * math.pi * turns
    axis = np.full(3, 1 / math.sqrt(3), np.float32)
    rgb = np.asarray(rgb, np.float32)
    along = (rgb @ axis)[..., None] * axis
    return along + (rgb - along) * math.cos(angle) + np.cross(axis, rgb) * math.sin(angle)


class Paints:
    """What the game paints its meshes with, as one colour a material (the extract's
    `materials.json`, `textures/` and `curves/`). The shaders aren't in the game's files:
    their colour is worked out from what they call their parameters.

    Most of the world is painted by two shaders. `M_LayerStandard` (rock, coral, sand, most
    props) has a colour texture, or a grey one that a row of a colour curve atlas turns into
    colours; then a tint, less saturation and a turn of the hue. `M_Trimsheet_LayerStandard`
    (what people built) takes its colours from a row of its curve atlas by the grey of a
    shared trim sheet's first channel."""

    def __init__(self, data: str):
        self.data = data
        with open(os.path.join(data, "materials.json")) as f:
            found = json.load(f)
        self.materials = found["materials"]
        self.linear = set(found["linear"])
        self.curves = {name: np.fromfile(os.path.join(data, "curves", name + ".bin"), "<f2").reshape(h, w, 4)[..., :3].astype(np.float32)
                       for name, (w, h) in found["curves"].items()}
        self._colors: dict[int, np.ndarray | None] = {}

    def pixels(self, name: str) -> np.ndarray:
        """A texture's pixels, [n, 3] from 0 to 1, linear where they're colours."""
        rgb = np.asarray(Image.open(os.path.join(self.data, "textures", name + ".png")).convert("RGB"), np.float32).reshape(-1, 3) / 255
        return rgb if name in self.linear else to_linear(rgb)

    def seen(self, index: int) -> bool:
        """Whether what a material paints is seen from outside (-1: there's no material)."""
        if index < 0:
            return True
        m = self.materials[index]
        return m["blend"] in ("BLEND_Opaque", "BLEND_Masked") and not UNSEEN_SHADER.search(m["shader"])

    def color(self, index: int) -> np.ndarray | None:
        """A material's colour, sRGB from 0 to 1, or `None` where it says nothing of one."""
        if index not in self._colors:
            self._colors[index] = self._work_out(self.materials[index]) if self.seen(index) and index >= 0 else None
        return self._colors[index]

    @staticmethod
    def curve(atlas: np.ndarray, row: float, at: np.ndarray) -> np.ndarray:
        """The colours a row of a curve atlas has at `at` (0 to 1)."""
        line = atlas[int(np.clip(round(row), 0, atlas.shape[0] - 1))]
        x = np.clip(at, 0, 1) * (len(line) - 1)
        return np.stack([np.interp(x, np.arange(len(line)), line[:, i]) for i in range(3)], axis=-1)

    def _work_out(self, m: dict) -> np.ndarray | None:
        textures, scalars, switches = m["textures"], m["scalars"], m["switches"]
        atlas = next((self.curves[name] for name in textures.values() if name in self.curves), None)
        if m["shader"].startswith("M_Trimsheet") and atlas is not None and "AMOH" in textures:
            rgb = self.curve(atlas, scalars.get("ColorCurve_BCM", 0), self.pixels(textures["AMOH"])[:, 0])
            rgb += (luminance(rgb)[:, None] - rgb) * scalars.get("Desaturate_BCM", 0)
            rgb *= 1 - scalars.get("Darken_BCM", 0)
        else:
            slot = next((s for s in sorted(textures) if COLOR_TEXTURE.search(s) and "Mask" not in s and not NOT_COLOR.search(textures[s]) and textures[s] not in self.curves), None)
            if slot is not None:
                rgb = self.pixels(textures[slot])
            elif "BCM BaseColor|Metallic Map" in textures:
                # A blank one: the colour is all the tint's.
                rgb = np.ones((1, 3), np.float32)
            else:
                plain = next((m["colors"][name] for name in PLAIN_COLORS if name in m["colors"]), None)
                return None if plain is None else to_srgb(np.asarray(plain[:3], np.float32) * scalars.get("ColorMultiply", 1))
            if switches.get("Use BaseColor Curve Atlas?") and atlas is not None and "CurveAtlas Gradient" in scalars:
                rgb = self.curve(atlas, scalars["CurveAtlas Gradient"], luminance(rgb)) * scalars.get("CurveAtlas Gradient Intensity", 1)
            # A tint above 1 is for a blend this doesn't know (Overlay Base Color?), and
            # multiplied it turns a grey rock white.
            rgb = rgb * np.minimum(m["colors"].get("BaseColor Tint", [1, 1, 1])[:3], 1).astype(np.float32)
            rgb += (luminance(rgb)[:, None] - rgb) * scalars.get("BaseColor Desaturation", 0)
            rgb = hue_shifted(rgb, scalars.get("BaseColor HueShift", 0))
        return to_srgb(rgb.mean(axis=0))


def painted(models: Models, paints: Paints, mesh: dict, faces: np.ndarray, kind: str) -> list[tuple[np.ndarray, int]]:
    """A mesh's triangles by the 3D view's material for each of its parts: the game's colour,
    or its kind's where the game's isn't known. What isn't seen from outside is left out."""
    triangles = faces.reshape(-1, 3)[:, ::-1]
    parts, at = [], 0
    for part in mesh["parts"]:
        count = part["indices"] // 3
        if paints.seen(part["material"]):
            color = paints.color(part["material"])
            share = PAINT_SHARE
            if color is None:
                color, share = np.asarray(CLASS_COLOR[kind][0]) / 255.0, CLASS_COLOR[kind][1]
            parts.append((triangles[at:at + count], models.material(-1, color, None, share=share, solid=kind == "rock")))
        at += count
    return parts


def colors_of(paints: Paints, mesh: dict, kind: str) -> np.ndarray:
    """The colours of a mesh's parts, as `painted` gives them (black where unseen)."""
    def one(material: int) -> np.ndarray:
        if not paints.seen(material):
            return np.zeros(3, np.float32)
        color = paints.color(material)
        return np.asarray(CLASS_COLOR[kind][0], np.float32) / 255 if color is None else color
    return np.concatenate([one(part["material"]) for part in mesh["parts"]])


def drawn_as(copies: list[int], colors: list[np.ndarray]) -> list[int]:
    """Which of a mesh's ways of being painted (their copies and colours) each is drawn as:
    itself if it has `VARIANT_COPIES` copies or the most, else the closest in colour that does."""
    kept = [i for i, n in enumerate(copies) if n >= VARIANT_COPIES or i == int(np.argmax(copies))]
    return [i if i in kept else min(kept, key=lambda k: float(np.abs(colors[k] - colors[i]).sum())) for i in range(len(copies))]


def load_scene(data: str, models: Models | None = None, playable: np.ndarray | None = None) -> TopDownRenderer:
    """A renderer with the seabed and every mesh that counts as terrain. The meshes inside
    the `playable` part also go to `models`, for the 3D view, and so do the cliffs around it."""
    if models is not None:
        paints = Paints(data)
        in_view = ndimage.distance_transform_edt(~playable) * WORLD / playable.shape[0] <= EDGE_CLIFFS
    renderer = TopDownRenderer(HEIGHT_RANGE)
    for positions, faces in landscape_pieces(data):
        if in_square(positions[:, 0], positions[:, 2], margin=50.0).any():
            renderer.add(positions.astype(np.float32), None, faces, -1, CLASS_TINT["sand"], None)
    with open(os.path.join(data, "meshes.json")) as f:
        meshes = json.load(f)["meshes"]
    copies = np.fromfile(os.path.join(data, "instances.bin"), dtype=np.dtype([("mesh", "<i4"), ("matrix", "<f4", 12)]))
    matrices = map_matrices(copies["matrix"])
    inside = in_square(matrices[:, 0, 3], matrices[:, 2, 3], margin=200.0)
    mesh_ids = copies["mesh"][inside]
    matrices = matrices[inside]
    order = np.argsort(mesh_ids, kind="mergesort")
    mesh_ids = mesh_ids[order]
    matrices = matrices[order]
    uniq_ids, starts, counts = np.unique(mesh_ids, return_index=True, return_counts=True)
    groups = {int(mid): (int(s), int(s + c)) for mid, s, c in zip(uniq_ids, starts, counts)}
    blob = np.memmap(os.path.join(data, "meshes.bin"), dtype=np.uint8, mode="r")
    drawn = dict.fromkeys(CLASS_TINT, 0)
    # Each mesh's ways of being painted: the mesh, its copies in view, its geometry and kind.
    variants: dict[tuple, list[tuple]] = collections.defaultdict(list)
    for index, mesh in enumerate(meshes):
        if mesh["indices"] == 0:
            continue
        span = groups.get(index)
        if span is None:
            continue
        kind = mesh_class(mesh["name"])
        if kind is None:
            continue
        start = mesh["offset"]
        positions = np.frombuffer(blob, dtype="<f4", count=mesh["vertices"] * 3, offset=start).reshape(-1, 3)
        faces = np.frombuffer(blob, dtype="<u4", count=mesh["indices"], offset=start + mesh["vertices"] * 12)
        a, b = span
        count = b - a
        renderer.add_instanced(positions, faces, matrices[a:b], np.tile(np.asarray(CLASS_TINT[kind], dtype=np.float32), (count, 1)), stands=True)
        if models is not None:
            variants[mesh["name"], mesh["vertices"], mesh["indices"]].append((index, matrices[a:b][stands_in(matrices[a:b], in_view)], positions, faces, mesh, kind))
        drawn[kind] += count
    print("drawn:", ", ".join(f"{n} {k} meshes" for k, n in drawn.items()))
    for group in variants.values():
        targets = drawn_as([len(v[1]) for v in group], [colors_of(paints, v[4], v[5]) for v in group])
        for (_, placed, *_), target in zip(group, targets):
            index, _, positions, faces, mesh, kind = group[target]
            models.add(index, placed, lambda p=positions, f=faces, m=mesh, k=kind: (p, None, painted(models, paints, m, f, k)))
    renderer.build()
    return renderer


# --- the chart -----------------------------------------------------------------------------


def surface_classes(color: np.ndarray) -> dict[str, np.ndarray]:
    """Where the topmost surface is of each kind, from the tints the meshes were drawn with
    (see `CLASS_TINT`)."""
    r, g, b = (color[..., i].astype(np.float32) for i in range(3))
    lit = np.maximum(np.maximum(r, g), b) > 0
    low_r, low_g, low_b = r < np.maximum(g, b) * 0.75, g < np.maximum(r, b) * 0.75, b < np.maximum(r, g) * 0.75
    return {
        "rock": lit & ~low_r & ~low_g & ~low_b,
        "sand": lit & low_r & ~low_g & ~low_b,
        "coral": lit & ~low_r & low_g & low_b,
        "structure": lit & low_r & low_g & ~low_b,
        "tar": lit & ~low_r & ~low_g & low_b,
    }


def tint(depth: np.ndarray) -> np.ndarray:
    """Colour by depth, linear between the `TINT` stops."""
    stops = np.array([d for d, _ in TINT], dtype=np.float32)
    colors = np.array([c for _, c in TINT], dtype=np.float32)
    return np.stack([np.interp(depth, stops, colors[:, i]).astype(np.float32) for i in range(3)], axis=-1)


def contour_alpha(height: np.ndarray, interval: float, width: float, slope: np.ndarray | None = None) -> np.ndarray:
    """Antialiased lines `width` pixels wide where `height` crosses a multiple of
    `interval`: the distance to the nearest level, over the slope, in pixels."""
    if slope is None:
        gy, gx = np.gradient(height)
        slope = np.hypot(gx, gy) + 1e-6
    level = height / interval
    distance = np.abs(level - np.round(level)) * interval / slope
    # Walls are all contours: lines only where there's room between them.
    return np.clip(1.0 - distance / width, 0.0, 1.0) * (slope > 0.002) * (slope < interval / 3.0)


def blend(base: np.ndarray, color, alpha: np.ndarray) -> np.ndarray:
    c = np.asarray(color, dtype=np.float32)
    a = np.asarray(alpha, dtype=np.float32)
    for ch in range(3):
        base[..., ch] += (c[ch] - base[..., ch]) * a
    return base


def fill_gaps(height: np.ndarray, known: np.ndarray) -> np.ndarray:
    """`height` with the pixels nothing was drawn at taken from the nearest drawn one, for
    shading and contours that don't break at a gap."""
    if known.all() or not known.any():
        return np.where(known, height, 0.0)
    nearest = ndimage.distance_transform_edt(~known, return_distances=False, return_indices=True)
    return height[tuple(nearest)]


def compose(color: np.ndarray, height: np.ndarray, shade: np.ndarray, playable: np.ndarray, per_pixel: float) -> np.ndarray:
    """A piece of the chart as float RGB, from the scene seen from above, its light
    (`TopDownRenderer.shade`) and the mask of the world's playable part."""
    known = ~np.isnan(height) & playable
    if not known.any():
        return np.broadcast_to(np.asarray(VOID_COLOR, np.float32), (*height.shape, 3)).copy()
    filled = fill_gaps(height, known)
    img = tint(np.clip(SEA_LEVEL - filled, 0.0, None))
    img[filled > SEA_LEVEL + 0.5] = LAND_COLOR
    for kind, where in surface_classes(color).items():
        c, share = CLASS_COLOR[kind]
        # Coral and what people built lose less of their colour to the depth than they would.
        img[where] += (np.asarray(c, np.float32) * (0.55 + 0.45 * img[where].max(axis=1, keepdims=True) / 205) - img[where]) * share
    # A face's own light is what its tint was drawn brighter or darker by: about 1 on flat ground.
    face = color.max(axis=2).astype(np.float32) / (255 * max(CLASS_TINT["rock"]))
    sun, sky = shade[..., 0] / 255.0, shade[..., 1] / 255.0
    img *= (face ** 1.8 * (0.62 + 0.38 * sun) * (0.5 + 0.5 * sky) * 1.4)[..., None]
    # Contours follow the lie of the seabed, not every stone on it. Their width is in metres.
    smooth = ndimage.gaussian_filter(filled, 0.9 / per_pixel)
    gy, gx = np.gradient(smooth)
    slope = np.hypot(gx, gy) + 1e-6
    img = blend(img, (220, 240, 250), 0.14 * contour_alpha(smooth, CONTOUR, max(0.6, 0.35 / per_pixel), slope))
    img = blend(img, (220, 240, 250), 0.3 * contour_alpha(smooth, INDEX_CONTOUR, max(0.8, 0.55 / per_pixel), slope))
    # Open water with nothing under it, and everything past the edge of the world.
    edge = ndimage.gaussian_filter(known.astype(np.float32), EDGE_SOFTNESS / per_pixel)
    return blend(img, VOID_COLOR, 1.0 - np.clip(edge * 1.6, 0.0, 1.0))


class Chart(NamedTuple):
    image: Image.Image
    heights: np.ndarray  # of the topmost surface, at `HEIGHT_PIXEL`-sized steps (NaN where there's nothing)
    ground: Image.Image  # the seabed without the meshes on it, at half the size, see-through where there's none
    overview: Image.Image  # the chart with the same gaps
    ground_heights: np.ndarray  # of that seabed, like `heights`


def seabed(bare: np.ndarray, full: np.ndarray) -> np.ndarray:
    """The heights of the bare seabed. Where the level has none and rocks make up the
    ground, it goes from what's around them to what's around them, under the rocks."""
    missing = np.isnan(bare) & ~np.isnan(full)
    if not missing.any():
        return bare
    around = full if np.isnan(bare).all() else mesh3d.bridge_gaps(bare)
    return np.where(missing, np.minimum(around, full - UNDER_ROCKS), bare).astype(np.float32)


def sheet_ends(height: np.ndarray, per_pixel: float) -> np.ndarray:
    """Where one sheet of the bare seabed ends over another, or over nothing."""
    level = np.where(np.isnan(height), -1e4, height)
    ends = np.zeros(height.shape, dtype=bool)
    ends[:, 1:] |= np.abs(np.diff(level, axis=1)) > SHEET_DROP
    ends[1:] |= np.abs(np.diff(level, axis=0)) > SHEET_DROP
    if not ends.any():
        return ends
    return ndimage.distance_transform_edt(~ends) * per_pixel <= SHEET_GAP


def without_streaks(picture: np.ndarray, height: np.ndarray, per_pixel: float) -> np.ndarray:
    """The bare seabed's picture with steep slopes in one even colour."""
    gy, gx = np.gradient(ndimage.uniform_filter(height, max(1, round(1.0 / per_pixel))), per_pixel)
    steep = np.clip((np.hypot(gx, gy) - STEEP[0]) / (STEEP[1] - STEEP[0]), 0.0, 1.0).astype(np.float32)
    if not steep.any():
        return picture
    reach = max(1, round(STEEP_BLUR / per_pixel))
    weight = ndimage.uniform_filter(steep, reach) + 1e-6
    for channel in range(3):
        even = ndimage.uniform_filter(picture[..., channel] * steep, reach) / weight
        picture[..., channel] += (even - picture[..., channel]) * steep
    return picture


def draw_chart(renderer: TopDownRenderer, playable: np.ndarray) -> Chart:
    """The whole chart at the size of `playable`, north up, drawn in blocks, and the seabed
    under it for the 3D view."""
    size = playable.shape[0]
    block = min(BLOCK, size)
    per_pixel = WORLD / size / SUPERSAMPLE
    margin = math.ceil(SHADOW_REACH / per_pixel / SUPERSAMPLE) * SUPERSAMPLE
    px = block * SUPERSAMPLE + 2 * margin
    inner = slice(margin, margin + block * SUPERSAMPLE)
    chart = Image.new("RGB", (size, size), VOID_COLOR)
    ground, overview = (Image.new("RGBA", (size // 2, size // 2)) for _ in range(2))
    pool = max(1, round(HEIGHT_PIXEL / per_pixel))
    heights = np.full((size * SUPERSAMPLE // pool,) * 2, np.nan, dtype=np.float32)
    ground_heights = np.full_like(heights, np.nan)

    def shrunk(img: np.ndarray, by: int) -> Image.Image:
        side = block * SUPERSAMPLE // by
        return Image.fromarray(np.clip(img[inner, inner].reshape(side, by, side, by, -1).mean(axis=(1, 3)) + 0.5, 0, 255).astype(np.uint8))

    def draw(row: int, col: int, near: np.ndarray, color, height, shade, bare_color, bare, bare_shade) -> None:
        near = near.repeat(SUPERSAMPLE, axis=0).repeat(SUPERSAMPLE, axis=1)
        full = compose(color, height, shade, near, per_pixel)
        chart.paste(shrunk(full, SUPERSAMPLE), (col, row))
        bare_color[~bare_color.any(axis=2)] = [round(c * 255) for c in CLASS_TINT["sand"][:3]]
        # Coloured past the edge too: the gaps say where it ends.
        bare_picture = without_streaks(compose(bare_color, bare, bare_shade, np.ones_like(near), per_pixel), fill_gaps(bare, ~np.isnan(bare)), per_pixel)
        solid = np.where(near & ~sheet_ends(bare, per_pixel), 255.0, 0.0)[..., None]
        for sheet, picture in ((ground, bare_picture), (overview, full)):
            sheet.paste(shrunk(np.concatenate([picture, solid], axis=2), SUPERSAMPLE * 2), (col // 2, row // 2))

    around = np.pad(playable, margin // SUPERSAMPLE)
    with ThreadPoolExecutor(max_workers=DRAWERS) as drawers:
        drawing: collections.deque = collections.deque()
        for row, col in itertools.product(range(0, size, block), repeat=2):
            # Row 0 is the north edge; a square's own south edge is `px` rows further down.
            west, south = MIN_EAST + (col * SUPERSAMPLE - margin) * per_pixel, MAX_NORTH - (row * SUPERSAMPLE - margin + px) * per_pixel
            view = west, south, px * per_pixel, px * per_pixel, px, px
            bare_color, level = renderer.render(*view, bare=True)
            color, height = renderer.render(*view)
            near = around[row:row + px // SUPERSAMPLE, col:col + px // SUPERSAMPLE]
            if near.any():
                bare = seabed(level, height)
                # A few at a time: each takes a gigabyte.
                if len(drawing) == DRAWERS:
                    drawing.popleft().result()
                drawing.append(drawers.submit(draw, row, col, near, color, height, renderer.shade(), bare_color, bare, renderer.shade(bare)))
            side = block * SUPERSAMPLE // pool
            at = row * SUPERSAMPLE // pool, col * SUPERSAMPLE // pool
            part = slice(at[0], at[0] + side), slice(at[1], at[1] + side)
            tops = np.where(np.isnan(height), -np.inf, height)[inner, inner].reshape(side, pool, side, pool).max(axis=(1, 3))
            heights[part] = np.where(np.isinf(tops), np.nan, tops)
            ground_heights[part] = level[inner, inner][pool // 2::pool, pool // 2::pool]
        for one in drawing:
            one.result()
    # All of it at once: a block doesn't know what's beyond a gap that leaves it.
    return Chart(chart, heights, ground, overview, seabed(ground_heights, heights))


# --- the world's edge and its regions ------------------------------------------------------


def load_world(data: str) -> dict:
    with open(os.path.join(data, "world.json"), encoding="utf8") as f:
        return json.load(f)


def edge_polygon(world: dict) -> np.ndarray | None:
    """The edge of the world's playable part as (east, north) points: the game's own
    boundary, a closed line around everything a player can reach."""
    for actor in world["actors"]:
        if actor["cls"] != "BP_EdgeOfWorld_C":
            continue
        for part in actor["parts"].values():
            points = part["props"].get("@spline")
            if points and len(points) >= 3:
                return to_map(np.asarray(points))[:, [0, 2]]
    return None


def playable_mask(world: dict, size: int) -> np.ndarray:
    """The pixels inside the world's edge (all of them when the game has none)."""
    polygon = edge_polygon(world)
    if polygon is None:
        return np.ones((size, size), dtype=bool)
    per_pixel = WORLD / size
    points = [((e - MIN_EAST) / per_pixel, (MAX_NORTH - n) / per_pixel) for e, n in polygon]
    mask = Image.new("1", (size, size), 0)
    ImageDraw.Draw(mask).polygon(points, fill=1)
    return np.asarray(mask, dtype=bool)


def region_zones(world: dict) -> list[dict]:
    """The boxes the game fills with life, each with its region's name: centre and half
    size in map metres, the turn about the up axis in degrees, and the top's height."""
    zones = []
    for actor in world["actors"]:
        if actor["cls"] != "UWEBoxWorldZone":
            continue
        region = actor["props"].get("Region", "").rsplit(".", 1)[-1]
        name = REGION_NAMES.get(region)
        extent = next((p["props"]["BoxExtent"] for p in actor["parts"].values() if "BoxExtent" in p["props"]), None)
        if name is None or extent is None:
            continue
        east, up, north = to_map(np.asarray(actor["at"]))
        half = np.abs(np.asarray(extent) * np.asarray(actor["scale"])) / 100.0
        zones.append({"name": name, "east": float(east), "north": float(north), "half_x": float(half[0]), "half_y": float(half[1]), "yaw": float(actor["rot"][1]), "top": float(up + half[2])})
    return zones


def unnamed_regions(world: dict) -> dict[str, str | None]:
    """The regions zones name that have no name in `REGION_NAMES`, each with the game's
    own name for it: a game update's new region, which would otherwise be left off the map
    without a word."""
    found = {}
    for actor in world["actors"]:
        region = actor["props"].get("Region", "").rsplit(".", 1)[-1] if actor["cls"] == "UWEBoxWorldZone" else ""
        if region and region not in REGION_NAMES and region not in found:
            asset = next((a for path, a in world.get("assets", {}).items() if path.endswith(f".{region}")), {})
            found[region] = asset.get("props", {}).get("DisplayName")
    return found


def region_grid(zones: list[dict], names: list[str], playable: np.ndarray) -> np.ndarray:
    """Each biome cell's region (1-based index into `names`, 0 for none), row 0 south.
    Where zones overlap, the one reaching highest counts: the map is seen from above."""
    side = int(round(WORLD / BIOME_CELL))
    centres = MIN_EAST + (np.arange(side) + 0.5) * BIOME_CELL, MIN_NORTH + (np.arange(side) + 0.5) * BIOME_CELL
    east, north = np.meshgrid(*centres)
    grid = np.zeros((side, side), dtype=np.uint8)
    top = np.full((side, side), -np.inf)
    for zone in zones:
        # Into the box's own axes: Unreal's yaw turns +X towards +Y, which is east towards south.
        yaw = np.radians(zone["yaw"])
        de, dn = east - zone["east"], north - zone["north"]
        along_x = de * np.cos(yaw) - dn * np.sin(yaw)
        along_y = -de * np.sin(yaw) - dn * np.cos(yaw)
        inside = (np.abs(along_x) <= zone["half_x"]) & (np.abs(along_y) <= zone["half_y"]) & (zone["top"] > top)
        grid[inside] = names.index(zone["name"]) + 1
        top[inside] = zone["top"]
    # The playable mask is north up, at the picture's size.
    step = playable.shape[0] // side
    cells = playable[: side * step, : side * step].reshape(side, step, side, step).any(axis=(1, 3))[::-1]
    return np.where(cells, grid, 0).astype(np.uint8)


def biome_outlines(grid: np.ndarray) -> dict:
    """Smoothed outlines of each region (world metres, east and north) with holes, and a
    label spot at the widest point of any kept piece. `grid` has row 0 at the south edge."""
    out = {}
    for biome_id in sorted(int(b) for b in np.unique(grid) if b != 0):
        mask = grid == biome_id
        labels, n = ndimage.label(mask)
        sizes = ndimage.sum(mask, labels, range(1, n + 1))
        keep = np.isin(labels, 1 + np.flatnonzero(sizes >= MIN_BIOME_PIECE))
        if not keep.any():
            continue
        smooth = ndimage.gaussian_filter(keep.astype(np.float32), BIOME_SMOOTHING)
        padded = np.pad(smooth, 1)
        gen = contourpy.contour_generator(z=padded, fill_type=contourpy.FillType.OuterOffset)
        points, offsets = gen.filled(0.5, 2.0)
        polygons = []
        for pts, offs in zip(points, offsets):
            rings = []
            for a, b in zip(offs[:-1], offs[1:]):
                ring = pts[a:b]
                # Grid (col, row) of cell centres, less the padding, to metres.
                east = MIN_EAST + (ring[:, 0] - 1 + 0.5) * BIOME_CELL
                north = MIN_NORTH + (ring[:, 1] - 1 + 0.5) * BIOME_CELL
                rings.append([[round(float(e), 1), round(float(n_), 1)] for e, n_ in zip(east, north)])
            polygons.append(rings)
        distance = ndimage.distance_transform_edt(keep)
        row, col = np.unravel_index(int(np.argmax(distance)), distance.shape)
        out[biome_id] = {"polygons": polygons, "label": [round(MIN_EAST + (col + 0.5) * BIOME_CELL, 1), round(MIN_NORTH + (row + 0.5) * BIOME_CELL, 1)]}
    return out


def write_biomes(world: dict, playable: np.ndarray, out: str) -> list[dict]:
    """`biomes.bin` and `biomes.json`; returns `game.json`'s `biomes` list."""
    zones = region_zones(world)
    unnamed = unnamed_regions(world)
    if unnamed:
        # A region the game added: it needs a name, a colour and a biome in game.json.
        raise SystemExit("no name in REGION_NAMES for " + ", ".join(f"region {r} (the game's name for it: {n})" for r, n in unnamed.items()))
    # Each name once: two of the game's regions can be one to players.
    names = [n for n in dict.fromkeys(REGION_NAMES.values()) if any(z["name"] == n for z in zones)]
    grid = region_grid(zones, names, playable)
    with open(os.path.join(out, "biomes.bin"), "wb") as f:
        f.write(grid.tobytes())
    outlines = biome_outlines(grid)
    with open(os.path.join(out, "biomes.json"), "w") as f:
        json.dump({"version": 1, "cell": BIOME_CELL, "biomes": {str(k): {"name": names[k - 1], **v} for k, v in outlines.items()}}, f, separators=(",", ":"))
    return [{"id": k, "name": names[k - 1], "color": REGION_COLORS[names[k - 1]]} for k in sorted(outlines)]


# The game's picture of each creature, under the name the agent makes of its archetype
# (`creature_name` in `provider/subnautica2/creatures.rs`).
CREATURES = {
    "Anemone Crab": "Anemonecrab_01",
    "Blight Parasite": "BlightParasite_02",
    "Bullethead": "UI_Icon_Creatures_Bullethead",
    "Cerathecan": "Cerathecan_01",
    "Collector Leviathan": "UI_Icon_Creatures_CollectorLeviathan",
    "Coral Crab": "Coralcrab_01",
    "Deepwing Leviathan": "Deepwingbrooder_01",
    "Electric Geordie": "ElectricGeordie_01a",
    "Epicurean": "Epicurean_01a",
    "Epicurean Parasite": "Symbiote_01a",
    "Flash Fish": "Flashfish_01",
    "Four Eye": "Foureye",
    "Geordie": "Geordie_01",
    "Halfmoon": "Halfmoon_01a",
    "Hammerhead": "Hammerhead",
    "Hill Ray": "HillRay",
    "Houndgar": "Houndgar",
    "Jelly Fisher": "Jellyfisher_01",
    "Jelly Ring": "JellyRing_01",
    "Jeto Caris": "Jetocaris",
    "Jeto Caris Juvenile": "Jetocaris",
    "Marrowbreach": "Marrowbreach",
    "Needler Shark": "UI_Icon_Creatures_Needler",
    "Nibbler Shark": "NibblerMango",
    "Outer Bounds Leviathan": "VoidLeviathan_01",
    "Pneumo": "Pneumo_01",
    "Quadrate": "Quadrate",
    "Sandspear": "UI_Icon_Creatures_Sandspear",
    "Sea Olive": "Seaolive_01a",
    "Snorkleback Adult": "Snorkelback_01",
    "Snorkleback Juvenile": "Snorkelback_01",
    "Spiney Tail": "Spineytail_01a",
    "Surge Jelly": "Surgejelly",
    "Tar Crab": "TarCrab_01",
    "Tar Eel": "TarEel_01",
    "Temp Void Leviathan": "VoidLeviathan_01",
    "Twin Eels": "Twineels_01a",
    "Water Slug": "Waterslug",
}
# Creatures that stay in one place are pins (`tools/pins/subnautica2.py`).
ROOTED_CREATURES = {"AngelComb_Adult_01_IconBake", "Clamthulu_01"}


def write_icons(data: str, out: str) -> int:
    """The game's signal icons, each under its data asset's name, which is what the agent
    names a live marker's icon by, and the pictures of its creatures. Returns how many."""
    src = os.path.join(data, "icons")
    dst = os.path.join(out, "icons", "game")
    if os.path.isdir(dst):
        shutil.rmtree(dst)
    os.makedirs(dst)
    names = sorted(n for n in os.listdir(src) if n.endswith(".png"))
    for name in names:
        trim_icon(Image.open(os.path.join(src, name)).convert("RGBA")).save(os.path.join(dst, name))
    folder = os.path.join(data, "creatures")
    textures = {re.sub(r"^T_|_Icon$", "", n.removesuffix(".png")): n for n in os.listdir(folder)}
    pictures = {name: Image.open(os.path.join(folder, textures[name])) for name in {*CREATURES.values(), *ROOTED_CREATURES}}
    write_creature_icons(out, pictures, CREATURES)
    write_icon_index(dst)
    return len(names) + len(pictures)


def write_terrain(height: np.ndarray, playable: np.ndarray, out: str) -> dict:
    """The topmost surface: where a spot picked on the map is. Open water with no bottom
    gets the depth of the deepest ground around, so the terrain has no holes."""
    known = ~np.isnan(height) & playable
    floor = float(np.nanmin(np.where(known, height, np.nan)))
    heights = np.where(known, height, floor).astype(np.float32)
    side = mesh3d.DEM_TILE * 2 ** (DEM_MAX_ZOOM - TILE_ZOOM)
    if heights.shape[0] < side or heights.shape[0] % side or heights.shape[0] != heights.shape[1]:
        raise ValueError("seabed must be a square multiple of the terrain tile grid")
    step = heights.shape[0] // side
    # The highest point of each terrain pixel: spires and arches stay as tall as they are.
    heights = heights[: side * step, : side * step].reshape(side, step, side, step).max(axis=(1, 3))
    overview = heights.reshape(side // 2, 2, side // 2, 2).max(axis=(1, 3))
    return mesh3d.write_terrain(heights, out, TILE_ZOOM, TILE_X, TILE_Y, DEM_MAX_ZOOM, overview=overview)


def look() -> dict:
    """How the 3D view colours the rocks, so they match the chart (see `compose`)."""
    return {"gain": 1.2, "gamma": 1.0, "contrast": 1.8, "ramp": [[SEA_LEVEL - depth, *color] for depth, color in reversed(TINT)] + [[SEA_LEVEL + 0.5, *LAND_COLOR]]}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True, help="subnautica2-extract's output folder")
    ap.add_argument("--out", required=True, help="games/subnautica-2")
    ap.add_argument("--preview-only", action="store_true", help="write preview.png and stop")
    ap.add_argument("--preview-size", type=int, default=2048, help="pixels per side of --preview-only's picture")
    ap.add_argument("--icons-only", action="store_true", help="write the icons and stop")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    world = load_world(args.data)
    if args.icons_only:
        print(f"{write_icons(args.data, args.out)} icons")
        return
    if args.preview_only:
        draw_chart(load_scene(args.data), playable_mask(world, args.preview_size)).image.save(os.path.join(args.out, "preview.png"))
        return
    models = Models(0.0)  # the extract leaves out what's too small already
    renderer = load_scene(args.data, models, playable_mask(world, 4096))
    img, height, ground, overview, ground_height = draw_chart(renderer, playable_mask(world, CANVAS))
    renderer.release()
    models.write([], args.out, MAP_ID, look())
    # Past the world's edge the seabed eases to its usual depth.
    write_ground(ground, overview, ground_height, float(np.nanmedian(ground_height)), WORLD, args.out, MAP_ID, TILE_ZOOM, TILE_X, TILE_Y, DEM_MAX_ZOOM)
    img.resize((2048, 2048), Image.LANCZOS).save(os.path.join(args.out, "preview.png"))
    zooms = write_tiles(img, args.out, TILE_ZOOM, TILE_X, TILE_Y)
    write_tiles_meta(args.out, {"surface": zooms}, TILE_ZOOM, TILE_X, TILE_Y)
    playable = playable_mask(world, height.shape[0])
    biomes = write_biomes(world, playable, args.out)
    write_icons(args.data, args.out)
    terrain = write_terrain(height, playable, args.out)
    mesh3d.update_index(args.out, MAP_ID, terrain=terrain)
    print(f"tiles z{zooms[0]}..{zooms[1]}, terrain z{terrain['minNativeZoom']}..{terrain['maxNativeZoom']} ({terrain['minHeight']} to {terrain['maxHeight']} m)")
    print("projection:", json.dumps(projection()))
    print("biomes:", json.dumps(biomes))


if __name__ == "__main__":
    main()
