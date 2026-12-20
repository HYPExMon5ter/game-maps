"""MapLibre raster tile pyramids for a square map image placed on one Web Mercator tile.

The map image occupies XYZ tile (tile_x, tile_y) at zoom `tile_zoom`; tiles are written
in that absolute scheme, matching `projection` in each game's game.json.
"""
from __future__ import annotations

import functools
import io
import json
import math
import os
import shutil
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageChops, ImageFilter

TILE = 256
# The most a tile may differ from the one above it, of 255, and still be left out. WebP at the
# quality used here changes colours by about as much.
INVISIBLE = 4
# Base images can be far larger than PIL's decompression-bomb default.
Image.MAX_IMAGE_PIXELS = None
_WORKERS = min(os.cpu_count() or 4, 16)


@functools.cache
def _blank_rgba_webp(tile: int) -> bytes:
    buf = io.BytesIO()
    Image.new("RGBA", (tile, tile), (0, 0, 0, 0)).save(buf, "WEBP", quality=88, method=4)
    return buf.getvalue()


def resize(img: Image.Image, side: int) -> Image.Image:
    """Resamples a square image; transparency is premultiplied so edges don't darken."""
    if img.mode == "RGBA":
        return img.convert("RGBa").resize((side, side), Image.LANCZOS).convert("RGBA")
    return img.resize((side, side), Image.LANCZOS)


def match_tile_edges(level: Image.Image, side: int = TILE, first: int | None = None) -> None:
    """MapLibre clamps the texture at a tile's edge. At high magnification the
    two facing pixel centers can become a hard line. Give them their shared
    midpoint, including at four-way crossings. Work in premultiplied color.

    `first`: the first edge, in pixels from the picture's left and top, for a piece of a
    level with a margin around its tiles (default: the first tile's right and bottom)."""
    width, height = level.size
    first = side if first is None else max(first, 1)
    for x in range(first, width, side):
        edge = Image.blend(level.crop((x - 1, 0, x, height)), level.crop((x, 0, x + 1, height)), 0.5)
        level.paste(edge, (x - 1, 0))
        level.paste(edge, (x, 0))
    for y in range(first, height, side):
        edge = Image.blend(level.crop((0, y - 1, width, y)), level.crop((0, y, width, y + 1)), 0.5)
        level.paste(edge, (0, y - 1))
        level.paste(edge, (0, y))


def widened(img: Image.Image, pixels: int) -> Image.Image:
    """An RGBA picture whose gaps reach this much further on every side."""
    out = img.convert("RGBA")
    out.putalpha(out.getchannel("A").filter(ImageFilter.MinFilter(2 * pixels + 1)))
    return out


def adds_detail(tile: Image.Image, above: Image.Image) -> bool:
    """Whether a tile shows anything that its quarter of the tile above it, enlarged the way
    the app enlarges it, doesn't."""
    difference = ImageChops.difference(tile, above.resize(tile.size, Image.BILINEAR))
    return any(high > INVISIBLE for _, high in difference.getextrema())


