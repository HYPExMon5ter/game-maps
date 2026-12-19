"""Grounded 2 map tiles from the game's own map paintings.

`tools/mapgen/grounded2-extract` reads the paintings and their world bounds out of the
game files: the park, and the Abyss, the region under it, which the game shows as a map
of its own. They don't overlap, so here they go on one canvas at their real places, then
get cut into tiles; `game.json`'s projection is checked against the bounds.

The paintings are drawn with Unreal's +X to the right and +Y down; turned a quarter to
the left they're north-up with east = +Y, which is how the agent reports positions
(east = x, north = z, in meters; see `crates/agent/src/unreal.rs`). UI_MapPanel instead
turns ImageCanvas and MarkerCanvas 90 degrees clockwise. The viewer reproduces that with
a 180 degree bearing. Coordinates and saved pins stay in the same north-up projection.

Usage:
    .venv/Scripts/python -I tools/mapgen/grounded2.py --data <extract out dir> --out games/grounded-2 --upscaler <realesrgan-ncnn-vulkan.exe>
"""
from __future__ import annotations

import argparse
import collections
import itertools
import json
import os
import re
import sys
from typing import Iterator, NamedTuple

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import biomes  # noqa: E402
import mesh3d  # noqa: E402
import upscale  # noqa: E402
from models3d import Models, sizes, write_ground  # noqa: E402
from tiles import write_tiles, write_tiles_meta  # noqa: E402

TILE_ZOOM, TILE_X, TILE_Y = 3, 3, 3
CM = 100.0
# The overview fits the park. At twice the resolution the smaller Abyss gets 3,798
# pixels across, close to the original painting's 4,096.
CANVAS = 8192
# The park's painting shows a bit more than the bounds the game gives it, off centre: pins
# would be up to 70 metres from what they mark. Measured by laying the level's models over
# the painting (119 places, 1 metre apart from the fit on average).
PARK_BOUNDS = {"minX": -254749, "minY": -135000, "maxX": 76250, "maxY": 195999}
PARK_PAINTED = {"minX": -261567, "minY": -137481, "maxX": 73517, "maxY": 197603}
# The 3D view's models. Players are ants here: a blade of grass is ten metres tall, and
# what's shorter than most of them (metres) is only there close to the camera, or stays in
# the painting.
SMALLEST_MODEL, FAR_MODEL = 4.0, 8.0
TEXTURE_SIDE = 64
# What doesn't come this far (metres) out of the ground is under it.
BURIED = 1.0
# What starts this far (metres) above the Abyss's floor hangs from its roof.
ROOF = 20.0
# How far past the edge of its painting (metres) a thing may reach.
OVERHANG = 100.0
# How far outside what's painted (metres) things still belong to it, like the park's fence.
# A tree taller than TREE may stand half its height further: its branches are over the map.
NEXT_TO = 40.0
TREE = 300.0
# The ground's picture: how far its colours run into each other close up, and the width of
# the rim along the edge of the map (metres).
GROUND_BLUR = 3.0
RIM = 40.0
# The alpha below which a cut-out picture has a gap: the extract's are all or nothing.
CUT_OUT = 0.5
# What stands this far (metres) over the ground hides it in the painting, when it's part of
# a thing at least this big, which is there from far away too.
HIDES, HIDES_SIZE = 15.0, 60.0
# The light (red, green, blue) the game's map was painted in: a low autumn sun in the park,
# lamps in the Abyss. Measured by what it makes of the models' own colours.
SUNLIGHT = (3.2, 2.4, 1.5)
CAVE_LIGHT = (1.4, 1.2, 1.4)
# Under the ground, where it's dark in the game.
LAMPLIGHT = (2.8, 2.5, 2.3)
# How many times brighter than white a glow is when it has mostly turned white itself.
GLOW = 10.0
LOOK = {"gain": 1.0, "gamma": 1.0}
# The kinds of surface there's something to see of (see Models.cs).
SOLID = ("opaque", "masked")
# How much water hides of what's in it, seen from straight above.
WATER_COVER = 0.55

# The underground: the level's named zones this far (metres) under the ground, and those of
# labs inside of something. Zones larger than REGION are parts of the park.
DEEP = 3.0
REGION = 400.0
# How far up and down (metres, half) a park area reaches, as a biome: past anything there.
AREA_REACH = 1000.0
# Some zones are sheets a few millimetres thick. They are made at least this thick (half,
# metres), so that they keep a shape at the 0.1 m the app gets them in.
THINNEST = 0.1
INDOORS = {"Statue_Lab", "Statue_Lab_NoMusic", "Statue_Checkpoint", "PumpkinPatch_Facility", "PumpkinPatch_Scarecrow",
           "IceCart_Cart", "IceCart_Tunnels", "Picnic_Cooler", "PineHill_Tarantula_Corridor", "Abyss_Facility"}
# How far outside a zone (metres) the middle of one of its walls or floors may be.
WALLS = 8.0
SMALLEST_BURIED = 3.0
# Rooms are built from kits of floors, walls and ceilings: the models (by name) of which at
# least this share is in rooms, of at least so many places. Tunnels run on past the zones, as
# kit pieces buried this deep (metres) that touch the rooms, or touch those, this close (metres).
KIT, KIT_PLACES = 0.5, 3
BURIED_KIT = 2.0
TOUCHING = 0.5
# A lab inside of something above the ground, such as BURG.L's statue, is in its walls: what's
# seen of it from outside, from above and around, is that thing. A model is part of it when at
# least SEEN of its surface is, as points this far apart (metres) on squares this wide.
LOOKED_FROM = [(0.0, -1.0, 0.0), *((np.cos(a), 0.0, np.sin(a)) for a in np.arange(8) * np.pi / 4)]
SEEN = 0.25
SEEN_SPACING, SEEN_CELL = 1.0, 2.0
# Players are in the rooms. What's mostly farther from them than WALLS, like the rock a tunnel
# is dug into or a boulder beside one, only hides them: a model other than a kit's shows when at
# least REACHED of its surface is that close, as points this far apart (metres).
REACHED = 0.5
REACH_SPACING = 1.5
# Spots looked for in all rooms in one go.
AT_ONCE = 4096
# The squares (metres) water under the ground is cut into, to leave out what's in the rock.
SHEET_CELL = 3.0


