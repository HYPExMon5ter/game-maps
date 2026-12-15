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
forest isn't terrain.

Positions in the data are Unreal's (centimetres, Z up). The map's are metres with east
+X and north -Y, as the game's compass has them, which is also how the agent reports
positions (`crates/agent/src/unreal.rs`, `North::MinusY`).

Usage:
    .venv/Scripts/python -I tools/mapgen/subnautica2.py --data <extract out dir> --out games/subnautica-2
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys

import contourpy
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mesh3d  # noqa: E402
from icons import trim_icon, write_icon_index  # noqa: E402
from tiles import write_tiles, write_tiles_meta  # noqa: E402
from topdown import TopDownRenderer  # noqa: E402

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
# 0.4 m per pixel.
CANVAS = 8192
SEA_LEVEL = 0.0
# Heights the renderer tells apart, metres: from under the deepest trench to over the
# tallest thing standing out of the sea.
HEIGHT_RANGE = (-2000.0, 700.0)
# The picture is drawn in squares of this many pixels, to keep the GPU's memory modest.
RENDER_TILE = 4096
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
    (160, (26, 92, 148)),
    (280, (20, 62, 118)),
    (450, (16, 40, 88)),
    (700, (12, 24, 60)),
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
CLASS_TINT = {"rock": (0.8, 0.8, 0.8, 1.0), "coral": (0.8, 0.4, 0.4, 1.0), "structure": (0.4, 0.4, 0.8, 1.0), "tar": (0.8, 0.8, 0.4, 1.0)}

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


def load_scene(data: str) -> TopDownRenderer:
    """A renderer with the seabed and every mesh that counts as terrain."""
    renderer = TopDownRenderer(HEIGHT_RANGE)
    for positions, faces in landscape_pieces(data):
        if in_square(positions[:, 0], positions[:, 2], margin=50.0).any():
            renderer.add(positions.astype(np.float32), None, faces, -1, CLASS_TINT["rock"], None)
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
        renderer.add_instanced(positions, faces, matrices[a:b], np.tile(np.asarray(CLASS_TINT[kind], dtype=np.float32), (count, 1)))
        drawn[kind] += count
    print("drawn:", ", ".join(f"{n} {k} meshes" for k, n in drawn.items()))
    renderer.build()
    return renderer


def render_scene(renderer: TopDownRenderer, size: int) -> tuple[np.ndarray, np.ndarray]:
    """The scene from above, north up: (colour [size, size, 3], height [size, size] in
    metres, NaN where there's nothing)."""
    color = np.zeros((size, size, 3), dtype=np.uint8)
    height = np.full((size, size), np.nan, dtype=np.float32)
    step = min(RENDER_TILE, size)
    per_pixel = WORLD / size
    for row in range(0, size, step):
        for col in range(0, size, step):
            # Row 0 is the north edge; a square's own south edge is `step` rows further down.
            c, h = renderer.render(MIN_EAST + col * per_pixel, MAX_NORTH - (row + step) * per_pixel, step * per_pixel, step * per_pixel, step, step)
            color[row : row + step, col : col + step] = c
            height[row : row + step, col : col + step] = h
    return color, height


# --- the chart -----------------------------------------------------------------------------


