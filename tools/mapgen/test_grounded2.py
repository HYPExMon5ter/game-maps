"""Tests for the Grounded 2 map: python -I -m unittest discover -s tools/mapgen"""
import os
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import grounded2  # noqa: E402

PARK = {"minX": -254749.0, "minY": -135000.0, "maxX": 76250.0, "maxY": 195999.0}
ABYSS = {"minX": 159500.0, "minY": 137500.0, "maxX": 284500.0, "maxY": 262500.0}


class Projection(unittest.TestCase):
    def test_union_is_the_square_holding_both_maps(self):
        square = grounded2.union([PARK, ABYSS])
        self.assertEqual((square["minX"], square["minY"]), (PARK["minX"], PARK["minY"]))
        self.assertEqual(square["maxX"] - square["minX"], square["maxY"] - square["minY"])
        self.assertEqual(square["maxX"], ABYSS["maxX"])

    def test_east_is_unreal_y_and_north_unreal_x(self):
        p = grounded2.projection({"minX": -100.0, "minY": -300.0, "maxX": 900.0, "maxY": 700.0})
        self.assertEqual((p["east"], p["north"], p["up"]), ("x", "z", "y"))
        self.assertEqual((p["minEast"], p["maxEast"], p["minNorth"], p["maxNorth"]), (-3.0, 7.0, -1.0, 9.0))

    def test_places_each_map_at_its_bounds(self):
        square = grounded2.union([PARK, ABYSS])
        left, top, width, height = grounded2.placement(square, PARK, 1000)
        self.assertEqual((left, top), (0, 0))
        self.assertEqual(width, height)
        left, top, _, _ = grounded2.placement(square, ABYSS, 1000)
        self.assertGreater(left, 700)
        self.assertGreater(top, 450)