def union(bounds: list[dict]) -> dict:
    """The square (Unreal centimeters) that holds every map's rectangle, from its
    smallest corner."""
    min_x = min(b["minX"] for b in bounds)
    min_y = min(b["minY"] for b in bounds)
    side = max(max(b["maxX"] for b in bounds) - min_x, max(b["maxY"] for b in bounds) - min_y)
    return {"minX": min_x, "minY": min_y, "maxX": min_x + side, "maxY": min_y + side}


def projection(square: dict) -> dict:
    """`game.json` projection for a world square (Unreal centimeters)."""
    return {
        "east": "x",
        "north": "z",
        "up": "y",
        "minEast": round(square["minY"] / CM, 2),
        "maxEast": round(square["maxY"] / CM, 2),
        "minNorth": round(square["minX"] / CM, 2),
        "maxNorth": round(square["maxX"] / CM, 2),
        "tileZoom": TILE_ZOOM,
        "tileX": TILE_X,
        "tileY": TILE_Y,
    }


def placement(square: dict, bounds: dict, size: int) -> tuple[int, int, int, int]:
    """Where a map with `bounds` goes on a `size` canvas of `square`: left, top, width,
    height in pixels (X to the right, Y down, as the paintings are drawn)."""
    scale = size / (square["maxX"] - square["minX"])
    return (
        round((bounds["minX"] - square["minX"]) * scale),
        round((bounds["minY"] - square["minY"]) * scale),
        round((bounds["maxX"] - bounds["minX"]) * scale),
        round((bounds["maxY"] - bounds["minY"]) * scale),
    )


def world(data: dict) -> dict:
    """The square the map covers."""
    return union([data["mapBounds"], data["abyssBounds"]])


def paintings(folder: str, data: dict, upscaler: str | None = None) -> list[tuple[Image.Image, dict]]:
    """The paintings, and the rectangle (Unreal centimeters) each one shows. `upscaler`: the
    program to enlarge the park's with (see upscale.py). The Abyss is all rock and fine grain,
    which that would smooth away, and its painting is 2.6 times as detailed to begin with."""
    if data["mapBounds"] != PARK_BOUNDS:
        sys.exit(f"the park's map has new bounds, {data['mapBounds']}: measure what its painting covers again (see PARK_PAINTED)")
    park = Image.open(os.path.join(folder, "map.png"))
    return [
        (upscale.enlarge(park, upscaler) if upscaler else park, PARK_PAINTED),
        (Image.open(os.path.join(folder, "abyss.png")), data["abyssBounds"]),
    ]


def compose(paintings: list[tuple[Image.Image, dict]], square: dict, size: int) -> Image.Image:
    """All paintings on one transparent canvas of `square`, turned north-up."""
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    for image, bounds in paintings:
        left, top, width, height = placement(square, bounds, size)
        scaled = image.convert("RGBA").resize((width, height), Image.LANCZOS)
        canvas.alpha_composite(scaled, (max(left, 0), max(top, 0)), (max(-left, 0), max(-top, 0)))
    return canvas.rotate(90, expand=True)


def landscape_height(file: str, section: dict) -> np.ndarray:
    """Unreal's signed height in the red and green channels, in metres at scale 100."""
    with Image.open(file) as image:
        if image.size != (section["side"], section["side"]):
            raise ValueError(f"wrong landscape section size in {file}")
        pixels = np.asarray(image.convert("RGB"), dtype=np.float32)
    local = (pixels[..., 0] * 256 + pixels[..., 1] - 32768) / 128
    # The local box is independently stored by the engine. Catch wrong texture
    # formats, channels or scales before they turn into cliffs on the map.
    if not np.allclose([local.min(), local.max()], [section["low"], section["high"]], atol=0.001, rtol=0):
        raise ValueError(f"landscape heights disagree with the section bounds in {file}")
    return local + section["up"]


def surface_landscape(sections: list[dict], bounds: dict) -> str:
    """The broad surface in each painting. Small overlapping grids represent
    underground rooms at other heights and must not cut holes in the surface."""
    areas: dict[str, float] = {}
    for s in sections:
        span = s["side"] - 1
        north = min(s["north"] + span, bounds["maxX"] / CM) - max(s["north"], bounds["minX"] / CM)
        east = min(s["east"] + span, bounds["maxY"] / CM) - max(s["east"], bounds["minY"] / CM)
        if north > 0 and east > 0:
            key = s["landscape"]
            areas[key] = areas.get(key, 0) + north * east
    if not areas:
        raise ValueError("no landscape under this map painting")
    return max(areas, key=areas.get)


def terrain_grid(folder: str, data: dict, size: int) -> np.ndarray:
    """Sample the park and the Abyss directly on the map's north-up DEM pixel
    centres. This is the terrain, not collision or the tops of foliage and props."""
    bounds = [data["mapBounds"], data["abyssBounds"]]
    surface = {surface_landscape(data["terrain"], b) for b in bounds}
    if len(surface) != len(bounds):
        raise ValueError("park and Abyss must have separate surface landscapes")
    square = world(data)
    cell = (square["maxX"] - square["minX"]) / CM / size
    centers = (np.arange(size) + 0.5) * cell
    north = square["maxX"] / CM - centers
    east = square["minY"] / CM + centers
    grid = np.full((size, size), np.nan, dtype=np.float32)
    for i, section in enumerate(data["terrain"]):
        if section["landscape"] not in surface:
            continue
        # In a landscape texture X (north) runs across columns, Y (east) down rows.
        x, y = north - section["north"], east - section["east"]
        rows = np.flatnonzero((x >= 0) & (x <= section["side"] - 1))
        cols = np.flatnonzero((y >= 0) & (y <= section["side"] - 1))
        if not len(rows) or not len(cols):
            continue
        heights = landscape_height(os.path.join(folder, "terrain", f"{i}.png"), section)
        samples = ndimage.map_coordinates(heights, np.broadcast_arrays(y[cols][None, :], x[rows, None]), order=1)
        ix = np.ix_(rows, cols)
        grid[ix] = np.fmax(grid[ix], samples)  # one shared vertex at a section edge

    mesh3d.fill_margins(grid, cell, 0.0)
    return grid


