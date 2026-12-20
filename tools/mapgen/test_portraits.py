import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest import mock

import numpy as np
from PIL import Image

import icons
import portraits
from portraits import View


class SeenFromTest(unittest.TestCase):
    def test_from_straight_ahead_the_front_is_nearest_and_up_is_up(self):
        front, above, side = portraits.seen_from(np.array([[0.0, 0.0, 1.0], [0.0, 1.0, 0.0], [1.0, 0.0, 0.0]]), View(yaw=0, pitch=0))
        np.testing.assert_allclose(front, [0, 1, 0], atol=1e-9)
        np.testing.assert_allclose(above, [0, 0, 1], atol=1e-9)
        # Facing the viewer, its right hand is on the picture's left.
        np.testing.assert_allclose(side, [-1, 0, 0], atol=1e-9)


class PosedTest(unittest.TestCase):
    def pose(self, weights, bones, present):
        """One vertex at (1, 0, 0), with bones that move it up by 1, 2, ... each."""
        def moved(tid):
            m = np.eye(4)
            m[1, 3] = tid
            return m

        hierarchy = SimpleNamespace(key="a", nodes={tid: None for tid in present}, world=moved)
        assets = SimpleNamespace(resolve=lambda _, bone: ("a", bone))
        data = SimpleNamespace(positions=np.array([[1.0, 0.0, 0.0]]))
        skin = (np.array([weights], np.float32), np.array([bones]), np.stack([np.eye(4)] * 2))
        with mock.patch.object(portraits, "read_skin", return_value=skin):
            return portraits.posed(assets, hierarchy, 9, {"m_Bones": [1, 2]}, ("a", 5), data)[0].tolist()

    def test_a_vertex_follows_its_bones_by_weight(self):
        self.assertEqual(self.pose([0.75, 0.25], [0, 1], {1, 2}), [1.0, 1.25, 0.0])

    def test_the_bones_that_are_there_take_the_part_of_one_that_is_not(self):
        self.assertEqual(self.pose([0.75, 0.25], [0, 1], {2}), [1.0, 2.0, 0.0])

    def test_a_mesh_whose_bones_the_game_makes_is_where_it_hangs_or_as_modelled(self):
        turned = np.eye(4)
        turned[:3, :3] = [[0, -1, 0], [1, 0, 0], [0, 0, 1]]  # hung on a bone turned onto its side
        hierarchy = SimpleNamespace(world=lambda tid: turned)
        data = SimpleNamespace(positions=np.array([[0.0, 1.0, 0.0]]))
        with mock.patch.object(portraits, "read_skin", return_value=None):
            hung = portraits.posed(SimpleNamespace(), hierarchy, 9, {"m_Bones": []}, ("a", 5), data)
            modelled = portraits.posed(SimpleNamespace(), hierarchy, 9, {"m_Bones": []}, ("a", 5), data, unbound=np.eye(4))
        np.testing.assert_allclose(hung[0], [-1.0, 0.0, 0.0], atol=1e-9)
        np.testing.assert_allclose(modelled[0], [0.0, 1.0, 0.0], atol=1e-9)


class CreatureIconsTest(unittest.TestCase):
    def test_creatures_share_pictures_and_pins_have_their_own(self):
        picture = Image.new("RGBA", (300, 200), (255, 0, 0, 255))
        with TemporaryDirectory() as out:
            self.assertEqual(icons.write_creature_icons(out, {"Wolf": picture, "Clam": picture}, {"wolf": "Wolf", "cub": "Wolf"}), 2)
            folder = Path(out) / "icons"
            self.assertEqual(json.loads((folder / "creatures.json").read_text()), {"cub": "game:creature-Wolf", "wolf": "game:creature-Wolf"})
            self.assertEqual(sorted(p.name for p in (folder / "game").iterdir()), ["creature-Clam.png", "creature-Wolf.png"])
            with Image.open(folder / "game" / "creature-Wolf.png") as saved:
                self.assertLessEqual(max(saved.size), icons.CREATURE_SIZE)
            with self.assertRaisesRegex(ValueError, "Bear"):
                icons.write_creature_icons(out, {"Wolf": picture}, {"bear": "Bear"})