def write_tiles(
    img: Image.Image, out_dir: str, tile_zoom: int, tile_x: int, tile_y: int, layer: str = "surface",
    *, detail: Image.Image | None = None, detail_zooms: int = 1, folder: str = "tiles", gap: int = 0, side: int = TILE,
) -> tuple[int, int]:
    """Write a pyramid for `<folder>/<layer>` (RGB or RGBA), optionally with a separate
    close-up at the same or double resolution, for the closest `detail_zooms`. Keep the
    lower zooms unchanged.

    Takes `img` over: a large map doesn't fit in memory twice, so its tile seams are matched
    in place. A close-up tile that shows no more than the one above it isn't written
    (`adds_detail`): the app enlarges that one, so open sea costs nothing to download.

    `gap` (pixels) keeps the gaps of an RGBA picture from closing further out, where they'd
    be smaller than that: from the second level on they reach this much further.

    `side` is a tile's, in pixels."""
    if detail is not None and (detail.mode != img.mode or detail.size not in (img.size, (img.width * 2, img.height * 2))):
        raise ValueError("detail must have the same mode and one or two times the dimensions of the overview")
    enhanced = detail is not None and detail.size == img.size
    size = detail.width if detail is not None else img.width
    max_zoom = int(math.log2(size // side))
    tiles_dir = os.path.join(out_dir, folder, layer)
    staging_dir = f"{tiles_dir}.staging"
    if os.path.isdir(staging_dir):
        shutil.rmtree(staging_dir)
    os.makedirs(staging_dir, exist_ok=True)
    is_rgba = img.mode == "RGBA"
    blank = _blank_rgba_webp(side) if is_rgba else None
    # Keep RGBA images premultiplied (RGBa) across pyramid reductions so each zoom level
    # doesn't pay an extra premultiply + unpremultiply pass over the full canvas.
    level = img.convert("RGBa") if is_rgba else img
    overview = level
    if detail is not None:
        level = detail.convert("RGBa") if is_rgba else detail.copy()

    def save_tile(tile: Image.Image, path: str, quality: int, above: Image.Image | None) -> None:
        if above is not None and not adds_detail(tile, above):
            return
        if blank is not None and tile.getextrema()[3][1] == 0:
            with open(path, "wb") as f:
                f.write(blank)
            return
        if is_rgba:
            tile = tile.convert("RGBA")
        tile.save(path, "WEBP", quality=quality, method=4)

    try:
        with ThreadPoolExecutor(max_workers=_WORKERS) as pool:
            for z in range(max_zoom, -1, -1):
                n = 2**z
                if level.width != n * side:
                    level = level.resize((n * side, n * side), Image.LANCZOS)
                # Below the close-up's own zooms the levels start from the untouched overview.
                source = overview if max_zoom - z + 1 == detail_zooms else level
                width = max(n // 2, 1) * side
                smaller = source if source.width == width else source.resize((width, width), Image.LANCZOS)
                if z == max_zoom:
                    match_tile_edges(level, side)  # only the closest level is ever enlarged
                shown = widened(level, gap).convert("RGBa") if gap and z < max_zoom else level
                abs_z = z + tile_zoom
                quality = 92 if enhanced and z == max_zoom else 88
                futures = []
                for x in range(n):
                    col = os.path.join(staging_dir, str(abs_z), str(tile_x * n + x))
                    os.makedirs(col, exist_ok=True)
                    for y in range(n):
                        tile = shown.crop((x * side, y * side, (x + 1) * side, (y + 1) * side))
                        path = os.path.join(col, f"{tile_y * n + y}.webp")
                        half = side // 2
                        above = smaller.crop((x * half, y * half, (x + 1) * half, (y + 1) * half)) if z == max_zoom and z > 0 else None
                        futures.append(pool.submit(save_tile, tile, path, quality, above))
                    # Tiles are cut faster than they are compressed: don't hold them all.
                    while len(futures) > 4096:
                        futures.pop(0).result()
                for fut in futures:
                    fut.result()
                level = smaller
        if os.path.isdir(tiles_dir):
            shutil.rmtree(tiles_dir)
        os.replace(staging_dir, tiles_dir)
    except BaseException:
        if os.path.isdir(staging_dir):
            shutil.rmtree(staging_dir, ignore_errors=True)
        raise
    return tile_zoom, max_zoom + tile_zoom


def write_tiles_meta(out_dir: str, layers: dict[str, tuple[int, int]], tile_zoom: int, tile_x: int, tile_y: int) -> None:
    """Records each layer's native zoom range next to the tiles (`tiles/tiles.json`)."""
    meta = {
        layer: {"tileSize": TILE, "minNativeZoom": lo, "maxNativeZoom": hi, "tileZoom": tile_zoom, "tileX": tile_x, "tileY": tile_y}
        for layer, (lo, hi) in layers.items()
    }
    with open(os.path.join(out_dir, "tiles", "tiles.json"), "w") as f:
        json.dump(meta, f, indent=2)
