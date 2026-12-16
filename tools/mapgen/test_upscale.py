import os
import sys
import unittest
from unittest import mock

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import upscale  # noqa: E402


def stand_in(change=lambda picture: picture):
    """The program's part, done by a plain filter."""
    def run(_program: str, folder: str, out: str) -> None:
        for name in os.listdir(folder):
            with Image.open(os.path.join(folder, name)) as tile:
                change(tile.resize((tile.width * upscale.SCALE, tile.height * upscale.SCALE), Image.LANCZOS)).save(os.path.join(out, name))
    return run


def painting(width: int, height: int) -> Image.Image:
    """A smooth picture, where a seam would show."""
    across, down = np.meshgrid(np.linspace(40, 200, width), np.linspace(30, 220, height))
    return Image.fromarray(np.stack([across, down, (across + down) / 2], axis=-1).astype(np.uint8))


class Enlarge(unittest.TestCase):
    def test_tiles_come_back_in_their_places(self):
        image = painting(upscale.TILE + 90, upscale.TILE // 2)
        out = upscale.enlarge(image, "", stand_in())
        self.assertEqual(out.size, (image.width * 4, image.height * 4))
        whole = np.asarray(image.resize(out.size, Image.LANCZOS)).astype(int)
        self.assertLessEqual(np.abs(np.asarray(out).astype(int) - whole).max(), 2)

    def test_keeps_the_paintings_colours(self):
        image = painting(200, 200)
        tinted = stand_in(lambda p: Image.fromarray(np.clip(np.asarray(p).astype(int) + (25, -20, 10), 0, 255).astype(np.uint8)))
        out = np.asarray(upscale.enlarge(image, "", tinted)).astype(int)
        whole = np.asarray(image.resize((800, 800), Image.LANCZOS)).astype(int)
        self.assertLessEqual(np.abs(out - whole).max(), 2)

    def test_takes_colours_from_no_further_than_it_reads(self):
        image = Image.fromarray(np.random.default_rng(1).integers(0, 256, (300, 300, 3), dtype=np.uint8))
        darker = stand_in(lambda p: Image.fromarray((np.asarray(p) * 0.8).astype(np.uint8)))
        out = np.asarray(upscale.enlarge(image, "", darker))
        with mock.patch.object(upscale, "BLUR", upscale.MARGIN):
            np.testing.assert_array_equal(out, np.asarray(upscale.enlarge(image, "", darker)))

    def test_keeps_what_is_see_through(self):
        image = painting(64, 64)
        alpha = Image.new("L", image.size, 255)
        alpha.paste(0, (0, 0, 32, 64))
        image.putalpha(alpha)
        out = upscale.enlarge(image, "", stand_in())
        self.assertEqual(out.mode, "RGBA")
        self.assertEqual([out.getpixel((x, 100))[3] for x in (20, 230)], [0, 255])

    def test_refuses_a_picture_of_another_size(self):
        with self.assertRaises(ValueError):
            upscale.enlarge(painting(64, 64), "", stand_in(lambda p: p.resize((10, 10))))

    def test_refuses_a_blank_picture(self):
        with self.assertRaises(RuntimeError):
            upscale.enlarge(painting(64, 64), "", stand_in(lambda p: Image.new("RGB", p.size)))


if __name__ == "__main__":
    unittest.main()
