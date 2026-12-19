"""The Long Dark's atlas: its transform, the island's layout, scene names and regions, floor plan cuts."""
import itertools
import json
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tld  # noqa: E402
import tld_floorplan as floorplan  # noqa: E402
import tld_island as island  # noqa: E402
import tld_surface as surface  # noqa: E402

ATLAS_JSON = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "games", "the-long-dark", "atlas.json")


class Transform(unittest.TestCase):
    def test_rotation_is_counter_clockwise_seen_from_above(self):
        east, north = island.rotate(1.0, 0.0, 90.0)
        self.assertAlmostEqual(east, 0.0)
        self.assertAlmostEqual(north, 1.0)
        east, north = island.rotate(1.0, 0.0, -90.0)
        self.assertAlmostEqual(north, -1.0)

    def test_a_scene_is_turned_then_moved(self):
        scene = {"offset": [1000, -500], "rotation": -90}
        east, north = island.to_atlas(scene, 10.0, 20.0)
        self.assertAlmostEqual(east, 1020.0)
        self.assertAlmostEqual(north, -510.0)
        self.assertEqual(island.to_atlas({"offset": [3, 4]}, 1.0, 2.0), (4.0, 6.0))

    def test_the_renderer_places_meshes_as_the_atlas_does(self):
        matrix = surface.place_matrix(-90.0, (1000.0, -500.0))
        east, _, north, _ = matrix @ np.array([10.0, 5.0, 20.0, 1.0], np.float32)
        self.assertAlmostEqual(float(east), 1020.0, places=3)
        self.assertAlmostEqual(float(north), -510.0, places=3)

    def test_a_turned_scene_is_still_lit_from_the_maps_north_west(self):
        for turn in (0.0, 37.0, -90.0):
            sun = surface.scene_sun(turn)
            east, north = island.rotate(sun[0], sun[2], turn)
            self.assertAlmostEqual(east, surface.SUN[0], places=5)
            self.assertAlmostEqual(north, surface.SUN[2], places=5)


def two_regions():
    """Two square regions of land side by side, each with an exit into the other."""
    land = np.array([(x, z) for x in range(0, 1001, 50) for z in range(0, 1001, 50)], np.float64)
    world = {"scenes": {
        "A": {"entries": [{"kind": "door", "name": "ToB", "position": [1000, 0, 500], "props": {"target": "B", "arrival": "FromA"}},
                          {"kind": "arrival", "name": "FromB", "position": [990, 0, 500], "props": {}}]},
        "B": {"entries": [{"kind": "door", "name": "ToA", "position": [0, 0, 500], "props": {"target": "A", "arrival": "FromB"}},
                          {"kind": "arrival", "name": "FromA", "position": [10, 0, 500], "props": {}}]},
    }}
    return world, {"A": land, "B": land}


