"""Tests for the water in caves (cave_water.py)."""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cave_water  # noqa: E402
from cave_water import NONE  # noqa: E402


def normals(p, f):
    a, b, c = p[f[:, 0]], p[f[:, 1]], p[f[:, 2]]
    n = np.cross(b - a, c - a)
    return n / np.linalg.norm(n, axis=1, keepdims=True)


class Pieces(unittest.TestCase):
    def test_small_pieces_are_left_out(self):
        floors = np.full((1, 12, 12), NONE, np.int16)
        floors[0, :8, :8] = 0  # 64 cells
        floors[0, 10:, 10:] = 0  # 4 cells: a rock top
        keep = cave_water.pieces(floors, np.zeros(floors.shape, bool), [])
        self.assertTrue(keep[0, :8, :8].all())
        self.assertFalse(keep[0, 10:, 10:].any())

    def test_a_rope_joins_a_small_ledge_to_the_cave(self):
        floors = np.full((1, 12, 12), NONE, np.int16)
        floors[0, :8, :8] = 0
        floors[0, 10:, 10:] = 200  # a ledge 20 m up
        ledge, bottom = (0 * 12 + 11) * 12 + 11, 0
        keep = cave_water.pieces(floors, np.zeros(floors.shape, bool), [(bottom, ledge)])
        self.assertTrue(keep[0, 10:, 10:].all())

    def test_floors_too_far_apart_to_step_are_separate_pieces(self):
        floors = np.full((1, 4, 30), NONE, np.int16)
        floors[0, :, :20] = 0  # 80 cells
        floors[0, :, 20:25] = 30  # 20 cells, 3 m up: not a step anyone walks
        keep = cave_water.pieces(floors, np.zeros(floors.shape, bool), [])
        self.assertTrue(keep[0, :, :20].all())
        self.assertFalse(keep[0, :, 20:25].any())


class Water(unittest.TestCase):
    def test_wet_cells_at_the_water_level(self):
        level = np.full((4, 4), np.nan, np.float32)
        level[1:3, 1:3] = 5.0
        wet = np.zeros((4, 4), bool)
        wet[1:3, 1:3] = True
        wet[0, 0] = True  # no level known: left out
        p, f = cave_water.water(level, wet, 10.0, 20.0, 1.0)
        self.assertEqual(len(f), 8)
        np.testing.assert_allclose(p[:, 1], 5.0, atol=0.01)
        self.assertTrue((normals(p, f)[:, 1] > 0.9).all())
        self.assertGreaterEqual(p[:, 0].min(), 11.0 - 1e-3)
        self.assertGreaterEqual(p[:, 2].min(), 21.0 - 1e-3)

    def test_no_water(self):
        p, f = cave_water.water(np.full((3, 3), np.nan, np.float32), np.zeros((3, 3), bool), 0.0, 0.0, 1.0)
        self.assertEqual(len(f), 0)


if __name__ == "__main__":
    unittest.main()