def surface_classes(color: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Where the topmost surface is coral, where it's a structure and where it's tar, from
    the tints the meshes were drawn with (see `CLASS_TINT`)."""
    r, g, b = (color[..., i].astype(np.float32) for i in range(3))
    lit = np.maximum(np.maximum(r, g), b) > 0
    coral = lit & (g < r * 0.75)
    structure = lit & (r < b * 0.75)
    tar = lit & (b < g * 0.75)
    return coral, structure, tar


def tint(depth: np.ndarray) -> np.ndarray:
    """Colour by depth, linear between the `TINT` stops."""
    stops = np.array([d for d, _ in TINT], dtype=np.float32)
    colors = np.array([c for _, c in TINT], dtype=np.float32)
    return np.stack([np.interp(depth, stops, colors[:, i]).astype(np.float32) for i in range(3)], axis=-1)


def hillshade(height: np.ndarray, per_pixel: float, grad: tuple[np.ndarray, np.ndarray] | None = None) -> np.ndarray:
    """Relief shading, 1 on flat ground: lit from the north-west, as charts are."""
    if grad is None:
        gy, gx = np.gradient(height, per_pixel)
    else:
        gy, gx = grad[0] / per_pixel, grad[1] / per_pixel
    # Row 0 is north: a height that grows with the row falls to the north.
    inv_len = 1.0 / np.sqrt(gx * gx + gy * gy + 1.0)
    sun = np.array([-0.5, 0.5, 0.7], dtype=np.float32)
    sun /= np.linalg.norm(sun)
    dot = (-gx * sun[0] + gy * sun[1] + sun[2]) * inv_len
    return np.clip(dot / sun[2], 0.0, 2.0)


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


def compose(color: np.ndarray, height: np.ndarray, playable: np.ndarray) -> Image.Image:
    """The chart, from the scene seen from above and the mask of the world's playable part."""
    size = height.shape[0]
    per_pixel = WORLD / size
    known = ~np.isnan(height) & playable
    filled = fill_gaps(height, known)
    # A little smoothing takes the triangles out of the shading without losing the walls.
    smooth = ndimage.gaussian_filter(filled, 1.2)
    depth = np.clip(SEA_LEVEL - smooth, 0.0, None)
    img = tint(depth)
    img = np.where((smooth > SEA_LEVEL + 0.5)[..., None], np.asarray(LAND_COLOR, dtype=np.float32), img)
    coral, structure, tar = surface_classes(color)
    img = blend(img, CORAL_COLOR, 0.45 * ndimage.gaussian_filter((coral & known).astype(np.float32), 0.8))
    img = blend(img, STRUCTURE_COLOR, 0.55 * ndimage.gaussian_filter((structure & known).astype(np.float32), 0.6))
    img = blend(img, TAR_COLOR, 0.8 * ndimage.gaussian_filter((tar & known).astype(np.float32), 0.6))
    gy, gx = np.gradient(smooth)
    shade = hillshade(smooth, per_pixel, (gy, gx))
    shade_scale = np.clip(0.42 + 0.58 * shade, 0.3, 1.5)
    for ch in range(3):
        img[..., ch] *= shade_scale
    del shade, shade_scale
    slope = np.hypot(gx, gy) + 1e-6
    del gx, gy
    # Contours are pixels wide: drawn on the heights at the picture's own scale.
    scale = size / CANVAS
    img = blend(img, (220, 240, 250), 0.16 * contour_alpha(smooth, CONTOUR, max(0.6, 0.9 * scale), slope))
    img = blend(img, (220, 240, 250), 0.32 * contour_alpha(smooth, INDEX_CONTOUR, max(0.8, 1.3 * scale), slope))
    del slope
    # Open water with nothing under it, and everything past the edge of the world.
    edge = ndimage.gaussian_filter(known.astype(np.float32), 2.0 * scale + 0.5)
    img = blend(img, VOID_COLOR, 1.0 - np.clip(edge * 1.6, 0.0, 1.0))
    return Image.fromarray(np.clip(img, 0, 255).astype(np.uint8), "RGB")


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


def write_icons(data: str, out: str) -> int:
    """The game's signal icons, each under its data asset's name, which is what the agent
    names a live marker's icon by. Returns how many."""
    src = os.path.join(data, "icons")
    dst = os.path.join(out, "icons", "game")
    if os.path.isdir(dst):
        shutil.rmtree(dst)
    os.makedirs(dst)
    names = sorted(n for n in os.listdir(src) if n.endswith(".png"))
    for name in names:
        trim_icon(Image.open(os.path.join(src, name)).convert("RGBA")).save(os.path.join(dst, name))
    write_icon_index(dst)
    return len(names)


def write_terrain(height: np.ndarray, playable: np.ndarray, out: str) -> dict:
    """The seabed as the 3D view's terrain. Open water with no bottom gets the depth of the
    deepest ground around, so the terrain has no holes."""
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


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True, help="subnautica2-extract's output folder")
    ap.add_argument("--out", required=True, help="games/subnautica-2")
    ap.add_argument("--preview-only", action="store_true", help="write preview.png and stop")
    ap.add_argument("--preview-size", type=int, default=2048, help="pixels per side of --preview-only's picture")
    ap.add_argument("--icons-only", action="store_true", help="write the signal icons and stop")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    world = load_world(args.data)
    if args.icons_only:
        print(f"{write_icons(args.data, args.out)} icons")
        return
    renderer = load_scene(args.data)
    if args.preview_only:
        color, height = render_scene(renderer, args.preview_size)
        compose(color, height, playable_mask(world, args.preview_size)).save(os.path.join(args.out, "preview.png"))
        return
    color, height = render_scene(renderer, CANVAS)
    playable = playable_mask(world, CANVAS)
    img = compose(color, height, playable)
    zooms = write_tiles(img, args.out, TILE_ZOOM, TILE_X, TILE_Y, relief=True)
    write_tiles_meta(args.out, {"surface": zooms}, TILE_ZOOM, TILE_X, TILE_Y)
    img.resize((2048, 2048), Image.LANCZOS).save(os.path.join(args.out, "preview.png"))
    biomes = write_biomes(world, playable, args.out)
    write_icons(args.data, args.out)
    terrain = write_terrain(height, playable, args.out)
    mesh3d.update_index(args.out, MAP_ID, terrain=terrain)
    print(f"tiles z{zooms[0]}..{zooms[1]}, terrain z{terrain['minNativeZoom']}..{terrain['maxNativeZoom']} ({terrain['minHeight']} to {terrain['maxHeight']} m)")
    print("projection:", json.dumps(projection()))
    print("biomes:", json.dumps(biomes))


if __name__ == "__main__":
    main()