class Layout(unittest.TestCase):
    def test_an_exit_is_found_with_where_it_lets_the_player_out(self):
        world, _ = two_regions()
        joins = island.joins(world, {"A", "B"})
        self.assertEqual({(j.a, j.at_a, j.b, j.at_b) for j in joins}, {("A", (1000.0, 500.0), "B", (10.0, 500.0)),
                                                                     ("B", (0.0, 500.0), "A", (990.0, 500.0))})

    def test_regions_are_moved_until_their_exits_meet(self):
        world, lands = two_regions()
        saved = dict(island.ANCHORS)
        try:
            # The game's world map has them on top of each other: the exits pull them apart.
            island.ANCHORS.update({"A": (0, 0), "B": (0, 0)})
            slots = island.solve([island.Region("A", (500.0, 500.0), 0.0), island.Region("B", (500.0, 500.0), 0.0)],
                                 island.joins(world, {"A", "B"}), lands)
        finally:
            island.ANCHORS.clear()
            island.ANCHORS.update(saved)
        # Within the room the fit keeps between two regions' land.
        errors = [e for _, e in island.join_errors(slots, island.joins(world, {"A", "B"}))]
        self.assertLess(max(errors), island.ROOM + 20.0)
        self.assertAlmostEqual(slots["B"]["offset"][0] - slots["A"]["offset"][0], 990.0, delta=island.ROOM + 20.0)
        self.assertAlmostEqual(slots["A"]["rotation"], 0.0, delta=3.0)

    def test_the_island_is_split_where_each_regions_land_is_nearest(self):
        _, lands = two_regions()
        slots = {"A": {"offset": [0, 0], "rotation": 0.0}, "B": {"offset": [1100, 0], "rotation": 0.0}}
        grounds = {"A": (-2000, -2000, 3000, 3000), "B": (-2000, -2000, 3000, 3000)}
        grid = island.Grid(-800.0, -800.0, 25.0, 140)
        owner, distance = island.territories(slots, lands, grounds, grid)
        row, col = grid.cell_of(np.array([500.0, 1600.0, 1050.0, -700.0]), np.array([500.0, 500.0, 500.0, -700.0]))
        a, b = owner[row, col][:2]
        self.assertEqual((a, b), (0, 1))  # sorted: A, then B
        self.assertIn(owner[row[2], col[2]], (0, 1))  # the gap between: one or the other
        self.assertEqual(owner[row[3], col[3]], -1)  # far from both: the background
        self.assertTrue(np.isinf(distance[owner < 0]).all())

    def test_a_regions_ground_ends_where_its_terrain_does(self):
        _, lands = two_regions()
        slots = {"A": {"offset": [0, 0], "rotation": 0.0}}
        grid = island.Grid(-800.0, -800.0, 25.0, 120)
        owner, _ = island.territories(slots, {"A": lands["A"]}, {"A": (-100, -100, 1100, 1100)}, grid)
        row, col = grid.cell_of(np.array([-300.0, 500.0]), np.array([500.0, 500.0]))
        self.assertEqual(list(owner[row, col]), [-1, 0])

    def test_an_outline_goes_round_its_cells(self):
        grid = island.Grid(100.0, 200.0, 10.0, 6)
        mask = np.zeros((6, 6), bool)
        mask[1:4, 2:5] = True  # rows 1-3 (from the north), columns 2-4
        poly = island.outline(mask, grid, tolerance=0.1)
        self.assertEqual(sorted(map(tuple, poly)), [(120.0, 220.0), (120.0, 250.0), (150.0, 220.0), (150.0, 250.0)])
        signed = sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(poly, poly[1:] + poly[:1]))
        self.assertGreater(signed, 0)  # counter-clockwise
        self.assertTrue(island.inside(poly, 130.0, 230.0))
        self.assertFalse(island.inside(poly, 160.0, 230.0))
        self.assertEqual(island.outline_box(mask, grid), (120.0, 220.0, 150.0, 250.0))

    def test_a_point_outside_an_outline_is_moved_just_inside(self):
        square = [[0, 0], [10, 0], [10, 10], [0, 10]]
        self.assertEqual(island.nearest_inside(square, 5.0, 5.0), (5.0, 5.0))
        east, north = island.nearest_inside(square, 15.0, 5.0)
        self.assertAlmostEqual(east, 8.0)
        self.assertAlmostEqual(north, 5.0)

    def test_interiors_go_in_rows_below_the_island_unturned(self):
        rects = {f"I{i}": (-5.0 - i, -3.0, 10.0 + 3 * i, 8.0 + i) for i in range(12)}
        order = sorted(rects)
        slots = island.place_interiors(rects, order, 0.0, -100.0, 200.0)
        boxes = {}
        for s, (x0, z0, x1, z1) in rects.items():
            self.assertEqual(slots[s]["rotation"], 0.0)
            e0, n0 = island.to_atlas(slots[s], x0, z0)
            e1, n1 = island.to_atlas(slots[s], x1, z1)
            self.assertGreaterEqual(e0, -1e-6)
            self.assertLessEqual(n1, -100.0 + 1e-6)
            boxes[s] = (e0, n0, e1, n1)
        for a, b in itertools.combinations(boxes.values(), 2):
            self.assertFalse(a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3])


def world(scenes: dict, regions: tuple[str, ...]) -> dict:
    """A world export with these scenes: name -> (display name key, doors to)."""
    return {
        "scenes": {name: {"nameLoc": loc, "outdoors": name in regions, "entries": [
            {"kind": "door", "name": "Door", "position": [0, 0, 0], "props": {"target": t, "arrival": ""}} for t in doors]}
            for name, (loc, doors) in scenes.items()},
        "regions": {r: {} for r in regions},
        "strings": {"LAKE": "Mystery Lake", "MARSH": "Forlorn Muskeg", "CAVE": "Cave", "CABIN": "Cabin", "BASEMENT": "Basement",
                    "OFFICE": "Camp Office"},
    }


