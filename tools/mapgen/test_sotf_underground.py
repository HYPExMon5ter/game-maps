"""Tests for Sons of the Forest's underground models: python -I -m unittest discover -s tools/mapgen"""
import json
import os
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mesh3d  # noqa: E402
import sotf_underground  # noqa: E402
from sotf_underground import EYE_HEIGHT, Piece  # noqa: E402


def room(center, size) -> Piece:
    """A closed room: a box whose faces point into it."""
    p, f = mesh3d.box_triangles(center, size, np.eye(4))
    return Piece(p, np.zeros((len(p), 3), np.uint8), f[:, ::-1].astype(np.int64))


def rock(center, size) -> Piece:
    """A rock: a box whose faces point out of it."""
    p, f = mesh3d.box_triangles(center, size, np.eye(4))
    return Piece(p, np.zeros((len(p), 3), np.uint8), f.astype(np.int64))


class Viewpoints(unittest.TestCase):
    def test_eyes_over_a_rooms_floor_and_where_players_are(self):
        eyes, start = sotf_underground.viewpoints(room((0, 2, 0), (12, 4, 12)), np.array([[1.2, 0.1, 2.7]]))
        self.assertGreater(len(eyes), 1)
        np.testing.assert_allclose(eyes[:, 1], EYE_HEIGHT, atol=1e-3)
        self.assertTrue((np.abs(eyes[:, [0, 2]]) < 6).all())
        # Over the floor under the place reached, in its cell.
        np.testing.assert_allclose(start, [[1.5, EYE_HEIGHT, 2.5]], atol=1e-3)

    def test_no_eyes_on_a_rock_under_the_open_sky_unless_someone_is_there(self):
        eyes, start = sotf_underground.viewpoints(rock((0, 1, 0), (6, 2, 6)), np.array([[0.5, 2.0, 0.5]]))
        self.assertEqual(len(eyes), 0)
        # Someone standing there looks around from it (and sees the sky: see `visible_faces`).
        np.testing.assert_allclose(start, [[0.5, 2 + EYE_HEIGHT, 0.5]], atol=1e-3)

    def test_no_start_far_from_where_players_are(self):
        r = room((0, 2, 0), (12, 4, 12))
        _, above = sotf_underground.viewpoints(r, np.array([[1.2, 20.0, 2.7]]))
        _, beside = sotf_underground.viewpoints(r, np.array([[50.0, 0.1, 2.7]]))
        self.assertEqual(len(above), 0)
        self.assertEqual(len(beside), 0)

    def test_one_eye_per_cube(self):
        points = np.array([[0.1, 0.1, 0.1], [0.2, 0.2, 0.2], [3.5, 0.1, 0.1]])
        self.assertEqual(len(sotf_underground.spaced(points)), 2)


class Pieces(unittest.TestCase):
    def test_weld_joins_vertices_at_one_place_and_averages_their_colours(self):
        p = Piece(np.array([[0, 0, 0], [1, 0, 0], [0, 0, 1], [1.001, 0, 0]], np.float32),
                  np.array([[0, 0, 0], [100, 0, 0], [0, 0, 0], [200, 0, 0]], np.uint8),
                  np.array([[0, 1, 2], [0, 3, 2]]))
        w = sotf_underground.weld(p)
        self.assertEqual(len(w.positions), 3)
        self.assertEqual(int(w.colors[w.faces[0, 1], 0]), 150)


def sheet(y, half, up=True, color=100) -> Piece:
    """A square at height `y`, `half` from its middle to each side, facing up or down."""
    p = np.array([[-half, y, -half], [half, y, -half], [half, y, half], [-half, y, half]], np.float32)
    f = np.array([[0, 2, 1], [0, 3, 2]] if up else [[0, 1, 2], [0, 2, 3]], np.int64)
    return Piece(p, np.full((4, 3), color, np.uint8), f)


