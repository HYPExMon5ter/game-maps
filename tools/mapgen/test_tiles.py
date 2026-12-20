"""Additional close-up levels must not change the original map or its tile grid."""
import os
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import grounded2
from tiles import match_tile_edges, write_tiles


class DetailTilesTest(unittest.TestCase):
    def test_overview_is_unchanged(self):
        overview = Image.new("RGBA", (512, 512), (0, 120, 0, 255))
        detail = Image.new("RGBA", (1024, 1024), (220, 0, 0, 255))
        with tempfile.TemporaryDirectory() as before, tempfile.TemporaryDirectory() as after:
            self.assertEqual(write_tiles(overview, before, 3, 3, 3), (3, 4))
            self.assertEqual(write_tiles(overview, after, 3, 3, 3, detail=detail), (3, 5))
            for path in Path(before).rglob("*.webp"):
                self.assertEqual(path.read_bytes(), (Path(after) / path.relative_to(before)).read_bytes())
            level = Path(after) / "tiles/surface/5"
            self.assertEqual(len(list(level.rglob("*.webp"))), 16)
            with Image.open(level / "12/12.webp") as tile:
                self.assertGreater(tile.getpixel((128, 128))[0], 200)

    def test_close_up_can_cover_more_than_the_closest_zoom(self):
        overview = Image.new("RGB", (512, 512), (0, 120, 0))
        detail = Image.new("RGB", (1024, 1024), (220, 0, 0))
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(write_tiles(overview, out, 3, 3, 3, detail=detail, detail_zooms=2), (3, 5))
            for name, channel in (("3/3/3.webp", 1), ("4/6/6.webp", 0)):
                with Image.open(Path(out) / "tiles/surface" / name) as tile:
                    self.assertGreater(tile.getpixel((125, 55))[channel], 110)

    def test_native_resolution_detail_leaves_lower_zooms_alone(self):
        overview = Image.new("RGB", (512, 512), (0, 120, 0))
        detail = Image.new("RGB", overview.size, (220, 0, 0))
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(write_tiles(overview, out, 3, 3, 3, detail=detail), (3, 4))
            for name, channel in (("3/3/3.webp", 1), ("4/6/6.webp", 0)):
                with Image.open(Path(out) / "tiles/surface" / name) as tile:
                    self.assertGreater(tile.getpixel((125, 55))[channel], 110)

    def test_open_sea_has_no_close_up_of_its_own(self):
        # Getting darker with depth, which enlarging the level above shows just as well.
        sea = Image.linear_gradient("L").resize((1024, 1024), Image.BICUBIC).convert("RGB")
        sea.paste((200, 180, 120), (300, 300, 400, 400))
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(write_tiles(sea, out, 3, 3, 3), (3, 5))
            written = {p.relative_to(Path(out) / "tiles/surface").as_posix() for p in Path(out).rglob("*.webp")}
            # The island's close-up, and every tile of the levels above to fall back on.
            self.assertEqual(sum(p.startswith("5/") for p in written), 1)
            self.assertIn("5/13/13.webp", written)
            self.assertEqual(sum(p.startswith("4/") for p in written), 4)

    def test_gaps_stay_open_further_out(self):
        picture = Image.new("RGBA", (1024, 1024), (0, 120, 0, 255))
        picture.paste((0, 0, 0, 0), (300, 0, 304, 1024))
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(write_tiles(picture, out, 3, 3, 3, gap=4), (3, 5))
            def gap(z, x):
                with Image.open(Path(out) / f"tiles/surface/{z}/{x}/{3 * 2 ** (z - 3)}.webp") as tile:
                    return sum(tile.getpixel((i, 9))[3] < 230 for i in range(256))  # what the app cuts out
            self.assertLessEqual(gap(5, 13), 6)  # as drawn
            self.assertGreaterEqual(gap(4, 6), 8)
            self.assertGreaterEqual(gap(3, 3), 8)

    def test_different_grid_is_rejected(self):
        overview = Image.new("RGBA", (256, 256))
        with tempfile.TemporaryDirectory() as out:
            for image in (Image.new("RGB", (512, 512)), Image.new("RGBA", (512, 256))):
                with self.assertRaises(ValueError):
                    write_tiles(overview, out, 3, 3, 3, detail=image)

    def test_detail_edges_meet_at_the_boundary_and_four_way_crossings(self):
        im = Image.new("RGBA", (512, 512), "white")
        im.paste((0, 0, 0, 0), (0, 0, 256, 256))
        level = im.convert("RGBa")
        match_tile_edges(level)
        self.assertEqual(level.getpixel((255, 40)), level.getpixel((256, 40)))
        self.assertEqual(level.getpixel((40, 255)), level.getpixel((40, 256)))
        self.assertEqual(len({level.getpixel((x, y)) for x in (255, 256) for y in (255, 256)}), 1)
        self.assertEqual(level.getpixel((254, 254)), (0, 0, 0, 0))
        self.assertEqual(level.convert("RGBA").getpixel((255, 40))[:3], (255, 255, 255))

    def test_a_piece_of_a_level_with_a_margin_meets_at_its_tiles_edges(self):
        im = Image.new("RGBA", (300, 40), "white")
        im.paste((0, 0, 0, 255), (0, 0, 22, 40))  # a tile's last pixels, in a 22 pixel margin
        level = im.convert("RGBa")
        match_tile_edges(level, first=22)
        self.assertEqual(level.getpixel((21, 5)), level.getpixel((22, 5)))
        self.assertEqual(level.getpixel((20, 5)), (0, 0, 0, 255))
        self.assertEqual(level.getpixel((23, 5)), (255, 255, 255, 255))

    def test_sharpening_preserves_the_shoreline(self):
        image = Image.new("RGBA", (16, 16), (240, 160, 40, 127))
        image.paste((20, 30, 40, 255), (0, 0, 8, 16))
        sharp = grounded2.close_up(image)
        self.assertEqual(sharp.getchannel("A").tobytes(), image.getchannel("A").tobytes())
        self.assertGreater(sharp.getpixel((8, 4))[1], image.getpixel((8, 4))[1])


if __name__ == "__main__":
    unittest.main()