SAMPLE = world({
    "LakeRegion": ("LAKE", ["CampOffice", "LakeCabinA", "LakeCabinA", "LakeCaveA", "MarshCaveB", "LakeCabinB"]),
    "MarshRegion": ("MARSH", ["MarshCaveB", "MarshCaveB", "MarshCaveC", "LakeCabinB", "LakeCabinB"]),
    "CampOffice": ("OFFICE", ["LakeRegion", "OfficeBasement"]),
    "OfficeBasement": ("BASEMENT", ["CampOffice"]),
    "LakeCabinA": ("CABIN", ["LakeRegion"]),
    "LakeCabinB": ("CABIN", ["LakeRegion"]),
    "LakeCaveA": ("CAVE", ["LakeRegion"]),
    "MarshCaveB": ("CAVE", ["MarshRegion"]),
    "MarshCaveC": ("CAVE", ["MarshRegion"]),
}, ("LakeRegion", "MarshRegion"))


class Scenes(unittest.TestCase):
    def test_an_interior_is_in_the_region_with_most_doors_into_it(self):
        regions = tld.interior_regions(SAMPLE)
        self.assertEqual(regions["CampOffice"], "LakeRegion")
        self.assertEqual(regions["MarshCaveB"], "MarshRegion")
        self.assertEqual(regions["LakeCabinB"], "MarshRegion")
        # Only the office leads into its basement.
        self.assertEqual(regions["OfficeBasement"], "LakeRegion")

    def test_names_are_unique_and_the_games_where_they_can_be(self):
        names = tld.scene_names(SAMPLE, tld.interior_regions(SAMPLE))
        self.assertEqual(len(set(names.values())), len(names))
        self.assertEqual(names["LakeRegion"], "Mystery Lake")
        self.assertEqual(names["CampOffice"], "Camp Office")
        self.assertEqual(names["OfficeBasement"], "Basement")
        self.assertEqual(names["LakeCaveA"], "Cave (Mystery Lake)")
        self.assertEqual(names["MarshCaveB"], "Cave (Mystery Lake – Forlorn Muskeg)")
        self.assertEqual(names["MarshCaveC"], "Cave (Forlorn Muskeg)")
        self.assertEqual(names["LakeCabinA"], "Cabin (Mystery Lake)")
        self.assertEqual(names["LakeCabinB"], "Cabin (Mystery Lake – Forlorn Muskeg)")

    def test_names_fall_back_to_the_scenes_letter_then_its_words(self):
        sample = world({
            "LakeRegion": ("LAKE", ["LakeCaveA", "LakeCaveB", "AshCaveB"]),
            "LakeCaveA": ("CAVE", []), "LakeCaveB": ("CAVE", []), "AshCaveB": ("CAVE", []),
        }, ("LakeRegion",))
        names = tld.scene_names(sample, tld.interior_regions(sample))
        self.assertEqual(names["LakeCaveA"], "Cave A")
        self.assertEqual(names["LakeCaveB"], "Lake Cave B")
        self.assertEqual(names["AshCaveB"], "Ash Cave B")

    def test_gear_pictures_are_named_by_item(self):
        self.assertEqual(tld.gear_item("GEAR_Hatchet (3)"), "Hatchet")
        self.assertEqual(tld.gear_item("GEAR_FlareA_2"), "FlareA")
        self.assertEqual(tld.gear_icon("GEAR_Hatchet"), "item-Hatchet")
        self.assertTrue(tld.gear_icon_path("GEAR_Knife").endswith("/ico_GearItem__Knife.png"))


class Plans(unittest.TestCase):
    def test_a_building_is_cut_a_storey_above_its_floor(self):
        cut = floorplan.cut_heights(floorplan.BUILDING, 1.0, np.zeros((1, 3), np.float32), (0.0, 0.0), (2, 3))
        np.testing.assert_allclose(cut, np.full((2, 3), 1.0 + floorplan.STOREY))

    def test_a_cave_is_cut_above_where_a_player_stands_nearby(self):
        standing = np.array([[0.5, 0.0, 0.5], [9.5, 20.0, 0.5]], np.float32)
        cut = floorplan.cut_heights(floorplan.CAVE, 0.0, standing, (0.0, 0.0), (1, 10))
        self.assertAlmostEqual(float(cut[0, 0]), 20.0 + floorplan.CAVE_HEADROOM)  # the higher of the two nearest
        standing = np.array([[0.5, 0.0, 0.5], [9.5, 20.0, 0.5], [1.5, 0.0, 0.5], [2.5, 0.0, 0.5]], np.float32)
        cut = floorplan.cut_heights(floorplan.CAVE, 0.0, standing, (0.0, 0.0), (1, 10))
        self.assertAlmostEqual(float(cut[0, 0]), floorplan.CAVE_HEADROOM)
        self.assertAlmostEqual(float(cut[0, 9]), 20.0 + floorplan.CAVE_HEADROOM)

    def test_triangles_facing_down_are_told_apart(self):
        pos = np.array([[0, 0, 0], [0, 0, 1], [1, 0, 0]], np.float32)
        tri = np.array([[0, 1, 2]], np.uint32)
        up = floorplan.normals(pos, tri, False)[0, 1]
        self.assertGreater(up, 0.9)
        self.assertLess(floorplan.normals(pos, tri, True)[0, 1], -0.9)


