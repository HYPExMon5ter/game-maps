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
import json
import os
import sys
from typing import NamedTuple

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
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
# How many times brighter than white a glow is when it has mostly turned white itself.
GLOW = 10.0
LOOK = {"gain": 1.0, "gamma": 1.0}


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


def stand_models(folder: str, place: Place) -> tuple[Models, list[np.ndarray], np.ndarray, np.ndarray, np.ndarray]:
    """The models on the ground, the textures their materials name, the ground with the water
    on it, where the paintings show one of them, and where the park's shows a tall one, with
    its branches, rather than the ground."""
    with open(os.path.join(folder, "meshes.json"), encoding="utf-8") as f:
        listed = json.load(f)
    copies = np.fromfile(os.path.join(folder, "instances.bin"), dtype=np.dtype([("mesh", "<i4"), ("matrix", "<f4", (4, 3))]))
    copies = copies[np.argsort(copies["mesh"], kind="stable")]
    ends = np.searchsorted(copies["mesh"], np.arange(len(listed["meshes"])), side="right")
    blob = np.memmap(os.path.join(folder, "meshes.bin"), dtype=np.uint8, mode="r")
    models = Models(SMALLEST_MODEL, TEXTURE_SIDE, FAR_MODEL)
    layers: list[np.ndarray] = []
    known: dict[str, int] = {}

    def picture(name: str, mode: str, side: int = 0) -> np.ndarray:
        with Image.open(os.path.join(folder, "textures", f"{name}.png")) as image:
            image = image.convert(mode)
            return np.asarray(image.resize((side, side), Image.BILINEAR) if side else image)

    def painted(m: dict, light) -> np.ndarray:
        texture = picture(m["texture"], "RGBA")
        # A mask is all in its colours: resized with its alpha they'd be weighed by it.
        return dyed(texture, m, picture(m["mask"], "RGB", len(texture)) if m["mask"] else None, light)

    def material(index: int, light) -> int:
        m = listed["materials"][index]
        if not m["texture"]:
            return models.material(-1, lit(m["color"], light), None, solid=not m["twoSided"])
        # Many only differ in how see-through they are.
        key = json.dumps([light, *(m[k] for k in ("texture", "color", "mask", "masked"))])
        if key not in known:
            known[key] = len(layers)
            layers.append(painted(m, light))
        return models.material(known[key], (1.0, 1.0, 1.0), CUT_OUT if m["kind"] == "masked" else None, (m["tiling"], m["tiling"], 0, 0), solid=not m["twoSided"])

    surface = place.ground.copy()
    covered, hidden = np.zeros(surface.shape, dtype=bool), np.zeros(surface.shape, dtype=bool)
    cell = (place.world["maxX"] - place.world["minX"]) / CM / len(surface)
    for index, mesh in enumerate(listed["meshes"]):
        matrices = map_matrices(copies["matrix"][ends[index - 1] if index else 0:ends[index]])
        vertices = np.frombuffer(blob, "<f4", mesh["vertices"] * 5, mesh["offset"]).reshape(-1, 5)
        low, high = vertices[:, :3].min(axis=0), vertices[:, :3].max(axis=0)
        matrices = matrices[models.standing(low, high, matrices)]
        lowest, highest = boxes(low, high, matrices)
        seen = place.in_sight(lowest, highest)
        matrices = matrices[seen]
        if not len(matrices):
            continue
        kinds = [listed["materials"][part["material"]]["kind"] if part["material"] >= 0 else "unseen" for part in mesh["parts"]]
        if "water" in kinds:
            # Level sheets: the paintings show the pond from above, so they lie on its water.
            top, left = place.cells(lowest[seen, 0], highest[seen, 2])
            bottom, right = place.cells(highest[seen, 0], lowest[seen, 2])
            for y0, x0, y1, x1, level in zip(top, left, bottom, right, highest[seen, 1]):
                sheet = np.s_[y0:y1 + 1, x0:x1 + 1]
                surface[sheet] = np.maximum(surface[sheet], level)
        parts, at = [], mesh["offset"] + mesh["vertices"] * 20
        for part, kind in zip(mesh["parts"], kinds):
            if kind in ("opaque", "masked"):
                parts.append((np.frombuffer(blob, "<u4", part["indices"], at).reshape(-1, 3), part["material"]))
            at += part["indices"] * 4
        if not parts:
            continue
        in_park = matrices[:, 2, 3] < place.abyss["minX"] / CM
        for there, light in ((in_park, SUNLIGHT), (~in_park, CAVE_LIGHT)):
            if there.any():
                models.add((index, light), matrices[there], lambda: (vertices[:, :3], vertices[:, 3:], [(t[:, ::-1], material(m, light)) for t, m in parts]))
        points = scattered(vertices[:, :3], np.concatenate([t for t, _ in parts]), matrices, cell)
        row, column = place.cells(points[..., 0], points[..., 2])
        covered[row, column] = True
        tall = (points[..., 1] > place.ground[row, column] + HIDES) & (in_park & (sizes(low, high, matrices) > HIDES_SIZE))[:, None]
        hidden[row[tall], column[tall]] = True
    return models, layers, surface, covered, hidden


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
    models, layers, surface, covered, hidden = stand_models(os.path.join(folder, "models"), place)
    models.write(layers, out, map_id, LOOK)
    cell = span / image.width
    ground = faded_rim(uncovered(image, hidden), round(RIM / cell))
    write_ground(under_models(ground, covered, cell), ground, surface, 0.0, span, out, map_id, TILE_ZOOM, TILE_X, TILE_Y, max_zoom, bare_zooms=2)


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
