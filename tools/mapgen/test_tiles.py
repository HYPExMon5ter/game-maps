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

    def test_native_resolution_detail_leaves_lower_zooms_alone(self):
        overview = Image.new("RGB", (512, 512), (0, 120, 0))
        detail = Image.new("RGB", overview.size, (220, 0, 0))
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(write_tiles(overview, out, 3, 3, 3, detail=detail), (3, 4))
            for name, channel in (("3/3/3.webp", 1), ("4/6/6.webp", 0)):
                with Image.open(Path(out) / "tiles/surface" / name) as tile:
                    self.assertGreater(tile.getpixel((125, 55))[channel], 110)

    def test_relief_is_only_applied_at_the_closest_zoom(self):
        src = Image.new("RGB", (512, 512), (80, 120, 60))
        src.paste((115, 155, 95), (0, 0, 300, 512))
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            write_tiles(src, a, 3, 3, 3)
            write_tiles(src, b, 3, 3, 3, relief=True)
            for path in ("tiles/surface/3/3/3.webp", "tiles/surface/4/7/6.webp"):
                same = (Path(a) / path).read_bytes() == (Path(b) / path).read_bytes()
                self.assertEqual(same, "/3/3/" in path)
        self.assertEqual(src.getpixel((300, 0)), (80, 120, 60))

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

    def test_sharpening_preserves_the_shoreline(self):
        image = Image.new("RGBA", (16, 16), (240, 160, 40, 127))
        image.paste((20, 30, 40, 255), (0, 0, 8, 16))
        sharp = grounded2.close_up(image)
        self.assertEqual(sharp.getchannel("A").tobytes(), image.getchannel("A").tobytes())
        self.assertGreater(sharp.getpixel((8, 4))[1], image.getpixel((8, 4))[1])


if __name__ == "__main__":
    unittest.main()
