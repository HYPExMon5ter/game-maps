"""Sunkenland elevation samples and the Unity static batches used in its scene."""
import os
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sunkenland  # noqa: E402
from unity_world import MeshData, collect_renderers  # noqa: E402


class Elevation(unittest.TestCase):
    def test_supersampling_ignores_gaps_without_inventing_a_sea_floor(self):
        h = np.array([[1, 2, np.nan, np.nan], [3, np.nan, np.nan, np.nan],
                      [-4, -2, 6, 8], [-4, -2, 10, 12]], np.float32)
        np.testing.assert_equal(sunkenland.elevation_samples(h, 2), [[2, np.nan], [-3, 9]])

    def test_rejects_a_grid_that_cannot_be_downsampled_evenly(self):
        for shape in ((), (2, 3), (3, 3), (0, 0)):
            with self.assertRaises(ValueError):
                sunkenland.elevation_samples(np.zeros(shape), 2)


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


if __name__ == "__main__":
    unittest.main()