def map_matrices(rows: np.ndarray) -> np.ndarray:
    """Unreal transforms ([n, 4, 3]: the X, Y and Z axes with their scale, then the position,
    as Unreal multiplies row vectors) as [n, 3, 4] matrices that take a mesh's own vertex
    (centimetres) to the map's (east, up, north), metres."""
    columns = np.asarray(rows, dtype=np.float64).transpose(0, 2, 1)
    return (columns[:, [1, 2, 0]] / CM).astype(np.float32)


def boxes(low: np.ndarray, high: np.ndarray, matrices: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The lowest and highest corner of each copy ([n, 3] each): `low` and `high` are the
    bounds of its model."""
    middle = matrices[:, :, :3] @ ((low + high) / 2) + matrices[:, :, 3]
    reach = np.abs(matrices[:, :, :3]) @ ((high - low) / 2)
    return middle - reach, middle + reach


class Place(NamedTuple):
    """What the models stand on: north-up grids over the whole map."""
    ground: np.ndarray  # its height
    outside: np.ndarray  # how far it is from what the game's map shows, 0 in it
    world: dict
    park: dict
    abyss: dict

    def cells(self, east: np.ndarray, north: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """The row and column of points, kept on the grid."""
        side = self.ground.shape[0]
        cell = (self.world["maxX"] - self.world["minX"]) / CM / side
        row = np.clip(np.floor((self.world["maxX"] / CM - north) / cell), 0, side - 1)
        return row.astype(int), np.clip(np.floor((east - self.world["minY"] / CM) / cell), 0, side - 1).astype(int)

    def in_sight(self, low: np.ndarray, high: np.ndarray) -> np.ndarray:
        """Which copies, by their boxes, stand where the map shows them. The sky and the
        houses around the park reach far past it, anthills and labs run under it, and the
        Abyss is a cave: what hangs from its roof would hide it."""
        def over(b: dict) -> np.ndarray:
            corner = np.array([b["minY"], b["minX"]]) / CM - OVERHANG, np.array([b["maxY"], b["maxX"]]) / CM + OVERHANG
            return (low[:, [0, 2]] > corner[0]).all(axis=1) & (high[:, [0, 2]] < corner[1]).all(axis=1)

        at = self.cells((low[:, 0] + high[:, 0]) / 2, (low[:, 2] + high[:, 2]) / 2)
        level = self.ground[at]
        height = high[:, 1] - low[:, 1]
        near = self.outside[at] <= NEXT_TO + np.where(height > TREE, height / 2, 0)
        return near & (high[:, 1] > level + BURIED) & (over(self.park) | (over(self.abyss) & (low[:, 1] < level + ROOF)))

    def in_park(self, north):
        """Rather than in the Abyss."""
        return north < self.abyss["minX"] / CM

    def in_the_open(self, low: np.ndarray, high: np.ndarray) -> bool:
        """Whether a level sheet with these corners is over the ground anywhere, and in the
        middle of what the map shows: sheets run on past its edge, where nothing's under them."""
        if self.outside[self.cells((low[0] + high[0]) / 2, (low[2] + high[2]) / 2)] > 0:
            return False
        (top, bottom), (left, right) = self.cells(np.array([low[0], high[0]]), np.array([high[2], low[2]]))
        return bool((self.ground[top:bottom + 1, left:right + 1] < high[1]).any())


def outside_paintings(image: Image.Image, side: int, cell: float) -> np.ndarray:
    """How far (metres) each cell of a grid is from what the composed paintings show."""
    blank = np.asarray(image.getchannel("A").resize((side, side), Image.BOX)) < 128
    return ndimage.distance_transform_edt(blank) * cell


def srgb(color) -> np.ndarray:
    """A colour of a material, which the game keeps linear, as pictures have it."""
    c = np.clip(np.asarray(color, dtype=np.float64), 0.0, 1.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def linear(color) -> np.ndarray:
    """The other way round."""
    c = np.asarray(color, dtype=np.float64)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def lit(color, light) -> np.ndarray:
    """What a (linear) colour looks like in a light, with the brightest parts held back like
    a camera does. What glows, brighter than white, washes out: the paintings have the
    Abyss's pools of purple nearly white."""
    color = np.asarray(color, dtype=np.float64)
    washed = 1 - np.exp(-np.maximum(color.max(axis=-1, keepdims=True) - 1, 0) / GLOW)
    seen = 1 - np.exp(-color * light)
    return srgb(seen + (1 - seen) * washed)


def dyed(texture: np.ndarray, material: dict, mask: np.ndarray | None, light) -> np.ndarray:
    """A texture ([h, w, 4], bytes) in the colours of a material (see Models.cs)."""
    tint = np.broadcast_to(np.asarray(material["color"]), (*texture.shape[:2], 3))
    if mask is not None:
        for channel, color in enumerate(material["masked"]):
            tint = tint + (np.asarray(color) - tint) * (mask[..., channel, None] / 255.0)
    out = texture.copy()
    out[..., :3] = np.round(lit(linear(texture[..., :3] / 255.0) * tint, light) * 255)
    return out


def scattered(vertices: np.ndarray, triangles: np.ndarray, matrices: np.ndarray, spacing: float) -> np.ndarray:
    """Points ([copies, n, 3]) all over each copy of a model, about `spacing` metres apart on
    the largest."""
    largest = matrices[np.linalg.norm(matrices[:, :, :3], axis=(1, 2)).argmax()]
    corners = vertices[triangles]
    sides = corners[:, 1:] - corners[:, :1]
    areas = np.linalg.norm(np.cross(*(sides @ largest[:, :3].T).transpose(1, 0, 2)), axis=1) / 2
    counts = np.ceil(areas / spacing ** 2).astype(int)
    which = np.repeat(np.arange(len(triangles)), counts)
    # An even sequence over the unit square, folded into each triangle.
    along = np.modf(np.arange(len(which))[:, None] * (0.7548776662, 0.5698402910))[0]
    along = np.where(along.sum(axis=1, keepdims=True) > 1, 1 - along, along)
    points = corners[which, 0] + (sides[which] * along[:, :, None]).sum(axis=1)
    return points @ matrices[:, :, :3].transpose(0, 2, 1) + matrices[:, None, :, 3]


class Mesh(NamedTuple):
    """One of the level's models, with its copies."""
    index: int
    vertices: np.ndarray  # [n, 5]: position, texture coordinates
    matrices: np.ndarray
    parts: list[tuple[str, np.ndarray, int]]  # what kind of surface, its triangles, its material

    @property
    def low(self) -> np.ndarray:
        return self.vertices[:, :3].min(axis=0)

    @property
    def high(self) -> np.ndarray:
        return self.vertices[:, :3].max(axis=0)

    @property
    def solid(self) -> np.ndarray:
        """The triangles there's something to see of, other than water."""
        return np.concatenate([np.empty((0, 3), np.uint32), *(t for kind, t, _ in self.parts if kind in SOLID)])

    def water(self, level: Level) -> list[tuple[np.ndarray, list[float]]]:
        """The triangles that are a water surface, and its (linear) colour."""
        return [(t, level.materials[material]["color"]) for kind, t, material in self.parts if kind == "water"]


class Level:
    """The models the extract found in the level, and their materials (see Models.cs)."""

    def __init__(self, folder: str):
        self.folder = folder
        with open(os.path.join(folder, "meshes.json"), encoding="utf-8") as f:
            listed = json.load(f)
        self.listed, self.materials = listed["meshes"], listed["materials"]

    def meshes(self) -> Iterator[Mesh]:
        copies = np.fromfile(os.path.join(self.folder, "instances.bin"), dtype=np.dtype([("mesh", "<i4"), ("matrix", "<f4", (4, 3))]))
        copies = copies[np.argsort(copies["mesh"], kind="stable")]
        ends = np.searchsorted(copies["mesh"], np.arange(len(self.listed)), side="right")
        blob = np.memmap(os.path.join(self.folder, "meshes.bin"), dtype=np.uint8, mode="r")
        for index, mesh in enumerate(self.listed):
            parts, at = [], mesh["offset"] + mesh["vertices"] * 20
            for part in mesh["parts"]:
                kind = self.materials[part["material"]]["kind"] if part["material"] >= 0 else "unseen"
                parts.append((kind, np.frombuffer(blob, "<u4", part["indices"], at).reshape(-1, 3), part["material"]))
                at += part["indices"] * 4
            yield Mesh(index, np.frombuffer(blob, "<f4", mesh["vertices"] * 5, mesh["offset"]).reshape(-1, 5),
                       map_matrices(copies["matrix"][ends[index - 1] if index else 0:ends[index]]), parts)

    def picture(self, name: str, mode: str, side: int = 0) -> np.ndarray:
        with Image.open(os.path.join(self.folder, "textures", f"{name}.png")) as image:
            image = image.convert(mode)
            return np.asarray(image.resize((side, side), Image.BILINEAR) if side else image)


class Shown:
    """The models one view shows, in the colours they have in the light there, and the
    textures their materials name."""

    def __init__(self, level: Level, smallest: float, far: float = 0.0):
        self.level = level
        self.models = Models(smallest, TEXTURE_SIDE, far)
        self.layers: list[np.ndarray] = []
        self._known: dict[str, int] = {}

    def add(self, mesh: Mesh, matrices: np.ndarray, light) -> None:
        parts = [(t[:, ::-1], material) for kind, t, material in mesh.parts if kind in SOLID]
        if parts and len(matrices):
            self.models.add((mesh.index, light), matrices, lambda: (mesh.vertices[:, :3], mesh.vertices[:, 3:], [(t, self._material(m, light)) for t, m in parts]))

    def _material(self, index: int, light) -> int:
        m = self.level.materials[index]
        if not m["texture"]:
            return self.models.material(-1, lit(m["color"], light), None, solid=not m["twoSided"])
        # Many only differ in how see-through they are.
        key = json.dumps([light, *(m[k] for k in ("texture", "color", "mask", "masked"))])
        if key not in self._known:
            self._known[key] = len(self.layers)
            self.layers.append(self._painted(m, light))
        return self.models.material(self._known[key], (1.0, 1.0, 1.0), CUT_OUT if m["kind"] == "masked" else None, (m["tiling"], m["tiling"], 0, 0), solid=not m["twoSided"])

    def _painted(self, m: dict, light) -> np.ndarray:
        texture = self.level.picture(m["texture"], "RGBA")
        # A mask is all in its colours: resized with its alpha they'd be weighed by it.
        return dyed(texture, m, self.level.picture(m["mask"], "RGB", len(texture)) if m["mask"] else None, light)


class Water:
    """The surfaces of ponds and tanks, by their colour."""

    def __init__(self) -> None:
        self._found: dict[tuple[int, ...], list[tuple[np.ndarray, np.ndarray]]] = {}

    def add(self, color, positions: np.ndarray, faces: np.ndarray) -> None:
        if len(faces):
            self._found.setdefault(tuple(int(c) for c in np.round(np.asarray(color) * 255)), []).append((positions, faces))

    def write(self, out: str, name: str) -> list[dict]:
        """Writes them into `out`'s `3d` folder, and says how the app has to show them."""
        listed = []
        for i, (color, pieces) in enumerate(sorted(self._found.items())):
            file = f"3d/{name}-{i}.bin"
            mesh3d.write_mesh(os.path.join(out, file), *mesh3d.merge(pieces))
            listed.append({"file": file, "color": color, "cover": WATER_COVER})
        return listed


class Rooms:
    """Boxes in the level, however they're turned: their middles [n, 3] and half their extent
    along each of their own axes [n, 3, 3], on the map's axes in metres."""

    def __init__(self, middles: np.ndarray, sides: np.ndarray):
        self.middles, self.sides = middles, sides
        self.half = np.linalg.norm(sides, axis=2)

    def __getitem__(self, which) -> Rooms:
        return Rooms(self.middles[which], self.sides[which])

    def bounds(self) -> tuple[np.ndarray, np.ndarray]:
        """The lowest and highest corner of all of them."""
        reach = np.abs(self.sides).sum(axis=1)
        return (self.middles - reach).min(axis=0), (self.middles + reach).max(axis=0)

    def contain(self, points: np.ndarray, margin: float = 0.0) -> np.ndarray:
        """Which points are in one of them, or this close to one. Each room only looks at the
        points in the box around it, found among the points sorted east to west."""
        out = np.zeros(len(points), dtype=bool)
        order = np.argsort(points[:, 0])
        east = points[order, 0]
        reach = np.abs(self.sides).sum(axis=1) + margin * np.abs(self.sides / self.half[..., None]).sum(axis=1)
        starts = np.searchsorted(east, self.middles[:, 0] - reach[:, 0], "left")
        ends = np.searchsorted(east, self.middles[:, 0] + reach[:, 0], "right")
        for room, (start, end) in enumerate(zip(starts, ends)):
            some = order[start:end]
            some = some[~out[some]]
            away = points[some] - self.middles[room]
            boxed = (np.abs(away[:, 1:]) <= reach[room, 1:]).all(axis=1)
            some, away = some[boxed], away[boxed]
            along = np.abs(away @ self.sides[room].T)
            out[some[(along <= self.half[room] * (self.half[room] + margin)).all(axis=1)]] = True
        return out

    def holding(self, points: np.ndarray, margin: float = 0.0) -> np.ndarray:
        """The first of them each point is in, or this close to, or -1."""
        out = np.full(len(points), -1)
        for some in range(0, len(points), AT_ONCE):
            away = points[some:some + AT_ONCE, None] - self.middles
            along = np.abs(np.einsum("prk,rsk->prs", away, self.sides))
            inside = (along <= self.half * (self.half + margin)).all(axis=2)
            out[some:some + AT_ONCE] = np.where(inside.any(axis=1), inside.argmax(axis=1), -1)
        return out


def zone_boxes(zones: list[dict]) -> Rooms:
    """The level's named zones, on the map's axes in metres."""
    middles, sides = np.array([z["middle"] for z in zones]), np.array([z["sides"] for z in zones])[..., [1, 2, 0]] / CM
    sides *= np.maximum(1, THINNEST / np.linalg.norm(sides, axis=2, keepdims=True))
    return Rooms(middles[:, [1, 2, 0]] / CM, sides)


def underground_rooms(zones: list[dict], place: Place) -> tuple[Rooms, list[str], np.ndarray]:
    """The level's named zones that the map's ground or a wall hides, what the game calls
    each (burrows, the levels of anthills, labs), and which are inside of something above the
    ground. Not the regions, which are zones too."""
    rooms = zone_boxes(zones)
    ground = place.ground[place.cells(rooms.middles[:, 0], rooms.middles[:, 2])]
    region = np.array([z["zone"].endswith("_Area") for z in zones]) | (rooms.half.max(axis=1) > REGION / 2)
    indoors = np.array([z["zone"] in INDOORS for z in zones])
    kept = np.flatnonzero(~region & (indoors | (rooms.middles[:, 1] < ground - DEEP)))
    return rooms[kept], [zones[i]["name"] for i in kept], indoors[kept]


def area_biomes(zones: list[dict], place: Place, ids: dict[str, int], side: int = biomes.SIDE) -> np.ndarray:
    """The park's areas (the zones named `_Area`: "Pine Hill Area", "The Abyss") as the app's
    biomes, by their ids in game.json, row 0 south: what's under the ground at each cell.
    Where areas overlap, the smaller one is it. No area is over another, but the ground can be
    above or below one's box (a raised bed in the garden), so the boxes reach up and down."""
    picked = [z for z in zones if z["zone"].endswith("_Area")]
    unknown = sorted({z["name"] for z in picked} - set(ids))
    if unknown:
        sys.exit(f"areas game.json's biomes don't have, add them with new ids: {unknown}")
    boxes = zone_boxes(picked)
    order = np.argsort(np.prod(boxes.half, axis=1))
    sides = boxes.sides.copy()
    upright = np.argmax(np.abs(sides[..., 1]) / boxes.half, axis=1)
    sides[np.arange(len(sides)), upright] *= np.maximum(1, AREA_REACH / boxes.half[np.arange(len(sides)), upright])[:, None]
    rooms, owner = Rooms(boxes.middles, sides)[order], np.array([ids[picked[i]["name"]] for i in order], dtype=np.uint8)
    span = (place.world["maxX"] - place.world["minX"]) / CM
    east, north = np.meshgrid(biomes.cell_middles(place.world["minY"] / CM, span, side), biomes.cell_middles(place.world["maxX"] / CM - span, span, side))
    up = place.ground[place.cells(east.ravel(), north.ravel())]
    held = rooms.holding(np.stack([east.ravel(), up, north.ravel()], axis=1))
    return np.where(held >= 0, owner[held], 0).astype(np.uint8).reshape(side, side)


def write_area_biomes(zones: list[dict], place: Place, out: str) -> None:
    """`biomes.bin` of the park's areas, by the ids `game.json` gives them."""
    with open(os.path.join(out, "game.json"), encoding="utf-8") as f:
        ids = {b["name"]: b["id"] for b in json.load(f).get("biomes", [])}
    biomes.write(out, area_biomes(zones, place, ids))


def areas(rooms: Rooms, names: list[str]) -> list[dict]:
    """The underground's places as the app lists them (`underground` in index.json)."""
    out = []
    for name in sorted(set(names)):
        own = rooms[[i for i, n in enumerate(names) if n == name]]
        low, high = own.bounds()
        out.append({
            "id": re.sub(r"\W+", "-", name.lower()).strip("-"), "name": name,
            "min": low.round(1).tolist(), "max": high.round(1).tolist(),
            "rooms": [[round(float(v), 1) for v in (*middle, *side.ravel())] for middle, side in zip(own.middles, own.sides)],
        })
    return out


def level_sheet(low: np.ndarray, high: np.ndarray, rooms: Rooms) -> tuple[np.ndarray, np.ndarray]:
    """What's in `rooms` of a level sheet with these corners, as squares: the game has many
    run on far into the rock around the water."""
    east, north = np.arange(low[0], high[0], SHEET_CELL), np.arange(low[2], high[2], SHEET_CELL)
    corners = np.stack([np.repeat(east, len(north)), np.full(len(east) * len(north), high[1]), np.tile(north, len(east))], axis=1)
    corners = corners[rooms.contain(corners + [SHEET_CELL / 2, 0, SHEET_CELL / 2])]
    square = np.array([[0, 0, 0], [0, 0, 1], [1, 0, 1], [1, 0, 0]]) * SHEET_CELL
    positions = np.minimum((corners[:, None] + square).reshape(-1, 3), high)
    return positions, (np.arange(len(corners))[:, None, None] * 4 + [[0, 1, 2], [0, 2, 3]]).reshape(-1, 3)


def lowest_ground(place: Place, low: np.ndarray, high: np.ndarray) -> np.ndarray:
    """How low the ground gets under each box: at its corners, the middles of its sides and
    its middle."""
    middle = (low + high) / 2
    return np.min([place.ground[place.cells(east, north)] for east in (low[:, 0], middle[:, 0], high[:, 0]) for north in (low[:, 2], middle[:, 2], high[:, 2])], axis=0)


def touching(low: np.ndarray, high: np.ndarray, kept: np.ndarray, more: np.ndarray) -> np.ndarray:
    """`kept`, and those of `more` whose boxes touch one of them, or touch those, and so on."""
    out = kept.copy()
    side = 16.0

    def squares(i: int) -> Iterator[tuple[int, ...]]:
        a, b = np.floor((low[i] - TOUCHING) / side).astype(int), np.floor((high[i] + TOUCHING) / side).astype(int)
        return itertools.product(*(range(a[k], b[k] + 1) for k in range(3)))

    waiting: dict[tuple[int, ...], list[int]] = {}
    for i in np.flatnonzero(more & ~kept):
        for square in squares(i):
            waiting.setdefault(square, []).append(i)
    queue = collections.deque(np.flatnonzero(kept))
    while queue:
        i = queue.popleft()
        for square in squares(i):
            for j in waiting.get(square, ()):
                if not out[j] and (low[j] <= high[i] + TOUCHING).all() and (low[i] <= high[j] + TOUCHING).all():
                    out[j] = True
                    queue.append(j)
    return out


def room_copies(kinds: np.ndarray, low: np.ndarray, high: np.ndarray, rooms: Rooms, names: list[str], indoors: np.ndarray,
                place: Place) -> tuple[np.ndarray, np.ndarray]:
    """Which copies the underground shows, by their boxes and what their models are called
    (`kinds`): what's in a room, but not what's over the ground in one under it, which is the
    grass and stones around its way in. The kits of floors and walls rooms are built from are
    there all the same, and where they're buried, they're there as far as they touch. And
    which copies are of a kit."""
    middle = (low + high) / 2
    room = rooms.holding(middle, WALLS)
    inside = room >= 0
    _, places = np.unique(names, return_inverse=True)
    used = np.unique(kinds[inside] * (places.max() + 1) + places[room[inside]]) // (places.max() + 1)
    kit = ((np.bincount(kinds, inside) / np.bincount(kinds) >= KIT) & (np.bincount(used, minlength=kinds.max() + 1) >= KIT_PLACES))[kinds]
    below = inside & ~indoors[room]
    under = below & (middle[:, 1] < place.ground[place.cells(middle[:, 0], middle[:, 2])])
    kept = (inside & indoors[room]) | under | (below & kit)
    return touching(low, high, kept, kit & (high[:, 1] < lowest_ground(place, low, high) - BURIED_KIT)), kit


def seen_from_outside(points: np.ndarray, owners: np.ndarray, count: int) -> np.ndarray:
    """The share of each of `count` things' surface that's in sight from far away in one of the
    directions LOOKED_FROM: `points` all over them, and whose each one is."""
    seen = np.zeros(len(points), dtype=bool)
    for look in np.array(LOOKED_FROM):
        across = np.cross(look, (1.0, 0, 0) if abs(look[1]) > 0.5 else (0, 1.0, 0))
        squares = np.floor(points @ np.stack([across, np.cross(look, across)]).T / SEEN_CELL).astype(np.int64)
        depth = points @ look
        order = np.lexsort((depth, squares[:, 1], squares[:, 0]))
        starts = np.flatnonzero(np.r_[True, (np.diff(squares[order], axis=0) != 0).any(axis=1)])
        # The nearest in each square, and what's as near: a surface that faces this way.
        nearest = np.repeat(depth[order[starts]], np.diff(np.r_[starts, len(order)]))
        seen[order[depth[order] <= nearest + SEEN_CELL]] = True
    return np.bincount(owners, seen, count) / np.maximum(np.bincount(owners, minlength=count), 1)


def surfaces(level: Level, picked: dict[int, tuple[np.ndarray, np.ndarray]], spacing: float = SEEN_SPACING) -> tuple[np.ndarray, np.ndarray]:
    """Points all over some copies, this far apart, and whose each one is. `picked`: for a
    model (by its number), which of its copies, and what to call each."""
    points, owners = [], []
    for mesh in level.meshes():
        if mesh.index in picked:
            which, names = picked[mesh.index]
            some = scattered(mesh.vertices[:, :3], mesh.solid, mesh.matrices[which], spacing)
            points.append(some.reshape(-1, 3))
            owners.append(np.repeat(names, some.shape[1]))
    return np.concatenate(points), np.concatenate(owners)


def by_model(meshes: np.ndarray, copies: np.ndarray, which: np.ndarray) -> dict[int, tuple[np.ndarray, np.ndarray]]:
    """Some of a list of copies (`meshes`: of which model each is, `copies`: which of its copies),
    by model: the copies, and where they are in the list."""
    at = np.flatnonzero(which)
    at = at[np.argsort(meshes[at], kind="stable")]
    models, starts = np.unique(meshes[at], return_index=True)
    return {int(m): (copies[some], some) for m, some in zip(models, np.split(at, starts[1:]))}


def lab_walls(level: Level, maybe: np.ndarray, meshes: np.ndarray, copies: np.ndarray, low: np.ndarray, high: np.ndarray,
              rooms: Rooms, names: list[str]) -> np.ndarray:
    """Which copies are what a lab above the ground is in: those that may be (`maybe`), are in
    one of its `rooms` and are seen from outside, among everything around it."""
    middle = (low + high) / 2
    labs = [rooms[[n == name for n in names]] for name in sorted(set(names))]
    around = [((low <= lab.bounds()[1] + WALLS) & (high >= lab.bounds()[0] - WALLS)).all(axis=1) for lab in labs]
    walls = np.zeros(len(low), dtype=bool)
    if not labs or not maybe.any():
        return walls
    points, owners = surfaces(level, by_model(meshes, copies, np.any(around, axis=0)))
    for lab, near in zip(labs, around):
        mine = near[owners]
        walls |= maybe & lab.contain(middle, WALLS) & (seen_from_outside(points[mine], owners[mine], len(low)) >= SEEN)
    return walls


def reached(level: Level, which: np.ndarray, meshes: np.ndarray, copies: np.ndarray, rooms: Rooms) -> np.ndarray:
    """Which of some copies (`which`) players get close to: at least REACHED of their surface
    is within WALLS of one of the `rooms`."""
    points, owners = surfaces(level, by_model(meshes, copies, which), REACH_SPACING)
    near = np.bincount(owners, rooms.contain(points, WALLS), len(which))
    return which & (near >= REACHED * np.bincount(owners, minlength=len(which)))


def write_underground(level: Level, data: dict, place: Place, out: str, map_id: str) -> None:
    """The rooms under the ground, with the game's own models."""
    rooms, names, indoors = underground_rooms(data["zones"], place)
    shown, water = Shown(level, SMALLEST_BURIED), Water()
    found = []
    for mesh in level.meshes():
        standing = shown.models.standing(mesh.low, mesh.high, mesh.matrices)
        lowest, highest = boxes(mesh.low, mesh.high, mesh.matrices)
        for _, color in mesh.water(level):
            for low, high in zip(lowest[standing], highest[standing]):
                if high[1] - low[1] < SHEET_CELL:
                    water.add(lit(color, LAMPLIGHT), *level_sheet(low, high, rooms))
        if len(mesh.solid):
            which = np.flatnonzero(standing & ((highest - lowest).max(axis=1) < REGION))
            found.append((np.full(len(which), mesh.index), which, lowest[which], highest[which]))
    meshes, copies, low, high = (np.concatenate(column) for column in zip(*found))
    _, kinds = np.unique([level.listed[i]["name"] for i in meshes], return_inverse=True)
    kept, kit = room_copies(kinds, low, high, rooms, names, indoors, place)
    kept &= ~lab_walls(level, kept & ~kit, meshes, copies, low, high, rooms[indoors], [n for n, i in zip(names, indoors) if i])
    kept &= kit | reached(level, kept & ~kit, meshes, copies, rooms)
    chosen = by_model(meshes, copies, kept)
    for mesh in level.meshes():
        if mesh.index in chosen:
            shown.add(mesh, mesh.matrices[chosen[mesh.index][0]], LAMPLIGHT)
    mesh3d.update_index(out, map_id, underground={
        "areas": areas(rooms, names),
        "objects": shown.models.pack(shown.layers, out, map_id, LOOK, "underground-"),
        "water": water.write(out, "underground-water"),
    })


def stand_models(level: Level, place: Place) -> tuple[Shown, Water, np.ndarray, np.ndarray]:
    """The models on the ground, the water, where the paintings show one of the models, and
    where the park's shows a tall one, with its branches, rather than the ground."""
    shown, water = Shown(level, SMALLEST_MODEL, FAR_MODEL), Water()
    covered, hidden = np.zeros(place.ground.shape, dtype=bool), np.zeros(place.ground.shape, dtype=bool)
    cell = (place.world["maxX"] - place.world["minX"]) / CM / len(place.ground)
    for mesh in level.meshes():
        matrices = mesh.matrices[shown.models.standing(mesh.low, mesh.high, mesh.matrices)]
        lowest, highest = boxes(mesh.low, mesh.high, matrices)
        for triangles, color in mesh.water(level):
            for m, low, high in zip(matrices, lowest, highest):
                if place.in_the_open(low, high):
                    light = SUNLIGHT if place.in_park(m[2, 3]) else CAVE_LIGHT
                    water.add(lit(color, light), mesh.vertices[:, :3] @ m[:, :3].T + m[:, 3], triangles)
        matrices = matrices[place.in_sight(lowest, highest)]
        triangles = mesh.solid
        if not len(matrices) or not len(triangles):
            continue
        in_park = place.in_park(matrices[:, 2, 3])
        for there, light in ((in_park, SUNLIGHT), (~in_park, CAVE_LIGHT)):
            shown.add(mesh, matrices[there], light)
        points = scattered(mesh.vertices[:, :3], triangles, matrices, cell)
        row, column = place.cells(points[..., 0], points[..., 2])
        covered[row, column] = True
        tall = (points[..., 1] > place.ground[row, column] + HIDES) & (in_park & (sizes(mesh.low, mesh.high, matrices) > HIDES_SIZE))[:, None]
        hidden[row[tall], column[tall]] = True
    return shown, water, covered, hidden


def uncovered(image: Image.Image, hidden: np.ndarray) -> Image.Image:
    """The paintings without the tall things in them: the ground they hide is made up from
    what's around them. `hidden`: the grid cells they're on."""
    # A bit wider, for their painted edges and the gaps between leaves.
    hidden = ndimage.binary_dilation(ndimage.binary_closing(hidden, iterations=3), iterations=3)
    small = np.asarray(image.resize(hidden.shape[::-1], Image.BOX)).astype(np.float32)
    small[hidden | (small[..., 3] < 250)] = np.nan
    ground = np.stack([mesh3d.bridge_gaps(small[..., band]) for band in range(3)], axis=-1)
    ground = Image.fromarray(np.round(ground).astype(np.uint8)).resize(image.size, Image.BICUBIC)
    share = Image.fromarray(hidden.astype(np.uint8) * 255).resize(image.size, Image.BILINEAR)
    out = Image.composite(ground, image.convert("RGB"), share)
    out.putalpha(image.getchannel("A"))
    return out


def under_models(image: Image.Image, covered: np.ndarray, cell: float) -> Image.Image:
    """The paintings as the ground close to the models: just their colours where the painted
    grass and stones are there for real now (the grid cells `covered`). `cell`: metres a pixel."""
    blur = ImageFilter.GaussianBlur(GROUND_BLUR / cell)
    flat = Image.merge("RGBa", [band.filter(blur) for band in image.convert("RGBa").split()]).convert("RGBA")
    # A bit wider, for their painted edges, and without a seam.
    share = ndimage.uniform_filter(ndimage.binary_dilation(covered).astype(np.float32), 3)
    return Image.composite(flat, image, Image.fromarray(np.round(share * 255).astype(np.uint8)).resize(image.size, Image.BILINEAR))


def faded_rim(image: Image.Image, width: int) -> Image.Image:
    """The picture fading out towards the edge of the map (`width` pixels), where 3D ground
    ends in a drop that would stretch what's painted there."""
    ramp = np.clip((np.minimum(np.arange(image.width), np.arange(image.width)[::-1]) / width), 0, 1)
    out = image.copy()
    out.putalpha(Image.fromarray(np.round(np.asarray(image.getchannel("A")) * np.minimum(ramp[:, None], ramp[None])).astype(np.uint8)))
    return out


def close_up(image: Image.Image) -> Image.Image:
    """Recover fine edges lost to enlargement and GPU filtering. Sharpen before
    tiling, so kernels see across tile boundaries and the coastline stays seamless."""
    sharp = image.convert("RGB").filter(ImageFilter.UnsharpMask(radius=0.9, percent=65, threshold=3))
    sharp.putalpha(image.getchannel("A"))
    return sharp


def write_3d(folder: str, data: dict, image: Image.Image, out: str, map_id: str) -> None:
    """The 3D view: the landscape, and the models on it. `image`: the composed paintings."""
    max_zoom = TILE_ZOOM + 4
    heights = terrain_grid(folder, data, mesh3d.DEM_TILE * 2 ** (max_zoom - TILE_ZOOM))
    terrain = mesh3d.write_terrain(heights, out, TILE_ZOOM, TILE_X, TILE_Y, max_zoom)
    mesh3d.update_index(out, map_id, terrain=terrain)
    square = world(data)
    span = (square["maxX"] - square["minX"]) / CM
    place = Place(heights, outside_paintings(image, heights.shape[0], span / heights.shape[0]), square, data["mapBounds"], data["abyssBounds"])
    write_area_biomes(data["zones"], place, out)
    level = Level(os.path.join(folder, "models"))
    shown, water, covered, hidden = stand_models(level, place)
    shown.models.write(shown.layers, out, map_id, LOOK)
    mesh3d.update_index(out, map_id, water=water.write(out, "water"))
    write_underground(level, data, place, out, map_id)
    cell = span / image.width
    ground = faded_rim(uncovered(image, hidden), round(RIM / cell))
    write_ground(under_models(ground, covered, cell), ground, heights, 0.0, span, out, map_id, TILE_ZOOM, TILE_X, TILE_Y, max_zoom, bare_zooms=2)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True, help="output folder of grounded2-extract (map.png, abyss.png, data.json)")
    ap.add_argument("--out", required=True, help="games/grounded-2")
    ap.add_argument("--upscaler", help="realesrgan-ncnn-vulkan.exe, for sharp edges in the park close up")
    args = ap.parse_args()

    with open(os.path.join(args.data, "data.json"), encoding="utf-8-sig") as f:
        data = json.load(f)
    square, painted = world(data), paintings(args.data, data, args.upscaler)
    expected = projection(square)
    with open(os.path.join(args.out, "game.json"), encoding="utf-8") as f:
        game = json.load(f)
    actual = game["maps"][0]["projection"]
    if any(actual.get(k) != v for k, v in expected.items()):
        sys.exit(f"game.json projection doesn't match the game's map bounds; expected:\n{json.dumps(expected, indent=2)}")

    map_id = game["maps"][0]["id"]
    image = compose(painted, square, CANVAS)
    detail = compose([(close_up(im), bounds) for im, bounds in painted], square, 2 * CANVAS)
    # Earlier exports contain just the two 2D paintings.
    if data.get("terrain"):
        write_3d(args.data, data, detail, args.out, map_id)
    zooms = write_tiles(image, args.out, TILE_ZOOM, TILE_X, TILE_Y, detail=detail)
    detail.close()
    write_tiles_meta(args.out, {"surface": zooms}, TILE_ZOOM, TILE_X, TILE_Y)
    preview = Image.new("RGB", image.size, game["maps"][0]["background"])
    preview.paste(image, mask=image.split()[3])
    preview.resize((2048, 2048), Image.LANCZOS).save(os.path.join(args.out, "preview.png"))
    print(f"tiles: zoom {zooms[0]}-{zooms[1]}")


if __name__ == "__main__":
    main()
