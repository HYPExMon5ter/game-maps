"""The Long Dark's atlas: its transform, the island's layout, scene names and regions, floor plan cuts."""
import itertools
import json
import os
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
from PIL import Image
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tld  # noqa: E402
import tld_floorplan as floorplan  # noqa: E402
import tld_game  # noqa: E402
import tld_island as island  # noqa: E402
import tld_surface as surface  # noqa: E402
from unity_world import SHADOWS_ONLY, collect_renderers  # noqa: E402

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


def door(target: str, arrival: str, at: tuple[float, float, float]) -> dict:
    return {"kind": "door", "name": f"To{target}", "position": list(at), "props": {"target": target, "arrival": arrival}}


def landing(name: str, at: tuple[float, float, float]) -> dict:
    return {"kind": "arrival", "name": name, "position": list(at), "props": {}}


class Heights(unittest.TestCase):
    @staticmethod
    def through_a_cave() -> dict:
        """Regions A and B, a door between them and a cave (I) between them too, which disagree:
        straight through, B's ground is 40 m below A's; through the cave, 10 m. And a prepper's
        cache (P), which leads to both but only A leads into."""
        return {"regions": {"A": {}, "B": {}}, "scenes": {
            "A": {"entries": [door("B", "FromA", (100, 10, 0)), landing("FromB", (95, 10, 0)),
                              door("I", "InFromA", (0, 10, 0)), landing("FromI", (5, 10, 0)), door("P", "In", (50, 10, 0))]},
            "B": {"entries": [door("A", "FromB", (0, 50, 0)), landing("FromA", (5, 50, 0)),
                              door("I", "InFromB", (100, 20, 0)), landing("FromI", (95, 20, 0))]},
            "I": {"entries": [door("A", "FromI", (0, 0, 0)), landing("InFromA", (2, 0, 0)),
                              door("B", "FromI", (50, 0, 0)), landing("InFromB", (48, 0, 0))]},
            "P": {"entries": [door("A", "FromI", (0, 0, 0)), door("B", "FromI", (0, 0, 0)), landing("In", (0, 0, 0))]},
        }}

    def test_the_ways_between_regions_are_the_interiors_that_lead_where_they_are_led_from(self):
        self.assertEqual(island.ways_between(self.through_a_cave()), {"I"})

    def test_regions_are_raised_until_their_doors_meet_and_the_miss_is_left_in_the_cave(self):
        lifts, misses = island.lifts(self.through_a_cave(), {"A": 0.0})
        self.assertAlmostEqual(lifts["A"] - lifts["B"], 40.0, delta=1.0)  # within what counts as meeting
        self.assertAlmostEqual(lifts["A"] + lifts["B"], 0.0, delta=0.2)  # as little raised as can be
        self.assertEqual(set(lifts), {"A", "B"})  # interiors are drawn on their own, unraised
        direct = [abs(m) for s, m in misses if not s.through]
        through = [abs(m) for s, m in misses if s.through]
        self.assertEqual(len(direct), 2)
        self.assertLess(max(direct), 1.0)
        self.assertAlmostEqual(sum(through) / 2, 30.0, delta=1.0)  # in and out of it, each way

    def test_the_lifts_go_into_the_atlas_after_the_turn_and_kept_ones_stay(self):
        world = self.through_a_cave()
        scenes = {r: {"name": r, "kind": "region", "offset": [0, 0], "rotation": 0.0, "bounds": [0, 0, 1, 1]} for r in ("A", "B")}
        tld.with_lifts(scenes, world, {"A": 0.0})
        self.assertEqual(list(scenes["A"]), ["name", "kind", "offset", "rotation", "lift", "bounds"])
        self.assertAlmostEqual(scenes["A"]["lift"] - scenes["B"]["lift"], 40.0, delta=1.0)
        misses = tld.with_lifts(scenes, world, {"A": 0.0}, kept={"A": 5.0, "B": -5.0})
        self.assertEqual((scenes["A"]["lift"], scenes["B"]["lift"]), (5.0, -5.0))
        self.assertEqual(sorted(round(m, 1) for _, m in misses), [-30.0, 30.0])  # the doors between them only

    def test_regions_seas_are_brought_to_one_height(self):
        world = {"regions": {"A": {}, "B": {}}, "scenes": {"A": {"entries": []}, "B": {"entries": []}}}
        lifts, misses = island.lifts(world, {"A": 5.0, "B": 25.0})
        self.assertEqual(misses, [])
        self.assertAlmostEqual(lifts["A"] + 5.0, lifts["B"] + 25.0, delta=0.1)
        self.assertAlmostEqual(lifts["A"], 10.0, delta=0.1)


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

    def test_a_dlc_world_maps_regions_go_where_its_select_screen_has_them(self):
        square = two_regions()[1]["A"]
        lands = {"A": square, "B": square, "C": square}
        regions = [island.Region("A", (500.0, 500.0), 0.0, "Home"),
                   island.Region("B", (500.0, 500.0), 0.0, "Far", anchor=(0.0, 0.0)),
                   island.Region("C", (500.0, 500.0), 0.0, "Far", anchor=(100.0, 0.0))]
        links = [island.Join("A", (1000.0, 500.0), "B", (0.0, 500.0)),
                 # Its exit into C is in its middle: met, C would lie on half of B.
                 island.Join("B", (500.0, 500.0), "C", (0.0, 500.0))]
        slots = island.layout(regions, links, lands, fixed={"A": {"offset": (0.0, 0.0), "rotation": 0.0}})
        # B by its exit from A; C where the select screen has it from B: 100 units east.
        self.assertAlmostEqual(slots["B"]["offset"][0], 1000.0, delta=island.ROOM + 20.0)
        east = 100.0 * island.WORLD_MAP_SCALE
        self.assertAlmostEqual(slots["C"]["offset"][0] - slots["B"]["offset"][0], east, delta=island.ROOM + 20.0)
        everything = {"A": {"offset": (0.0, 0.0), "rotation": 0.0}, **slots}
        self.assertNotIn("C", {n for pair in island.overlaps(everything, lands) for n in pair[:2]})

    def test_a_land_reached_through_an_interior_from_another_world_map_lies_out_at_sea(self):
        from scipy.spatial import cKDTree

        square = two_regions()[1]["A"]
        lands = {"A": square, "D": square}
        regions = [island.Region("A", (500.0, 500.0), 0.0, "Home"), island.Region("D", (500.0, 500.0), 0.0, "Isle")]
        # An 80 m tunnel: fitted like a cave, D would lie on A.
        tunnel = island.Join("A", (500.0, 500.0), "D", (500.0, 500.0), 80.0, "Lighthouse")
        self.assertTrue(island.crossing(tunnel, {r.scene: r for r in regions}))
        below = (-5000.0, -6000.0, 5000.0, -1500.0)  # the interiors
        fixed = {"A": {"offset": (0.0, 0.0), "rotation": 0.0}}
        slots = island.layout(regions, [tunnel], lands, fixed=fixed, avoid=[below])
        d = np.stack(island.to_atlas(slots["D"], square[:, 0], square[:, 1]), -1)
        self.assertGreaterEqual(cKDTree(square).query(d)[0].min(), island.SEA)
        self.assertFalse(d[:, 0].min() < below[2] and below[0] < d[:, 0].max() and d[:, 1].min() < below[3] and below[1] < d[:, 1].max())
        # As near the way across as that allows.
        self.assertLess(np.hypot(*slots["D"]["offset"]), 1000.0 + island.SEA + 2 * island.SEA_STEP)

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

    def test_land_added_far_off_leaves_the_other_regions_outlines_as_they_were(self):
        square = two_regions()[1]["A"]
        world = {"scenes": {r: {"entries": [{"kind": "spot", "position": [x, 0, z]} for x, z in square]} for r in "ABC"}}
        grounds = {r: (-100, -100, 1100, 1100) for r in "ABC"}
        slots = {"A": {"offset": [0, 0], "rotation": 0.0}, "B": {"offset": [1100, 0], "rotation": 0.0}}

        def outlines(slots):
            land = tld.territory(world, slots, grounds)
            return {r: island.outline(land.owner == land.names.index(r), land.grid) for r in slots}

        before = outlines(slots)
        # A DLC's land 3 km west and a little south, off the cells' old corner.
        after = outlines({**slots, "C": {"offset": [-3007, -213], "rotation": 0.0}})
        self.assertEqual((after["A"], after["B"]), (before["A"], before["B"]))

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

    def test_on_a_tie_an_interior_is_in_the_region_of_its_own_dlc(self):
        sample = world({
            # By name, Desolation Point's stand-in (Forlorn Muskeg) comes first.
            "WhalingStationRegion": ("MARSH", ["LighthouseB"]),
            "PortRemnantRegion": ("LAKE", ["LighthouseB"]),
            "LighthouseB": ("CABIN", ["WhalingStationRegion", "PortRemnantRegion"]),
        }, ("WhalingStationRegion", "PortRemnantRegion"))
        sample["scenes"]["WhalingStationRegion"]["parts"] = ["Assets/Scenes/_Zones/WhalingStationRegion.unity"]
        sample["scenes"]["PortRemnantRegion"]["parts"] = ["Assets/Scenes/IronRoad/PortRemnantRegion.unity"]
        sample["scenes"]["LighthouseB"]["parts"] = ["Assets/Scenes/IronRoad/Interiors/LighthouseB.unity"]
        self.assertEqual(tld.scene_family(sample, "LighthouseB"), "IronRoad")
        self.assertEqual(tld.scene_family(sample, "WhalingStationRegion"), "")
        self.assertEqual(tld.interior_regions(sample)["LighthouseB"], "PortRemnantRegion")
        # A kept atlas's region goes first: a layout extended with a DLC doesn't move what was there.
        self.assertEqual(tld.interior_regions(sample, {"LighthouseB": "WhalingStationRegion"})["LighthouseB"], "WhalingStationRegion")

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

    def test_a_kept_name_stays_and_new_scenes_are_named_around_it(self):
        sample = world({
            "LakeRegion": ("LAKE", ["LakeCaveA", "WoodCabinA", "HubCave"]),
            "MarshRegion": ("MARSH", ["WoodCabinAIronRoad", "LakeCabinAIronRoad", "HubCave"]),
            "AshRegion": ("ASH", ["HubCave"]),
            "LakeCaveA": ("CAVE", []), "WoodCabinA": ("CABIN", []), "HubCave": ("CAVE", []),
            "WoodCabinAIronRoad": ("CABIN", []), "LakeCabinAIronRoad": ("CABIN", []),
        }, ("LakeRegion", "MarshRegion", "AshRegion"))
        sample["strings"]["ASH"] = "Ash Canyon"
        regions = {**tld.interior_regions(sample), "HubCave": "MarshRegion"}
        # Kept, though a new cave would now make it "Cave (Mystery Lake)".
        kept = {"LakeRegion": "Mystery Lake", "LakeCaveA": "Cave", "WoodCabinA": "Wood Cabin A"}
        names = tld.scene_names(sample, regions, kept)
        self.assertEqual({s: names[s] for s in kept}, kept)
        # Three regions lead in: named for the one it's in.
        self.assertEqual(names["HubCave"], "Cave (Forlorn Muskeg)")
        # A DLC's copy of a scene: its name in words, without the DLC, and with its region
        # where that's another scene's.
        self.assertEqual(names["WoodCabinAIronRoad"], "Wood Cabin A (Forlorn Muskeg)")
        self.assertEqual(names["LakeCabinAIronRoad"], "Lake Cabin A")
        self.assertEqual(len(set(names.values())), len(names))

    def test_gear_pictures_are_named_by_item(self):
        self.assertEqual(tld.gear_item("GEAR_Hatchet (3)"), "Hatchet")
        self.assertEqual(tld.gear_item("GEAR_FlareA_2"), "FlareA")
        self.assertEqual(tld.gear_icon("GEAR_Hatchet"), "item-Hatchet")
        self.assertTrue(tld.gear_icon_path("GEAR_Knife").endswith("/ico_GearItem__Knife.png"))

    def test_kinds_of_an_item_have_its_picture(self):
        pictures = {f"{tld.GEAR_ICONS}{n}.png" for n in ("Book", "ReclaimedWoodB", "OldMansBeard", "SprayPaint", "CandyBar")}
        picture = lambda item: (tld.gear_picture(item, pictures) or "").removeprefix(tld.GEAR_ICONS)  # noqa: E731
        self.assertEqual(picture("BookC"), "Book.png")
        self.assertEqual(picture("BookHopen"), "Book.png")
        self.assertEqual(picture("ReclaimedWoodB"), "ReclaimedWoodB.png")
        self.assertEqual(picture("OldMansBeardHarvested"), "OldMansBeard.png")
        self.assertEqual(picture("SprayPaintCan"), "SprayPaint.png")
        self.assertEqual(picture("CandyBar_Vintage"), "CandyBar.png")
        self.assertEqual(picture("FilmBoxBW"), "")
        self.assertEqual(picture("Potato"), "")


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


