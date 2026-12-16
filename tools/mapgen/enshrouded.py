"""Enshrouded map tiles, biomes and 3D terrain from the game's own map data.

`tools/mapgen/enshrouded-extract` reads the game's archive into a data folder (see its
`main.rs`). The game draws its map with a shader from a few textures, and this draws
ours from the same ones:

- the height of the whole world at 8 m (`base_height.png`, 16-bit, 1/16 m per step),
- the game's own relief shading at 1 m (`detail_<x>_<y>.png`, ten by ten tiles),
- the Shroud's zones (`fog_<x>_<y>.png`: G is the zone, 16 outside the world; R is how far
  inside a zone a texel is),
- where there's water (`water.png`, 8 m cells),
- the biome of each 8 m cell (`biome.png`, values of the game's `keen::Biome`).

Every texture covers the world square (0, 0) to (10240, 10240) metres in x and z. The
game's map textures have row 0 at the north (high z) edge, with their tiles numbered
from the south; the biome and water grids have row 0 at the south edge.

The map is coloured by height (hypsometric tint) and by region (a desert is sandy, a
forest green), shaded with the game's relief, with contour lines every 20 m (every 100 m
drawn stronger), so the large height differences read at every zoom. The Shroud is tinted
purple, water blue.

Biomes go to `biomes.bin` (a byte per 8 m cell, row 0 south, as generated worlds have
it) and `biomes.json` (smoothed outlines and a label spot per biome, in world metres).
Biome names come from the game's text: each biome takes the region name whose labelled
map markers stand in it most.

Usage:
    .venv/Scripts/python -I tools/mapgen/enshrouded.py --data <extract out dir> --out games/enshrouded
"""
from __future__ import annotations

import argparse
import collections
from concurrent.futures import ThreadPoolExecutor
import json
import os
import shutil
import sys

import contourpy
import numpy as np
from PIL import Image
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mesh3d  # noqa: E402
from icons import trim_icon, write_icon_index  # noqa: E402
from raster import upscaled  # noqa: E402
from tiles import write_tiles, write_tiles_meta  # noqa: E402

# The map's id in game.json, which the 3D index is keyed by.
MAP_ID = "embervale"
TILE_ZOOM, TILE_X, TILE_Y = 3, 3, 3
WORLD = 10240.0
# 0.625 m per pixel: the relief is 1 m, and shores, the Shroud's edge and contours are
# outlines, which stay sharp at any scale.
CANVAS = 16384
BLOCK = 2048  # pixels drawn at a time
# Rounds of `smooth_stairs`: enough for the 1 m steps of the relief at that scale.
STAIR_STEPS = 12
HEIGHT_STEP = 1 / 16
# Fog zone value for "outside the world".
OUTSIDE = 16
# Contour lines, metres.
CONTOUR, INDEX_CONTOUR = 20.0, 100.0
# The 1280 source samples span 10240 m. Use the next tile level to
# preserve the 8 m ridgelines that a 1024-pixel grid smooths over.
DEM_MAX_ZOOM = TILE_ZOOM + 3

# Hypsometric tint, height (m) to colour: valley greens, highland tans, rock, snow.
TINT = [
    (520, (74, 92, 70)),
    (620, (104, 128, 86)),
    (700, (142, 156, 102)),
    (780, (184, 178, 122)),
    (880, (196, 164, 112)),
    (1000, (170, 134, 98)),
    (1150, (150, 128, 116)),
    (1350, (178, 172, 170)),
    (1600, (226, 226, 230)),
    (2200, (250, 250, 252)),
]
TINT_BRIGHTNESS = 140.0  # of a middling height
OUTSIDE_COLOR = (30, 24, 40)
WATER_COLOR = (64, 118, 168)
SHROUD_COLOR = (110, 60, 150)

# Region names the game gives its biomes, as its English text has them. Which biome each
# one is comes from the markers labelled with it (see `biome_names`). With each, what the
# ground looks like there, mixed into the tint by height.
REGION_COLORS = {
    "Springlands": (126, 152, 84),
    "Revelwood": (92, 128, 78),
    "Nomad Highlands": (172, 152, 96),
    "Kindlewastes": (212, 176, 118),
    "Albaneve Summits": (222, 228, 236),
    "Veilwater Basin": (106, 148, 124),
    "Blackmire": (104, 108, 82),
    "Cinder's Cradle": (134, 96, 80),
}
REGION_SHARE = 0.55
REGION_SMOOTHING = 3.0  # cells the colour takes to change at a border
# Biome outlines: smoothing (cells) and the smallest piece worth an outline (cells).
BIOME_SMOOTHING = 1.5
MIN_BIOME_PIECE = 400


