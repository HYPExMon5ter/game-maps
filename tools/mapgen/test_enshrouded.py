"""Tests for the Enshrouded map: python -I -m unittest discover -s tools/mapgen"""
import json
import os
import sys
import unittest
import unittest.mock

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import enshrouded  # noqa: E402


class Mosaic(unittest.TestCase):
    def test_tiles_are_numbered_from_the_south(self):
        tiles = {(x, y): np.full((2, 2), 10 * x + y, dtype=np.uint8) for x in range(2) for y in range(2)}
        m = enshrouded.tile_mosaic(tiles, 2)
        # North up: the top row of tiles is y = 1.
        self.assertEqual(m[0, 0], 1)
        self.assertEqual(m[0, 3], 11)
        self.assertEqual(m[3, 0], 0)
        self.assertEqual(m[3, 3], 10)

    def test_a_tile_keeps_its_own_rows(self):
        t = np.array([[1, 1], [2, 2]], dtype=np.uint8)
        m = enshrouded.tile_mosaic({(0, 0): t}, 1)
        self.assertEqual(m[0, 0], 1)


class Elevation(unittest.TestCase):
    def test_tint_follows_height(self):
        low, high = enshrouded.tint(np.array([600.0, 1700.0]))
        self.assertGreater(high.sum(), low.sum())
        self.assertEqual(enshrouded.tint(np.array([0.0]))[0].tolist(), list(map(float, enshrouded.TINT[0][1])))

    def test_contour_lines_sit_on_their_levels(self):
        # A slope rising 1 m per pixel from 0 to 63: lines at 0, 20, 40, 60.
        h = np.tile(np.arange(64, dtype=np.float32), (8, 1))
        a = enshrouded.contour_alpha(h, 20.0, 0.9)
        self.assertGreater(a[4, 20], 0.9)
        self.assertGreater(a[4, 40], 0.9)
        self.assertEqual(a[4, 30], 0.0)

    def test_flat_ground_has_no_lines(self):
        a = enshrouded.contour_alpha(np.full((8, 8), 40.0, dtype=np.float32), 20.0, 0.9)
        self.assertEqual(a.max(), 0.0)