class Terrain(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        (self.folder / "terrain").mkdir()
        # North runs across the texture, east down. The 3rd byte is unrelated.
        east, north = np.indices((5, 5))
        raw = (north + 2 * east - 4) * 128 + 32768
        img = Image.fromarray(np.stack([raw >> 8, raw & 255, east * 5], axis=2).astype(np.uint8))
        img.save(self.folder / "terrain/0.png")
        img.save(self.folder / "terrain/1.png")
        park = dict(north=0, east=0, up=10, landscape="park", side=5, low=-4, high=8)
        abyss = dict(park, north=4, east=4, up=-10, landscape="abyss")
        room = dict(park, side=3, landscape="room")
        self.data = dict(
            mapBounds=dict(minX=0, minY=0, maxX=400, maxY=400),
            abyssBounds=dict(minX=400, minY=400, maxX=800, maxY=800),
            terrain=[park, abyss, room],
        )

    def test_pixel_centres_face_north_and_ignore_underground_grids(self):
        grid = grounded2.terrain_grid(self.folder, self.data, 8)
        self.assertTrue(np.isfinite(grid).all())
        self.assertEqual(float(grid[7, 0]), 7.5)
        self.assertEqual(float(grid[6, 0]), 8.5)
        self.assertEqual(float(grid[7, 1]), 9.5)
        self.assertEqual(float(grid[3, 4]), -12.5)
        self.assertEqual(float(grid[0, 7]), -3.5)

    def test_bad_landscape_texture_or_missing_surface_is_rejected(self):
        path = self.folder / "terrain/0.png"
        park = self.data["terrain"][0]
        for invalid in (dict(park, low=0), dict(park, high=7), dict(park, side=4)):
            with self.assertRaises(ValueError):
                grounded2.landscape_height(path, invalid)
        with self.assertRaises(ValueError):
            grounded2.surface_landscape([park], self.data["abyssBounds"])
        self.data["terrain"][1]["landscape"] = "park"
        with self.assertRaises(ValueError):
            grounded2.terrain_grid(self.folder, self.data, 8)


class Underground(unittest.TestCase):
    def setUp(self):
        world = dict(minX=0, minY=0, maxX=80000, maxY=80000)
        # Ground at 0, with a pond's basin 20 m deep in the north-west.
        ground = np.zeros((80, 80), dtype=np.float32)
        ground[:10, :10] = -20
        self.place = grounded2.Place(ground, np.zeros_like(ground), world, world, dict(world, minX=1e9))

    def zone(self, zone, name, north, east, up, half=1000.0):
        return dict(zone=zone, name=name, middle=[north, east, up], sides=[[half, 0, 0], [0, half * 2, 0], [0, 0, half / 2]])

    def test_rooms_are_the_named_zones_below_the_ground(self):
        rooms, names, indoors = grounded2.underground_rooms([
            self.zone("Den_1", "Den", 40000, 40000, -2000),
            self.zone("Den_Area", "Den", 40000, 40000, -2000),
            self.zone("Hill", "Hill", 40000, 40000, 1000),
            self.zone("Statue_Lab", "Lab", 40000, 40000, 1000),
            self.zone("Yard", "Yard", 40000, 40000, -2000, half=30000),
            self.zone("Pond", "Pond", 79000, 1000, -2100),
        ], self.place)
        self.assertEqual(names, ["Den", "Lab"])
        self.assertEqual(indoors.tolist(), [False, True])
        self.assertEqual(rooms.middles[0].tolist(), [400, -20, 400])
        self.assertEqual(rooms.half[0].tolist(), [10, 20, 5])

    def test_the_park_areas_are_biomes_the_smaller_one_where_they_overlap(self):
        zones = [
            self.zone("Yard_Area", "Yard", 40000, 40000, 1000, half=20000),
            self.zone("Den_Area", "Den", 40000, 40000, 1000, half=6000),
            # High above the ground, as an area's box can be over a dip in it.
            self.zone("Hill_Area", "Hill", 70000, 40000, 30000, half=6000),
            self.zone("Den_1", "Den", 10000, 10000, 1000),
        ]
        grid = grounded2.area_biomes(zones, self.place, {"Yard": 1, "Den": 2, "Hill": 3}, side=8)
        expected = np.zeros((8, 8), dtype=int)
        expected[2:6] = 1
        expected[3:5, 3:5] = 2
        expected[6:8, 3:5] = 3
        self.assertEqual(grid.tolist(), expected.tolist())
        with self.assertRaises(SystemExit):
            grounded2.area_biomes(zones, self.place, {"Yard": 1}, side=8)

    def test_a_sheet_of_a_zone_keeps_some_thickness(self):
        rooms, _, _ = grounded2.underground_rooms([dict(self.zone("Den_1", "Den", 40000, 40000, -2000), sides=[[1000, 0, 0], [0, 0.3, 0], [0, 0, 0.2]])], self.place)
        self.assertEqual(rooms.half[0].round(6).tolist(), [10, 0.1, 0.1])
        area = grounded2.areas(rooms, ["Den"])[0]
        self.assertTrue(all(any(abs(v) >= 0.1 for v in area["rooms"][0][k:k + 3]) for k in (3, 6, 9)))

    def test_bounds_and_the_room_a_point_is_in(self):
        rooms = grounded2.Rooms(np.array([[0.0, 0, 0], [30, 0, 0]]), np.tile(np.eye(3) * 10, (2, 1, 1)))
        low, high = rooms.bounds()
        self.assertEqual((low.tolist(), high.tolist()), ([-10, -10, -10], [40, 10, 10]))
        self.assertEqual(rooms.holding(np.array([[0.0, 0, 0], [35, 0, 0], [21, 0, 0], [0, 50, 0]]), 2.0).tolist(), [0, 1, 1, -1])

    def test_a_kit_is_kept_where_it_runs_on_buried_past_the_rooms(self):
        # A tunnel of floor tiles (kind 0) runs east out of a den and on under the ground; a
        # stone (kind 1) lies beside it. Grass (kind 2) grows over the den's way in.
        rooms = grounded2.Rooms(np.array([[400.0, -20, 400], [600, -20, 600], [200, -20, 200]]), np.tile(np.eye(3) * 10, (3, 1, 1)))
        tiles = [(400.0 + 4 * i, -25, 400) for i in range(12)]
        lows = np.array([*tiles, (300, -25, 300), (400, -5, 400), (600, -25, 600), (200, -25, 200), (402, 0, 400)])
        kinds = np.array([0] * 12 + [1, 1, 0, 0, 2])
        low, high = lows, lows + [4, 1, 4]
        kept, kit = grounded2.room_copies(kinds, low, high, rooms, ["Den", "Burrow", "Pit"], np.zeros(3, dtype=bool), self.place)
        self.assertTrue(kept[:12].all())
        self.assertEqual(kept[12:].tolist(), [False, True, True, True, False])
        self.assertEqual(kit.tolist(), [True] * 12 + [False, False, True, True, False])

    def test_touching_spreads_only_through_what_may_be_added(self):
        low = np.array([[0.0, 0, 0], [4.2, 0, 0], [8.4, 0, 0], [30, 0, 0]])
        high = low + 4
        out = grounded2.touching(low, high, np.array([True, False, False, False]), np.array([False, True, True, True]))
        self.assertEqual(out.tolist(), [True, True, True, False])
        out = grounded2.touching(low, high, np.array([True, False, False, False]), np.array([False, False, True, True]))
        self.assertEqual(out.tolist(), [True, False, False, False])

    def test_what_is_seen_from_outside_is_the_shell_not_its_inside(self):
        # A hollow cube 20 m wide with a small cube in its middle.
        side = np.arange(-10.0, 10.5, 1.0)
        a, b = (v.ravel() for v in np.meshgrid(side, side))
        shell = np.concatenate([np.stack(p, axis=1) for s in (-10.0, 10.0) for p in ((np.full_like(a, s), a, b), (a, np.full_like(a, s), b), (a, b, np.full_like(a, s)))])
        inner = np.stack([v.ravel() for v in np.meshgrid(*[np.arange(-1.0, 1.5, 1.0)] * 3)], axis=1)
        points = np.concatenate([shell, inner])
        owners = np.r_[np.zeros(len(shell), dtype=int), np.ones(len(inner), dtype=int)]
        shell_seen, inner_seen = grounded2.seen_from_outside(points, owners, 2)
        self.assertGreater(shell_seen, 0.6)
        self.assertEqual(inner_seen, 0)

    def test_copies_come_by_model(self):
        meshes, copies = np.array([5, 2, 5, 2, 7]), np.array([0, 3, 1, 4, 9])
        out = grounded2.by_model(meshes, copies, np.array([True, True, True, False, False]))
        self.assertEqual({m: (c.tolist(), at.tolist()) for m, (c, at) in out.items()}, {2: ([3], [1]), 5: ([0, 1], [0, 2])})

    def test_a_turned_room_holds_what_is_in_its_box(self):
        d = 0.5 ** 0.5
        rooms = grounded2.Rooms(np.array([[0.0, 0.0, 0.0]]), np.array([[[50 * d, 0, 50 * d], [5 * d, 0, -5 * d], [0, 5.0, 0]]]))
        points = np.array([[30.0, 0, 30], [30, 0, 0], [6, 0, 0], [8, 0, 0]])
        self.assertEqual(rooms.contain(points).tolist(), [True, False, True, False])
        self.assertEqual(rooms.contain(points, 1.0).tolist(), [True, False, True, True])

    def test_rooms_hold_the_points_any_one_of_them_holds(self):
        random = np.random.default_rng(3)
        turns = np.linalg.qr(random.normal(size=(40, 3, 3)))[0]
        rooms = grounded2.Rooms(random.uniform(-100, 100, (40, 3)), turns * random.uniform(1, 20, (40, 3, 1)))
        points = random.uniform(-120, 120, (5000, 3))
        for margin in (0.0, 8.0):
            self.assertEqual(rooms.contain(points, margin).tolist(), (rooms.holding(points, margin) >= 0).tolist())

    def test_places_are_listed_once_with_all_their_rooms(self):
        rooms = grounded2.Rooms(np.array([[0.0, 0, 0], [100, -10, 0], [5, 5, 5]]), np.tile(np.eye(3) * 10, (3, 1, 1)))
        den, lab = grounded2.areas(rooms, ["O.G.R.R. Lab", "O.G.R.R. Lab", "Den"])
        self.assertEqual((den["id"], lab["id"], len(lab["rooms"])), ("den", "o-g-r-r-lab", 2))
        self.assertEqual((lab["min"], lab["max"]), ([-10, -20, -10], [110, 10, 10]))
        self.assertEqual(lab["rooms"][1], [100, -10, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10])

    def test_water_is_cut_to_the_rooms_around_it(self):
        rooms = grounded2.Rooms(np.array([[0.0, 0, 0]]), np.eye(3)[None] * 6)
        positions, faces = grounded2.level_sheet(np.array([-90.0, -1, -90]), np.array([90.0, -1, 90]), rooms)
        self.assertEqual((positions[:, [0, 2]].min(), positions[:, [0, 2]].max()), (-6, 6))
        self.assertEqual((len(positions), len(faces)), (64, 32))
        self.assertTrue((positions[:, 1] == -1).all())
        self.assertEqual(len(grounded2.level_sheet(np.array([50.0, -1, 50]), np.array([90.0, -1, 90]), rooms)[1]), 0)

    def test_open_water_is_above_the_ground_somewhere(self):
        self.assertTrue(self.place.in_the_open(np.array([0.0, -5, 600]), np.array([50.0, -5, 800])))
        self.assertFalse(self.place.in_the_open(np.array([300.0, -5, 300]), np.array([350.0, -5, 350])))
        self.place.outside[:] = 1
        self.assertFalse(self.place.in_the_open(np.array([0.0, -5, 600]), np.array([50.0, -5, 800])))


class Compose(unittest.TestCase):
    def test_north_up_puts_unreal_x_at_the_top(self):
        # A painting with a mark at its +X edge (right) ends up with the mark at the top.
        painting = Image.new("RGBA", (10, 10), (0, 0, 0, 0))
        painting.putpixel((9, 5), (255, 0, 0, 255))
        square = {"minX": 0.0, "minY": 0.0, "maxX": 10.0, "maxY": 10.0}
        image = grounded2.compose([(painting, square)], square, 10)
        self.assertEqual(image.getpixel((5, 0))[:3], (255, 0, 0))

    def test_a_painting_may_reach_past_the_map(self):
        painting = Image.new("RGBA", (10, 10), (0, 0, 0, 255))
        painting.putpixel((2, 1), (255, 0, 0, 255))
        # Its first two columns (south) and its first row (west) are off the map.
        square = {"minX": 2.0, "minY": 1.0, "maxX": 12.0, "maxY": 11.0}
        image = grounded2.compose([(painting, {"minX": 0.0, "minY": 0.0, "maxX": 10.0, "maxY": 10.0})], square, 10)
        self.assertEqual(image.getpixel((0, 9))[:3], (255, 0, 0))
        self.assertEqual(image.getpixel((5, 0))[3], 0)



class Models(unittest.TestCase):
    """A 400 m square map with the park in its south-west and the Abyss in its north-east."""

    def setUp(self):
        ground = np.zeros((40, 40), np.float32)
        outside = np.full((40, 40), 200.0)
        outside[20:, :20] = 0.0
        outside[:20, 20:] = 0.0
        outside[15:20, :20] = 100.0
        self.place = grounded2.Place(ground, outside, {"minX": 0.0, "minY": 0.0, "maxX": 40000.0, "maxY": 40000.0},
                                     {"minX": 0.0, "minY": 0.0, "maxX": 20000.0, "maxY": 20000.0},
                                     {"minX": 20000.0, "minY": 20000.0, "maxX": 40000.0, "maxY": 40000.0})

    def seen(self, middle, size):
        middle, half = np.array([middle], float), np.array([size], float) / 2
        return bool(self.place.in_sight(middle - half, middle + half)[0])

    def test_a_copys_matrix_takes_its_mesh_to_the_map(self):
        # Unreal's X is north and its Y east.
        m = grounded2.map_matrices(np.array([[[1, 0, 0], [0, 1, 0], [0, 0, 1], [1000, 2000, 300]]], np.float32))[0]
        np.testing.assert_allclose(m @ [100, 200, 50, 1], [22, 3.5, 11], atol=1e-5)

    def test_cells_run_from_the_north_west_and_stop_at_the_edge(self):
        row, column = self.place.cells(np.array([5.0, 395.0, 900.0]), np.array([395.0, 5.0, -50.0]))
        self.assertEqual((row.tolist(), column.tolist()), ([0, 39, 39], [0, 39, 39]))

    def test_only_what_stands_where_the_map_shows_it_is_in_sight(self):
        self.assertTrue(self.seen((50, 5, 50), (10, 10, 10)))
        self.assertFalse(self.seen((50, -30, 50), (10, 10, 10)))  # a lab under the park
        self.assertFalse(self.seen((50, 5, 220), (10, 10, 10)))  # past the fence
        self.assertTrue(self.seen((50, 200, 220), (40, 400, 40)))  # a tree whose branches reach over it
        self.assertFalse(self.seen((100, 50, 100), (2000, 100, 2000)))  # the sky

    def test_the_roof_of_the_abyss_is_left_out(self):
        self.assertTrue(self.seen((300, 5, 300), (10, 10, 10)))
        self.assertFalse(self.seen((300, grounded2.ROOF + 20, 300), (10, 10, 10)))

    def test_a_masked_part_takes_its_own_colour(self):
        texture = np.full((1, 2, 4), 255, np.uint8)
        mask = np.zeros((1, 2, 4), np.uint8)
        mask[0, 1, 1] = 255
        material = {"color": [1, 1, 1], "masked": [[1, 1, 1], [0, 0, 1], [1, 1, 1]]}
        plain, blue = grounded2.dyed(texture, material, mask, (3, 3, 3))[0]
        self.assertEqual(plain[0], plain[2])
        self.assertEqual((blue[0], blue[2], blue[3]), (0, plain[2], 255))

    def test_a_brighter_light_never_burns_out(self):
        dim, bright = grounded2.lit([0.5], 1.0)[0], grounded2.lit([0.5], 4.0)[0]
        self.assertLess(dim, bright)
        self.assertLess(bright, 1)

    def test_what_glows_washes_out(self):
        paint, glow = grounded2.lit([0.9, 0, 1], 1.0), grounded2.lit([27, 0, 30], 1.0)
        self.assertEqual(paint[1], 0)
        self.assertGreater(glow[1], 0.9)

    def test_points_cover_a_surface(self):
        corners = np.float32([[0, 0, 0], [10, 0, 0], [0, 0, 10], [10, 0, 10]])
        still, half = np.eye(3, 4), np.eye(3, 4) / 2
        half[:, 3] = (100, 0, 0)
        points = grounded2.scattered(corners, np.array([[0, 1, 2], [1, 3, 2]]), np.stack([half, still]), 1.0)
        self.assertEqual(points.shape, (2, 100, 3))
        self.assertEqual(np.unique(np.floor(points[1][:, [0, 2]] / 5), axis=0).tolist(), [[0, 0], [0, 1], [1, 0], [1, 1]])
        np.testing.assert_allclose(points[0], points[1] / 2 + (100, 0, 0))


class Ground(unittest.TestCase):
    def test_what_is_under_a_tall_thing_comes_from_around_it(self):
        image = Image.new("RGBA", (64, 64), (90, 120, 40, 255))
        image.paste((10, 20, 200, 255), (24, 24, 40, 40))
        hidden = np.zeros((64, 64), bool)
        hidden[24:40, 24:40] = True
        out = np.asarray(grounded2.uncovered(image, hidden)).astype(int)
        self.assertTrue((np.abs(out[32, 32] - (90, 120, 40, 255)) <= 2).all())
        self.assertEqual(out[2, 2].tolist(), [90, 120, 40, 255])

    def test_the_painting_stays_sharp_where_nothing_stands(self):
        grass = np.zeros((64, 64, 4), np.uint8)
        grass[:] = (90, 120, 40, 255)
        grass[::2, ::2, 1] = 220
        covered = np.zeros((32, 32), bool)
        covered[:, 20:] = True
        out = np.asarray(grounded2.under_models(Image.fromarray(grass), covered, 1.0)).astype(int)
        np.testing.assert_array_equal(out[:, :34], grass[:, :34])
        self.assertLess(np.ptp(out[8:56, 48:56, 1]), 4)

    def test_the_rim_fades_out(self):
        alpha = np.asarray(grounded2.faded_rim(Image.new("RGBA", (20, 20), (1, 2, 3, 255)), 5).getchannel("A"))
        self.assertEqual((alpha[0, 10], alpha[10, 19], alpha[10, 10]), (0, 0, 255))


if __name__ == "__main__":
    unittest.main()
