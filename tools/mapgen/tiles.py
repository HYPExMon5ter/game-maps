"""MapLibre raster tile pyramids for a square map image placed on one Web Mercator tile.

The map image occupies XYZ tile (tile_x, tile_y) at zoom `tile_zoom`; tiles are written
in that absolute scheme, matching `projection` in each game's game.json.
"""
from __future__ import annotations

import io
import json
import math
import os
import shutil
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageFilter

TILE = 256
# Base images can be far larger than PIL's decompression-bomb default.
Image.MAX_IMAGE_PIXELS = None
_WORKERS = min(os.cpu_count() or 4, 16)
_BLANK_RGBA_WEBP: bytes | None = None


def _blank_rgba_webp() -> bytes:
    global _BLANK_RGBA_WEBP
    if _BLANK_RGBA_WEBP is None:
        buf = io.BytesIO()
        Image.new("RGBA", (TILE, TILE), (0, 0, 0, 0)).save(buf, "WEBP", quality=88, method=4)
        _BLANK_RGBA_WEBP = buf.getvalue()
    return _BLANK_RGBA_WEBP


def resize(img: Image.Image, side: int) -> Image.Image:
    """Resamples a square image; transparency is premultiplied so edges don't darken."""
    if img.mode == "RGBA":
        return img.convert("RGBa").resize((side, side), Image.LANCZOS).convert("RGBA")
    return img.resize((side, side), Image.LANCZOS)


def match_tile_edges(level: Image.Image) -> None:
    """MapLibre clamps the texture at a tile's edge. At high magnification the
    two facing pixel centers can become a hard line. Give them their shared
    midpoint, including at four-way crossings. Work in premultiplied color."""
    width, height = level.size
    for x in range(TILE, width, TILE):
        edge = Image.blend(level.crop((x - 1, 0, x, height)), level.crop((x, 0, x + 1, height)), 0.5)
        level.paste(edge, (x - 1, 0))
        level.paste(edge, (x, 0))
    for y in range(TILE, height, TILE):
        edge = Image.blend(level.crop((0, y - 1, width, y)), level.crop((0, y, width, y + 1)), 0.5)
        level.paste(edge, (0, y - 1))
        level.paste(edge, (0, y))


def enhance_relief(img: Image.Image) -> Image.Image:
    """Bring out shaded slopes and fine outlines in an opaque surface painting.
    Process the whole image before splitting it so no filter stops at a tile edge."""
    if img.mode != "RGB":
        raise ValueError("relief requires an opaque surface image")
    slopes = img.filter(ImageFilter.UnsharpMask(radius=7, percent=24, threshold=3))
    return slopes.filter(ImageFilter.UnsharpMask(radius=1.1, percent=36, threshold=3))


def write_tiles(
    img: Image.Image, out_dir: str, tile_zoom: int, tile_x: int, tile_y: int, layer: str = "surface",
    *, detail: Image.Image | None = None, relief: bool = False,
) -> tuple[int, int]:
    """Write a pyramid for `tiles/<layer>` (RGB or RGBA), optionally with a separate
    close-up at the same or double resolution. Keep the lower zooms unchanged."""
    if detail is not None and relief:
        raise ValueError("provide the close-up or enhance the native image, not both")
    if detail is not None and (detail.mode != img.mode or detail.size not in (img.size, (img.width * 2, img.height * 2))):
        raise ValueError("detail must have the same mode and one or two times the dimensions of the overview")
    enhanced = relief or (detail is not None and detail.size == img.size)
    size = detail.width if detail is not None else img.width
    max_zoom = int(math.log2(size // TILE))
    tiles_dir = os.path.join(out_dir, "tiles", layer)
    staging_dir = f"{tiles_dir}.staging"
    if os.path.isdir(staging_dir):
        shutil.rmtree(staging_dir)
    os.makedirs(staging_dir, exist_ok=True)
    is_rgba = img.mode == "RGBA"
    blank = _blank_rgba_webp() if is_rgba else None
    # Keep RGBA images premultiplied (RGBa) across pyramid reductions so each zoom level
    # doesn't pay an extra premultiply + unpremultiply pass over the full canvas.
    level = img.convert("RGBa") if is_rgba else img
    if detail is not None:
        level = detail.convert("RGBa") if is_rgba else detail.copy()
    elif relief:
        level = enhance_relief(img)
    if detail is not None or relief:
        match_tile_edges(level)

    def save_tile(tile: Image.Image, path: str, quality: int) -> None:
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
                if (detail is not None or relief) and z == max_zoom - 1:
                    level = img.convert("RGBa") if is_rgba else img
                if level.width != n * TILE:
                    level = level.resize((n * TILE, n * TILE), Image.LANCZOS)
                abs_z = z + tile_zoom
                quality = 92 if enhanced and z == max_zoom else 88
                futures = []
                for x in range(n):
                    col = os.path.join(staging_dir, str(abs_z), str(tile_x * n + x))
                    os.makedirs(col, exist_ok=True)
                    for y in range(n):
                        tile = level.crop((x * TILE, y * TILE, (x + 1) * TILE, (y + 1) * TILE))
                        futures.append(pool.submit(save_tile, tile, os.path.join(col, f"{tile_y * n + y}.webp"), quality))
                for fut in futures:
                    fut.result()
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