class Shown(unittest.TestCase):
    def test_pinholes_among_seen_triangles_are_closed(self):
        # A strip of triangles, each sharing a side with the next: 0 1 2 3 4 5.
        faces = np.array([[i, i + 1, i + 2] for i in range(6)])
        seen = np.array([True, True, False, True, False, False])
        part = np.array([True, True, True, True, True, False])
        out = sotf_underground.closed(faces, seen, part)
        # 2 lies between seen triangles; 4 had one, then 3 and 5 is out of the part.
        np.testing.assert_array_equal(out, [True, True, True, True, False, False])

    def test_fragments_apart_from_the_rest_are_dropped(self):
        floor = sheet(0, 5)
        near = rock((0, 0.4, 5.3), (1, 0.6, 1))
        far = rock((20, 3, 0), (1, 1, 1))
        kept = sotf_underground.without_fragments(sotf_underground.merge([floor, near, far]))
        used = np.unique(kept.faces)
        self.assertEqual(len(kept.faces), 2 + 12)
        self.assertTrue((kept.positions[used, 0] < 10).all())

    def test_floors_lighter_and_tops_under_a_low_ceiling_darker(self):
        for ceiling, shade in ((4.0, 120), (1.0, 80), (None, 120)):
            pieces = [sheet(0, 2)] + ([sheet(ceiling, 3, up=False)] if ceiling else [])
            p = sotf_underground.shade_floors(sotf_underground.merge(pieces))
            np.testing.assert_array_equal(p.colors[:4], shade, err_msg=f"ceiling {ceiling}")
            # What faces down is as it was.
            np.testing.assert_array_equal(p.colors[4:], 100)

    def test_decals_are_told_from_what_they_lie_on(self):
        for name in ("BloodI", "BlloodD", "BloodHand", "LeakOld", "CrackA", "PuddleLowOpacity"):
            self.assertTrue(sotf_underground.DECALS.match(name), name)
        for name in ("Rock", "BloodyRag", "CaveFloorA", "Tracery"):
            self.assertFalse(sotf_underground.DECALS.match(name), name)

    def test_rock_is_told_from_props(self):
        for name in ("HellCaveChunkL", "CaveRockD", "CaveFloorC", "RockPileA", "GrayRockRemixMedRoundB",
                     "BeachCliffTopBTopDownSand", "DirtOverhangATopDownGrass", "StreamGLakeMossTerrainBlend"):
            self.assertTrue(sotf_underground.ROCK.search(name), name)
        for name in ("WoodenPlank", "BonePileABloody", "Crate", "StepLadder", "BackpackGround", "BrokenPlanksUber"):
            self.assertFalse(sotf_underground.ROCK.search(name), name)


class Surface(unittest.TestCase):
    # Flat ground at 10 m.
    terrain = {"heights": np.full((8, 8), 10.0, np.float32), "origin": (0.0, 0.0, 0.0), "cell": 4.0}

    def test_a_rock_partly_out_of_the_ground_is_the_surfaces(self):
        rock = np.array([[5, y, 5] for y in np.linspace(4, 11, 8)], np.float32)
        self.assertTrue(sotf_underground.of_the_surface("RockKNoCollideLocatorData", rock, self.terrain))
        # One of a cave's own pieces opening to the surface at its mouth isn't.
        self.assertFalse(sotf_underground.of_the_surface("CaveWallsALocatorData", rock, self.terrain))

    def test_a_buried_rock_is_the_caves(self):
        rock = np.array([[5, y, 5] for y in np.linspace(2, 9, 8)], np.float32)
        self.assertFalse(sotf_underground.of_the_surface("RockPileBLocatorData", rock, self.terrain))


class Listed(unittest.TestCase):
    def test_the_models_the_index_lists(self):
        with tempfile.TemporaryDirectory() as out:
            os.makedirs(os.path.join(out, "3d"))
            self.assertEqual(sotf_underground.listed_meshes(out), [])
            meshes = [{"id": "cave-a", "file": "3d/cave-a.bin", "water": "3d/cave-a-water.bin"}]
            with open(os.path.join(out, "3d", "index.json"), "w") as f:
                json.dump({"version": 1, "maps": {"surface": {"objects": {"file": "3d/objects.bin"}, "meshes": meshes}}}, f)
            self.assertEqual(sotf_underground.listed_meshes(out), meshes)


if __name__ == "__main__":
    unittest.main()
