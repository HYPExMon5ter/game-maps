"""The Long Dark's interiors in 3D: where they go on the map, what of them is drawn, the index."""
import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tld_interiors as interiors  # noqa: E402
import tld_island as atlas  # noqa: E402
from tld_floorplan import BUILDING, CAVE  # noqa: E402
from unity_world import MaterialInfo  # noqa: E402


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


def game_material(name, shader="Shader Forge/TLD_StandardDiffuse", transparent=False, floats=None):
    return MaterialInfo(name, shader, (1.0, 1.0, 1.0, 1.0), ("tex", 1), (1.0, 1.0, 0.0, 0.0), transparent, None, False, floats=floats or {})


class Materials(unittest.TestCase):
    """What of an interior is drawn, and how, by its materials."""

    def material(self, info, mode=BUILDING):
        interior = interiors.Interior(None, np.eye(4), np.zeros(3), np.ones(3), mode)
        self.addCleanup(interior.models.discard)
        interior.textures.layer = lambda ref: 0
        with mock.patch.object(interiors, "read_material", lambda assets, ref: info):
            index = interior.material(("file", 1))
        return None if index is None else list(interior.models._materials)[index]

    def test_walls_are_drawn_solid(self):
        layer, *_, clip, _, _, _, _, _, solid, glow = self.material(game_material("STR_DamWallsCeiling_A01"))
        self.assertEqual((layer, clip, solid, glow), (0, 0.0, True, 0.0))

    def test_the_light_coming_in_is_not(self):
        self.assertIsNone(self.material(game_material("GLB_GlowExt_B01")))
        self.assertIsNone(self.material(game_material("GLB_Glass", transparent=True)))
        self.assertIsNone(self.material(game_material("FX_Shaft", shader="Shader Forge/TLD_LightShaftScripted")))

    def test_ice_cave_fungus_glows_through_its_gaps(self):
        info = game_material("IceCaveFungusSmall", shader="Legacy Shaders/Transparent/Diffuse", transparent=True)
        *_, clip, _, _, _, _, _, solid, glow = self.material(info, CAVE)
        self.assertEqual((clip, solid, glow), (interiors.FUNGUS_CLIP, False, 1.0))

    def test_falling_water_is_cut_where_the_game_cuts_it(self):
        info = game_material("WaterFall_A", shader="Shader Forge/TLD_StandardWaterFall", floats={"_AlphaCut": 0.392})
        *_, clip, _, _, _, _, _, solid, _ = self.material(info, CAVE)
        self.assertEqual((clip, solid), (0.392, False))

    def test_the_land_outside_a_building_is_left_out_but_kept_in_a_cave(self):
        self.assertIsNone(self.material(game_material("TRN_Rock_Cliff_A")))
        self.assertIsNotNone(self.material(game_material("TRN_Rock_Cliff_A"), CAVE))


class Floors(unittest.TestCase):
    def test_only_what_faces_up_is_floor(self):
        square = np.float32([[0, 0, 0], [2, 0, 0], [2, 0, 2], [0, 0, 2]])
        up, down = np.uint32([[0, 2, 1], [0, 3, 2]]), np.uint32([[0, 1, 2], [0, 2, 3]])
        points = interiors.floor_points(square, up, np.eye(4))
        self.assertGreater(len(points), 4)
        np.testing.assert_allclose(points[:, 1], 0.0)
        self.assertTrue(((points[:, [0, 2]] >= 0) & (points[:, [0, 2]] <= 2)).all())
        self.assertEqual(len(interiors.floor_points(square, down, np.eye(4))), 0)
        wall = np.float32([[0, 0, 0], [2, 0, 0], [2, 2, 0]])
        self.assertEqual(len(interiors.floor_points(wall, np.uint32([[0, 1, 2]]), np.eye(4))), 0)

    def test_a_mirrored_floor_still_faces_up(self):
        # Unity turns a mirrored model's triangles round, so the side seen stays the same.
        square = np.float32([[0, 0, 0], [2, 0, 0], [2, 0, 2], [0, 0, 2]])
        mirrored = np.diag([-1.0, 1.0, 1.0, 1.0])
        self.assertGreater(len(interiors.floor_points(square, np.uint32([[0, 2, 1], [0, 3, 2]]), mirrored)), 0)
        self.assertEqual(len(interiors.floor_points(square, np.uint32([[0, 1, 2], [0, 2, 3]]), mirrored)), 0)

    def test_a_long_floor_is_sampled_all_along(self):
        strip = np.float32([[0, 0, 0], [30, 0, 0], [0, 0, 1]])
        points = interiors.floor_points(strip, np.uint32([[0, 2, 1]]), np.eye(4))
        gaps = np.diff(np.unique(np.round(points[points[:, 2] == 0, 0], 3)))
        self.assertLessEqual(gaps.max(), interiors.FLOOR_SAMPLE)

    def test_a_cell_has_the_lowest_floor_around_it(self):
        # A passage at 0 m with a ledge at 5 m two cells away.
        points = np.array([[0.5, 0.0, 0.5], [2.5, 5.0, 0.5], [2.5, 7.0, 0.5]])
        west, south, heights = interiors.floor_grid(points)
        self.assertEqual((west, south), (-1.0, -1.0))
        row = 1  # z 0..1
        np.testing.assert_allclose(heights[row, :5], [0.0, 0.0, 0.0, 5.0, 5.0])
        self.assertTrue(np.isnan(heights[row + 3:, :]).all())
        self.assertIsNone(interiors.floor_grid(np.zeros((0, 3))))

    def test_the_file_is_decimetres_with_none_marked(self):
        out = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, out)
        path = os.path.join(out, "floors.bin")
        interiors.write_floors(path, np.array([[-12.46, np.nan], [8.3, 0.04]]))
        with open(path, "rb") as f:
            self.assertEqual(np.frombuffer(f.read(), "<i2").tolist(), [-125, interiors.NO_FLOOR, 83, 0])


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