def projection() -> dict:
    return {
        "east": "x",
        "north": "z",
        "up": "y",
        "minEast": 0.0,
        "maxEast": WORLD,
        "minNorth": 0.0,
        "maxNorth": WORLD,
        "tileZoom": TILE_ZOOM,
        "tileX": TILE_X,
        "tileY": TILE_Y,
    }


def load_gray(path: str) -> np.ndarray:
    with Image.open(path) as im:
        return np.asarray(im)


def _load_mosaic(folder: str, prefix: str, count: int, channels: int | None = None) -> np.ndarray:
    """Loads `count x count` north-up tiles into a single mosaic using worker threads."""
    first = load_gray(os.path.join(folder, f"{prefix}_0_0.png"))
    if channels is not None:
        first = first[:, :, :channels]
    side = first.shape[0]
    out = np.empty((count * side, count * side) + first.shape[2:], dtype=first.dtype)
    out[(count - 1) * side : count * side, 0:side] = first

    def read_one(xy: tuple[int, int]) -> None:
        x, y = xy
        arr = load_gray(os.path.join(folder, f"{prefix}_{x}_{y}.png"))
        if channels is not None:
            arr = arr[:, :, :channels]
        row = (count - 1 - y) * side
        out[row : row + side, x * side : (x + 1) * side] = arr

    coords = [(x, y) for x in range(count) for y in range(count) if not (x == 0 and y == 0)]
    with ThreadPoolExecutor(max_workers=min(os.cpu_count() or 4, 16)) as pool:
        for _ in pool.map(read_one, coords):
            pass
    return out


def tile_mosaic(tiles: dict[tuple[int, int], np.ndarray], count: int) -> np.ndarray:
    """The game's map tiles on one image, north up: tile (x, y) counts y from the south,
    and each tile's row 0 is its north edge."""
    side = next(iter(tiles.values())).shape[0]
    out = np.zeros((count * side, count * side) + next(iter(tiles.values())).shape[2:], dtype=next(iter(tiles.values())).dtype)
    for (x, y), t in tiles.items():
        row = (count - 1 - y) * side
        out[row : row + side, x * side : (x + 1) * side] = t
    return out


def load(data: str) -> dict:
    """The map textures from an extract, as north-up arrays (row 0 at the high-z edge)."""
    with open(os.path.join(data, "world.json"), encoding="utf8") as f:
        world = json.load(f)
    count = world["mapTiles"][0]
    m = os.path.join(data, "map")
    relief = _load_mosaic(m, "detail", count)
    fog = _load_mosaic(m, "fog", count, channels=2)
    return {
        "world": world,
        "height": load_gray(os.path.join(m, "base_height.png")).astype(np.float32) * HEIGHT_STEP,
        "relief": relief,
        "fog": fog,
        "water": load_gray(os.path.join(m, "water.png"))[::-1] > 0,
        "biome": load_gray(os.path.join(m, "biome.png"))[::-1],
    }


def tint(height: np.ndarray) -> np.ndarray:
    """Colour by height, linear between the `TINT` stops."""
    stops = np.array([h for h, _ in TINT], dtype=np.float32)
    colors = np.array([c for _, c in TINT], dtype=np.float32)
    return np.stack([np.interp(height, stops, colors[:, i]).astype(np.float32) for i in range(3)], axis=-1)


def contour_alpha(height: np.ndarray, interval: float, width: float, slope: np.ndarray | None = None) -> np.ndarray:
    """Antialiased lines `width` pixels wide where `height` crosses a multiple of
    `interval`: the distance to the nearest level, over the slope, in pixels."""
    if slope is None:
        gy, gx = np.gradient(height)
        slope = np.hypot(gx, gy) + 1e-6
    level = height / interval
    distance = np.abs(level - np.round(level)) * interval / slope
    return np.clip(1.0 - distance / width, 0.0, 1.0) * (slope > 0.002)


def blend(base: np.ndarray, color, alpha: np.ndarray) -> np.ndarray:
    c = np.asarray(color, dtype=np.float32)
    a = np.asarray(alpha, dtype=np.float32)
    for ch in range(3):
        base[..., ch] += (c[ch] - base[..., ch]) * a
    return base


