"""Tests for the 3D view's models and ground: python -I -m unittest discover -s tools/mapgen"""
import json
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

import numpy as np
from PIL import Image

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

    def test_copies_can_be_left_out_by_where_they_are(self):
        moved = STILL.copy()
        moved[:, 3] = (5.0, 1.0, -2.0)
        self.models.add("square", np.stack([STILL, moved]), lambda: (SQUARE, None, [(FACES, 0)]))
        self.models.add("other", STILL[None], lambda: (SQUARE, None, [(FACES, 0)]))
        boxes = []
        self.models.keep(lambda at, low, high: boxes.append((low, high)) or at[:, 0] > 1.0)
        np.testing.assert_allclose(boxes[0][0][1] - boxes[0][0][0], (5.0, 1.0, -2.0))
        np.testing.assert_allclose((boxes[0][0][0], boxes[0][1][0]), ((0.0, 0.0, 0.0), (1.0, 0.0, 2.0)))
        np.testing.assert_array_equal(np.concatenate(self.models._copies["square"]), moved.reshape(1, 12))
        self.assertNotIn("other", self.models._copies)

    def test_a_model_with_nothing_to_show_is_left_out(self):
        self.models.add("nothing", STILL[None], lambda: (SQUARE, None, [(FACES[:0], 0)]))
        self.assertIsNone(self.models._models["nothing"])
        self.assertNotIn("nothing", self.models._copies)


class Pictures(unittest.TestCase):
    def test_the_gaps_of_a_cut_out_do_not_colour_it(self):
        leaf = np.zeros((4, 4, 4), np.uint8)
        leaf[:] = (255, 255, 255, 0)
        leaf[::2] = (40, 80, 20, 255)
        small = models3d.small_texture(leaf, 2, 0.5)
        self.assertTrue((np.abs(small[..., :3].astype(int) - (40, 80, 20)) <= 1).all())

    def test_a_cut_out_keeps_as_much_as_it_had(self):
        # Hairs a pixel wide, gone if their average decided.
        hairs = np.zeros((64, 64, 4), np.uint8)
        hairs[:, ::16] = (200, 200, 200, 255)
        for clip in (0.33, 0.8):
            small = models3d.small_texture(hairs, 16, clip)
            self.assertAlmostEqual((small[..., 3] >= clip * 255).mean(), 0.25)
            self.assertEqual((small[:, 1::4, 3] >= clip * 255).sum(), 0)

    def test_a_solid_texture_keeps_its_colour_whatever_its_alpha(self):
        shiny = np.full((4, 4, 4), (90, 60, 30, 1), np.uint8)
        self.assertEqual(models3d.small_texture(shiny, 2)[0, 0].tolist(), [90, 60, 30, 255])


