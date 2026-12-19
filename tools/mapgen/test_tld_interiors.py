"""The Long Dark's interiors in 3D: where they go on the map, what of them is drawn, the index."""
import json
import os
import shutil
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tld_atlas as atlas  # noqa: E402
import tld_interiors as interiors  # noqa: E402


class Placement(unittest.TestCase):
    def test_models_go_where_the_atlas_puts_the_scene(self):
        scene = {"offset": [1000.0, -500.0], "rotation": -90.0}
        matrix = interiors.atlas_matrix(scene)
        for x, y, z in ((10.0, 3.0, 20.0), (-4.5, -1.0, 7.25)):
            east, up, north = matrix[:3, :3] @ (x, y, z) + matrix[:3, 3]
            want = atlas.to_atlas(scene, x, z)
            self.assertAlmostEqual(east, want[0], places=6)
            self.assertAlmostEqual(north, want[1], places=6)
            self.assertAlmostEqual(up, y, places=6)

    def test_turning_never_mirrors(self):
        for rotation in (0.0, 90.0, -90.0, 33.0, 180.0):
            self.assertAlmostEqual(np.linalg.det(interiors.atlas_matrix({"offset": [0, 0], "rotation": rotation})[:3, :3]), 1.0)

    def test_a_room_is_the_box_turned_and_moved(self):
        matrix = interiors.atlas_matrix({"offset": [100.0, 200.0], "rotation": 90.0})
        room = interiors.room(np.array([0.0, 0.0, 0.0]), np.array([10.0, 4.0, 2.0]), matrix)
        middle, sides = np.array(room[:3]), np.array(room[3:]).reshape(3, 3)
        # The middle (5, 2, 1) turned a quarter counter-clockwise: east -1, north 5.
        np.testing.assert_allclose(middle, [99.0, 2.0, 205.0], atol=1e-6)
        np.testing.assert_allclose(np.abs(sides).max(axis=1), [5.0, 2.0, 1.0], atol=1e-6)
        np.testing.assert_allclose(sides[0], [0.0, 0.0, 5.0], atol=1e-6)


class Extent(unittest.TestCase):
    standing = np.array([[0.0, 0.2, 0.0], [10.0, 3.7, 6.0], [4.0, 0.2, -3.0]])

    def test_it_reaches_past_where_a_player_stands(self):
        lo, hi = interiors.extent(self.standing)
        np.testing.assert_allclose(lo, [-interiors.REACH, 0.2 - interiors.BELOW, -3.0 - interiors.REACH])
        np.testing.assert_allclose(hi, [10.0 + interiors.REACH, 3.7 + interiors.ABOVE, 6.0 + interiors.REACH])

    def test_what_stands_in_it_is_drawn(self):
        lo, hi = interiors.extent(self.standing)
        # A table, the house's floor, its roof.
        self.assertTrue(interiors.shown(np.array([1.0, 0.2, 1.0]), np.array([2.0, 1.0, 2.0]), lo, hi))
        self.assertTrue(interiors.shown(np.array([-2.0, 0.0, -5.0]), np.array([12.0, 0.2, 8.0]), lo, hi))
        self.assertTrue(interiors.shown(np.array([-2.0, 6.0, -5.0]), np.array([12.0, 9.0, 8.0]), lo, hi))

    def test_the_scenery_around_it_is_not(self):
        lo, hi = interiors.extent(self.standing)
        # Trees outside a window, the hill a cave is in, the sky.
        self.assertFalse(interiors.shown(np.array([30.0, 0.0, 0.0]), np.array([32.0, 12.0, 2.0]), lo, hi))
        self.assertFalse(interiors.shown(np.array([-300.0, -20.0, -300.0]), np.array([300.0, 80.0, 300.0]), lo, hi))
        self.assertFalse(interiors.shown(np.array([0.0, 40.0, 0.0]), np.array([2.0, 42.0, 2.0]), lo, hi))

    def test_box_corners_follow_the_matrix(self):
        matrix = interiors.atlas_matrix({"offset": [5.0, 5.0], "rotation": 180.0})
        corners = interiors.corners(np.array([0.0, 0.0, 0.0]), np.array([1.0, 2.0, 3.0]), matrix)
        np.testing.assert_allclose(corners.min(axis=0), [4.0, 0.0, 2.0], atol=1e-6)
        np.testing.assert_allclose(corners.max(axis=0), [5.0, 2.0, 5.0], atol=1e-6)


class Index(unittest.TestCase):
    def setUp(self):
        self.out = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.out, ignore_errors=True)

    def test_only_the_underground_is_written(self):
        surface = {"terrain": {"url": "3d/dem/{z}/{x}/{y}.webp"}, "objects": {"file": "3d/objects.bin"}}
        os.makedirs(os.path.join(self.out, "3d"))
        with open(os.path.join(self.out, "3d", "index.json"), "w") as f:
            json.dump({"version": 1, "maps": {"island": surface}}, f)
        area = {"id": "B", "name": "Barn", "min": [0, 0, 0], "max": [1, 1, 1], "rooms": [], "floor": 0.0, "objects": {}, "triangles": 5, "bytes": 9, "seconds": 1}
        interiors.write_index(self.out, "island", [area, {**area, "id": "A"}])
        with open(os.path.join(self.out, "3d", "index.json")) as f:
            entry = json.load(f)["maps"]["island"]
        self.assertEqual(entry["terrain"], surface["terrain"])
        self.assertEqual(entry["objects"], surface["objects"])
        underground = entry["underground"]
        self.assertTrue(underground["apart"])
        self.assertEqual(underground["headroom"], interiors.HEADROOM)
        self.assertEqual([a["id"] for a in underground["areas"]], ["A", "B"])
        self.assertNotIn("bytes", underground["areas"][0])
        self.assertEqual(interiors.listed_areas(self.out, "island"), underground["areas"])

    def test_the_interiors_are_the_atlas_ones_survival_reaches(self):
        scenes = {"LakeRegion": {"kind": "region"}, "CampOffice": {"kind": "interior"}, "Gone": {"kind": "interior"}}
        world = {"scenes": {"LakeRegion": {}, "CampOffice": {}}}
        self.assertEqual(interiors.interiors({"scenes": scenes}, world), ["CampOffice"])


class HeadroomFitsTheGame(unittest.TestCase):
    def test_the_cut_is_above_the_doors_and_below_the_next_floor(self):
        # The farmhouse: ceilings 3.2 m over the floor, the floor above 3.5 m. The app rounds the
        # player's height to whole metres (halves up) before adding the headroom.
        for feet in np.arange(0.0, 1.0, 0.05):
            cut = np.floor(feet + 0.5) + interiors.HEADROOM
            self.assertGreater(cut - feet, 1.9)
            self.assertLess(cut - feet, 3.2)


if __name__ == "__main__":
    unittest.main()