class Pack(unittest.TestCase):
    """The atlas in the repository, as the agent and the app read it."""

    def setUp(self):
        with open(ATLAS_JSON, encoding="utf-8") as f:
            self.scenes = json.load(f)["scenes"]

    def test_every_scene_has_a_unique_name_and_its_area(self):
        names = [s["name"] for s in self.scenes.values()]
        self.assertEqual(len(names), len(set(names)))
        for key, scene in self.scenes.items():
            self.assertIn(scene["kind"], ("region", "interior"))
            self.assertEqual(len(scene["bounds"]), 4, key)
            if scene["kind"] == "interior":
                self.assertEqual(self.scenes[scene["region"]]["kind"], "region", key)

    def test_regions_have_outlines_and_interiors_lie_off_the_island(self):
        regions = {k: s for k, s in self.scenes.items() if s["kind"] == "region"}
        for key, scene in regions.items():
            outline = np.array(scene["outline"])
            self.assertGreaterEqual(len(outline), 3, key)
            self.assertTrue(np.allclose(outline.min(axis=0), scene["bounds"][:2]), key)
            self.assertTrue(np.allclose(outline.max(axis=0), scene["bounds"][2:]), key)
        top = min(s["bounds"][1] for s in regions.values())
        boxes = {k: s["bounds"] for k, s in self.scenes.items() if s["kind"] == "interior"}
        for key, b in boxes.items():
            self.assertLess(b[3], top, key)
        for (a, ra), (b, rb) in itertools.combinations(boxes.items(), 2):
            self.assertFalse(ra[0] < rb[2] and rb[0] < ra[2] and ra[1] < rb[3] and rb[1] < ra[3], f"{a} and {b} overlap")

    def test_the_island_stops_at_its_level_and_the_floor_plans_go_deeper_off_it(self):
        drawn = {k for k, s in self.scenes.items() if s["kind"] == "interior"}
        source = tld.map_tiles(self.scenes, {k: {"bounds": [0, 0, 1, 1]} for k in drawn}, 6)
        self.assertEqual((source["minNativeZoom"], source["maxNativeZoom"]), (tld.TILE_ZOOM, tld.TILE_ZOOM + 6))
        [part] = source["parts"]
        self.assertEqual(part["maxNativeZoom"], tld.TILE_ZOOM + 6 + tld.PLAN_ZOOMS)
        self.assertEqual(source["maxZoom"], part["maxNativeZoom"] + tld.EXTRA_ZOOM)
        island_south = min(s["bounds"][1] for s in self.scenes.values() if s["kind"] == "region")
        self.assertLess(part["maxNorth"], island_south)
        for key in drawn:
            b = self.scenes[key]["bounds"]
            self.assertTrue(part["minEast"] <= b[0] and b[2] <= part["maxEast"] and part["minNorth"] <= b[1] and b[3] <= part["maxNorth"], key)
        # Without a drawn plan there's nothing deeper.
        self.assertNotIn("parts", tld.map_tiles(self.scenes, {}, 6))

    def test_the_kept_frame_is_read_back_from_game_json(self):
        with open(os.path.join(os.path.dirname(ATLAS_JSON), "game.json"), encoding="utf-8") as f:
            tiles_ = json.load(f)["maps"][0]["tiles"]
        _, _, side, levels = tld.projection_frame(os.path.join(os.path.dirname(ATLAS_JSON), "game.json"))
        self.assertEqual(tld.TILE_ZOOM + levels, tiles_["maxNativeZoom"])
        self.assertEqual(side / (256 * 2**levels), tld.REGION_MPP)


if __name__ == "__main__":
    unittest.main()
