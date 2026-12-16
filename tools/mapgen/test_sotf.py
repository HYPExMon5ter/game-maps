"""Tests for the surface map: python -I -m unittest discover -s tools/mapgen"""
import os
import struct
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sotf  # noqa: E402
import sotf_scene  # noqa: E402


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


class Ground(unittest.TestCase):
    def test_grass_layers_add_inside_the_correct_patch(self):
        empty = {"layerIndices": [], "coverage": []}
        single = {"layerIndices": [1], "coverage": [1, 2, 3, 4]}
        both = {"layerIndices": [1, 5], "coverage": [1, 2, 0, 4, 7, 8, 9, 0]}
        database = {"m_PatchCount": 2, "m_PatchSamples": 2, "m_Patches": [empty, single, both, empty]}
        np.testing.assert_array_equal(sotf.grass_cover(database), [
            [0, 0, 1, 2], [0, 0, 3, 4], [8, 10, 0, 0], [9, 4, 0, 0],
        ])

    def test_grass_never_grows_over_a_trail(self):
        trails = np.zeros((4, 4), np.uint8)
        trails[:, 1] = 255
        grown = sotf.meadow_weight(np.full((4, 4), 20, np.float32), trails)
        self.assertEqual(grown[:, 1].max(), 0)
        self.assertGreater(grown[:, 0].min(), 100)

    def test_weights_are_packed_four_to_a_picture(self):
        weights = [np.full((2, 2), i, np.uint8) for i in range(1, 6)]
        packed = sotf.pack_weights(weights)
        self.assertEqual(packed.shape, (2, 2, 2, 4))
        self.assertEqual(packed[:, 0, 0].tolist(), [[1, 2, 3, 4], [5, 0, 0, 0]])

    def test_contours_are_centred_and_do_not_cover_flat_plateaux(self):
        flat = np.full((5, 5), 100, np.float32)
        self.assertFalse(sotf.contour_shade(flat, 0.5).any())
        plane = flat + np.arange(-2, 3)
        major = sotf.contour_shade(plane, 0.5)
        minor = sotf.contour_shade(plane + 25, 0.5)
        self.assertGreater(major[2, 2], minor[2, 2])
        np.testing.assert_array_equal(major, major[:, ::-1])

    def test_a_grid_is_read_north_up_with_heights_on_the_corners(self):
        values = np.tile(np.arange(5, dtype=np.float32)[:, None], (1, 5))  # rises to the north
        whole = sotf.Grid(values, samples_at_corners=True).block(0, 0, sotf.SPAN, 4)
        np.testing.assert_allclose(whole[:, 0], [3.5, 2.5, 1.5, 0.5], atol=0.2)
        half = sotf.Grid(values, samples_at_corners=True).block(0, sotf.SPAN / 2, sotf.SPAN / 2, 2)
        np.testing.assert_allclose(half[:, 0], whole[2:, 0], atol=0.2)


class Paint(unittest.TestCase):
    def paint(self, **changes):
        side = (8, 8)
        ground = np.full(side, 60.0, np.float32)
        block = {
            "rgb": np.full((*side, 3), 80, np.uint8), "height": ground, "shade": np.full((*side, 2), 255, np.uint8),
            "water": np.full(side, np.nan, np.float32), "ground": ground, "ocean": np.zeros(side, np.float32),
            "trails": np.zeros(side, np.float32), "inshore": np.ones(side, np.float32), "metres": 0.25,
        }
        return sotf.paint(**{**block, **changes})[4, 4]

    def test_a_trail_shows_through_the_trees_over_it(self):
        crowns, trail = np.full((8, 8), 80.0, np.float32), np.ones((8, 8), np.float32)
        hidden = self.paint(height=crowns)
        self.assertGreater(self.paint(height=crowns, trails=trail)[0], hidden[0] + 30)

    def test_shade_darkens_and_height_brings_snow(self):
        self.assertLess(self.paint(shade=np.zeros((8, 8, 2), np.uint8)).sum(), self.paint().sum())
        peak = np.full((8, 8), 600.0, np.float32)
        self.assertGreater(self.paint(height=peak, ground=peak).min(), 180)

    def test_water_covers_only_what_lies_below_it(self):
        river = np.full((8, 8), 63.0, np.float32)
        blue = self.paint(water=river)
        self.assertGreater(blue[2], blue[0] + 40)
        np.testing.assert_array_equal(self.paint(water=river, height=river + 5, ground=river + 5), self.paint(height=river + 5, ground=river + 5))

    def test_the_sea_ends_in_the_background_color(self):
        bed = np.full((8, 8), -30.0, np.float32)
        edge = self.paint(height=bed, ground=bed, ocean=np.ones((8, 8), np.float32), inshore=np.zeros((8, 8), np.float32))
        np.testing.assert_allclose(edge, sotf.DEEP_WATER, atol=1)


