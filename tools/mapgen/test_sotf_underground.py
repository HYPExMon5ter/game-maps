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