def flat(west: float, south: float, east: float, north: float, height: float) -> np.ndarray:
    """A level surface as two triangles (east, up, north)."""
    a, b, c, d = (west, height, south), (east, height, south), (east, height, north), (west, height, north)
    return np.array([[a, b, c], [a, c, d]], np.float64)


def territory(owner: np.ndarray, cell: float = 8.0) -> tld.Territory:
    """A territory whose grid starts at (0, 0), `owner` row 0 at the north."""
    grid = island.Grid(0.0, 0.0, cell, owner.shape[0])
    blank = np.zeros(owner.shape, np.float32)
    return tld.Territory(grid, ["A", "B"], owner.astype(np.int16), blank, blank, owner.astype(np.int16), blank)


class Surface3D(unittest.TestCase):
    def test_what_only_casts_a_shadow_can_be_left_out(self):
        nodes = {1: SimpleNamespace(components=[("MeshRenderer", 11)], layer=0), 2: SimpleNamespace(components=[("MeshRenderer", 12)], layer=0)}
        h = Mock(key="scene", nodes=nodes)
        h.descendants.return_value = [1, 2]
        h.component.side_effect = lambda _, name: {"m_Mesh": 5} if name == "MeshFilter" else None
        h.assets.tt.side_effect = lambda ref: {"m_CastShadows": SHADOWS_ONLY if ref[1] == 12 else 1}
        h.assets.resolve.side_effect = lambda key, ref: (key, ref) if ref else None
        h.world.return_value = np.eye(4)
        h.path.side_effect = lambda t: f"Rock/{'Rock_Shadow' if t == 2 else 'Rock_LOD0'}"
        self.assertEqual(len(collect_renderers(h, 0)), 2)
        self.assertEqual([r.path for r in collect_renderers(h, 0, shadow_casters=False)], ["Rock/Rock_LOD0"])

    def test_snow_ends_across_a_face_where_its_smoothed_normal_turns_too_steep(self):
        pos = np.array([[0, 0, 0], [0, 0, 2], [2, 0, 0]], np.float32)
        uv = np.array([[0, 0], [0, 1], [1, 0]], np.float32)
        normals = np.array([[0, 1, 0], [1, 0, 0], [1, 0, 0]], np.float32)  # the top's up, its sides steep
        tri = np.array([[0, 1, 2]], np.uint32)
        mesh, white, bare = surface.split_snow(surface.MeshData(pos, uv, [tri], normals), tri, np.array([0, 1, 0], np.float32), 0.5)

        def area(t: np.ndarray) -> np.ndarray:
            p = mesh.positions.astype(np.float64)
            return np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]])

        # Halfway to the steep corners the value crosses the threshold: snow on a quarter.
        self.assertEqual(len(white), 1)
        self.assertEqual(len(bare), 2)
        whole = area(tri)[0]
        np.testing.assert_allclose(area(white).sum(axis=0), whole / 4, atol=1e-6)
        np.testing.assert_allclose(area(bare).sum(axis=0), whole * 3 / 4, atol=1e-6)
        self.assertTrue((area(np.concatenate([white, bare])) @ whole > 0).all())  # facing as before
        np.testing.assert_allclose(mesh.uv[white[0]], [[0, 0], [0, 0.5], [0.5, 0]], atol=1e-6)

    def test_a_mesh_without_normals_is_split_by_its_smoothed_faces(self):
        # A low pyramid: its faces are steep enough for no snow, its smoothed top isn't.
        pos = np.array([[0, 1, 0], [1, 0, 1], [1, 0, -1], [-1, 0, -1], [-1, 0, 1]], np.float32)
        tri = np.array([[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 1]], np.uint32)
        normals = surface.vertex_normals(pos, tri)
        np.testing.assert_allclose(normals[0], [0, 1, 0], atol=1e-6)
        mesh, white, bare = surface.split_snow(surface.MeshData(pos, None, [tri]), tri, np.array([0, 1, 0], np.float32), 0.9)
        self.assertEqual(len(white), 4)  # a cap round the top on each face
        self.assertEqual(len(bare), 8)
        self.assertIsNone(mesh.uv)

    @staticmethod
    def heights_canvas(cells: int) -> tld.Canvas:
        """A 200 m square from (-100, -100) with `cells` height cells a side."""
        none = np.zeros((1, 1, 3), np.uint8)
        return tld.Canvas(-100.0, -100.0, 200.0, none, none, tld.Heights(cells), tld.Heights(cells))

    def test_a_turned_regions_slope_comes_out_even_not_in_steps(self):
        canvas = self.heights_canvas(50)  # 4 m cells
        x = np.arange(400, dtype=np.float32) - 199.5  # the scene's own 1 m pixels, from x -200
        local = tld.Local(np.tile(0.5 * x, (400, 1)), -200.0, 200.0, 1.0)  # 1 m up every 2 m east
        slot = {"rotation": 30.0, "offset": (0.0, 0.0)}
        grid = island.Grid(-100.0, -100.0, 8.0, 25)
        tld.add_heights(canvas.ground, local, slot, canvas, grid, np.ones((25, 25), np.float32), (-100, -100, 100, 100))
        heights = canvas.ground.heights()
        east, north = canvas.frame(50).centres((0, 0, 50, 50))
        own_x, _ = island.rotate(east, north, -30.0)
        np.testing.assert_allclose(heights[2:-2, 2:-2], 0.5 * own_x[2:-2, 2:-2], atol=1e-3)

    def test_two_regions_heights_go_from_one_to_the_other_where_they_meet(self):
        canvas = self.heights_canvas(50)
        grid = island.Grid(-100.0, -100.0, 8.0, 25)
        towards_east = np.tile(np.linspace(0, 1, 25, dtype=np.float32), (25, 1))
        slot = {"rotation": 0.0, "offset": (0.0, 0.0)}
        for height, share in ((0.0, 1 - towards_east), (10.0, towards_east)):
            local = tld.Local(np.full((400, 400), height, np.float32), -200.0, 200.0, 1.0)
            tld.add_heights(canvas.ground, local, slot, canvas, grid, share, (-100, -100, 100, 100))
        row = canvas.ground.heights()[25, 1:-1]  # the shares are read inside their grid's cells
        self.assertTrue(np.isfinite(row).all())
        self.assertTrue((np.diff(row) >= 0).all())
        self.assertLess(np.diff(row).max(), 0.5)  # a ramp, not a wall
        self.assertLess(float(row[0]), 0.5)
        self.assertGreater(float(row[-1]), 9.5)

    def test_past_the_islands_edge_the_ground_is_the_nearest_regions_where_its_terrain_reaches(self):
        owner = np.full((12, 12), -1, np.int16)
        owner[:, :6] = 0
        grid = island.Grid(0.0, 0.0, 100.0, 12)
        slot = {"rotation": 0.0, "offset": (0.0, 0.0)}
        with unittest.mock.patch.object(tld, "GROUND_REACH", 300.0):
            ground = tld.ground_reach(owner, grid, [slot], [[0.0, 300.0, 1200.0, 1200.0]])
        self.assertTrue((ground[:, :6] == 0).all())  # the island's own, wherever its terrain is
        self.assertTrue((ground[:9, 6:9] == 0).all())  # within reach and the terrain
        self.assertTrue((ground[:, 9:] == -1).all())  # past the reach
        self.assertTrue((ground[9:, 6:] == -1).all())  # south of the terrain

    def test_ground_sinks_past_the_islands_edge_and_towards_where_none_is_drawn(self):
        canvas = self.heights_canvas(50)  # 4 m cells, from (-100, -100)
        owner = np.full((25, 25), -1, np.int16)
        owner[:, 1:6] = 0  # the island: 40 m from 8 m in
        far = np.full((25, 25), np.inf, np.float32)  # from where players go
        land = tld.Territory(island.Grid(-100.0, -100.0, 8.0, 25), ["A"], owner, far, far, owner, np.zeros((25, 25), np.float32))
        drawn = np.ones((50, 50), bool)
        drawn[40:] = False  # the southmost 40 m: no region's ground
        with (unittest.mock.patch.object(tld, "GROUND_REACH", 80.0), unittest.mock.patch.object(tld, "EDGE_SINK", 40.0),
              unittest.mock.patch.object(tld, "EDGE_WANDER", 1e-3)):
            kept = tld.kept_heights(canvas, land, drawn)
        row = kept[25]
        np.testing.assert_allclose(row[3:11], 1.0)  # on the island
        self.assertLess(row[1], 1.0)  # west of it too
        self.assertTrue((np.diff(row[10:]) <= 1e-6).all())  # down and down past it
        np.testing.assert_allclose(row[31:], 0.0)  # all of the way 80 m past it
        column = kept[:, 6]
        np.testing.assert_allclose(column[1:30], 1.0)  # (the territory is read inside its cells)
        self.assertTrue(0.0 < column[37] < column[34] < 1.0)  # towards where none is drawn
        np.testing.assert_allclose(column[40:], 0.0)

    def test_the_sunk_edge_wanders_and_spares_where_players_go(self):
        canvas = self.heights_canvas(100)  # 2 m cells, from (-100, -100)
        owner = np.zeros((25, 25), np.int16)
        far = np.full((25, 25), np.inf, np.float32)
        land = tld.Territory(island.Grid(-100.0, -100.0, 8.0, 25), ["A"], owner, far, far, owner, np.zeros((25, 25), np.float32))
        drawn = np.ones((100, 100), bool)
        drawn[:, 80:] = False  # none drawn east of 60 m
        with unittest.mock.patch.object(tld, "EDGE_SINK", 60.0), unittest.mock.patch.object(tld, "EDGE_WANDER", 10.0):
            kept = tld.kept_heights(canvas, land, drawn)
            shore = (kept[10:90] > 0.5).sum(axis=1)  # how far east each row stays up
            self.assertGreater(int(np.ptp(shore)), 4)  # not one straight line
            far[...] = 0.0  # players go everywhere, right up to where none is drawn
            held = tld.kept_heights(canvas, land, drawn)
        np.testing.assert_allclose(held[5:-5, 5:80], 1.0)  # (the grid is read inside its cells)

    def test_a_gap_is_filled_smoothly_from_what_is_round_it(self):
        y, x = np.mgrid[0:40, 0:60].astype(np.float32)
        slope = 2.0 * x + y
        known = np.ones((40, 60), bool)
        known[10:30, 20:45] = False
        filled = tld.smooth_fill(np.where(known, slope, np.nan), known)
        np.testing.assert_array_equal(filled[known], slope[known])
        self.assertTrue(np.isfinite(filled).all())
        # Between the gap's sides, nowhere past them, and no step where the gap begins.
        inside = filled[10:30, 20:45]
        self.assertTrue((inside >= slope[known].min()).all() and (inside <= slope[known].max()).all())
        self.assertLess(np.abs(np.diff(filled[20, 15:50])).max(), 6.0)
        colours = tld.smooth_fill(np.where(known[..., None], np.stack([slope] * 3, -1), 0.0), known)
        self.assertEqual(colours.shape, (40, 60, 3))

    def test_ground_between_regions_that_no_region_reaches_is_kept_and_filled(self):
        canvas = self.heights_canvas(50)  # 4 m cells, from (-100, -100)
        owner = np.full((25, 25), -1, np.int16)
        owner[2:23, 2:23] = 0
        owner[9:16, 9:16] = -1  # no region's, closed in by the island: inland
        far = np.full((25, 25), np.inf, np.float32)
        land = tld.Territory(island.Grid(-100.0, -100.0, 8.0, 25), ["A"], owner, far, far, owner, np.zeros((25, 25), np.float32))
        open_sea = tld.open_sea(land)
        self.assertTrue(open_sea[0, 0] and not open_sea[12, 12])
        ground = np.full((50, 50), 30.0, np.float32)
        ground[20:30, 20:30] = np.nan  # no region's terrain reaches its middle
        canvas.bare = np.full((100, 100, 3), 150, np.uint8)
        canvas.bare[40:60, 40:60] = tld.BACKGROUND
        canvas.overview = np.full((50, 50, 3), 150, np.uint8)
        canvas.overview[20:30, 20:30] = tld.BACKGROUND
        gaps = np.isnan(ground)
        tld.fill_land(canvas, [ground], gaps, np.full(gaps.shape, np.nan, np.float32))
        np.testing.assert_allclose(ground, 30.0)
        self.assertTrue((canvas.bare == 150).all() and (canvas.overview == 150).all())
        drawn = np.zeros((50, 50), bool)
        drawn[2:48, 2:48] = True  # 8 m past the coast, all round
        with (unittest.mock.patch.object(tld, "GROUND_REACH", 40.0), unittest.mock.patch.object(tld, "EDGE_SINK", 4.0),
              unittest.mock.patch.object(tld, "EDGE_WANDER", 1e-3)):
            kept = tld.kept_heights(canvas, land, drawn)
        np.testing.assert_allclose(kept[10:40, 10:40], 1.0)  # no pool inland
        self.assertLess(kept[0, 0], 1.0)  # past the coast it still sinks

    def test_past_a_region_without_a_coast_is_land_as_far_as_the_inland_shore(self):
        owner = np.full((40, 40), -1, np.int16)
        owner[10:30, 5:20] = 0  # A, with a coast in the game
        owner[10:30, 20:25] = 1  # B, without one
        blank = np.zeros((40, 40), np.float32)
        land = tld.Territory(island.Grid(0.0, 0.0, 100.0, 40), ["A", "B"], owner, blank, blank, owner, blank)
        with unittest.mock.patch.object(tld, "INLAND_SHORE", 800.0), unittest.mock.patch.object(tld, "EDGE_WANDER", 1e-3):
            coasted = tld.with_coast(land, {"A"})
        sea = coasted.sea
        self.assertTrue(sea[20, 1] and sea[20, 4])  # just off A
        self.assertFalse(sea[20, 25:32].any())  # off B, as far as 800 m: land
        self.assertTrue(sea[20, 34:].all())  # and past that sea
        self.assertFalse(sea[owner >= 0].any())
        np.testing.assert_array_equal(tld.sea_cells(coasted), sea)
        np.testing.assert_array_equal(tld.sea_cells(land), tld.open_sea(land))  # with no coast known, all round
        # B's ground goes on past its edge, which is only where it meets the sea.
        self.assertGreater(coasted.ground_edge[20, 24], 500.0)
        self.assertLessEqual(coasted.ground_edge[20, 5], 100.0)

    def test_an_island_mostly_of_regions_with_a_coast_has_the_sea_all_round(self):
        owner = np.full((40, 40), -1, np.int16)
        owner[5:15, 5:10], owner[5:15, 10:15], owner[5:15, 15:20] = 0, 1, 2  # A and B have a coast, C beside them not
        owner[25:35, 5:20] = 3  # D, a land of its own, without one
        blank = np.zeros((40, 40), np.float32)
        land = tld.Territory(island.Grid(0.0, 0.0, 100.0, 40), ["A", "B", "C", "D"], owner, blank, blank, owner, blank)
        with unittest.mock.patch.object(tld, "INLAND_SHORE", 800.0), unittest.mock.patch.object(tld, "EDGE_WANDER", 1e-3):
            sea = tld.with_coast(land, {"A", "B"}).sea
        self.assertTrue(sea[10, 21:].all())  # off C
        self.assertFalse(sea[30, 20:27].any())  # off D

    def test_ground_is_cut_back_from_the_filled_land_along_a_wandering_line(self):
        canvas = self.heights_canvas(100)  # 2 m cells, from (-100, -100)
        canvas.bare = np.full((200, 200, 3), 150, np.uint8)
        canvas.overview = np.full((100, 100, 3), 150, np.uint8)
        owner = np.full((25, 25), -1, np.int16)
        owner[:, 8:12] = 0  # the island: from -36 m to -4 m east
        level = np.zeros((100, 100), np.float32)
        far = np.full((25, 25), np.inf, np.float32)
        land = tld.Territory(island.Grid(-100.0, -100.0, 8.0, 25), ["A"], owner, far, far, owner, np.zeros((25, 25), np.float32))
        gaps = np.zeros((100, 100), bool)
        gaps[:, 80:] = True  # no region's terrain east of 60 m
        drawn = ~gaps
        with unittest.mock.patch.object(tld, "EDGE_TRIM", 40.0), unittest.mock.patch.object(tld, "EDGE_WANDER", 10.0):
            cut = tld.trim_edges(canvas, land, drawn, gaps, level)
            reach = cut[5:95].sum(axis=1)  # how far back each row is cut
            self.assertGreater(int(np.ptp(reach)), 4)  # not one straight line
            self.assertGreater(reach.mean(), 10)  # about 40 m (20 cells)
            self.assertFalse((cut & gaps).any())
            background = np.asarray(tld.BACKGROUND, np.uint8)
            self.assertTrue((canvas.overview[cut] == background).all() and (canvas.overview[~cut] == 150).all())
            self.assertTrue((canvas.bare[np.kron(cut, np.ones((2, 2), bool))] == background).all())
            far[:, 12:] = 0.0  # players go right up to the gap
            canvas.overview[...] = 150
            self.assertFalse(tld.trim_edges(canvas, land, drawn, gaps, level)[5:-5].any())

    def test_a_wall_between_two_regions_becomes_a_slope_where_no_one_goes(self):
        canvas = self.heights_canvas(100)  # 2 m cells, from (-100, -100)
        canvas.bare = np.full((100, 100, 3), 150, np.uint8)
        canvas.overview = canvas.bare.copy()
        owner = np.zeros((25, 25), np.int16)
        owner[:, 12:] = 1  # A and B meet at -4 m east
        far = np.full((25, 25), np.inf, np.float32)
        land = tld.Territory(island.Grid(-100.0, -100.0, 8.0, 25), ["A", "B"], owner, far, far, owner, far)
        ground = np.zeros((100, 100), np.float32)
        ground[:, 48:] = 100.0
        nothing = np.zeros((100, 100), bool)
        with (unittest.mock.patch.object(tld, "CLIFF_SPAN", 8.0), unittest.mock.patch.object(tld, "CLIFF", 60.0),
              unittest.mock.patch.object(tld, "EDGE_WANDER", 1e-3)):
            cut = tld.trim_edges(canvas, land, ~nothing, nothing, ground)
            row = np.flatnonzero(cut[50])
            self.assertTrue(cut[50, 48] and 40 <= len(row) <= 80)  # up to 0.6 of the 100 m either side
            self.assertFalse(tld.trim_edges(canvas, land, ~nothing, nothing, ground / 4).any())  # a step isn't a wall
            far[:] = 0.0  # players go right up to it
            self.assertFalse(tld.trim_edges(canvas, land, ~nothing, nothing, ground)[5:-5, 5:-5].any())
        tld.fill_land(canvas, [ground], cut, np.full(cut.shape, np.nan, np.float32))
        self.assertLess(np.abs(np.diff(ground[50])).max(), 15.0)
        self.assertEqual((ground[50, 2], ground[50, 97]), (0.0, 100.0))

    def test_filled_land_goes_over_to_the_usual_colour(self):
        canvas = self.heights_canvas(100)  # 2 m cells
        canvas.bare = np.full((100, 100, 3), 200, np.uint8)
        gaps = np.zeros((100, 100), bool)
        gaps[30:70, 30:] = True
        canvas.bare[30:70, 22:30] = (20, 120, 130)  # a frozen pond by its edge
        canvas.bare[gaps] = tld.BACKGROUND
        canvas.overview = canvas.bare.copy()
        with unittest.mock.patch.object(tld, "FILL_FADE", 20.0):
            tld.fill_land(canvas, [np.where(gaps, np.nan, 0.0).astype(np.float32)], gaps, np.full(gaps.shape, np.nan, np.float32))
        self.assertLess(int(canvas.bare[50, 31, 0]), 150)  # the pond's by it
        self.assertGreater(int(canvas.bare[50, 65, 0]), 185)  # and not far from it

    def test_filled_land_slopes_under_the_sea_right_at_the_shore(self):
        sea = np.zeros((10, 100), bool)
        sea[:, :10] = True
        gaps = ~sea
        gaps[:, 90:] = False
        ground = np.full((10, 100), 40.0 + tld.SHORE_HEIGHT, np.float32)  # as it's filled, by a sea at 40 m
        tld.slope_shore([ground], gaps, sea, 4.0)
        row = ground[5]
        self.assertTrue((row[:10] == 48.0).all() and (row[90:] == 48.0).all())  # only what's filled
        self.assertLess(row[10], 40.0)
        self.assertGreater(row[25], 40.0)  # up out of it 60 m from the shore
        self.assertTrue((np.diff(row[10:]) >= 0).all() and (row[45:] == 48.0).all())

    def test_models_whose_ground_moved_or_sank_from_under_them_are_left_out(self):
        canvas = self.heights_canvas(100)  # 2 m cells, from (-100, -100)
        before = np.full((100, 100), 50.0, np.float32)
        before[:, :5] = np.nan
        ground = before.copy()
        ground[:, 50:] = 20.0  # east of 0 it sank

        def box(east: float, wide: float, bottom: float) -> list[tuple[float, float, float]]:
            return [(east, 50.0, 0.0), (east - wide / 2, bottom, -2.0), (east + wide / 2, bottom + 40.0, 2.0)]

        boxes = np.array([box(-50, 4, 48), box(50, 4, 48), box(-5, 40, 45), box(-5, 40, 10), box(-19, 40, 45), box(-98, 2, 48)])
        owner, far = np.zeros((25, 25), np.int16), np.full((25, 25), np.inf, np.float32)
        land = tld.Territory(island.Grid(-100.0, -100.0, 8.0, 25), ["A"], owner, far, far, owner, far)
        kept = tld.on_same_ground(canvas, land, before, ground)(boxes[:, 0], boxes[:, 1], boxes[:, 2])
        # Where nothing moved; on what sank; reaching out over it; deep in the ground still;
        # with only a corner over it; and where there was no ground.
        self.assertEqual(kept.tolist(), [True, False, False, True, True, False])
        far[:, 10:15] = 0.0  # players go from -20 m to 20 m: a cliff there stays while half of it stands
        boxes = np.array([box(-5, 40, 45), box(5, 4, 48), box(15, 40, 45), box(-60, 24, 45)])
        self.assertFalse(tld.on_same_ground(canvas, land, before, ground)(*(np.array([v]) for v in np.array(box(-20, 160, 45))))[0])  # a mountain
        kept = tld.on_same_ground(canvas, land, before, ground)(boxes[:, 0], boxes[:, 1], boxes[:, 2])
        self.assertEqual(kept.tolist(), [True, False, False, True])
        self.assertEqual(tld.on_same_ground(canvas, land, before, ground + 100)(*boxes.transpose(1, 0, 2)).tolist(), [False] * 4)  # buried

    def test_a_broad_smooth_wall_is_told_from_a_cliff(self):
        # 200 m up over 40 m on the west, 40 m up over 8 m on the east.
        profile = np.interp(np.arange(128) * 4.0, [100, 140, 400, 408], [0, 200, 200, 240])
        broad = tld.broad_walls(np.tile(profile, (128, 1)).astype(np.float32), 4.0)
        self.assertTrue(broad[64, 25:35].all())
        self.assertFalse(broad[:, 60:].any())
        # and with it all of its rock, its edges too
        self.assertFalse((tld.rock(np.tile(profile, (128, 1)).astype(np.float32), 4.0)[:, :60] > 0)[~broad[:, :60]].any())

    def test_filled_slopes_are_not_walls_of_rock(self):
        heights = np.zeros((60, 60), np.float32)
        heights[:, 30:] = 200.0
        filled = np.zeros((60, 60), bool)
        filled[30:] = True
        picture = np.full((60, 60, 3), 200, np.uint8)
        tld.even_slopes(picture, heights, 4.0, filled)
        self.assertLess(int(picture[10, 29, 0]), 80)
        self.assertEqual(int(picture[50, 29, 0]), 200)

    def test_the_dark_side_of_a_filled_slope_is_lightened(self):
        flat_ground = np.zeros((60, 60), np.float32)
        filled = np.zeros((60, 60), np.float32)
        filled[30:] = 1.0
        picture = np.full((60, 60, 3), 200, np.uint8)
        picture[:, 20:30] = 80  # shade
        picture[:, 40:45] = 230
        tld.even_slopes(picture, flat_ground, 4.0, filled)
        self.assertEqual(int(picture[10, 25, 0]), 80)  # the regions' own stays
        self.assertEqual(int(picture[50, 25, 0]), 80 + round(120 * tld.SMOOTH_LIGHTEN))
        self.assertEqual(int(picture[50, 42, 0]), 230)  # nothing's darkened

    def test_slopes_no_one_goes_near_are_bare(self):
        canvas = self.heights_canvas(100)  # 2 m cells, from (-100, -100)
        owner = np.zeros((25, 25), np.int16)
        distance = np.tile(np.arange(25, dtype=np.float32) * 8.0, (25, 1))  # further from players to the east
        land = tld.Territory(island.Grid(-100.0, -100.0, 8.0, 25), ["A"], owner, distance, distance, owner, distance)
        steep = np.tile(np.arange(100, dtype=np.float32)[:, None] * 3.0, (1, 100))  # 1.5 m a metre
        bare = tld.bare_slopes(canvas, land, steep)
        self.assertEqual(bare[50, 4:25].max(), 0.0)  # past the grid is far away
        self.assertEqual(bare[50, 70:].min(), 1.0)
        self.assertEqual(tld.bare_slopes(canvas, land, steep / 4).max(), 0.0)  # a gentle one

    def test_a_wall_a_terrain_ends_in_is_found_but_not_a_cliff_across_its_edge(self):
        canvas = self.heights_canvas(100)  # 2 m cells, from (-100, -100)
        owner = np.zeros((25, 25), np.int16)
        far = np.full((25, 25), np.inf, np.float32)
        land = tld.Territory(island.Grid(-100.0, -100.0, 8.0, 25), ["A"], owner, far, far, owner, far)
        canvas.edges = [(0, np.array([[[0.0, -100.0], [0.0, 100.0]]]))]  # one edge, along 0 m east
        ground = np.zeros((100, 100), np.float32)
        ground[:, 50:] = 40.0
        walls = tld.terrain_walls(canvas, land, ground)
        self.assertGreater(walls.any(axis=1).sum(), 95)
        self.assertTrue(set(np.flatnonzero(walls.any(axis=0))) <= {49, 50})
        across = ground.copy()
        across[30:] = 0.0  # only 60 m of it a wall
        self.assertFalse(tld.terrain_walls(canvas, land, across).any())
        slope = np.tile(np.arange(100, dtype=np.float32) * 10, (100, 1))  # as steep all over
        self.assertFalse(tld.terrain_walls(canvas, land, slope).any())
        far[:] = 0.0  # players go right up to it
        self.assertFalse(tld.terrain_walls(canvas, land, ground).any())

    def test_a_notch_of_sea_closed_in_by_the_land_is_land(self):
        sea = np.zeros((20, 20), bool)
        sea[:, 15:] = True  # out to the map's edge
        sea[4:7, 4:7] = True  # a notch
        sea[12:15, 4:7] = True  # the end of a region's own inlet
        ocean = np.zeros((20, 20), bool)
        ocean[12:15, 7:9] = True
        pools = tld.closed_in(sea, ocean)
        self.assertTrue(pools[4:7, 4:7].all())
        self.assertEqual(int(pools.sum()), 9)

    def test_a_neighbours_cliff_over_where_players_go_is_in_the_way(self):
        roof = flat(0, 0, 20, 20, 50.0)
        corners = np.array([[0.0, 0.0], [20.0, 20.0]])
        def way(*spot: float) -> bool:
            return tld.in_the_way(np.array([spot]), corners, lambda: roof)
        self.assertTrue(way(10.0, 30.0, 12.0))  # 20 m under it
        self.assertFalse(way(10.0, 49.5, 12.0))  # on it
        self.assertFalse(way(10.0, 60.0, 12.0))
        self.assertFalse(tld.in_the_way(np.array([[30.0, 0.0, 5.0]]), corners, lambda: self.fail("beside it: nothing to ask")))

    def test_the_whole_object_in_the_way_is_left_out(self):
        added = []
        collector = tld.surface.Collector.__new__(tld.surface.Collector)
        collector.rect, collector.place, collector.where = (0, 0, 100, 100), np.eye(4), None
        collector.models = SimpleNamespace(standing=lambda *_: [True], add=lambda key, *_: added.append(key[0]))
        collector.r = SimpleNamespace(add=lambda *_: None)
        collector.triangles, collector.water = 0, []
        look = (0, None, None, (1, 1, 0, 0), None)
        collector.material = type("Material", (), {"water": {}, "__call__": lambda *_: look})()
        tri = np.array([[0, 1, 2]], np.uint32)
        mesh = SimpleNamespace(positions=np.array([[0, 0, 0], [0, 0, 9], [9, 0, 0]], np.float32), uv=None, submeshes=[tri])
        def part(name: str, at: float) -> SimpleNamespace:
            collector.meshes[name] = mesh
            collector.parts[(name, 0, 1, ("m",), ())] = ([(tri, look)], mesh.positions.min(axis=0), mesh.positions.max(axis=0), mesh)
            matrix = tld.surface.place_matrix(0.0, (at, 0.0))
            return SimpleNamespace(path=name, mesh=name, matrix=matrix, materials=["m"], parts=slice(0, 1), geometry=lambda _: (mesh.positions + matrix[:3, 3], None))
        collector.meshes, collector.parts = {}, {}
        collector.in_the_way = lambda across, triangles: triangles()[0, 0, 0] == 10.0
        collector.add([part("rock", 10.1), part("snow", 10.0), part("other", 30.0)])
        self.assertEqual(added, ["other"])

    def test_places_are_those_on_their_own_regions_part(self):
        owner = np.zeros((10, 10), np.int16)
        owner[:, 5:] = 1
        def at(x: float) -> dict:
            return {"kind": "gear", "position": [x, 3.0, 20.0], "props": {}}
        world = {"scenes": {"A": {"entries": [at(10.0), at(70.0)]}, "B": {"entries": [at(20.0)]}}}
        found = tld.Places.of(world, {"A": {"offset": [0, 0]}, "B": {"offset": [40, 0], "lift": 5.0}}, territory(owner))
        self.assertEqual(found.at.tolist(), [[10.0, 3.0, 20.0], [60.0, 8.0, 20.0]])
        self.assertEqual(found.region.tolist(), [0, 1])

    def test_land_is_filled_down_to_the_sea_where_it_meets_it(self):
        canvas = self.heights_canvas(50)  # 4 m cells, from (-100, -100)
        ground = np.full((50, 50), np.nan, np.float32)
        ground[:, :20] = 40.0  # a region's ground in the west
        shore = np.full((50, 50), np.nan, np.float32)
        shore[:, 45:] = 6.0  # the sea, far east
        gaps = np.zeros((50, 50), bool)
        gaps[:, 20:45] = True
        canvas.bare = np.full((100, 100, 3), tld.BACKGROUND, np.uint8)
        canvas.bare[:, :40] = 150
        canvas.overview = np.full((50, 50, 3), tld.BACKGROUND, np.uint8)
        canvas.overview[:, :20] = 150
        tld.fill_land(canvas, [ground], gaps, shore)
        row = ground[25]
        np.testing.assert_allclose(row[:20], 40.0)  # what was drawn stays
        self.assertTrue(np.isnan(row[45:]).all())  # the sea isn't filled
        self.assertTrue((np.diff(row[19:45]) <= 1e-4).all())  # down and down towards the sea
        self.assertTrue(6.0 < row[44] < row[30] < 40.0)
        self.assertLess(np.abs(np.diff(row[:45])).max(), 4.0)  # no step
        self.assertFalse((canvas.overview[:, :45] == np.asarray(tld.BACKGROUND, np.uint8)).all(axis=2).any())  # pictures too
        np.testing.assert_array_equal(canvas.overview[:, :45], 150)  # from what's drawn, not darkened by the sea
        np.testing.assert_array_equal(canvas.bare[:, :90], 150)

    def test_ground_is_drawn_where_both_pictures_are_but_for_specks_of_the_backgrounds_colour(self):
        bare = np.full((80, 80, 3), 120, np.uint8)
        bare[:, 60:] = tld.BACKGROUND  # where no region drew
        bare[40:42, 20:22] = tld.BACKGROUND  # a speck of dark rock
        overview = np.full((40, 40, 3), 120, np.uint8)
        overview[:10] = tld.BACKGROUND
        overview[30, 5] = np.asarray(tld.BACKGROUND) + 1  # near it, but not it
        drawn = tld.painted(SimpleNamespace(bare=bare, overview=overview), 40)
        self.assertTrue(drawn[10:, :30].all())
        self.assertFalse(drawn[:10].any())
        self.assertFalse(drawn[:, 30:].any())

    def test_the_sea_is_also_where_the_ground_was_sunk(self):
        cell = 64.0
        owner = np.zeros((12, 12), np.int16)
        owner[:, 6:] = 1  # B, with no sea of its own
        blank = np.zeros((12, 12), np.float32)
        land = tld.Territory(island.Grid(0.0, 0.0, cell, 12), ["A", "B"], owner, blank, blank, owner, blank)
        water = tld.Water(land)
        water.add(0, flat(0, 0, 768, 768, 5.0), "sea", (0.2, 0.3, 0.4))
        sunk = np.zeros((48, 48), bool)  # 16 m cells over the territory's 768 m
        sunk[:, 40:] = True  # B's eastmost 128 m
        positions, faces = water.sea(0.0, 0.0, 12 * cell, sunk)
        middle = positions[faces].mean(axis=1)
        self.assertTrue((middle[:, 0] < 6 * cell).sum() > 0)  # A's sea
        b = middle[middle[:, 0] > 6 * cell]
        self.assertTrue(len(b) and (b[:, 0] > 10 * cell - 1).all())  # and only B's sunk ground
        positions, faces = water.sea(0.0, 0.0, 12 * cell)
        self.assertFalse((positions[faces].mean(axis=1)[:, 0] > 6 * cell).any())  # none on B unsunk

    def test_a_terrain_longer_one_way_than_the_other_with_a_hole(self):
        at = np.eye(4)
        at[:3, 3] = (100.0, 5.0, 200.0)
        heightmap = {"m_Resolution": 3, "m_Scale": {"x": 10.0, "y": 50.0, "z": 4.0}, "m_Heights": [0] * 9, "m_Holes": [255, 255, 0, 255]}
        ground = tld.surface.ground_of(SimpleNamespace(world=lambda _: at), 1, {"m_Heightmap": heightmap})
        self.assertEqual(ground.rect, (100.0, 200.0, 120.0, 208.0))
        self.assertEqual(ground.holes.tolist(), [[True, True], [False, True]])  # in the north-west
        for whole in ([255] * 4, b"", None):
            ground = tld.surface.ground_of(SimpleNamespace(world=lambda _: at), 1, {"m_Heightmap": {**heightmap, "m_Holes": whole}})
            self.assertIsNone(ground.holes)

    def test_the_sea_is_on_a_regions_ground_only_where_the_game_has_it(self):
        cell = tld.SEA_CELL
        owner = np.zeros((12, 12), np.int16)
        blank = np.zeros((12, 12), np.float32)
        water = tld.Water(tld.Territory(island.Grid(0.0, 0.0, cell, 12), ["A"], owner, blank, blank, owner, blank))
        water.add(0, flat(0, 0, 768, 200, 5.0), "sea", (0.2, 0.3, 0.4))  # a frozen bay north of it
        positions, faces = water.sea(0.0, 0.0, 12 * cell, np.zeros((48, 48), bool))
        self.assertEqual(positions[faces][..., 2].max(), 200.0)  # to within a small square of its edge
        a, b, c = (positions[faces[:, i]] for i in range(3))
        self.assertAlmostEqual(float(np.linalg.norm(np.cross(b - a, c - a), axis=1).sum()) / 2, 768 * 200, delta=1)
        self.assertTrue((positions[faces][..., 1] == 5.0).all())

    def test_places_under_the_drawn_sea_are_found(self):
        canvas = SimpleNamespace(min_east=0.0, min_north=0.0, side=128.0)
        ground = np.array([[0.0, 0.0], [0.0, 20.0]], np.float32)  # 64 m cells, row 0 north
        wet = np.array([[True, False], [True, True]])
        spots = np.array([[10.0, 100.0], [100.0, 100.0], [10.0, 10.0], [100.0, 10.0]])
        under = tld.under_sea(canvas, ground, np.full((2, 2), 10.0), wet, spots)
        self.assertEqual(under.tolist(), [True, False, True, False])  # dry ice, and ground over the sea

    def test_sunk_ground_fades_into_the_background_as_deep_under_the_sea_as_it_went(self):
        canvas = SimpleNamespace(min_east=0.0, min_north=0.0, side=128.0)
        water = SimpleNamespace(surface=lambda *_: np.tile([10.0, 30.0, 50.0], (3, 1)))  # 64 m cells, rising east
        heights = np.zeros((4, 4), np.float32)  # 32 m cells
        heights[0, 3] = 60.0  # above the sea
        depth = tld.sea_depth(canvas, water, heights)
        np.testing.assert_allclose(depth[1], (15.0, 25.0, 35.0, 45.0))
        self.assertEqual(depth[0, 3], 0.0)
        self.assertEqual(tld.sea_depth(canvas, SimpleNamespace(surface=lambda *_: None), np.zeros((4, 4))).max(), 0.0)
        picture = np.full((8, 8, 3), 200, np.uint8)
        share = np.ones((4, 4), np.float32)
        share[:, 2:] = (0.5, 0.0)
        tld.fade_sunk(picture, share)
        self.assertTrue((picture[:, :4] == 200).all())
        np.testing.assert_array_equal(picture[3, 7], tld.BACKGROUND)
        np.testing.assert_array_equal(picture[3, 4], np.floor((np.array(tld.BACKGROUND) + 200) / 2 + 0.5))

    def test_the_deep_level_reads_across_its_blocks_with_the_background_where_none_is_drawn(self):
        with tempfile.TemporaryDirectory() as folder, unittest.mock.patch.object(tld, "DEEP_BLOCK", 256):
            deep = tld.Deep(os.path.join(folder, "deep"), 0.0, 0.0, 512.0, 1)  # 2 x 2 blocks of 256
            block = deep.get(1, 0)
            block[...] = (200, 100, 50, 255)
            deep.put(1, 0, block)
            self.assertEqual(deep.drawn(), [(1, 0)])
            self.assertEqual(deep.over((300.0, 300.0, 310.0, 500.0)), [(1, 0)])
            piece = deep.read(250, 250, 262, 262)
            np.testing.assert_array_equal(piece[0, -1], (200, 100, 50, 255))
            np.testing.assert_array_equal(piece[0, 0, :3], tld.BACKGROUND)
            np.testing.assert_array_equal(piece[-1, -1, :3], tld.BACKGROUND)  # block (1, 1): none drawn
            self.assertEqual(deep.read(-4, 0, 2, 2)[0, 0, 3], 0)
            deep.discard()
            self.assertFalse(os.path.exists(os.path.join(folder, "deep")))

    def test_outdoors_the_shade_is_blue_and_the_sunlit_ground_as_it_was(self):
        snow = np.full((1, 2, 3), 200, np.uint8)
        shade = np.array([[[255, 255, 0], [0, 128, 0]]], np.uint8)  # in the sun; in shade, half the sky
        plain, outdoor = surface.lit(snow, shade), surface.lit(snow, shade, surface.OUTDOOR_SHADE)
        np.testing.assert_allclose(outdoor[0, 0], plain[0, 0])
        self.assertAlmostEqual(float(outdoor[0, 1, 0]), float(plain[0, 1, 0]), places=3)
        self.assertTrue(plain[0, 1, 0] < outdoor[0, 1, 1] < outdoor[0, 1, 2] < plain[0, 0, 2])

    def test_a_footprint_covers_the_models_bounds_where_it_stands(self):
        points = surface.footprint(surface.place_matrix(90.0, (100.0, 0.0)), np.array([0.0, 0.0, 0.0]), np.array([10.0, 4.0, 2.0]))
        self.assertEqual(points.shape, (surface.FOOTPRINT_STEPS**2, 2))
        np.testing.assert_allclose(points.min(axis=0), [98.0, 0.0], atol=1e-6)
        np.testing.assert_allclose(points.max(axis=0), [100.0, 10.0], atol=1e-6)

    def test_a_model_stands_in_the_region_with_most_of_it_and_a_landmark_where_some_is(self):
        owner = np.zeros((10, 10), int)
        owner[:, 7:] = 1  # B east of 56 m
        land = territory(owner)
        a, b = land.owner == 0, land.owner == 1

        def box(west, east):
            x, z = np.meshgrid(np.linspace(west, east, 5), np.linspace(30, 32, 5))
            return np.stack([x.ravel(), z.ravel()], 1)

        self.assertTrue(tld.stands_in(a, land.grid, box(40, 60)))  # its pivot could be anywhere
        self.assertFalse(tld.stands_in(b, land.grid, box(40, 60)))
        self.assertTrue(tld.stands_in(b, land.grid, box(5, 75)))  # a landmark, a quarter in B
        self.assertFalse(tld.stands_in(b, land.grid, box(36, 60)))  # too small for that

    def test_a_river_is_its_regions_own(self):
        owner = np.full((20, 20), -1)
        owner[:, :8] = 0
        owner[:, 8:14] = 1
        water = tld.Water(territory(owner))
        river = np.array([[[0, 15, 0], [160, 15, 0], [160, 15, 160]], [[0, 15, 0], [160, 15, 160], [0, 15, 160]]], np.float64)
        water.add(0, river, "river", (0.2, 0.3, 0.4))
        (key, pieces), = water.found.items()
        self.assertEqual(key, ("river", 51, 76, 102))
        positions, faces = pieces[0]
        self.assertTrue(np.allclose(positions[:, 1], 15.0))
        self.assertLessEqual(positions[:, 0].max(), 64.0)  # neither B's part nor past the coast
        self.assertEqual(len(faces), 2 * 40)  # a rectangle in each 4 m row

    def test_the_sea_is_each_regions_on_its_part_and_even_between_them(self):
        cell = tld.SEA_CELL
        owner = np.full((12, 12), -1)
        owner[:, :4] = 0  # A, with its sea at 15 m
        owner[:, 4:8] = 1  # B, without one
        owner[4:8, 9:11] = 2  # C, at 45 m, with sea all round it
        owner[1:3, 1:3] = -1  # a gap inside A, not out at sea
        blank = np.zeros((12, 12), np.float32)
        land = tld.Territory(island.Grid(0.0, 0.0, cell, 12), ["A", "B", "C"], owner.astype(np.int16), blank, blank, owner.astype(np.int16), blank)
        water = tld.Water(land)
        for region, height in ((0, 15.0), (2, 45.0)):
            water.add(region, flat(0, 0, 12 * cell, 12 * cell, height), "sea", (0.2, 0.3, 0.4))
        positions, faces = water.sea(-2 * cell, -2 * cell, 16 * cell)
        self.assertFalse(water.found)

        def height(east, north):
            near = np.hypot(positions[:, 0] - east, positions[:, 2] - north).argmin()
            return float(positions[near, 1])

        def wet(east, north):
            middle = positions[faces].mean(axis=1)
            return bool((np.hypot(middle[:, 0] - east, middle[:, 2] - north) < cell / 2).any())

        self.assertAlmostEqual(height(1 * cell, 6 * cell), 15.0)
        self.assertAlmostEqual(height(10 * cell, 6 * cell), 45.0)
        self.assertTrue(15.0 < height(13 * cell, 6 * cell) < 45.0)  # out at sea, east of C
        self.assertTrue(wet(1.5 * cell, 6.5 * cell) and wet(13.5 * cell, 0.5 * cell))
        self.assertFalse(wet(5.5 * cell, 6.5 * cell))  # B has none
        self.assertFalse(wet(1.5 * cell, 10.5 * cell))  # nor has the gap in A

    def test_walls_of_the_ground_picture_are_rock_and_steep_snow_is_even(self):
        rng = np.random.default_rng(3)
        picture = rng.integers(100, 255, (1100, 256, 3)).astype(np.uint8)  # two bands of rows
        heights = np.zeros((550, 128), np.float32)
        heights[:, 64:] = np.arange(64) * 8.0  # 4 m down a metre: a wall
        before = picture.copy()
        tld.even_slopes(picture, heights, 1.0)
        np.testing.assert_array_equal(picture[:, :100], before[:, :100])
        np.testing.assert_allclose(picture[20:-20, 150:240].reshape(-1, 3).mean(0), tld.ROCK, atol=1)
        self.assertLess(picture[20:-20, 150:240].reshape(-1, 3).std(0).max(), 1.0)
        snow = rng.integers(200, 255, (256, 256, 3)).astype(np.uint8)
        specks = snow[20:-20, 150:240].std()
        heights[:, 64:] = np.arange(64) * 4.0  # 2 m down a metre: a snowy slope
        tld.even_slopes(snow, heights[:128], 1.0)
        self.assertGreater(snow[20:-20, 150:240].min(), 199)  # not rock
        self.assertLess(snow[20:-20, 150:240].std(), 0.5 * specks)

    def test_a_walls_rock_goes_on_far_past_its_foot_and_little_past_its_top(self):
        heights = np.zeros((40, 100), np.float32)
        heights[:, 50:] = 40.0
        heights[:, 46:54] = np.linspace(0, 40, 8)  # 5 m up a metre, from 46 m to 54 m
        heights[:, 54:] += np.arange(46) * 0.5  # and the ground on top rises on
        share = tld.rock(heights, 1.0)[20]
        self.assertEqual(share[50], 1.0)
        self.assertGreater(share[41], 0.9)  # 5 m past the foot
        self.assertGreater(share[54], 0.9)  # just past the top
        self.assertEqual(share[58], 0.0)  # 4 m back from it

    def test_the_detail_lightens_and_darkens_snow_by_its_grain_and_leaves_it_as_bright(self):
        grain = np.array([[-0.1, 0.0, 0.05, 0.05]], np.float32)
        rgba = tld.detail_rgba(grain, 200.0).astype(np.float32) / 255
        over = 200 * (1 - rgba[..., 3:]) + 255 * rgba[..., :3] * rgba[..., 3:]  # MapLibre's blend
        np.testing.assert_allclose(over[0, :, 0], 200 * (1 + grain[0]), atol=0.6)
        self.assertAlmostEqual(float(over.mean()), 200.0, delta=0.3)

    def test_detail_is_a_picture_a_zoom_of_whole_repeats_closer_and_finer(self):
        rng = np.random.default_rng(5)
        snow = (190 + 12 * ndimage.gaussian_filter(rng.standard_normal((1024, 1024)), 2, mode="wrap")).astype(np.float32)
        with tempfile.TemporaryDirectory() as out:
            detail = tld.write_detail(snow, out, 16384.0, 8, 150.0)
            # from where the ground's closest pictures (z8, 512 pixels) are drawn twice their size
            self.assertEqual(detail, {"url": "3d/ground-detail/{z}.webp", "tileSize": 512, "minNativeZoom": 9, "maxNativeZoom": 11})
            pictures = [np.asarray(Image.open(os.path.join(out, detail["url"].format(z=z)))) for z in range(9, 12)]
        coarse, middle, fine = pictures
        self.assertEqual({p.shape for p in pictures}, {(512, 512, 4)})
        np.testing.assert_array_equal(coarse[:32, :32], coarse[480:, 32:64])  # 256 m: 16 repeats of 16 m
        np.testing.assert_array_equal(middle[:64, :64], middle[64:128, 448:])  # 128 m: 8
        np.testing.assert_array_equal(fine[:128, :128], fine[128:256, 384:])  # 64 m: 4
        self.assertFalse(np.array_equal(fine[:128, :128], fine[:128, 64:192]))
        for picture in pictures:  # see-through on the whole, white as much as black
            self.assertLess(picture[..., 3].mean(), 0.1 * 255)
            self.assertGreater((picture[..., 0] == 255).mean(), 0.3)
            self.assertGreater((picture[..., 0] == 0).mean(), 0.3)


