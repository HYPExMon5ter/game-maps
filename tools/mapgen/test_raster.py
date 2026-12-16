"""Tests for reading coarse grids at a finer scale: python -I -m unittest discover -s tools/mapgen"""
import os
import sys
import unittest

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from raster import upscaled  # noqa: E402


class Upscaled(unittest.TestCase):
    def test_a_cells_value_sits_at_its_middle(self):
        row = np.tile(np.arange(8, dtype=np.float32), (8, 1))
        # From cell 2 on, four pixels a cell: the first one's middle is an eighth into it.
        across = upscaled(row, 2, 2, 4, 16, Image.BILINEAR)[0]
        np.testing.assert_allclose(across, 2 + (np.arange(16) + 0.5) / 4 - 0.5, atol=1e-4)

    def test_border_cells_repeat_past_the_grid(self):
        grid = np.arange(16, dtype=np.float32).reshape(4, 4)
        out = upscaled(grid, -8, -8, 4, 8)
        np.testing.assert_allclose(out, 0, atol=1e-4)
        np.testing.assert_allclose(upscaled(grid, 8, 8, 4, 8), 15, atol=1e-4)

    def test_blocks_match_at_their_seams(self):
        grid = np.random.default_rng(1).random((16, 16)).astype(np.float32)
        whole = upscaled(grid, 0, 0, 16, 128)
        for left, top in ((0, 0), (64, 0), (64, 64)):
            block = upscaled(grid, left / 8, top / 8, 8, 64)
            np.testing.assert_allclose(block, whole[top:top + 64, left:left + 64], atol=1e-4)


if __name__ == "__main__":
    unittest.main()