class Edges(unittest.TestCase):
    def test_a_stair_becomes_a_slope_and_a_straight_edge_stays(self):
        rows, columns = np.mgrid[0:40, 0:40]
        stair = (columns > rows // 4 * 4).astype(np.float32) * 100
        before, after = (np.abs(a - enshrouded.smooth_stairs(a)).max() for a in (stair, enshrouded.smooth_stairs(stair)))
        self.assertGreater(before, after)
        straight = (columns > 20).astype(np.float32) * 100
        np.testing.assert_allclose(enshrouded.smooth_stairs(straight), straight, atol=1e-3)

    def test_a_region_has_a_one_pixel_edge_at_any_scale(self):
        for width in (4.0, 40.0):
            ramp = np.clip((np.arange(80, dtype=np.float32) - 40) / width + 0.5, 0, 1)
            inside, outline = enshrouded.region_edge(np.tile(ramp, (4, 1)))
            self.assertLessEqual(int(((inside[2] > 0.05) & (inside[2] < 0.95)).sum()), 2)
            self.assertEqual(int(np.argmax(outline[2])) in range(38, 43), True)

    def test_blocks_draw_the_same_map_as_one_piece(self):
        rng = np.random.default_rng(3)
        d = {
            "height": (rng.random((16, 16)) * 400 + 600).astype(np.float32),
            "relief": (rng.random((128, 128)) * 255).astype(np.uint8),
            "fog": np.zeros((128, 128, 2), np.uint8),
            "water": np.zeros((16, 16), bool),
            "biome": np.ones((16, 16), np.uint8),
            "world": {**world({"a": {"label": "Springlands"}}, {"a": [(5.0, 0.0, 5.0)]}), "biomeMap": {"cell": 8}},
        }
        d["fog"][40:90, 30:70] = 200, 3
        d["water"][3:8, 9:12] = True
        whole = np.asarray(enshrouded.render(d, 512), dtype=int)
        with unittest.mock.patch.object(enshrouded, "BLOCK", 128):
            blocks = np.asarray(enshrouded.render(d, 512), dtype=int)
        self.assertLessEqual(np.abs(whole - blocks).max(), 3)


def world(markers, placements):
    return {"markerTemplates": markers, "placements": placements}


class BiomeNames(unittest.TestCase):
    def setUp(self):
        # Row 0 south: biome 1 in the south half, 2 in the north.
        self.biome = np.zeros((4, 4), dtype=np.uint8)
        self.biome[:2] = 1
        self.biome[2:] = 2

    def test_a_biome_takes_the_region_its_markers_stand_in(self):
        w = world(
            {"a": {"label": "Springlands Gem Forge"}, "b": {"label": "<location>Revelwood</location>"}},
            {"a": [[1.0, 0.0, 1.0], [5.0, 0.0, 3.0]], "b": [[1.0, 0.0, 13.0]]},
        )
        self.assertEqual(enshrouded.biome_names(w, self.biome, 4.0), {1: "Springlands", 2: "Revelwood"})

    def test_a_stray_marker_does_not_take_a_biome(self):
        w = world(
            {"a": {"label": "Springlands"}, "b": {"label": "Revelwood"}},
            {"a": [[1.0, 0.0, 1.0], [1.0, 0.0, 2.0], [1.0, 0.0, 13.0]], "b": [[1.0, 0.0, 13.0], [2.0, 0.0, 14.0], [3.0, 0.0, 15.0]]},
        )
        self.assertEqual(enshrouded.biome_names(w, self.biome, 4.0), {1: "Springlands", 2: "Revelwood"})


class BiomeOutlines(unittest.TestCase):
    def test_each_biome_has_an_outline_and_a_label_inside_it(self):
        biome = np.zeros((64, 64), dtype=np.uint8)
        biome[:, :32] = 1
        biome[:, 32:] = 2
        land = np.ones_like(biome, dtype=bool)
        out = enshrouded.biome_outlines(biome, land, 8.0)
        self.assertEqual(sorted(out), [1, 2])
        east, north = out[1]["label"]
        self.assertLess(east, 32 * 8.0)
        self.assertTrue(out[1]["polygons"] and out[1]["polygons"][0][0])

    def test_the_void_and_specks_have_no_outline(self):
        biome = np.ones((64, 64), dtype=np.uint8)
        land = np.zeros_like(biome, dtype=bool)
        land[2:4, 2:4] = True
        self.assertEqual(enshrouded.biome_outlines(biome, land, 8.0), {})


class Ground(unittest.TestCase):
    def test_heights_are_kept_where_a_teleport_can_land(self):
        height = np.full((6, 6), 800.0, dtype=np.float32)
        land = np.ones((6, 6), dtype=bool)
        water = np.zeros((6, 6), dtype=bool)
        g = enshrouded.ground_grid(height, land, water)
        self.assertEqual(g.dtype.str, "<u2")
        self.assertTrue((g == 800 * 16).all())

    def test_each_cell_has_the_lowest_ground_around_it(self):
        height = np.full((6, 6), 800.0, dtype=np.float32)
        height[0, 5] = 830.0  # a peak at the north-east corner
        height[5, 0] = 790.0  # a hollow at the south-west corner
        g = enshrouded.ground_grid(height, np.ones((6, 6), dtype=bool), np.zeros((6, 6), dtype=bool))
        self.assertEqual(g[5, 5], 800 * 16, "the peak: the ground below it around")
        self.assertEqual(g[1, 1], 790 * 16, "next to the hollow (row 0 south)")
        self.assertEqual(g[3, 3], 800 * 16)

    def test_water_and_the_void_have_no_height(self):
        height = np.full((8, 8), 800.0, dtype=np.float32)
        land = np.ones((8, 8), dtype=bool)
        land[0, 0] = False  # void at the south-west corner (row 0 south)
        water = np.zeros((8, 8), dtype=bool)
        water[4, 4] = True  # north up
        g = enshrouded.ground_grid(height, land, water)
        self.assertEqual(g[0, 0], 0)
        self.assertEqual(g[7 - 4, 4], 0)
        self.assertEqual(g[7 - 4, 5], 0, "water's edge")
        self.assertEqual(g[7 - 4, 6], 800 * 16)
        self.assertEqual(g[0, 4], 800 * 16)


class Shroud(unittest.TestCase):
    def test_a_cell_takes_the_highest_zone_in_it_and_the_void_is_none(self):
        fog = np.zeros((8, 8, 2), dtype=np.uint8)
        fog[0, 0, 1] = 3  # north-west corner: zone 3 in one texel
        fog[7, 7, 1] = enshrouded.OUTSIDE  # south-east corner: the void
        fog[0, 7, 0] = 40  # north-east corner: the Shroud's edge, depth only
        fog[7, 7, 0] = 255
        g = enshrouded.shroud_grid(fog, 2)
        self.assertEqual(g.tolist(), [[0, 0], [3, 1]])


class Projection(unittest.TestCase):
    def test_world_square(self):
        p = enshrouded.projection()
        self.assertEqual((p["east"], p["north"], p["up"]), ("x", "z", "y"))
        self.assertEqual((p["minEast"], p["maxEast"], p["minNorth"], p["maxNorth"]), (0.0, 10240.0, 0.0, 10240.0))

    def test_the_3d_index_uses_the_map_id(self):
        # The app looks the terrain up by the map's id in game.json.
        game = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "games", "enshrouded", "game.json")
        with open(game, encoding="utf8") as f:
            maps = [m["id"] for m in json.load(f)["maps"]]
        self.assertEqual(maps, [enshrouded.MAP_ID])


if __name__ == "__main__":
    unittest.main()
