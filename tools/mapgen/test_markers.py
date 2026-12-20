import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import markers  # noqa: E402
from markers import MADE, Game, Icon  # noqa: E402


def arrow(colour=(255, 255, 255, 255), size=64, pointing="up") -> Image.Image:
    """An arrowhead pointing `up` or `right`."""
    im = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    points = [(32, 4), (56, 60), (8, 60)] if pointing == "up" else [(60, 32), (4, 8), (4, 56)]
    ImageDraw.Draw(im).polygon(points, fill=colour)
    return im


def plate(symbol: tuple[int, int, int], ground: tuple[int, int, int]) -> Image.Image:
    """A square plate of `ground` with a smaller square of `symbol` in it."""
    im = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rectangle((4, 4, 59, 59), fill=ground + (255,))
    d.rectangle((24, 24, 39, 39), fill=symbol + (255,))
    return im


def flat(alpha: np.ndarray) -> Image.Image:
    return markers.compose(markers.white(alpha), alpha)


class SilhouetteTest(unittest.TestCase):
    def test_reads_a_symbol_off_its_plate(self):
        light = markers.silhouette(plate((250, 250, 250), (200, 120, 30)), "light")
        dark = markers.silhouette(plate((20, 20, 20), (235, 235, 235)), "dark")
        for mask in (light, dark):
            self.assertGreater(mask[32, 32], 0.9)
            self.assertLess(mask[10, 10], 0.05)

    def test_a_cut_symbol_fills_the_box(self):
        mask = markers.fitted_mask(markers.silhouette(plate((250, 250, 250), (200, 120, 30)), "light"))
        self.assertEqual(mask.shape, (markers.SIZE, markers.SIZE))
        rows = np.nonzero(mask.max(axis=1) > 0.5)[0]
        # The 16 px symbol, not the 56 px plate, spans the picture less its padding.
        self.assertGreater(rows[-1] - rows[0], markers.SIZE * 0.8)

    def test_tells_symbols_from_art(self):
        self.assertTrue(markers.is_symbol(arrow()))
        self.assertTrue(markers.is_symbol(arrow((200, 200, 205, 255))))
        self.assertFalse(markers.is_symbol(arrow((230, 180, 20, 255))))
        self.assertFalse(markers.is_symbol(arrow((60, 60, 60, 255))))


class BuildTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.icons = self.tmp / "icons"
        self.icons.mkdir()
        arrow().save(self.icons / "Cave.png")
        arrow((230, 180, 20, 255)).save(self.icons / "Gold.png")
        arrow(pointing="right").save(self.icons / "Pointer.png")
        plate((250, 250, 250), (200, 120, 30)).save(self.icons / "Plate.png")
        self.out = self.tmp / "pack"
        (self.tmp / "games" / "test" / "markers").mkdir(parents=True)
        self.game = Game(
            read=markers.read_nothing,
            finish=flat,
            categories={"cave": "Cave", "gold": "Gold", "shrine": Icon("Plate", "light")},
            player=Icon("Pointer", "white", turn=90),
            friend="Cave",
        )

    def tearDown(self):
        import shutil

        shutil.rmtree(self.tmp)

    def build(self) -> dict:
        with mock.patch.dict(markers.GAMES, {"test": self.game}), mock.patch.object(markers, "ROOT", self.tmp):
            return markers.build("test", None, self.out, self.icons)

    def picture(self, name: str) -> Image.Image:
        with Image.open(self.out / "icons" / "game" / f"{name}.png") as im:
            im.load()
            return im

    def test_writes_the_set(self):
        manifest = self.build()
        self.assertEqual(manifest, {
            "categories": {"cave": "game:marker-cave", "gold": "game:item-marker-gold", "shrine": "game:marker-shrine"},
            "player": "game:marker-player",
            "friend": "game:marker-friend",
            "pointing": ["game:marker-player"],
        })
        with open(self.out / "icons" / "markers.json", encoding="utf-8") as f:
            self.assertEqual(json.load(f), manifest)
        # Symbols are grey with alpha, art keeps its colours, all on the same square.
        self.assertEqual(self.picture("marker-cave").mode, "LA")
        self.assertEqual(self.picture("item-marker-gold").mode, "P")
        self.assertEqual(self.picture("marker-cave").size, (markers.SIZE, markers.SIZE))
        # No index where the pack has none: a separate folder would hide the pack's own.
        self.assertFalse((self.out / "icons" / "game" / "index.json").exists())

    def test_turns_an_arrow_to_point_up(self):
        self.build()
        alpha = np.asarray(self.picture("marker-player").convert("LA"))[..., 1]
        rows = np.nonzero(alpha.max(axis=1) > 128)[0]
        top, bottom = alpha[rows[0] + 4], alpha[rows[-1] - 4]
        # Narrow at the top, wide at the bottom.
        self.assertLess((top > 128).sum(), (bottom > 128).sum())

    def test_finished_art_replaces_the_games_and_adds_looks(self):
        art = self.tmp / "games" / "test" / "markers"
        arrow((10, 120, 220, 255)).save(art / "cave.png")
        arrow().save(art / "player-female.png")
        arrow().save(art / "player-male.png")
        manifest = self.build()
        self.assertEqual(manifest["categories"]["cave"], "game:item-marker-cave")
        self.assertEqual(manifest["players"], [
            {"id": "female", "name": "Female", "icon": "game:marker-player-female"},
            {"id": "male", "name": "Male", "icon": "game:marker-player-male"},
        ])
        self.assertIn("game:marker-player-female", manifest["pointing"])
        self.assertFalse((self.out / "icons" / "game" / "marker-cave.png").exists())

    def test_rebuilding_leaves_no_old_pictures(self):
        self.build()
        arrow((10, 120, 220, 255)).save(self.tmp / "games" / "test" / "markers" / "cave.png")
        self.build()
        names = sorted(p.name for p in (self.out / "icons" / "game").iterdir())
        self.assertNotIn("marker-cave.png", names)
        self.assertIn("item-marker-cave.png", names)

    def test_a_drawn_icon_that_is_not_there_stops_it(self):
        self.game.categories["new"] = MADE
        with self.assertRaises(SystemExit):
            self.build()

    def test_a_picture_the_game_lacks_stops_it(self):
        self.game.categories["new"] = "Missing"
        with self.assertRaises(SystemExit):
            self.build()

    def test_the_same_slot_twice_stops_it(self):
        art = self.tmp / "games" / "test" / "markers"
        arrow().save(art / "cave.png")
        (art / "cave.svg").write_text("<svg xmlns='http://www.w3.org/2000/svg'/>")
        with self.assertRaises(ValueError):
            self.build()


class SetsTest(unittest.TestCase):
    def test_every_drawn_icon_is_there(self):
        for game_id, game in markers.GAMES.items():
            art = markers.own_art(game_id)
            slots = {**game.categories, "player": game.player, "friend": game.friend}
            made = {slot for slot, source in slots.items() if source == MADE}
            self.assertEqual(made - art.keys(), set(), game_id)

    def test_every_category_is_the_games(self):
        root = Path(markers.ROOT) / "games"
        for game_id, game in markers.GAMES.items():
            with open(root / game_id / "game.json", encoding="utf-8") as f:
                ids = {c["id"] for c in json.load(f)["categories"]}
            self.assertEqual(set(game.categories) - ids, set(), game_id)


if __name__ == "__main__":
    unittest.main()
