"""Enlarges a game's own map painting with Real-ESRGAN.

It draws clean edges where a filter only leaves blurred pixels, but it also shifts colours
and smooths fine texture away. So only its edges are kept: the colours, and some of the
texture, come from the painting itself.

The program is the `realesrgan-ncnn-vulkan` build from
https://github.com/xinntao/Real-ESRGAN/releases (v0.2.5.0); it runs on the GPU.
"""
from __future__ import annotations

import math
import os
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image
from scipy import ndimage

MODEL = "realesrgan-x4plus"
SCALE = 4
# Pixels of the painting: the tiles it's enlarged in, and how far each looks past its edge,
# so that neighbours agree along it. Twice this size fills 11 GB of graphics memory.
TILE = 256
MARGIN = 32
# Colours follow the painting wherever they change over more than this (pixels of it).
COLOUR = 1.5
# How far around a pixel that looks: where `gaussian_filter` cuts its curve off.
BLUR = math.ceil(4 * COLOUR)
# How much of the result is redrawn; the rest is the painting, for its texture.
REDRAWN = 0.75


def blended(painting: np.ndarray, redrawn: np.ndarray) -> np.ndarray:
    """The redrawn edges in the painting's own colours. `painting`: enlarged to the same size."""
    painting, redrawn = painting.astype(np.float32), redrawn.astype(np.float32)
    reach = COLOUR * SCALE
    edges = redrawn + ndimage.gaussian_filter(painting - redrawn, (reach, reach, 0))
    return np.round(np.clip(painting + (edges - painting) * REDRAWN, 0, 255)).astype(np.uint8)


def run(program: str, folder: str, out: str) -> None:
    """Enlarges every picture in `folder`."""
    subprocess.run([program, "-i", folder, "-o", out, "-n", MODEL, "-s", str(SCALE), "-t", str(TILE + 2 * MARGIN)],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def enlarge(image: Image.Image, program: str, run=run) -> Image.Image:
    """`image` at SCALE times its size."""
    colours = image.convert("RGB")
    out = Image.new("RGB", (image.width * SCALE, image.height * SCALE))
    corners = [(x, y) for y in range(0, image.height, TILE) for x in range(0, image.width, TILE)]

    def around(x: int, y: int, margin: int) -> tuple[int, int, int, int]:
        """The tile at a corner and what's around it. Past the painting's own edge there's nothing to look at."""
        return max(x - margin, 0), max(y - margin, 0), min(x + TILE + margin, image.width), min(y + TILE + margin, image.height)

    with tempfile.TemporaryDirectory() as folder:
        before, after = os.path.join(folder, "in"), os.path.join(folder, "out")
        os.mkdir(before)
        os.mkdir(after)
        for x, y in corners:
            colours.crop(around(x, y, MARGIN)).save(os.path.join(before, f"{x}-{y}.png"))
        run(program, before, after)

        def finished(corner: tuple[int, int]) -> Image.Image:
            x, y = corner
            tile = colours.crop(around(x, y, MARGIN))
            size = (tile.width * SCALE, tile.height * SCALE)
            with Image.open(os.path.join(after, f"{x}-{y}.png")) as picture:
                redrawn = picture.convert("RGB")
            if redrawn.size != size:
                raise ValueError(f"expected a picture of {size} from {program}, got {redrawn.size}")
            # Out of graphics memory, it writes black pictures and reports success.
            if tile.getbbox() and not redrawn.getbbox():
                raise RuntimeError(f"{program} drew nothing: free some graphics memory, or make TILE smaller")
            # Only as much of the margin as the colours are taken from.
            left, top, right, bottom = around(x, y, BLUR)
            origin = around(x, y, MARGIN)
            part = tuple((edge - origin[i % 2]) * SCALE for i, edge in enumerate((left, top, right, bottom)))
            both = blended(np.asarray(tile.resize(size, Image.LANCZOS).crop(part)), np.asarray(redrawn.crop(part)))
            across, down = (x - left) * SCALE, (y - top) * SCALE
            # The last tiles have less than a whole one left in them.
            return Image.fromarray(both[down:down + min(TILE, image.height - y) * SCALE, across:across + min(TILE, image.width - x) * SCALE])

        with ThreadPoolExecutor(max_workers=min(os.cpu_count() or 4, 16)) as pool:
            for (x, y), inner in zip(corners, pool.map(finished, corners)):
                out.paste(inner, (x * SCALE, y * SCALE))
    if "A" in image.getbands():
        out.putalpha(image.getchannel("A").resize(out.size, Image.LANCZOS))
    return out
