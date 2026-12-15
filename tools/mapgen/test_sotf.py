"""Tests for the surface map: python -I -m unittest discover -s tools/mapgen"""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sotf  # noqa: E402


class Ocean(unittest.TestCase):
    def test_reaches_only_what_connects_to_the_open_sea(self):
        below, above = sotf.SEA_LEVEL - 5, sotf.SEA_LEVEL + 5
        h = np.full((9, 9), below, dtype=np.float32)
        h[2:7, 2:7] = above  # an island...
        h[4, 2] = below  # ...with an inlet...
        h[4, 4] = below  # ...and a dry hollow below sea level
        ocean = sotf.ocean_mask(h)
        self.assertTrue(ocean[0, 0])
        self.assertTrue(ocean[4, 2])
        self.assertFalse(ocean[4, 4])
        self.assertFalse(ocean[3, 3])


class Detail(unittest.TestCase):
    def test_grass_layers_add_inside_the_correct_patch(self):
        empty = {"layerIndices": [], "coverage": []}
        single = {"layerIndices": [1], "coverage": [1, 2, 3, 4]}
        both = {"layerIndices": [1, 5], "coverage": [1, 2, 0, 4, 7, 8, 9, 0]}
        database = {"m_PatchCount": 2, "m_PatchSamples": 2, "m_Patches": [empty, single, both, empty]}
        np.testing.assert_array_equal(sotf.grass_cover(database), [
            [0, 0, 1, 2], [0, 0, 3, 4], [8, 10, 0, 0], [9, 4, 0, 0],
        ])

    def test_contours_are_centred_and_do_not_cover_flat_plateaux(self):
        flat = np.full((5, 5), 100, np.float32)
        self.assertFalse(sotf.close_contours(flat, 2).any())
        plane = flat + np.arange(-2, 3)
        major = sotf.close_contours(plane, 2)
        minor = sotf.close_contours(plane + 25, 2)
        self.assertGreater(major[2, 2], minor[2, 2])
        self.assertGreater(major[2, 1], 0)
        np.testing.assert_array_equal(major, major[:, ::-1])

    def test_detail_stays_north_up_and_crosses_strip_boundaries(self):
        h = np.tile(np.linspace(90, 110, 65, dtype=np.float32), (65, 1))
        rgb = np.full((*h.shape, 3), 220, np.float32)
        rgb[:4] = 40
        mask = np.ones_like(h)
        detailed = np.asarray(sotf.draw_detail(rgb, h, mask, 1 - mask, 512))
        self.assertGreater(detailed[0, 0, 0], detailed[-1, 0, 0])
        self.assertLess(detailed[256, 255, 0], detailed[256, 245, 0])
        np.testing.assert_array_equal(detailed[255], detailed[256])
        water = np.asarray(sotf.draw_detail(rgb, h, 1 - mask, mask, 512))
        self.assertEqual(water[256, 255, 0], water[256, 245, 0])


class LayerColors(unittest.TestCase):
    def test_specific_layers_win_over_their_general_names(self):
        self.assertNotEqual(sotf.layer_color("GolfGrassA_Albedo"), sotf.layer_color("GrassAAlbedo"))
        self.assertNotEqual(sotf.layer_color("BedRockAlbedo"), sotf.layer_color("GrayRocksAAlbedo"))
        self.assertNotEqual(sotf.layer_color("SharpRocksAlbedo"), sotf.layer_color("GrayRocksAAlbedo"))

    def test_every_terrain_layer_has_a_color(self):
        names = ["SandAAlbedo", "DirtAAlbedo", "SandBAlbedo", "GrayRocksAAlbedo", "GrassAAlbedo", "MuddyPathAlbedo",
                 "RootsAlbedoDom", "RiverBedBAlbedo", "MossAAlbedo", "SharpRocksAlbedo", "GolfGrassA_Albedo", "BedRockAlbedo"]
        for name in names:
            self.assertNotEqual(sotf.layer_color(name), sotf.DEFAULT_LAYER_COLOR, name)


if __name__ == "__main__":
    unittest.main()