def region_ground(d: dict) -> np.ndarray:
    """The ground colour of each biome cell, north up, changing softly at borders. Cells of
    no named region take the nearest one's."""
    biome = d["biome"]
    names = biome_names(d["world"], biome[::-1], float(d["world"]["biomeMap"]["cell"]))
    known = np.isin(biome, list(names))
    if not known.any():
        return np.full((*biome.shape, 3), TINT_BRIGHTNESS, np.float32)
    nearest = ndimage.distance_transform_edt(~known, return_distances=False, return_indices=True)
    palette = np.zeros((256, 3), np.float32)
    for biome_id, name in names.items():
        palette[biome_id] = REGION_COLORS[name]
    return np.stack([ndimage.gaussian_filter(channel, REGION_SMOOTHING) for channel in np.moveaxis(palette[biome[tuple(nearest)]], -1, 0)], axis=-1)


def smooth_stairs(a: np.ndarray, steps: int = STAIR_STEPS) -> np.ndarray:
    """Straightens the pixel steps along edges without blurring across them: every line of
    equal value is pulled tight (mean curvature flow), so a stair turns into a slope and a
    straight edge stays as sharp as it was."""
    a = a.astype(np.float32, copy=True)
    for _ in range(steps):
        p = np.pad(a, 1, mode="edge")
        north, south, west, east = p[:-2, 1:-1], p[2:, 1:-1], p[1:-1, :-2], p[1:-1, 2:]
        dx, dy = (east - west) * 0.5, (south - north) * 0.5
        dxx, dyy = east + west - 2 * a, south + north - 2 * a
        dxy = (p[2:, 2:] + p[:-2, :-2] - p[2:, :-2] - p[:-2, 2:]) * 0.25
        a += 0.2 * (dxx * dy * dy - 2 * dx * dy * dxy + dyy * dx * dx) / (dx * dx + dy * dy + 1e-6)
    return a


def region_edge(amount: np.ndarray, threshold: float = 0.5) -> tuple[np.ndarray, np.ndarray]:
    """A region and its outline, from how much of each pixel's surroundings it fills: both 0
    to 1, with an edge one pixel soft at any scale."""
    gy, gx = np.gradient(amount)
    distance = (amount - threshold) / (np.hypot(gx, gy) + 1e-3)
    return np.clip(distance + 0.5, 0, 1), np.clip(2.0 - np.abs(distance), 0, 1)


def render_block(d: dict, size: int, left: int, top: int, px: int) -> np.ndarray:
    """`px` pixels square of the map image from (left, top), as float RGB."""
    def read(grid, resample=Image.BICUBIC):
        scale = grid.shape[0] / size
        return upscaled(grid, left * scale, top * scale, px * scale, px, resample)

    height = read(d["height"])
    img = tint(height)
    # Keeps the lighter-with-height steps and moves the hue towards the region's.
    brightness = img.mean(axis=2, keepdims=True) / TINT_BRIGHTNESS
    ground = np.stack([read(d["regions"][..., i], Image.BILINEAR) for i in range(3)], axis=-1)
    img += (ground * (0.45 + 0.55 * brightness) - img) * REGION_SHARE
    # The game's relief: 0.5 is flat; lighter faces the light.
    relief = smooth_stairs(read(d["relief"])) / 255.0
    img *= np.clip(1.0 + (relief - 0.5) * 2.2, 0.35, 1.45)[..., None]
    # Contours are pixels wide: the same on the ground whatever the picture's size.
    scale = max(1.0, size / 8192)
    gy, gx = np.gradient(height)
    slope = np.hypot(gx, gy) + 1e-6
    img = blend(img, (40, 34, 30), 0.22 * contour_alpha(height, CONTOUR, 0.9 * scale, slope))
    img = blend(img, (40, 34, 30), 0.45 * contour_alpha(height, INDEX_CONTOUR, 1.3 * scale, slope))
    # Water cells are 8 m: rounded off first, so shores aren't stairs.
    water, shore = region_edge(read(d["shores"]), 0.4)
    img = blend(img, WATER_COLOR, 0.82 * water)
    img = blend(img, (30, 62, 98), 0.45 * shore * (water > 0))
    zone = d["fog"][..., 1]
    inside = read(d["fog"][..., 0]) / 255.0
    shroud, rim = region_edge(smooth_stairs(read(d["shroud"])))
    img = blend(img, SHROUD_COLOR, 0.4 * shroud * np.clip(inside * 1.5, 0.45, 1.0))
    img = blend(img, (70, 30, 104), 0.4 * rim * (shroud > 0))
    img[read(zone, Image.NEAREST) == OUTSIDE] = OUTSIDE_COLOR
    return img


