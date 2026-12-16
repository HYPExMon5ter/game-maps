"""Sunkenland elevation samples and the Unity static batches used in its scene."""
import os
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sunkenland  # noqa: E402
from unity_world import MeshData, collect_renderers, read_material  # noqa: E402


class Elevation(unittest.TestCase):
    def test_supersampling_ignores_gaps_without_inventing_a_sea_floor(self):
        h = np.array([[1, 2, np.nan, np.nan], [3, np.nan, np.nan, np.nan],
                      [-4, -2, 6, 8], [-4, -2, 10, 12]], np.float32)
        np.testing.assert_equal(sunkenland.elevation_samples(h, 2), [[2, np.nan], [-3, 9]])

    def test_rejects_a_grid_that_cannot_be_downsampled_evenly(self):
        for shape in ((), (2, 3), (3, 3), (0, 0)):
            with self.assertRaises(ValueError):
                sunkenland.elevation_samples(np.zeros(shape), 2)


class Ground(unittest.TestCase):
    def test_height_and_slope_choose_the_ground(self):
        flat = {height: sunkenland.ground_weights(np.full((4, 4), height, np.float32), 1.0, 10.0)[0, 1, 1] for height in (5, 11, 20)}
        np.testing.assert_array_equal(flat[5], [255, 0, 0, 0])
        np.testing.assert_array_equal(flat[11], [0, 255, 0, 0])
        np.testing.assert_array_equal(flat[20], [0, 0, 255, 0])
        cliff = np.arange(4, dtype=np.float32)[None].repeat(4, axis=0) * 3 + 20
        np.testing.assert_array_equal(sunkenland.ground_weights(cliff, 1.0, 10.0)[0, 1, 1], [0, 0, 0, 255])


class Water(unittest.TestCase):
    def test_the_seabed_fades_out_with_depth(self):
        ground = np.full((1, 4, 3), 200, np.uint8)
        dry, shallow, deep, nothing = sunkenland.composite(ground, np.array([[12, 5, -90, np.nan]], np.float32), 10.0)[0].astype(int)
        self.assertGreater(dry.min(), shallow.min())
        self.assertGreater(shallow.sum(), deep.sum())
        np.testing.assert_allclose(deep, sunkenland.DEEP_WATER, atol=1)
        np.testing.assert_allclose(nothing, sunkenland.DEEP_WATER, atol=1)


class StaticBatches(unittest.TestCase):
    def renderer(self, count, root=None):
        h = Mock(key="level2", nodes={12: SimpleNamespace(components=[("MeshRenderer", 3)], layer=0)})
        h.descendants.return_value = [12]
        h.component.side_effect = lambda _, name: {"m_Mesh": 5} if name == "MeshFilter" else None
        h.assets.tt.return_value = {
            "m_StaticBatchInfo": {"firstSubMesh": 1, "subMeshCount": count},
            "m_StaticBatchRoot": root,
        }
        h.assets.resolve.side_effect = lambda key, ref: (key, ref) if ref else None
        h.world.side_effect = lambda tid, parent: np.eye(4) + np.diag([0, float(tid), 0, 0])
        renderer, = collect_renderers(h, 12)
        positions = np.array([[1, 1, 1], [2, 2, 2], [3, 3, 3]], np.float32)
        mesh = MeshData(positions, None, [np.array([[0, 1, 2]]), np.array([[2, 0, 1]])])
        return renderer.geometry(mesh)

    def test_scene_batches_use_only_the_assigned_parts_in_world_space(self):
        pos, parts = self.renderer(1)
        np.testing.assert_array_equal(pos[:, 1], [1, 2, 3])
        np.testing.assert_array_equal(parts, [[[2, 0, 1]]])

    def test_batch_root_and_local_mesh_transforms_are_distinct(self):
        pos, parts = self.renderer(1, root=4)
        np.testing.assert_array_equal(pos[:, 1], [5, 10, 15])
        self.assertEqual(len(parts), 1)
        pos, parts = self.renderer(0)
        np.testing.assert_array_equal(pos[:, 1], [13, 26, 39])
        self.assertEqual(len(parts), 2)


class Materials(unittest.TestCase):
    def read(self, textures={}, **floats):
        saved = {"m_Name": "leaf", "m_SavedProperties": {"m_TexEnvs": list(textures.items()), "m_Floats": list(floats.items())}}
        return read_material(SimpleNamespace(tt=lambda ref: saved, deref=lambda owner, ref: None, resolve=lambda owner, ref: ref), ("file", 1))

    def test_a_surface_has_one_side_unless_the_game_draws_both(self):
        self.assertFalse(self.read().two_sided)
        self.assertFalse(self.read(_DoubleSidedEnable=0.0, _Cull=2.0).two_sided)
        self.assertTrue(self.read(_DoubleSidedEnable=1.0, _Cull=2.0).two_sided)
        self.assertTrue(self.read(_Cull=0.0).two_sided)

    def test_leaves_are_cut_out_by_their_own_picture_where_the_game_has_one(self):
        def cut(textures):
            m = self.read(textures, _AlphaCutoffEnable=1.0, _AlphaCutoff=0.4)
            return m.alpha_clip, m.cutout
        self.assertEqual(cut({}), (0.4, None))
        self.assertEqual(cut({"_Alpha": {"m_Texture": ("file", 2)}}), (0.4, ("file", 2)))
        self.assertEqual(cut({"_Alpha": {"m_Texture": None}}), (None, None))


if __name__ == "__main__":
    unittest.main()
