"""Tests for the 3D view's models and ground: python -I -m unittest discover -s tools/mapgen"""
import json
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import models3d  # noqa: E402

STILL = np.eye(3, 4, dtype=np.float32)
SQUARE = np.float32([[0, 0, 0], [1, 0, 0], [1, 0, 2], [0, 0, 2], [9, 9, 9]])
FACES = np.uint32([[0, 1, 2], [0, 2, 3]])


class Collecting(unittest.TestCase):
    def setUp(self):
        self.models = models3d.Models(1.5)
        self.addCleanup(self.models.discard)

    def test_only_what_is_big_enough_where_it_stands_does(self):
        copies = np.stack([STILL, STILL * 0.5])
        self.assertEqual(self.models.standing(SQUARE[0], SQUARE[2], copies).tolist(), [True, False])

    def test_materials_that_look_the_same_are_one(self):
        first = self.models.material(3, (0.5, 0.25, 1.0), None)
        self.assertEqual(self.models.material(3, (0.5001, 0.25, 1.0, 1.0), 0), first)
        self.assertNotEqual(self.models.material(3, (0.5, 0.25, 1.0), None, solid=True), first)
        self.assertNotEqual(self.models.material(3, (0.5, 0.25, 1.0), 0.4), first)

    def test_a_model_is_read_once_and_keeps_only_its_own_vertices(self):
        reads = []

        def geometry():
            reads.append(1)
            return SQUARE, None, [(FACES, 0)]

        self.models.add("square", STILL[None], geometry)
        self.models.add("square", np.stack([STILL, STILL]), geometry)
        self.assertEqual(len(reads), 1)
        self.assertEqual(self.models._models["square"]["vertices"], 4)
        self.assertEqual(sum(len(c) for c in self.models._copies["square"]), 3)

    def test_a_model_with_nothing_to_show_is_left_out(self):
        self.models.add("nothing", STILL[None], lambda: (SQUARE, None, [(FACES[:0], 0)]))
        self.assertIsNone(self.models._models["nothing"])
        self.assertNotIn("nothing", self.models._copies)


class Pictures(unittest.TestCase):
    def test_the_gaps_of_a_cut_out_do_not_colour_it(self):
        leaf = np.zeros((4, 4, 4), np.uint8)
        leaf[:] = (255, 255, 255, 0)
        leaf[::2] = (40, 80, 20, 255)
        small = models3d.small_texture(leaf, 2)
        self.assertTrue((np.abs(small[..., :3].astype(int) - (40, 80, 20)) <= 1).all())
        self.assertTrue((np.abs(small[..., 3].astype(int) - 128) <= 1).all())

    def test_a_solid_texture_keeps_its_colour_whatever_its_alpha(self):
        shiny = np.full((4, 4, 4), (90, 60, 30, 1), np.uint8)
        self.assertEqual(models3d.small_texture(shiny, 2, cut=False)[0, 0].tolist(), [90, 60, 30, 255])


class Ground(unittest.TestCase):
    def test_a_cell_is_the_average_of_what_is_known_there(self):
        heights = np.float32([[1, 3, np.nan, np.nan], [np.nan, np.nan, np.nan, np.nan], [0, 0, 8, 8], [0, 0, 8, np.nan]])
        cells = models3d.cell_heights(heights, 2)
        self.assertEqual([cells[0, 0], cells[1, 0], cells[1, 1]], [2, 0, 8])
        self.assertTrue(np.isnan(cells[0, 1]))
        with self.assertRaises(ValueError):
            models3d.cell_heights(heights, 3)


class Package(unittest.TestCase):
    def test_the_packer_has_what_it_needs(self):
        self.assertTrue(os.path.exists(models3d.PACKER))
        with open(os.path.join(models3d.OVERLAY, "package.json"), encoding="utf-8") as f:
            package = json.load(f)
        self.assertIn("meshoptimizer", {**package.get("dependencies", {}), **package.get("devDependencies", {})})


if __name__ == "__main__":
    unittest.main()
