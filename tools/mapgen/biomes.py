"""A map's biomes for the app: `biomes.bin`, a byte per cell of the map's projection square,
row 0 in the south, 0 where there's none. The app names them from `game.json`'s `biomes`
(by id), says which one is under the cursor and shows the way to the nearest of each
(`src/lib/biomes.ts`)."""
from __future__ import annotations

import os

import numpy as np

# Cells a side: about 4-6 m on the maps that have them.
SIDE = 1024

# By depth under the sea, as Stranded Deep's agent has them (`stranded_deep/terrain.rs`).
LAND, SHALLOWS, OPEN_SEA, DEEP_SEA = 1, 2, 3, 4
SEA_BANDS = [{"id": LAND, "name": "Land"}, {"id": SHALLOWS, "name": "Shallows"}, {"id": OPEN_SEA, "name": "Open sea"},
             {"id": DEEP_SEA, "name": "Deep sea"}]
SHALLOWS_DEPTH, OPEN_SEA_DEPTH = 6.0, 60.0


def cell_middles(lo: float, span: float, side: int = SIDE) -> np.ndarray:
    """Where the middle of each cell along a side is."""
    return lo + (np.arange(side) + 0.5) * span / side


def resample(grid: np.ndarray, side: int = SIDE) -> np.ndarray:
    """A square grid at `side` cells a side, each the sample nearest its middle."""
    n = grid.shape[0]
    pick = np.minimum(((np.arange(side) + 0.5) * n / side).astype(int), n - 1)
    return grid[np.ix_(pick, pick)]


def sea_bands(heights: np.ndarray, sea_level: float) -> np.ndarray:
    """Land, shallows, open sea and deep sea by how far under the sea the ground is."""
    depth = sea_level - heights
    return np.select([depth < 0, depth <= SHALLOWS_DEPTH, depth <= OPEN_SEA_DEPTH], [LAND, SHALLOWS, OPEN_SEA], DEEP_SEA).astype(np.uint8)


def write(out: str, grid: np.ndarray) -> None:
    """`biomes.bin` from a square grid of biome ids, row 0 in the south."""
    if grid.ndim != 2 or grid.shape[0] != grid.shape[1] or grid.dtype != np.uint8:
        raise ValueError("biomes are a square grid of bytes")
    with open(os.path.join(out, "biomes.bin"), "wb") as f:
        f.write(np.ascontiguousarray(grid).tobytes())