class Dlcs(unittest.TestCase):
    @staticmethod
    def install(root: str, dlcs: dict[str, str]) -> None:
        """A game folder with its catalog's hash, and DLCs' (folder -> hash)."""
        aa = os.path.join(root, tld_game.DATA, "StreamingAssets", "aa")
        os.makedirs(aa)
        with open(os.path.join(aa, "catalog.hash"), "w") as f:
            f.write("base")
        for i, (folder, digest) in enumerate(dlcs.items(), 1):
            path = os.path.join(root, tld_game.DLC_ROOT, folder)
            os.makedirs(path)
            for ext, text in (("json", "{}"), ("hash", digest)):
                with open(os.path.join(path, f"DLC{i:02}.{ext}"), "w") as f:
                    f.write(text)

    def test_the_catalog_version_changes_when_a_dlc_comes_or_is_updated(self):
        with tempfile.TemporaryDirectory() as none, tempfile.TemporaryDirectory() as one, \
                tempfile.TemporaryDirectory() as updated, tempfile.TemporaryDirectory() as two:
            self.install(none, {})
            self.install(one, {"TFTFT": "a"})
            self.install(updated, {"TFTFT": "b"})
            self.install(two, {"TFTFT": "a", "IronRoad": "c"})
            os.makedirs(os.path.join(two, tld_game.DLC_ROOT, "Episode5"))  # a folder without a catalog
            self.assertEqual(tld_game.catalog_version(none), "base")
            self.assertEqual(tld_game.dlc_folders(two), ["IronRoad", "TFTFT"])
            versions = [tld_game.catalog_version(r) for r in (none, one, updated, two)]
            self.assertEqual(len(set(versions)), 4)
            self.assertTrue(all(len(v) == 32 for v in versions[1:]))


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
        boxes = {k: s["bounds"] for k, s in self.scenes.items() if s["kind"] == "interior"}
        # Off the island: below Great Bear, where a DLC's island out at sea may lie beside them.
        for key, b in boxes.items():
            for region, scene in regions.items():
                r = scene["bounds"]
                self.assertFalse(b[0] < r[2] and r[0] < b[2] and b[1] < r[3] and r[1] < b[3], f"{key} is on {region}")
        for (a, ra), (b, rb) in itertools.combinations(boxes.items(), 2):
            self.assertFalse(ra[0] < rb[2] and rb[0] < ra[2] and ra[1] < rb[3] and rb[1] < ra[3], f"{a} and {b} overlap")

    def test_the_island_stops_at_its_level_and_the_floor_plans_go_deeper_off_it(self):
        drawn = {k for k, s in self.scenes.items() if s["kind"] == "interior"}
        source = tld.map_tiles(self.scenes, {k: {"bounds": [0, 0, 1, 1]} for k in drawn}, 6)
        self.assertEqual((source["minNativeZoom"], source["maxNativeZoom"]), (tld.TILE_ZOOM, tld.TILE_ZOOM + 6 + tld.DEEP_ZOOMS))
        self.assertGreater(tld.PLAN_ZOOMS, tld.DEEP_ZOOMS)
        [part] = source["parts"]
        self.assertEqual(part["maxNativeZoom"], tld.TILE_ZOOM + 6 + tld.PLAN_ZOOMS)
        self.assertEqual(source["maxZoom"], part["maxNativeZoom"] + tld.EXTRA_ZOOM)
        # No land in it: the app would ask for its deeper tiles, which only the plans have.
        for key, scene in self.scenes.items():
            r = scene["bounds"]
            if scene["kind"] == "region":
                self.assertFalse(part["minEast"] < r[2] and r[0] < part["maxEast"] and part["minNorth"] < r[3] and r[1] < part["maxNorth"], key)
        for key in drawn:
            b = self.scenes[key]["bounds"]
            self.assertTrue(part["minEast"] <= b[0] and b[2] <= part["maxEast"] and part["minNorth"] <= b[1] and b[3] <= part["maxNorth"], key)
        # Without a drawn plan there's nothing deeper.
        self.assertNotIn("parts", tld.map_tiles(self.scenes, {}, 6))

    def test_the_kept_frame_is_read_back_from_game_json(self):
        with open(os.path.join(os.path.dirname(ATLAS_JSON), "game.json"), encoding="utf-8") as f:
            tiles_ = json.load(f)["maps"][0]["tiles"]
        _, _, side, levels = tld.projection_frame(os.path.join(os.path.dirname(ATLAS_JSON), "game.json"))
        self.assertEqual(tld.TILE_ZOOM + levels + tld.DEEP_ZOOMS, tiles_["maxNativeZoom"])
        self.assertEqual(side / (256 * 2**levels), tld.REGION_MPP)


if __name__ == "__main__":
    unittest.main()