class Writing(unittest.TestCase):
    """What ends up in the files, with the packer left out."""

    def setUp(self):
        self.out = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.out)
        with open(os.path.join(self.out, "game.json"), "w") as f:
            json.dump({"maps": [{"id": "island", "tiles": {"maxZoom": 6}, "projection": {"tileZoom": 3, "minEast": -512, "maxEast": 512}}]}, f)
        self.packed = {}

        def packer(command, **_):
            with open(os.path.join(command[2], "models.json")) as f:
                self.packed[os.path.basename(command[3])] = json.load(f)

        patch = mock.patch.object(models3d.subprocess, "run", packer)
        patch.start()
        self.addCleanup(patch.stop)

    def write(self, models, layers):
        models.write(layers, self.out, "island", {"gain": 1.0})
        with open(os.path.join(self.out, "3d", "index.json")) as f:
            return json.load(f)["maps"]["island"]["objects"]

    def test_how_large_the_map_gets(self):
        self.assertEqual(models3d.pixels_per_metre(self.out, "island"), 4)

    def test_small_models_have_a_file_of_their_own(self):
        models = models3d.Models(0.5, far=1.5)
        models.add("square", np.stack([STILL, STILL * 0.5]), lambda: (SQUARE, None, [(FACES, models.material(-1, (1, 1, 1), None))]))
        info = self.write(models, [])
        self.assertEqual((info["file"], info["near"]), ("3d/objects.bin", "3d/near.bin"))
        self.assertNotIn("textures", info)
        self.assertEqual([self.packed[f]["models"][0]["copies"] for f in ("objects.bin", "near.bin")], [1, 1])
        self.assertEqual([self.packed[f].get("near") for f in ("objects.bin", "near.bin")], [None, 1.5])

    def test_the_textures_that_cover_the_most_come_first_and_larger(self):
        uv = SQUARE[:, [0, 2]]
        layers = [np.full((8, 8, 4), (value, 0, 0, 255), np.uint8) for value in (10, 90, 170, 250)]
        models = models3d.Models(0.5, 4)
        # The second one covers the most. The third is as sharp as the map gets, and the last unused.
        for layer, copies, repeat in ((0, 1, 1), (1, 5, 1), (2, 9, 8)):
            material = models.material(layer, (1, 1, 1), None, (repeat, repeat, 0, 0))
            models.add(layer, np.repeat(STILL[None] * 4, copies, axis=0), lambda m=material: (SQUARE, uv, [(FACES, m)]))
        with mock.patch.object(models3d, "SHARP_TILE", 8):
            info = self.write(models, layers)["textures"]
        self.assertEqual((info["count"], info["tile"], info["sharp"]["count"], info["sharp"]["tile"]), (3, 4, 2, 8))
        self.assertEqual([m["layer"] for m in self.packed["objects.bin"]["materials"]], [1, 0, 2])
        with Image.open(os.path.join(self.out, info["sharp"]["file"])) as sheet:
            self.assertAlmostEqual(sheet.convert("RGB").getpixel((4, 4))[0], 90, delta=3)

    def test_a_closer_view_makes_more_textures_sharp(self):
        uv = SQUARE[:, [0, 2]]
        layers = [np.full((8, 8, 4), (value, 0, 0, 255), np.uint8) for value in (10, 90)]

        def sharp(closest):
            models = models3d.Models(0.5, 4, closest=closest)
            for layer in (0, 1):
                material = models.material(layer, (1, 1, 1), None)
                models.add(layer, STILL[None], lambda m=material: (SQUARE, uv, [(FACES, m)]))
            with mock.patch.object(models3d, "SHARP_TILE", 8):
                return self.write(models, layers)["textures"].get("sharp", {}).get("count", 0)

        # The map gets to 4 pixels a metre, where a 4-pixel texture a metre across is as sharp as it shows.
        self.assertEqual(sharp(None), 0)
        self.assertEqual(sharp(400.0), 2)

    def test_only_a_game_that_asks_thins_leaves_its_own_way(self):
        for leaves in (None, (900, 400, 200, 100)):
            models = models3d.Models(0.5, 4, leaves=leaves)
            models.add("square", STILL[None], lambda: (SQUARE, None, [(FACES, models.material(-1, (1, 1, 1), None))]))
            self.write(models, [])
            self.assertEqual(self.packed["objects.bin"].get("leaves"), list(leaves) if leaves else None)

    def test_only_what_glows_says_so(self):
        models = models3d.Models(0.5, 4)
        for key, glow in enumerate((0.0, 1.0)):
            material = models.material(-1, (1, 1, 1), None, glow=glow)
            models.add(key, STILL[None], lambda m=material: (SQUARE, None, [(FACES, m)]))
        self.write(models, [])
        self.assertEqual([m.get("glow") for m in self.packed["objects.bin"]["materials"]], [None, 1.0])

    def test_what_has_nothing_to_cut_out_is_solid(self):
        whole, holed = np.full((2, 4, 4, 4), 255, np.uint8)
        holed[0, 0, 3] = 0
        models = models3d.Models(0.5, 4)
        for layer in (0, 1):
            models.add(layer, STILL[None], lambda m=models.material(layer, (1, 1, 1), 0.3): (SQUARE, SQUARE[:, [0, 2]], [(FACES, m)]))
        self.write(models, [whole, holed])
        clips = {m["layer"]: m["clip"] for m in self.packed["objects.bin"]["materials"]}
        self.assertEqual(sorted(clips.values()), [0, 0.3])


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
