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
    .venv/Scripts/python -I tools/mapgen/grounded2.py --data <extract out dir> --out games/grounded-2
"""
from __future__ import annotations

import argparse
import json
import os
import sys

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mesh3d  # noqa: E402
from tiles import write_tiles, write_tiles_meta  # noqa: E402

TILE_ZOOM, TILE_X, TILE_Y = 3, 3, 3
CM = 100.0
# The overview fits the park. At twice the resolution the smaller Abyss gets 3,798
# pixels across, close to the original painting's 4,096.
CANVAS = 8192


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


def compose(paintings: list[tuple[Image.Image, dict]], size: int) -> Image.Image:
    """All paintings on one transparent canvas, turned north-up."""
    square = union([b for _, b in paintings])
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    for image, bounds in paintings:
        left, top, width, height = placement(square, bounds, size)
        canvas.alpha_composite(image.convert("RGBA").resize((width, height), Image.LANCZOS), (left, top))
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
    world = union(bounds)
    cell = (world["maxX"] - world["minX"]) / CM / size
    centers = (np.arange(size) + 0.5) * cell
    north = world["maxX"] / CM - centers
    east = world["minY"] / CM + centers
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


def close_up(image: Image.Image) -> Image.Image:
    """Recover fine edges lost to enlargement and GPU filtering. Sharpen before
    tiling, so kernels see across tile boundaries and the coastline stays seamless."""
    sharp = image.convert("RGB").filter(ImageFilter.UnsharpMask(radius=0.9, percent=65, threshold=3))
    sharp.putalpha(image.getchannel("A"))
    return sharp


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True, help="output folder of grounded2-extract (map.png, abyss.png, data.json)")
    ap.add_argument("--out", required=True, help="games/grounded-2")
    args = ap.parse_args()

    with open(os.path.join(args.data, "data.json"), encoding="utf-8-sig") as f:
        data = json.load(f)
    paintings = [
        (Image.open(os.path.join(args.data, "map.png")), data["mapBounds"]),
        (Image.open(os.path.join(args.data, "abyss.png")), data["abyssBounds"]),
    ]
    expected = projection(union([b for _, b in paintings]))
    with open(os.path.join(args.out, "game.json"), encoding="utf-8") as f:
        game = json.load(f)
    actual = game["maps"][0]["projection"]
    if any(actual.get(k) != v for k, v in expected.items()):
        sys.exit(f"game.json projection doesn't match the game's map bounds; expected:\n{json.dumps(expected, indent=2)}")

    # Earlier exports contain just the two 2D paintings.
    if data.get("terrain"):
        heights = terrain_grid(args.data, data, 4096)
        terrain = mesh3d.write_terrain(heights, args.out, TILE_ZOOM, TILE_X, TILE_Y, TILE_ZOOM + 4)
        mesh3d.update_index(args.out, game["maps"][0]["id"], terrain=terrain)
    image = compose(paintings, CANVAS)
    detail = compose([(close_up(im), bounds) for im, bounds in paintings], 2 * CANVAS)
    zooms = write_tiles(image, args.out, TILE_ZOOM, TILE_X, TILE_Y, detail=detail)
    detail.close()
    write_tiles_meta(args.out, {"surface": zooms}, TILE_ZOOM, TILE_X, TILE_Y)
    preview = Image.new("RGB", image.size, game["maps"][0]["background"])
    preview.paste(image, mask=image.split()[3])
    preview.resize((2048, 2048), Image.LANCZOS).save(os.path.join(args.out, "preview.png"))
    print(f"tiles: zoom {zooms[0]}-{zooms[1]}")


if __name__ == "__main__":
    main()
