"""Tests for map biomes: python -I -m unittest discover -s tools/mapgen"""
import os
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import biomes  # noqa: E402


class Biomes(unittest.TestCase):
    def test_the_sea_is_banded_by_depth(self):
        heights = np.array([[30.0, 27.0, 20.0], [-40.0, -20.0, 25.0]])
        self.assertEqual(biomes.sea_bands(heights, 28.0).tolist(), [[1, 2, 3], [4, 3, 2]])

    def test_a_grid_is_resampled_to_the_nearest_samples(self):
        grid = np.arange(16).reshape(4, 4)
        self.assertEqual(biomes.resample(grid, 2).tolist(), [[5, 7], [13, 15]])

    def test_cells_have_their_middles(self):
        self.assertEqual(biomes.cell_middles(-10.0, 20.0, 4).tolist(), [-7.5, -2.5, 2.5, 7.5])

    def test_only_a_square_of_bytes_is_written(self):
        with tempfile.TemporaryDirectory() as out:
            biomes.write(out, np.array([[1, 2], [3, 4]], dtype=np.uint8))
            with open(os.path.join(out, "biomes.bin"), "rb") as f:
                self.assertEqual(f.read(), bytes([1, 2, 3, 4]))
            with self.assertRaises(ValueError):
                biomes.write(out, np.zeros((2, 3), dtype=np.uint8))


if __name__ == "__main__":
    unittest.main()