def group(kinds, positions, extra=True) -> bytes:
    n = len(kinds)
    out = struct.pack("<i", n) + b"".join(struct.pack("<4i", 12, *[int(v * 4000) for v in p]) for p in positions)
    out += struct.pack(f"<i{n}i2i", n, *kinds, 0, 1)
    out += struct.pack("<i", n) + b"".join(struct.pack("<3f", *p) for p in positions)
    out += struct.pack("<i", n) + struct.pack("<4f", 0, 0, 0, 1) * n
    out += struct.pack("<i", n) + struct.pack("<3f", 2, 2, 2) * n
    return out + (struct.pack(f"<i{n}i", n, *range(n)) if extra else b"")


class Placements(unittest.TestCase):
    def raw(self, *groups) -> bytes:
        table = struct.pack("<i", 2) + struct.pack("<iq", 0, 111) + struct.pack("<iq", 0, 222)
        return bytes(60) + table + bytes(48) + b"".join(groups) + bytes(80)

    def test_reads_every_group_with_and_without_its_last_list(self):
        placed = sotf_scene.read_placements(self.raw(
            group([0, 1], [(1, 2, 3), (4, 5, 6)]), group([1], [(7, 8, 9)], extra=False), group([0], [(10, 11, 12)]),
        ))
        self.assertEqual(placed.kinds, [111, 222])
        self.assertEqual(placed.kind.tolist(), [0, 1, 1, 0])
        self.assertEqual(placed.matrix[:, :, 3].tolist(), [[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12]])
        np.testing.assert_allclose(placed.matrix[0, :, :3], np.eye(3) * 2)

    def test_a_changed_format_stops_the_run(self):
        with self.assertRaises(SystemExit):
            sotf_scene.read_placements(self.raw())
        with self.assertRaises(SystemExit):
            sotf_scene.read_placements(self.raw(group([5], [(1, 2, 3)])))

    def test_rotation_turns_east_to_south_about_the_up_axis(self):
        half = np.sqrt(0.5)
        m = sotf_scene.rotation_matrices(np.array([[0, half, 0, half]]))[0]
        np.testing.assert_allclose(m @ [1, 0, 0], [0, 0, -1], atol=1e-6)


class Leaves(unittest.TestCase):
    def test_gaps_take_the_leaf_color_and_sparse_leaves_stay_visible(self):
        rgba = np.zeros((8, 8, 4), np.uint8)
        rgba[..., :3] = 255  # white behind the gaps
        rgba[:2, :4] = 40, 80, 20, 255
        out, cutoff = sotf_scene.leaf_texture(rgba)
        self.assertEqual(out[7, 7, :3].tolist(), [40, 80, 20])
        self.assertLess(cutoff, 8 / 64)
        self.assertEqual(sotf_scene.leaf_texture(np.full((4, 4, 4), 255, np.uint8))[1], sotf_scene.LEAF_CUTOFF)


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
