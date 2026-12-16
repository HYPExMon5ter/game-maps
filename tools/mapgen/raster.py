"""Reading part of a coarse map grid at a finer scale, so a large map can be drawn in blocks."""
from __future__ import annotations

import math

import numpy as np
from PIL import Image


def upscaled(grid: np.ndarray, x: float, y: float, side: float, px: int, resample=Image.BICUBIC) -> np.ndarray:
    """The square of `grid` from (x, y), `side` cells wide, as `px` pixels of float32.

    Positions count cells from the grid's top left corner, so a cell's value sits at its
    middle. The square may reach past the grid, where the border cells repeat. Blocks cut
    side by side match at their seams: each is filtered with the cells around it."""
    pad = 4 + math.ceil(side / px * 4)  # what the widest filter reads beyond the square
    left, top = math.floor(x) - pad, math.floor(y) - pad
    span = math.ceil(side) + 2 * pad + 1
    rows = np.clip(np.arange(top, top + span), 0, grid.shape[0] - 1)
    columns = np.clip(np.arange(left, left + span), 0, grid.shape[1] - 1)
    cells = grid[rows[0]:rows[-1] + 1, columns[0]:columns[-1] + 1]
    cells = cells[np.ix_(rows - rows[0], columns - columns[0])].astype(np.float32)
    box = (x - left, y - top, x - left + side, y - top + side)
    return np.asarray(Image.fromarray(cells).resize((px, px), resample, box=box))