def render(d: dict, size: int = CANVAS) -> Image.Image:
    """The map image, north up, `size` pixels for the world square."""
    zone = d["fog"][..., 1]
    d = {
        **d,
        "regions": region_ground(d),
        "shores": ndimage.gaussian_filter(d["water"].astype(np.float32), 0.7),
        "shroud": ((zone > 0) & (zone < OUTSIDE)).astype(np.float32),
    }
    out = Image.new("RGB", (size, size))
    block = min(BLOCK, size)
    edge = STAIR_STEPS + 2  # pixels around a block that its filters look at
    corners = [(left, top) for top in range(0, size, block) for left in range(0, size, block)]

    def draw(corner):
        img = render_block(d, size, corner[0] - edge, corner[1] - edge, block + 2 * edge)
        return Image.fromarray(np.clip(img[edge:-edge, edge:-edge] + 0.5, 0, 255).astype(np.uint8))

    with ThreadPoolExecutor(max_workers=min(os.cpu_count() or 4, 8)) as pool:
        for corner, picture in zip(corners, pool.map(draw, corners)):
            out.paste(picture, corner)
    return out


def land_mask(d: dict) -> np.ndarray:
    """Cells of the biome grid (row 0 south) that are inside the world, not the void
    around it."""
    side = d["biome"].shape[0]
    zone = d["fog"][..., 1]
    step = zone.shape[0] // side
    outside = zone[step // 2 :: step, step // 2 :: step][:side, :side] == OUTSIDE
    return ~outside[::-1]


def biome_names(world: dict, biome: np.ndarray, cell: float) -> dict[int, str]:
    """Each biome's region name: the one most of the markers labelled with it stand in.
    `biome` has row 0 at the south edge."""
    votes: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    placements = world["placements"]
    for guid, marker in world["markerTemplates"].items():
        text = f"{marker.get('label') or ''} {marker.get('text') or ''}"
        for name in REGION_COLORS:
            if name not in text:
                continue
            for x, _, z in placements.get(guid, []):
                row, col = int(z // cell), int(x // cell)
                if 0 <= row < biome.shape[0] and 0 <= col < biome.shape[1]:
                    votes[name][int(biome[row, col])] += 1
    names: dict[int, str] = {}
    # Surest first, so a name that also turns up in another biome doesn't take it.
    ranked = sorted(((n, *v.most_common(1)[0]) for n, v in votes.items() if v), key=lambda t: -t[2])
    for name, biome_id, _ in ranked:
        if biome_id not in names and biome_id != 0:
            names[biome_id] = name
    return names


def biome_outlines(biome: np.ndarray, land: np.ndarray, cell: float) -> dict:
    """Smoothed outlines of each biome (world metres, east and north) with holes, and a
    label spot at the widest point of any kept piece. `biome` and `land` have row 0
    at the south edge."""
    out = {}
    for biome_id in sorted(int(b) for b in np.unique(biome[land]) if b != 0):
        mask = (biome == biome_id) & land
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
                east = (ring[:, 0] - 1 + 0.5) * cell
                north = (ring[:, 1] - 1 + 0.5) * cell
                rings.append([[round(float(e), 1), round(float(n_), 1)] for e, n_ in zip(east, north)])
            polygons.append(rings)
        distance = ndimage.distance_transform_edt(keep)
        row, col = np.unravel_index(int(np.argmax(distance)), distance.shape)
        out[biome_id] = {"polygons": polygons, "label": [round((col + 0.5) * cell, 1), round((row + 0.5) * cell, 1)]}
    return out


def write_biomes(d: dict, out: str) -> list[dict]:
    """`biomes.bin` and `biomes.json`; returns `game.json`'s `biomes` list."""
    world = d["world"]
    cell = float(world["biomeMap"]["cell"])
    biome = d["biome"][::-1]  # row 0 south
    land = land_mask(d)
    grid = np.where(land, biome, 0).astype(np.uint8)
    with open(os.path.join(out, "biomes.bin"), "wb") as f:
        f.write(grid.tobytes())
    names = biome_names(world, biome, cell)
    outlines = biome_outlines(biome, land, cell)
    missing = sorted(set(outlines) - set(names))
    if missing:
        raise SystemExit(f"no region name found for biomes {missing}: check REGION_COLORS against the game's text")
    with open(os.path.join(out, "biomes.json"), "w") as f:
        json.dump({"version": 1, "cell": cell, "biomes": {str(k): {"name": names[k], **v} for k, v in outlines.items()}}, f, separators=(",", ":"))
    return [{"id": k, "name": names[k]} for k in sorted(outlines)]


def ground_grid(height: np.ndarray, land: np.ndarray, water: np.ndarray) -> np.ndarray:
    """The lowest ground around each cell (it and its eight neighbours), in 16ths of a
    metre, row 0 south: where an exact teleport aims. The game lifts a player put up to 10 m
    under the ground onto it, and a fall of 14 m kills (both seen in the game), so a
    teleport aims below the ground, never above it. 0 where it can't land: water (the
    height is the bed, and the player would be lifted onto it, under the water) and the
    void. `height` and `water` are north up, `land` row 0 south."""
    h = ndimage.minimum_filter(height[::-1], size=3)
    wet = ndimage.binary_dilation(water[::-1], iterations=1)
    ok = land & ~wet
    return np.where(ok, np.clip(np.round(h / HEIGHT_STEP), 1, 65535), 0).astype("<u2")


def write_ground(d: dict, out: str) -> int:
    """`ground.bin` (see `ground_grid`); returns the cells with a height."""
    grid = ground_grid(d["height"], land_mask(d), d["water"])
    with open(os.path.join(out, "ground.bin"), "wb") as f:
        f.write(grid.tobytes())
    return int(np.count_nonzero(grid))


def shroud_grid(fog: np.ndarray, side: int) -> np.ndarray:
    """The Shroud's zone (1 to 10, 1 at its edges; 0 for none) of each cell of a `side` grid, row 0 south:
    the highest in the cell, so a cell the Shroud touches counts. `fog` is the north-up
    FogZone mosaic, its G channel the zone (16 outside the world). Whether a zone kills
    depends on the player's flame level, which the map doesn't know."""
    zone = fog[..., 1]
    step = zone.shape[0] // side
    # The zone channel misses the Shroud's edges, where only R (how deep inside) is set: a
    # player died to the deadly Shroud at such a spot. Those count as zone 1.
    zone = np.where(zone == OUTSIDE, 0, np.where((zone == 0) & (fog[..., 0] > 0), 1, zone))[: side * step, : side * step]
    cells = zone.reshape(side, step, side, step).max(axis=(1, 3))
    return cells[::-1].astype(np.uint8)


def write_shroud(d: dict, out: str) -> int:
    """`shroud.bin` (see `shroud_grid`), at the ground grid's 8 m; returns the Shroud's cells."""
    grid = shroud_grid(d["fog"], d["height"].shape[0])
    with open(os.path.join(out, "shroud.bin"), "wb") as f:
        f.write(grid.tobytes())
    return int(np.count_nonzero(grid))


def write_icons(data: str, out: str) -> None:
    src = os.path.join(data, "icons")
    dst = os.path.join(out, "icons", "game")
    if os.path.isdir(dst):
        shutil.rmtree(dst)
    os.makedirs(dst)
    for name in sorted(os.listdir(src)):
        if name.endswith(".png"):
            trim_icon(Image.open(os.path.join(src, name))).save(os.path.join(dst, name))
    write_icon_index(dst)


def write_terrain(d: dict, out: str) -> dict:
    heights = d["height"]  # row 0 north
    return mesh3d.write_terrain(heights, out, TILE_ZOOM, TILE_X, TILE_Y, DEM_MAX_ZOOM)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True, help="enshrouded-extract export folder")
    ap.add_argument("--out", required=True, help="games/enshrouded")
    ap.add_argument("--preview-only", action="store_true", help="write a 2048 px preview.png and stop")
    args = ap.parse_args()
    d = load(args.data)
    os.makedirs(args.out, exist_ok=True)
    if args.preview_only:
        render(d, 2048).save(os.path.join(args.out, "preview.png"))
        return
    img = render(d)
    zooms = write_tiles(img, args.out, TILE_ZOOM, TILE_X, TILE_Y)
    write_tiles_meta(args.out, {"surface": zooms}, TILE_ZOOM, TILE_X, TILE_Y)
    biomes = write_biomes(d, args.out)
    ground = write_ground(d, args.out)
    shroud = write_shroud(d, args.out)
    write_icons(args.data, args.out)
    terrain = write_terrain(d, args.out)
    mesh3d.update_index(args.out, MAP_ID, terrain=terrain)
    print(f"ground heights for {ground} cells, the Shroud in {shroud}")
    print(f"tiles z{zooms[0]}..{zooms[1]}, biomes {[b['name'] for b in biomes]}, terrain z{terrain['minNativeZoom']}..{terrain['maxNativeZoom']}")
    print("projection:", json.dumps(projection()))
    print("biomes:", json.dumps(biomes))


if __name__ == "__main__":
    main()
